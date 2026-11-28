import * as duckdb from "@duckdb/duckdb-wasm";
import mvpModule from "@duckdb/duckdb-wasm/dist/duckdb-mvp.wasm?url";
import ehModule from "@duckdb/duckdb-wasm/dist/duckdb-eh.wasm?url";
import mvpWorker from "@duckdb/duckdb-wasm/dist/duckdb-browser-mvp.worker.js?url";
import ehWorker from "@duckdb/duckdb-wasm/dist/duckdb-browser-eh.worker.js?url";
import type { DuckDriver } from "./database";
import { uiText } from "../i18n";

export async function createDuckDriver(): Promise<DuckDriver> {
  const bundle = await duckdb.selectBundle({
    mvp: { mainModule: mvpModule, mainWorker: mvpWorker },
    eh: { mainModule: ehModule, mainWorker: ehWorker },
  });
  const worker = new Worker(bundle.mainWorker!);
  const db = new duckdb.AsyncDuckDB(new duckdb.VoidLogger(), worker);
  const lifetime = new AbortController();
  const { signal } = lifetime;
  let terminating: Promise<void> | undefined;

  function terminate() {
    return (terminating ??= db.terminate());
  }

  // DuckDB clears pending requests on a worker error without rejecting them.
  function fail() {
    lifetime.abort(
      new Error(uiText(
        "Die lokale Datenbank ist ausgefallen.",
        "The local database has stopped responding.",
      )),
    );
    void terminate().catch(() => undefined);
  }

  worker.addEventListener("error", fail, { signal });
  worker.addEventListener("messageerror", fail, { signal });

  async function run<T>(operation: () => Promise<T>): Promise<T> {
    signal.throwIfAborted();

    let rejectOnAbort!: () => void;
    const stopped = new Promise<never>((_, reject) => {
      rejectOnAbort = () => reject(signal.reason);
      signal.addEventListener("abort", rejectOnAbort, { once: true });
    });

    try {
      const request = (async () => operation())();
      return await Promise.race([stopped, request]);
    } finally {
      signal.removeEventListener("abort", rejectOnAbort);
    }
  }

  try {
    await run(() => db.instantiate(bundle.mainModule, bundle.pthreadWorker));
    await run(() =>
      db.open({
        path: ":memory:",
        allowUnsignedExtensions: false,
        arrowLosslessConversion: false,
        query: {
          castBigIntToDouble: false,
          castDecimalToDouble: false,
          castTimestampToDate: true,
        },
      }),
    );
    const connection = await run(() => db.connect());

    return {
      connection: {
        query: (sql) => run(() => connection.query(sql)),
        async prepare(sql) {
          const statement = await run(() => connection.prepare(sql));
          return {
            query: (...parameters) => run(() => statement.query(...parameters)),
            close: () => run(() => statement.close()),
          };
        },
      },
      async close() {
        // This worker owns the entire in-memory database. No disconnect RPC
        // is needed, including after a failure that made RPCs unavailable.
        lifetime.abort();
        await terminate();
      },
    };
  } catch (error) {
    lifetime.abort();
    await terminate();
    throw error;
  }
}
