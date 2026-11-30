//! DuckDB 2.0 CONNECT routing supports direct queries, but not the prepared
//! statements used internally by duckdb-rs. Keep the small C-API boundary here.
use std::{
    ffi::CString,
    ptr,
    sync::{Arc, Mutex},
};

use duckdb::ffi;

use super::{MAX_CIPHERTEXT_BYTES, QuackConfig, StoreError, VERSION, sql_string};

pub(super) const REMOTE_CONNECTIONS: usize = 4;

pub(super) struct RemoteEngine {
    database: ffi::duckdb_database,
    control: Session,
    in_use: [bool; REMOTE_CONNECTIONS],
}

pub(super) struct Remote {
    pub session: Session,
    engine: Arc<Mutex<Option<RemoteEngine>>>,
    slot: usize,
}

pub(super) struct Session(ffi::duckdb_connection);

// The engine handle is controlled by one mutex and the C API gives each
// connection its own client context. Sessions move between workers, but each
// handle and its results have exactly one owner at a time.
unsafe impl Send for RemoteEngine {}
unsafe impl Send for Session {}

struct ResultHandle(ffi::duckdb_result);
impl Drop for ResultHandle {
    fn drop(&mut self) {
        // SAFETY: duckdb_query initializes this result, including on error;
        // this guard owns it and destroys it exactly once.
        unsafe { ffi::duckdb_destroy_result(&mut self.0) }
    }
}
struct StringHandle(ffi::duckdb_string);
impl Drop for StringHandle {
    fn drop(&mut self) {
        // SAFETY: duckdb_value_string returns an owned allocation. The result
        // is copied before this guard frees it, and no reference escapes.
        unsafe { ffi::duckdb_free(self.0.data.cast()) }
    }
}

impl RemoteEngine {
    pub(super) fn initialize<'a>(
        engine: &'a mut Option<Self>,
        config: &QuackConfig,
    ) -> Result<&'a mut Self, StoreError> {
        if engine.is_none() {
            // Verify and load both extensions once, before opening concurrent
            // Quack sessions. Opening an engine per session repeats the work.
            *engine = Some(Self::open(config)?);
        }

        engine.as_mut().ok_or(StoreError::Unavailable("engine"))
    }

    fn open(config: &QuackConfig) -> Result<Self, StoreError> {
        let mut engine = Self {
            database: ptr::null_mut(),
            control: Session(ptr::null_mut()),
            in_use: [false; REMOTE_CONNECTIONS],
        };
        // SAFETY: null path opens an in-memory engine; the initialized
        // out-pointer remains owned by engine even on partial startup.
        unsafe {
            if ffi::duckdb_open(ptr::null(), &mut engine.database) != ffi::DuckDBSuccess {
                return Err(StoreError::Unavailable("engine"));
            }
        }

        engine.control = Session::connect(engine.database)?;
        if engine
            .control
            .string("SELECT version()", "version")?
            .as_deref()
            != Some(VERSION)
        {
            return Err(StoreError::Configuration("DuckDB 2.0.0 is required"));
        }

        let extensions = config
            .extensions
            .to_str()
            .ok_or(StoreError::Configuration("extension directory"))?;
        engine.control.execute(
            &format!(
                "SET threads=1; SET memory_limit='256MB'; SET extension_directory={}; \
                 SET autoinstall_known_extensions=false; SET autoload_known_extensions=false; \
                 LOAD httpfs; LOAD quack;",
                sql_string(extensions)
            ),
            "engine-extensions",
        )?;

        Ok(engine)
    }
}

impl Remote {
    pub fn open(
        engine: Arc<Mutex<Option<RemoteEngine>>>,
        config: &QuackConfig,
    ) -> Result<Self, StoreError> {
        let mut guard = engine
            .lock()
            .map_err(|_| StoreError::Unavailable("engine"))?;
        let shared = RemoteEngine::initialize(&mut guard, config)?;
        let slot = shared
            .in_use
            .iter()
            .position(|in_use| !in_use)
            .ok_or(StoreError::Unavailable("engine-slots"))?;
        let alias = format!("remote_{slot}");

        // Attachments live on the engine, not the C connection. Independent
        // aliases are required for independent Quack transactions. A failed
        // session has already disconnected before its slot can be reused.
        shared
            .control
            .execute(&format!("DETACH IF EXISTS {alias}"), "remote-detach")?;
        let mut session = Session::connect(shared.database)?;
        session.execute(
            &format!(
                "ATTACH {} AS {alias}(TOKEN {},DISABLE_SSL {}); CONNECT {alias};",
                sql_string(&config.uri),
                sql_string(&config.token),
                config.disable_ssl
            ),
            "remote-connect",
        )?;
        shared.in_use[slot] = true;
        drop(guard);

        Ok(Self {
            session,
            engine,
            slot,
        })
    }
}

impl Session {
    fn connect(database: ffi::duckdb_database) -> Result<Self, StoreError> {
        let mut session = Self(ptr::null_mut());
        // SAFETY: callers hold the owner of the live database for the
        // connection's lifetime. The initialized out-pointer is ours.
        if unsafe { ffi::duckdb_connect(database, &mut session.0) } != ffi::DuckDBSuccess {
            return Err(StoreError::Unavailable("engine-connect"));
        }

        Ok(session)
    }

    fn disconnect(&mut self) {
        if !self.0.is_null() {
            // SAFETY: this session exclusively owns the initialized handle.
            unsafe { ffi::duckdb_disconnect(&mut self.0) }
            self.0 = ptr::null_mut();
        }
    }

    fn query(&mut self, sql: &str, stage: &'static str) -> Result<ResultHandle, StoreError> {
        let sql = CString::new(sql).map_err(|_| StoreError::Integrity)?;
        // SAFETY: duckdb_result is a C POD struct whose initial null/zero fields
        // are valid; duckdb_query initializes it synchronously and materializes
        // results before returning. SQL and the exclusively owned connection
        // stay alive throughout the call. The guard also destroys error results.
        let mut result = ResultHandle(unsafe { std::mem::zeroed() });
        let status = unsafe { ffi::duckdb_query(self.0, sql.as_ptr(), &mut result.0) };
        if status != ffi::DuckDBSuccess {
            // Native error strings can contain SQL, including the service
            // credential. Never propagate them into responses or logs.
            // SAFETY: the failed, initialized result remains owned here.
            let kind = unsafe { ffi::duckdb_result_error_type(&mut result.0) };
            return Err(match kind {
                ffi::duckdb_error_type_DUCKDB_ERROR_TRANSACTION
                | ffi::duckdb_error_type_DUCKDB_ERROR_CONSTRAINT => StoreError::Conflict,
                _ => {
                    tracing::warn!(stage, error_type = kind, "Ciphertext query failed");
                    StoreError::Unavailable(stage)
                }
            });
        }
        Ok(result)
    }
    pub fn execute(&mut self, sql: &str, stage: &'static str) -> Result<(), StoreError> {
        self.query(sql, stage)?;
        Ok(())
    }
    pub fn string(&mut self, sql: &str, stage: &'static str) -> Result<Option<String>, StoreError> {
        let encoded_limit = MAX_CIPHERTEXT_BYTES.div_ceil(3) * 4;
        Ok(self
            .strings(sql, stage, 1, encoded_limit, encoded_limit)?
            .pop())
    }
    pub fn strings(
        &mut self,
        sql: &str,
        stage: &'static str,
        maximum_rows: usize,
        maximum_value: usize,
        maximum_total: usize,
    ) -> Result<Vec<String>, StoreError> {
        let mut result = self.query(sql, stage)?;
        // SAFETY: all accesses are within the owned, materialized result's
        // lifetime. Check shape/type/null and budgets before copying strings.
        unsafe {
            let rows = ffi::duckdb_row_count(&mut result.0);
            if ffi::duckdb_column_count(&mut result.0) != 1
                || ffi::duckdb_column_type(&mut result.0, 0) != ffi::DUCKDB_TYPE_DUCKDB_TYPE_VARCHAR
                || rows > maximum_rows as u64
            {
                return Err(StoreError::Integrity);
            }
            let mut values = Vec::with_capacity(rows as usize);
            let mut total = 0usize;
            for row in 0..rows {
                if ffi::duckdb_value_is_null(&mut result.0, 0, row) {
                    return Err(StoreError::Integrity);
                }
                let value = StringHandle(ffi::duckdb_value_string(&mut result.0, 0, row));
                if value.0.data.is_null() || value.0.size > maximum_value as u64 {
                    return Err(StoreError::Integrity);
                }
                total = total
                    .checked_add(value.0.size as usize)
                    .ok_or(StoreError::Integrity)?;
                if total > maximum_total {
                    return Err(StoreError::Integrity);
                }
                // Use the explicit byte length, preserving embedded NUL bytes.
                let bytes = std::slice::from_raw_parts(value.0.data.cast(), value.0.size as usize);
                values.push(String::from_utf8(bytes.to_vec()).map_err(|_| StoreError::Integrity)?);
            }
            Ok(values)
        }
    }
}
impl Drop for Session {
    fn drop(&mut self) {
        self.disconnect();
    }
}

impl Drop for Remote {
    fn drop(&mut self) {
        self.session.disconnect();

        if let Ok(mut guard) = self.engine.lock() {
            if let Some(shared) = guard.as_mut() {
                shared.in_use[self.slot] = false;
            }
        }
    }
}

impl Drop for RemoteEngine {
    fn drop(&mut self) {
        self.control.disconnect();

        if !self.database.is_null() {
            // SAFETY: the last owner is closing the database after the last
            // session and the control connection have disconnected.
            unsafe { ffi::duckdb_close(&mut self.database) }
        }
    }
}
