//! End-to-end compatibility scenarios for the running Rust service.
//!
//! `scripts/test-api` starts PostgreSQL, MinIO, the API, and job runners before
//! executing this test. Local `cargo test` runs without that environment and
//! intentionally skips this network-only suite.

use std::{
    env,
    io::Read,
    sync::atomic::{AtomicU64, Ordering},
    time::{SystemTime, UNIX_EPOCH},
};

use axum::{
    Json, Router,
    extract::State,
    http::HeaderMap,
    routing::{get, post},
};
use base64::{
    Engine as _,
    engine::general_purpose::{STANDARD, URL_SAFE_NO_PAD},
};
use bcrypt::hash;
use ciborium::value::Value as CborValue;
use flate2::read::GzDecoder;
use futures_util::{SinkExt, StreamExt};
use jsonwebtoken::{Algorithm, EncodingKey, Header, encode};
use p256::{
    ecdsa::{Signature, SigningKey, signature::Signer},
    elliptic_curve::Generate,
};
use reqwest::{Client, Method};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use sqlx::{Connection, PgConnection, PgPool, postgres::PgPoolOptions};
use tokio::{
    net::TcpListener,
    sync::Mutex,
    time::{Duration, sleep},
};
use url::Url;

use sortsys_api::{AppState, backup_scheduler, config::Config, ids::Id, migrations, seed};

type LiveSocket =
    tokio_tungstenite::WebSocketStream<tokio_tungstenite::MaybeTlsStream<tokio::net::TcpStream>>;
async fn xml_live_message(socket: &mut LiveSocket, kind: &str) -> Value {
    tokio::time::timeout(Duration::from_secs(6), async {
        while let Some(message) = socket.next().await {
            match message.unwrap() {
                tokio_tungstenite::tungstenite::Message::Text(text) => {
                    let message: Value = serde_json::from_str(&text).unwrap();
                    if message["type"] == kind {
                        return message;
                    }
                }
                tokio_tungstenite::tungstenite::Message::Ping(bytes) => socket
                    .send(tokio_tungstenite::tungstenite::Message::Pong(bytes))
                    .await
                    .unwrap(),
                _ => {}
            }
        }
        panic!("Live socket closed before {kind}");
    })
    .await
    .expect("Live document message timed out")
}

#[path = "network_scenarios/billing.rs"]
mod billing;
#[path = "network_scenarios/commercial.rs"]
mod commercial;
#[path = "network_scenarios/documents.rs"]
mod documents;
#[path = "network_scenarios/login_limits.rs"]
mod login_limits;
#[path = "network_scenarios/offer_workflows.rs"]
mod offer_workflows;
#[path = "network_scenarios/openrouter.rs"]
mod openrouter;
#[path = "network_scenarios/replicas.rs"]
mod replicas;
#[path = "network_scenarios/security.rs"]
mod security;
#[path = "network_scenarios/seed_documents.rs"]
mod seed_documents;

async fn exercise_browser_xml_files(rpc: &RpcClient, project_id: &str, token: &str) -> String {
    let mut first = String::new();
    let other = rpc
        .mutation(
            "projects.create",
            json!({"title": "XML access isolation"}),
            Some(token),
        )
        .await;
    for extension in ["x83", "x84", "x86", "x87", "x31"] {
        // The API is an opaque storage transport. Format semantics stay client-side.
        // Exceed the transport's ordinary 2 MiB body limit for an X31 file.
        let embedded = if extension == "x31" {
            format!("<!--{}-->", " ".repeat(3 * 1024 * 1024))
        } else {
            String::new()
        };
        let xml = format!(
            "<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n<GAEB extra=\"Grüße\"><!-- untouched -->{embedded}<vendor:unknown xmlns:vendor=\"urn:test\"/></GAEB>\n"
        );
        let upload = rpc.mutation("projects.files.createUpload", json!({"projectId": project_id, "fileName": format!("native.{extension}"), "mimeType": "application/xml", "sizeBytes": xml.len()}), Some(token)).await;
        let response = rpc
            .http
            .put(upload["uploadUrl"].as_str().unwrap())
            .header("Content-Type", "application/xml")
            .body(xml.clone())
            .send()
            .await
            .unwrap();
        assert!(response.status().is_success());
        let id = upload["fileId"].as_str().unwrap();
        if first.is_empty() {
            first = id.to_owned();
        }
        rpc.mutation(
            "projects.files.completeUpload",
            json!({"projectId": project_id, "fileId": id}),
            Some(token),
        )
        .await;
        let input = json!({"projectId": project_id, "fileId": id});
        let loaded = rpc
            .query("projects.files.xmlContent", input.clone(), Some(token))
            .await;
        assert_eq!(loaded["xml"], xml);
        assert_eq!(loaded["canEdit"], true);
        let mut live = if extension == "x83" {
            let url = format!(
                "{}{}",
                rpc.base_url.replacen("http", "ws", 1),
                loaded["livePath"].as_str().unwrap()
            );
            let (mut first_socket, _) = tokio_tungstenite::connect_async(&url).await.unwrap();
            let (mut second_socket, _) = tokio_tungstenite::connect_async(&url).await.unwrap();
            let (mut rejected, _) = tokio_tungstenite::connect_async(&url).await.unwrap();
            rejected
                .send(tokio_tungstenite::tungstenite::Message::Text(
                    json!({"ticket":"not-a-valid-document-ticket"})
                        .to_string()
                        .into(),
                ))
                .await
                .unwrap();
            let denied = tokio::time::timeout(Duration::from_secs(3), rejected.next())
                .await
                .unwrap();
            assert!(!matches!(
                denied,
                Some(Ok(tokio_tungstenite::tungstenite::Message::Text(_)))
            ));
            for socket in [&mut first_socket, &mut second_socket] {
                socket
                    .send(tokio_tungstenite::tungstenite::Message::Text(
                        json!({"ticket":loaded["liveTicket"]}).to_string().into(),
                    ))
                    .await
                    .unwrap();
                assert_eq!(
                    xml_live_message(socket, "ready").await["version"],
                    loaded["version"].as_i64().unwrap().to_string()
                );
            }
            loop {
                let presence = xml_live_message(&mut first_socket, "presence").await;
                if presence["participants"].as_array().unwrap().len() == 2 {
                    break;
                }
            }
            first_socket
                .send(tokio_tungstenite::tungstenite::Message::Text(
                    json!({"field":"item-test:Qty"}).to_string().into(),
                ))
                .await
                .unwrap();
            loop {
                let presence = xml_live_message(&mut second_socket, "presence").await;
                if presence["participants"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .any(|peer| peer["field"] == "item-test:Qty")
                {
                    break;
                }
            }
            // Unsaved text changes and precise selections travel over the same
            // authenticated socket; no native-file save is needed to see them.
            first_socket
                .send(tokio_tungstenite::tungstenite::Message::Text(
                    json!({
                        "type":"initialize", "key":"item-test:text:0", "value":"Hallo 👋 Welt"
                    })
                    .to_string()
                    .into(),
                ))
                .await
                .unwrap();
            let first = xml_live_message(&mut first_socket, "sync").await;
            let second = xml_live_message(&mut second_socket, "sync").await;
            assert_eq!(first["data"], second["data"]);
            {
                use yrs::updates::decoder::Decode;
                use yrs::{Doc, GetString, Text, Transact, Update};
                let documents = [Doc::new(), Doc::new()];
                let initial = STANDARD.decode(first["data"].as_str().unwrap()).unwrap();
                for document in &documents {
                    document
                        .transact_mut()
                        .apply_update(Update::decode_v1(&initial).unwrap())
                        .unwrap();
                }
                for (index, socket) in [&mut first_socket, &mut second_socket]
                    .into_iter()
                    .enumerate()
                {
                    let text = documents[index].get_or_insert_text("item-test:text:0");
                    let data = {
                        let mut transaction = documents[index].transact_mut();
                        text.insert(&mut transaction, 0, if index == 0 { "A " } else { "B " });
                        transaction.encode_update_v1()
                    };
                    socket
                        .send(tokio_tungstenite::tungstenite::Message::Text(
                            json!({"type":"update", "data":STANDARD.encode(data)})
                                .to_string()
                                .into(),
                        ))
                        .await
                        .unwrap();
                }
                for (index, socket) in [&mut first_socket, &mut second_socket]
                    .into_iter()
                    .enumerate()
                {
                    for _ in 0..2 {
                        let update = xml_live_message(socket, "sync").await;
                        documents[index]
                            .transact_mut()
                            .apply_update(
                                Update::decode_v1(
                                    &STANDARD.decode(update["data"].as_str().unwrap()).unwrap(),
                                )
                                .unwrap(),
                            )
                            .unwrap();
                    }
                }
                let values: Vec<_> = documents
                    .iter()
                    .map(|document| {
                        document
                            .get_or_insert_text("item-test:text:0")
                            .get_string(&document.transact())
                    })
                    .collect();
                assert_eq!(values[0], values[1]);
                assert!(
                    values[0].contains("A ")
                        && values[0].contains("B ")
                        && values[0].contains("Hallo 👋 Welt")
                );
            }
            Some((first_socket, second_socket))
        } else {
            None
        };
        let changed = xml.replace("Grüße", "Änderung – €");
        let save_input = json!({"projectId": project_id, "fileId": id, "version": loaded["version"], "xml": changed});
        let saved = rpc
            .mutation("projects.files.xmlSave", save_input.clone(), Some(token))
            .await;
        if let Some((first_socket, second_socket)) = live.as_mut() {
            for socket in [&mut *first_socket, &mut *second_socket] {
                assert_eq!(
                    xml_live_message(socket, "changed").await["version"],
                    saved["version"].as_i64().unwrap().to_string()
                );
            }
            first_socket.close(None).await.unwrap();
            loop {
                let presence = xml_live_message(second_socket, "presence").await;
                if presence["participants"].as_array().unwrap().len() == 1 {
                    break;
                }
            }
        }
        let reloaded = rpc
            .query("projects.files.xmlContent", input.clone(), Some(token))
            .await;
        assert_eq!(reloaded["xml"], changed);
        assert_eq!(reloaded["version"], saved["version"]);
        assert_ne!(loaded["version"], reloaded["version"]);
        rpc.expect_error(
            "projects.files.xmlSave",
            Method::POST,
            save_input.clone(),
            Some(token),
            "CONFLICT",
        )
        .await;
        assert_eq!(
            rpc.query("projects.files.xmlContent", input.clone(), Some(token))
                .await["xml"],
            changed
        );
        rpc.expect_error(
            "projects.files.xmlContent",
            Method::GET,
            input,
            None,
            "UNAUTHORIZED",
        )
        .await;
        rpc.expect_error(
            "projects.files.xmlSave",
            Method::POST,
            save_input,
            None,
            "UNAUTHORIZED",
        )
        .await;
        rpc.expect_error(
            "projects.files.xmlContent",
            Method::GET,
            json!({"projectId": other["id"], "fileId": id}),
            Some(token),
            "NOT_FOUND",
        )
        .await;
    }
    first
}

static DATABASE_SEQUENCE: AtomicU64 = AtomicU64::new(0);

#[test]
fn network_suite_tracks_every_generated_contract_procedure() {
    let contract = include_str!("../src/contract_generated.rs");
    let suite = include_str!("network_scenarios.rs");
    let mut procedure_count = 0;

    for line in contract.lines() {
        let Some(path) = line
            .trim()
            .strip_prefix("path: \"")
            .and_then(|line| line.strip_suffix("\","))
        else {
            continue;
        };

        procedure_count += 1;

        let has_named_scenario = suite.contains(&format!("\"{path}\""));
        let has_batched_ping_scenario = path == "ping" && suite.contains("/ping,ping");

        assert!(
            has_named_scenario || has_batched_ping_scenario,
            "generated procedure {path} has no named network scenario",
        );
    }

    assert_eq!(procedure_count, 199, "unexpected generated contract size");
}

#[tokio::test]
async fn entity_history_retains_every_change_actor_deletion_and_rollback() {
    let Some(environment) = TestEnvironment::from_env() else {
        eprintln!("skipping entity history: integration environment is not configured");
        return;
    };
    let fixture = Fixture::create(&environment).await;
    let rpc = RpcClient::new(environment.api_base_url);
    let login = rpc.mutation("auth.login", json!({
        "tenant": fixture.tenant, "username": fixture.admin_username, "password": fixture.admin_password,
    }), None).await;
    let token = login["token"].as_str().unwrap();

    let project = rpc
        .mutation(
            "projects.create",
            json!({"title": "Renovierung Rathaus"}),
            Some(token),
        )
        .await;
    let project_id = project["id"].as_str().unwrap();
    for title in ["Renovierung Rathaus West", "Renovierung Rathaus Nord"] {
        rpc.mutation(
            "projects.update",
            json!({"id": project_id, "data": {"title": title}}),
            Some(token),
        )
        .await;
    }
    let numeric_id = Id::decode(project_id).unwrap().0;
    let count_before: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM entity_changes WHERE resource_type = 'project' AND resource_id = $1",
    )
    .bind(numeric_id)
    .fetch_one(&fixture.tenant_pool)
    .await
    .unwrap();

    // Trigger writes share the business transaction and must roll back with it.
    let mut transaction = fixture.tenant_pool.begin().await.unwrap();
    sqlx::query("UPDATE projects SET title = 'Rolled back' WHERE id = $1")
        .bind(numeric_id)
        .execute(&mut *transaction)
        .await
        .unwrap();
    transaction.rollback().await.unwrap();
    sqlx::query("UPDATE projects SET title = title WHERE id = $1")
        .bind(numeric_id)
        .execute(&fixture.tenant_pool)
        .await
        .unwrap();
    let count_after: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM entity_changes WHERE resource_type = 'project' AND resource_id = $1",
    )
    .bind(numeric_id)
    .fetch_one(&fixture.tenant_pool)
    .await
    .unwrap();
    assert_eq!(
        count_before, count_after,
        "rollback and timestamp-only updates must not create activity"
    );

    rpc.mutation("projects.delete", json!({"id": project_id}), Some(token))
        .await;
    let history = rpc
        .query(
            "personalization.activity.list",
            json!({
                "resourceType": "project", "resourceId": project_id, "limit": 50,
            }),
            Some(token),
        )
        .await;
    let events = history.as_array().unwrap();
    assert_eq!(events.len(), 4);
    assert_eq!(
        events
            .iter()
            .map(|event| event["action"].as_str().unwrap())
            .collect::<Vec<_>>(),
        ["deleted", "updated", "updated", "created"]
    );
    for event in events {
        assert_eq!(event["actorUserId"], Id(fixture.user_id).encode());
        assert_eq!(event["actorName"], "Scenario Admin");
        assert_eq!(event["entityId"], numeric_id.to_string());
        assert_eq!(event["isImported"], false);
    }
    assert_eq!(events[0]["title"], "Renovierung Rathaus Nord");
    assert!(
        events[1]["changedColumns"]
            .as_array()
            .unwrap()
            .contains(&json!("title"))
    );
    assert!(
        !events[1]["changedColumns"]
            .as_array()
            .unwrap()
            .contains(&json!("modified_at"))
    );
    let ids = events
        .iter()
        .map(|event| event["id"].as_str().unwrap())
        .collect::<std::collections::HashSet<_>>();
    assert_eq!(ids.len(), 4, "rapid edits must retain distinct history IDs");

    // Cursor pagination must neither lose nor repeat events.
    let mut cursor: Option<String> = None;
    let mut pages = Vec::new();
    loop {
        let page = rpc.query("personalization.activity.list", json!({
            "resourceType": "project", "resourceId": project_id, "limit": 1, "cursor": cursor,
        }), Some(token)).await;
        let Some(event) = page.as_array().unwrap().first() else {
            break;
        };
        cursor = Some(event["id"].as_str().unwrap().to_owned());
        pages.push(cursor.clone().unwrap());
        assert!(pages.len() <= 4);
    }
    assert_eq!(
        pages,
        events
            .iter()
            .map(|event| event["id"].as_str().unwrap().to_owned())
            .collect::<Vec<_>>()
    );

    // Dashboard pages must deduplicate resources before applying the cursor.
    let overview = rpc
        .query(
            "personalization.activity.list",
            json!({"latestPerResource": true, "limit": 50}),
            Some(token),
        )
        .await;
    let overview = overview.as_array().unwrap();

    assert!(!overview.is_empty() && overview.len() < 50);
    assert_eq!(
        overview
            .iter()
            .filter(|event| event["resourceId"] == project_id && event["resourceType"] == "project")
            .count(),
        1
    );

    let mut overview_cursor: Option<String> = None;
    let mut overview_ids = Vec::new();

    loop {
        let page = rpc
            .query(
                "personalization.activity.list",
                json!({
                    "latestPerResource": true, "limit": 1, "cursor": overview_cursor,
                }),
                Some(token),
            )
            .await;
        let Some(event) = page.as_array().unwrap().first() else {
            break;
        };

        let id = event["id"].as_str().unwrap().to_owned();

        overview_cursor = Some(id.clone());
        overview_ids.push(id);

        assert!(overview_ids.len() <= overview.len());
    }

    assert_eq!(
        overview_ids,
        overview
            .iter()
            .map(|event| event["id"].as_str().unwrap().to_owned())
            .collect::<Vec<_>>()
    );

    let other_id: i64 = sqlx::query_scalar("INSERT INTO users (username, first_name, password, deactivated_at) VALUES ('history.viewer', 'History Viewer', $1, NULL) RETURNING id")
        .bind(hash(&fixture.admin_password, 4).unwrap()).fetch_one(&fixture.tenant_pool).await.unwrap();
    let other_login = rpc.mutation("auth.login", json!({
        "tenant": fixture.tenant, "username": "history.viewer", "password": fixture.admin_password,
    }), None).await;
    let other_token = other_login["token"].as_str().unwrap();
    let hidden = rpc
        .query(
            "personalization.activity.list",
            json!({"resourceType": "project", "resourceId": project_id}),
            Some(other_token),
        )
        .await;
    assert_eq!(
        hidden,
        json!([]),
        "deleted history must not bypass current permissions"
    );
    sqlx::query("INSERT INTO user_role_assignments (user_id, role_name) VALUES ($1, ':admin')")
        .bind(other_id)
        .execute(&fixture.tenant_pool)
        .await
        .unwrap();

    // Simultaneous requests and connection reuse cannot leak the other actor.
    let (first, second) = tokio::join!(
        rpc.mutation(
            "projects.create",
            json!({"title": "First actor project"}),
            Some(token)
        ),
        rpc.mutation(
            "projects.create",
            json!({"title": "Second actor project"}),
            Some(other_token)
        )
    );
    for (project, expected_actor) in [(first, fixture.user_id), (second, other_id)] {
        let events = rpc
            .query(
                "personalization.activity.list",
                json!({"resourceType": "project", "resourceId": project["id"]}),
                Some(token),
            )
            .await;
        assert_eq!(events[0]["actorUserId"], Id(expected_actor).encode());
    }

    let row = sqlx::query("INSERT INTO project_user_assignments (project_id, user_id, type) SELECT id, $1, 'member' FROM projects LIMIT 1")
        .bind(other_id).execute(&fixture.tenant_pool).await.unwrap();
    assert_eq!(row.rows_affected(), 1);
    let association: Value = sqlx::query_scalar("SELECT entity_key FROM entity_changes WHERE entity_table = 'project_user_assignments' ORDER BY occurred_at DESC LIMIT 1")
        .fetch_one(&fixture.tenant_pool).await.unwrap();
    assert!(association["project_id"].is_number() && association["user_id"].is_number());
    let actor: Option<i64> = sqlx::query_scalar("SELECT actor_user_id FROM entity_changes WHERE entity_table = 'project_user_assignments' ORDER BY occurred_at DESC LIMIT 1")
        .fetch_one(&fixture.tenant_pool).await.unwrap();
    assert!(
        actor.is_none(),
        "unscoped database writes are system activity"
    );

    // Later schema additions are picked up automatically, including text keys.
    sqlx::query("CREATE TABLE history_future_entity (id TEXT PRIMARY KEY, label TEXT)")
        .execute(&fixture.tenant_pool)
        .await
        .unwrap();
    migrations::apply(fixture.tenant_pool.clone())
        .await
        .unwrap();

    sqlx::query("INSERT INTO history_future_entity VALUES ('alpha', 'Example')")
        .execute(&fixture.tenant_pool)
        .await
        .unwrap();
    sqlx::query("DELETE FROM history_future_entity WHERE id = 'alpha'")
        .execute(&fixture.tenant_pool)
        .await
        .unwrap();
    let future_count: i64 = sqlx::query_scalar("SELECT count(*) FROM entity_changes WHERE entity_table = 'history_future_entity' AND entity_id = 'alpha'")
        .fetch_one(&fixture.tenant_pool).await.unwrap();
    assert_eq!(future_count, 2);

    assert!(
        sqlx::query("DELETE FROM entity_changes")
            .execute(&fixture.tenant_pool)
            .await
            .is_err(),
        "audit rows must be immutable"
    );
}

#[tokio::test]
async fn activity_visibility_and_readable_names_follow_current_access() {
    let Some(environment) = TestEnvironment::from_env() else {
        eprintln!("skipping activity access: integration environment is not configured");
        return;
    };
    let fixture = Fixture::create(&environment).await;
    let rpc = RpcClient::new(environment.api_base_url.clone());
    let admin_login = rpc.mutation("auth.login", json!({
        "tenant": fixture.tenant, "username": fixture.admin_username, "password": fixture.admin_password,
    }), None).await;
    let admin_token = admin_login["token"].as_str().unwrap();
    let password = hash(&fixture.admin_password, 4).unwrap();

    let mut users = Vec::new();
    for (username, name) in [
        ("history.owner", "Alex Weber"),
        ("history.staff", "Sam Meyer"),
        ("history.stranger", "Kim Braun"),
    ] {
        let id: i64 = sqlx::query_scalar("INSERT INTO users (username, first_name, password, deactivated_at) VALUES ($1, $2, $3, NULL) RETURNING id")
            .bind(username).bind(name).bind(&password)
            .fetch_one(&fixture.tenant_pool).await.unwrap();
        users.push(id);
    }
    let (owner, staff, stranger) = (users[0], users[1], users[2]);
    sqlx::query("UPDATE users SET supervisor_user_id = $1 WHERE id = $2")
        .bind(owner)
        .bind(staff)
        .execute(&fixture.tenant_pool)
        .await
        .unwrap();
    sqlx::query("INSERT INTO user_role_assignments (user_id, role_name) VALUES ($1, 'view:users'), ($2, 'view:products')")
        .bind(owner).bind(stranger).execute(&fixture.tenant_pool).await.unwrap();
    let owner_login = rpc.mutation("auth.login", json!({
        "tenant": fixture.tenant, "username": "history.owner", "password": fixture.admin_password,
    }), None).await;
    let owner_token = owner_login["token"].as_str().unwrap();
    let has_table = |events: &Value, table: &str| {
        events
            .as_array()
            .unwrap()
            .iter()
            .any(|event| event["entityTable"] == table)
    };

    let assigned = rpc
        .mutation(
            "projects.create",
            json!({"title": "Zugewiesenes Projekt"}),
            Some(admin_token),
        )
        .await;
    let private = rpc
        .mutation(
            "projects.create",
            json!({"title": "Vertrauliches Projekt"}),
            Some(admin_token),
        )
        .await;
    let assigned_id = Id::decode(assigned["id"].as_str().unwrap()).unwrap().0;
    let private_id = Id::decode(private["id"].as_str().unwrap()).unwrap().0;
    sqlx::query("INSERT INTO resource_notes (project_id, body) VALUES ($1, 'Public project note'), ($2, 'Private project note')")
        .bind(assigned_id).bind(private_id).execute(&fixture.tenant_pool).await.unwrap();
    sqlx::query("INSERT INTO project_file_folders (project_id, name) VALUES ($1, 'Pläne')")
        .bind(assigned_id)
        .execute(&fixture.tenant_pool)
        .await
        .unwrap();
    sqlx::query("INSERT INTO project_financial_entries (project_id, type, amount) VALUES ($1, 'offer', 100)")
        .bind(assigned_id).execute(&fixture.tenant_pool).await.unwrap();

    let before_assignment = rpc
        .query(
            "personalization.activity.list",
            json!({
                "resourceType": "project", "resourceId": assigned["id"],
            }),
            Some(owner_token),
        )
        .await;
    assert_eq!(before_assignment, json!([]));
    sqlx::query("INSERT INTO project_user_assignments (project_id, user_id, type) VALUES ($1, $2, 'member')")
        .bind(assigned_id).bind(owner).execute(&fixture.tenant_pool).await.unwrap();
    let project_events = rpc
        .query(
            "personalization.activity.list",
            json!({
                "resourceType": "project", "resourceId": assigned["id"],
            }),
            Some(owner_token),
        )
        .await;
    assert!(has_table(&project_events, "resource_notes"));
    assert!(has_table(&project_events, "project_file_folders"));
    assert!(!has_table(&project_events, "project_financial_entries"));
    assert!(
        project_events
            .as_array()
            .unwrap()
            .iter()
            .all(|event| event["title"] != event["entityTable"])
    );
    assert!(
        project_events
            .as_array()
            .unwrap()
            .iter()
            .all(|event| event["resourceTitle"] == "Zugewiesenes Projekt")
    );
    let private_events = rpc.query("personalization.activity.list", json!({
        "resourceType": "project", "resourceId": private["id"], "includeProjectContext": true,
    }), Some(owner_token)).await;
    assert_eq!(private_events, json!([]));

    // A report role alone must not expose an unassigned project's history.
    for project in [assigned_id, private_id] {
        sqlx::query("INSERT INTO daily_project_reports (project_id, day, summary) VALUES ($1, CURRENT_DATE, 'Progress')")
            .bind(project).execute(&fixture.tenant_pool).await.unwrap();
    }
    let no_reports = rpc
        .query(
            "personalization.activity.list",
            json!({
                "resourceType": "dailyProjectReport",
            }),
            Some(owner_token),
        )
        .await;
    assert_eq!(no_reports, json!([]));
    sqlx::query("INSERT INTO user_role_assignments (user_id, role_name) VALUES ($1, 'view:dailyProjectReports')")
        .bind(owner).execute(&fixture.tenant_pool).await.unwrap();
    let reports = rpc
        .query(
            "personalization.activity.list",
            json!({
                "resourceType": "dailyProjectReport",
            }),
            Some(owner_token),
        )
        .await;
    assert_eq!(reports.as_array().unwrap().len(), 1);
    assert_eq!(reports[0]["contextId"], assigned["id"]);

    // Profile visibility is not permission/security/leave visibility.
    for user in [owner, staff, stranger] {
        sqlx::query("INSERT INTO user_vacations (user_id, \"from\", \"to\") VALUES ($1, CURRENT_DATE, CURRENT_DATE)")
            .bind(user).execute(&fixture.tenant_pool).await.unwrap();
        sqlx::query("INSERT INTO user_passkeys (user_id, credential_id, public_key_jwk, label) VALUES ($1, $2, '{}'::jsonb, 'Test key')")
            .bind(user).bind(format!("history-key-{user}")).execute(&fixture.tenant_pool).await.unwrap();
    }
    sqlx::query("UPDATE users SET password = $1 WHERE id = $2")
        .bind(hash("Changed-Password-123!", 4).unwrap())
        .bind(stranger)
        .execute(&fixture.tenant_pool)
        .await
        .unwrap();
    let stranger_events = rpc
        .query(
            "personalization.activity.list",
            json!({
                "resourceType": "user", "resourceId": Id(stranger),
            }),
            Some(owner_token),
        )
        .await;
    assert!(!has_table(&stranger_events, "user_vacations"));
    assert!(!has_table(&stranger_events, "user_role_assignments"));
    assert!(!has_table(&stranger_events, "user_passkeys"));
    assert!(!stranger_events.as_array().unwrap().iter().any(|event| {
        event["action"] == "updated"
            && event["changedColumns"]
                .as_array()
                .unwrap()
                .contains(&json!("password"))
    }));
    let own_events = rpc
        .query(
            "personalization.activity.list",
            json!({
                "resourceType": "user", "resourceId": Id(owner),
            }),
            Some(owner_token),
        )
        .await;
    assert!(has_table(&own_events, "user_vacations"));
    assert!(has_table(&own_events, "user_role_assignments"));
    assert!(has_table(&own_events, "user_passkeys"));
    let staff_events = rpc
        .query(
            "personalization.activity.list",
            json!({
                "resourceType": "user", "resourceId": Id(staff),
            }),
            Some(owner_token),
        )
        .await;
    assert!(has_table(&staff_events, "user_vacations"));
    assert!(!has_table(&staff_events, "user_passkeys"));
    let admin_staff_events = rpc
        .query(
            "personalization.activity.list",
            json!({
                "resourceType": "user", "resourceId": Id(staff),
            }),
            Some(admin_token),
        )
        .await;
    assert!(
        !has_table(&admin_staff_events, "user_passkeys"),
        "passkeys remain owner-only"
    );

    // Old booking participants retain their own booking history, not others'.
    let tool: i64 = sqlx::query_scalar("INSERT INTO tools (custom_id, brand, category, label) VALUES (817, 'Makita', 'Bohrmaschine', 'DHP') RETURNING id")
        .fetch_one(&fixture.tenant_pool).await.unwrap();
    sqlx::query("INSERT INTO tool_trackings (tool_id, responsible_user_id, ended_at) VALUES ($1, $2, NOW())")
        .bind(tool).bind(stranger).execute(&fixture.tenant_pool).await.unwrap();
    let booking: i64 = sqlx::query_scalar("INSERT INTO tool_trackings (tool_id, responsible_user_id, project_id) VALUES ($1, $2, $3) RETURNING id")
        .bind(tool).bind(owner).bind(private_id).fetch_one(&fixture.tenant_pool).await.unwrap();
    sqlx::query("INSERT INTO tool_inventories (tool_id) VALUES ($1)")
        .bind(tool)
        .execute(&fixture.tenant_pool)
        .await
        .unwrap();
    let tools = rpc
        .query(
            "personalization.activity.list",
            json!({
                "resourceType": "tool", "resourceId": Id(tool),
            }),
            Some(owner_token),
        )
        .await;
    assert_eq!(
        tools
            .as_array()
            .unwrap()
            .iter()
            .filter(|event| event["entityTable"] == "tool_trackings")
            .count(),
        1
    );
    assert!(!has_table(&tools, "tool_inventories"));
    assert!(!tools.to_string().contains("Vertrauliches Projekt"));
    let own_booking = tools
        .as_array()
        .unwrap()
        .iter()
        .find(|event| event["entityTable"] == "tool_trackings")
        .unwrap();
    assert_eq!(own_booking["contextId"], Value::Null);
    sqlx::query("DELETE FROM tool_trackings WHERE id = $1")
        .bind(booking)
        .execute(&fixture.tenant_pool)
        .await
        .unwrap();
    let deleted_booking = rpc
        .query(
            "personalization.activity.list",
            json!({
                "resourceType": "tool", "resourceId": Id(tool),
            }),
            Some(owner_token),
        )
        .await;
    assert!(
        deleted_booking
            .as_array()
            .unwrap()
            .iter()
            .any(|event| event["entityTable"] == "tool_trackings" && event["action"] == "deleted")
    );
    sqlx::query("INSERT INTO user_role_assignments (user_id, role_name) VALUES ($1, 'view:toolInventories')")
        .bind(owner).execute(&fixture.tenant_pool).await.unwrap();
    let inventories = rpc
        .query(
            "personalization.activity.list",
            json!({
                "resourceType": "tool", "resourceId": Id(tool),
            }),
            Some(owner_token),
        )
        .await;
    assert!(has_table(&inventories, "tool_inventories"));

    // Latest-per-object runs after filtering, without truncating full history.
    let overview = rpc
        .query(
            "personalization.activity.list",
            json!({
                "limit": 50, "latestPerResource": true,
            }),
            Some(owner_token),
        )
        .await;
    let mut resources = std::collections::HashSet::new();
    for event in overview.as_array().unwrap() {
        assert!(resources.insert((
            event["resourceType"].to_string(),
            event["resourceId"].to_string()
        )));
        assert_ne!(event["title"], event["entityTable"]);
    }
    assert!(project_events.as_array().unwrap().len() > 1);

    // Revoking a relationship takes effect even for an already logged-in user.
    sqlx::query("DELETE FROM project_user_assignments WHERE project_id = $1 AND user_id = $2")
        .bind(assigned_id)
        .bind(owner)
        .execute(&fixture.tenant_pool)
        .await
        .unwrap();
    let revoked = rpc.query("personalization.activity.list", json!({
        "resourceType": "project", "resourceId": assigned["id"], "includeProjectContext": true,
    }), Some(owner_token)).await;
    assert_eq!(revoked, json!([]));
    sqlx::query("UPDATE users SET supervisor_user_id = NULL WHERE id = $1")
        .bind(staff)
        .execute(&fixture.tenant_pool)
        .await
        .unwrap();
    let former_staff = rpc
        .query(
            "personalization.activity.list",
            json!({
                "resourceType": "user", "resourceId": Id(staff),
            }),
            Some(owner_token),
        )
        .await;
    assert!(!has_table(&former_staff, "user_vacations"));

    let foreign_fixture = Fixture::create(&environment).await;
    let foreign_login = rpc.mutation("auth.login", json!({
        "tenant": foreign_fixture.tenant, "username": foreign_fixture.admin_username, "password": foreign_fixture.admin_password,
    }), None).await;
    let foreign_events = rpc
        .query(
            "personalization.activity.list",
            json!({
                "resourceType": "project", "resourceId": assigned["id"],
            }),
            Some(foreign_login["token"].as_str().unwrap()),
        )
        .await;
    assert_eq!(
        foreign_events,
        json!([]),
        "tenant admin access does not cross tenants"
    );
}

#[tokio::test]
async fn activity_distinguishes_project_lifecycle_and_changed_resource_fields() {
    let Some(environment) = TestEnvironment::from_env() else {
        eprintln!("skipping fine-grained activity: integration environment is not configured");
        return;
    };
    let fixture = Fixture::create(&environment).await;

    // Development databases may have applied the two provisional migrations.
    // Consolidation must preserve their append-only history and avoid imports.
    let old_count: i64 = sqlx::query_scalar("SELECT count(*) FROM entity_changes")
        .fetch_one(&fixture.tenant_pool)
        .await
        .unwrap();
    sqlx::raw_sql(
        "ALTER TABLE entity_changes DROP CONSTRAINT entity_changes_action_check;
         ALTER TABLE entity_changes ADD CONSTRAINT entity_changes_action_check
             CHECK (action IN ('created', 'updated', 'deleted'));
         DELETE FROM __migrations WHERE name = '260918140000_entity_changes';
         INSERT INTO __migrations (name) VALUES
             ('260918120000_entity_changes'), ('260918130000_entity_activity_context');",
    )
    .execute(&fixture.tenant_pool)
    .await
    .unwrap();
    migrations::apply(fixture.tenant_pool.clone())
        .await
        .unwrap();
    let upgraded_count: i64 = sqlx::query_scalar("SELECT count(*) FROM entity_changes")
        .fetch_one(&fixture.tenant_pool)
        .await
        .unwrap();
    assert_eq!(
        old_count, upgraded_count,
        "schema upgrade must not rewrite or duplicate history"
    );

    let rpc = RpcClient::new(environment.api_base_url);
    let login = rpc.mutation("auth.login", json!({
        "tenant": fixture.tenant, "username": fixture.admin_username, "password": fixture.admin_password,
    }), None).await;
    let token = login["token"].as_str().unwrap();
    let project = rpc
        .mutation("projects.create", json!({"title": "Rathaus"}), Some(token))
        .await;
    let numeric_id = Id::decode(project["id"].as_str().unwrap()).unwrap().0;

    for path in [
        "projects.finish",
        "projects.finish",
        "projects.resume",
        "projects.resume",
    ] {
        rpc.mutation(path, json!({"id": project["id"]}), Some(token))
            .await;
    }
    let history = rpc
        .query(
            "personalization.activity.list",
            json!({
                "resourceType": "project", "resourceId": project["id"],
            }),
            Some(token),
        )
        .await;
    let events = history.as_array().unwrap();
    assert_eq!(events.len(), 3, "repeated finish/resume calls are no-ops");
    assert_eq!(events[0]["action"], "resumed");
    assert_eq!(events[1]["action"], "completed");
    for event in &events[..2] {
        assert_eq!(event["changedColumns"], json!(["finished_at"]));
        assert_eq!(event["actorUserId"], Id(fixture.user_id).encode());
        assert!(event["modifiedAt"].is_string());
    }

    // Capture the fields from one business write, not a guessed UI diff.
    sqlx::query("UPDATE projects SET title = 'Rathaus West', address = '{\"city\":\"Bamberg\"}'::jsonb, finished_at = NOW() WHERE id = $1")
        .bind(numeric_id).execute(&fixture.tenant_pool).await.unwrap();
    let history = rpc
        .query(
            "personalization.activity.list",
            json!({
                "resourceType": "project", "resourceId": project["id"],
            }),
            Some(token),
        )
        .await;
    assert_eq!(history[0]["action"], "completed");
    assert_eq!(
        history[0]["changedColumns"],
        json!(["address", "finished_at", "title"])
    );

    // All root entity kinds use the same database trigger and HTTP activity API.
    for (resource_type, insert, update, expected) in [
        (
            "tool",
            "INSERT INTO tools (custom_id, brand, category, label) VALUES (990001, 'Bosch', 'Bohrmaschine', 'GBH') RETURNING id",
            "UPDATE tools SET brand = 'Makita', status = 'broken', label = 'HR' WHERE id = $1",
            vec!["brand", "label", "status"],
        ),
        (
            "user",
            "INSERT INTO users (username, first_name) VALUES ('activity.fields', 'Alex') RETURNING id",
            "UPDATE users SET first_name = 'Kim', phone = '0911 123456' WHERE id = $1",
            vec!["first_name", "phone"],
        ),
        (
            "customer",
            "INSERT INTO customers (name) VALUES ('Musterbau') RETURNING id",
            "UPDATE customers SET name = 'Musterbau GmbH', address = '{}'::jsonb WHERE id = $1",
            vec!["address", "name"],
        ),
        (
            "contact",
            "INSERT INTO contacts (first_name) VALUES ('Alex') RETURNING id",
            "UPDATE contacts SET first_name = 'Kim', last_name = 'Weber' WHERE id = $1",
            vec!["first_name", "last_name"],
        ),
        (
            "product",
            "INSERT INTO products (custom_id, name, base_unit, other_units) VALUES (990001, 'Mörtel', 'kg', '{}'::jsonb) RETURNING id",
            "UPDATE products SET name = 'Kalkmörtel', brand = 'Knauf' WHERE id = $1",
            vec!["brand", "name"],
        ),
        (
            "productVendor",
            "INSERT INTO product_vendors (name) VALUES ('Baustoffhandel') RETURNING id",
            "UPDATE product_vendors SET name = 'Baustoffhandel Weber', description = 'Regional' WHERE id = $1",
            vec!["description", "name"],
        ),
    ] {
        let id: i64 = sqlx::query_scalar(insert)
            .fetch_one(&fixture.tenant_pool)
            .await
            .unwrap();
        sqlx::query(update)
            .bind(id)
            .execute(&fixture.tenant_pool)
            .await
            .unwrap();
        let history = rpc
            .query(
                "personalization.activity.list",
                json!({
                    "resourceType": resource_type, "resourceId": Id(id).encode(),
                }),
                Some(token),
            )
            .await;
        assert_eq!(history[0]["action"], "updated", "{resource_type}");
        assert_eq!(
            history[0]["changedColumns"],
            json!(expected),
            "{resource_type}"
        );
    }

    for (resource_type, table) in [
        ("deliveryNote", "product_delivery_notes"),
        ("regieReport", "regie_reports"),
        ("dailyProjectReport", "daily_project_reports"),
    ] {
        let (insert, update, fields) = if table == "product_delivery_notes" {
            (
                format!("INSERT INTO {table} (project_id) VALUES ($1) RETURNING id"),
                format!("UPDATE {table} SET comment = 'Material geliefert' WHERE id = $1"),
                vec!["comment"],
            )
        } else {
            (
                format!(
                    "INSERT INTO {table} (project_id, day, summary) VALUES ($1, CURRENT_DATE, 'Arbeiten') RETURNING id"
                ),
                format!("UPDATE {table} SET summary = 'Innenausbau fertig' WHERE id = $1"),
                vec!["summary"],
            )
        };
        let id: i64 = sqlx::query_scalar(&insert)
            .bind(numeric_id)
            .fetch_one(&fixture.tenant_pool)
            .await
            .unwrap();
        sqlx::query(&update)
            .bind(id)
            .execute(&fixture.tenant_pool)
            .await
            .unwrap();
        let history = rpc
            .query(
                "personalization.activity.list",
                json!({
                    "resourceType": resource_type, "resourceId": Id(id).encode(),
                }),
                Some(token),
            )
            .await;
        assert_eq!(history[0]["action"], "updated", "{resource_type}");
        assert_eq!(
            history[0]["changedColumns"],
            json!(fields),
            "{resource_type}"
        );
    }
}

#[tokio::test]
async fn project_title_edits_do_not_rewrite_contact_relationships() {
    let Some(environment) = TestEnvironment::from_env() else {
        eprintln!("skipping project edit regression: integration environment is not configured");
        return;
    };
    let fixture = Fixture::create(&environment).await;
    let rpc = RpcClient::new(environment.api_base_url);
    let login = rpc.mutation("auth.login", json!({
        "tenant": fixture.tenant, "username": fixture.admin_username, "password": fixture.admin_password,
    }), None).await;
    let token = login["token"].as_str().unwrap();
    let project = rpc
        .mutation(
            "projects.create",
            json!({"title": "Sockelsanierung"}),
            Some(token),
        )
        .await;
    let first = rpc
        .mutation(
            "contacts.create",
            json!({"firstName": "Alex", "lastName": "Weber"}),
            Some(token),
        )
        .await;
    let second = rpc
        .mutation(
            "contacts.create",
            json!({"firstName": "Sam", "lastName": "Meyer"}),
            Some(token),
        )
        .await;
    let third = rpc
        .mutation(
            "contacts.create",
            json!({"firstName": "Kim", "lastName": "Braun"}),
            Some(token),
        )
        .await;
    let project_id = Id::decode(project["id"].as_str().unwrap()).unwrap().0;
    let first_id = Id::decode(first["id"].as_str().unwrap()).unwrap().0;
    let contacts = json!([
        {"contactId": first["id"], "label": "Bauleitung"},
        {"contactId": second["id"], "label": null},
    ]);
    rpc.mutation(
        "projects.contacts.set",
        json!({
            "projectId": project["id"], "contacts": contacts,
        }),
        Some(token),
    )
    .await;

    let before: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM entity_changes WHERE resource_type = 'project' AND resource_id = $1",
    )
    .bind(project_id)
    .fetch_one(&fixture.tenant_pool)
    .await
    .unwrap();
    let original_versions: Vec<String> = sqlx::query_scalar(
        "SELECT xmin::text FROM project_contacts WHERE project_id = $1 ORDER BY contact_id",
    )
    .bind(project_id)
    .fetch_all(&fixture.tenant_pool)
    .await
    .unwrap();

    // Reproduce the old form's parallel requests, not just a title-only RPC.
    for title in [
        "Sockelsanierung – Bamberg",
        "Sockelsanierung – Bamberg, Mozartgasse 117",
    ] {
        let (_, _) = tokio::join!(
            rpc.mutation(
                "projects.update",
                json!({
                    "id": project["id"], "data": {"title": title},
                }),
                Some(token)
            ),
            rpc.mutation(
                "projects.contacts.set",
                json!({
                    "projectId": project["id"], "contacts": contacts,
                }),
                Some(token)
            ),
        );
        let versions: Vec<String> = sqlx::query_scalar(
            "SELECT xmin::text FROM project_contacts WHERE project_id = $1 ORDER BY contact_id",
        )
        .bind(project_id)
        .fetch_all(&fixture.tenant_pool)
        .await
        .unwrap();
        assert_eq!(
            versions, original_versions,
            "unchanged links must not even be rewritten"
        );
    }
    let after: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM entity_changes WHERE resource_type = 'project' AND resource_id = $1",
    )
    .bind(project_id)
    .fetch_one(&fixture.tenant_pool)
    .await
    .unwrap();
    assert_eq!(
        after,
        before + 2,
        "two title edits produce exactly two events"
    );
    let history = rpc
        .query(
            "personalization.activity.list",
            json!({
                "resourceType": "project", "resourceId": project["id"],
            }),
            Some(token),
        )
        .await;
    for event in history.as_array().unwrap().iter().take(2) {
        assert_eq!(event["entityTable"], "projects");
        assert_eq!(event["action"], "updated");
        assert_eq!(event["changedColumns"], json!(["title"]));
    }

    // Reordering, normalized labels, duplicate IDs and repeated adds are no-ops.
    rpc.mutation(
        "projects.contacts.set",
        json!({
            "projectId": project["id"],
            "contacts": [
                {"contactId": second["id"], "label": " "},
                {"contactId": first["id"], "label": "Old label"},
                {"contactId": first["id"], "label": " Bauleitung "},
            ],
        }),
        Some(token),
    )
    .await;
    rpc.mutation(
        "projects.contacts.add",
        json!({
            "projectId": project["id"], "contactId": first["id"], "label": "Bauleitung",
        }),
        Some(token),
    )
    .await;
    let same_versions: Vec<String> = sqlx::query_scalar(
        "SELECT xmin::text FROM project_contacts WHERE project_id = $1 ORDER BY contact_id",
    )
    .bind(project_id)
    .fetch_all(&fixture.tenant_pool)
    .await
    .unwrap();
    assert_eq!(same_versions, original_versions);

    // A changed label is one update, not a removal and another insertion.
    rpc.mutation(
        "projects.contacts.set",
        json!({
            "projectId": project["id"],
            "contacts": [
                {"contactId": first["id"], "label": "Architekt"},
                {"contactId": second["id"], "label": null},
            ],
        }),
        Some(token),
    )
    .await;
    let label_history = rpc
        .query(
            "personalization.activity.list",
            json!({
                "resourceType": "project", "resourceId": project["id"],
            }),
            Some(token),
        )
        .await;
    assert_eq!(label_history.as_array().unwrap().len() as i64, after + 1);
    assert_eq!(label_history[0]["entityTable"], "project_contacts");
    assert_eq!(label_history[0]["action"], "updated");
    assert_eq!(label_history[0]["changedColumns"], json!(["label"]));
    let retained_version: String = sqlx::query_scalar(
        "SELECT xmin::text FROM project_contacts WHERE project_id = $1 AND contact_id = $2",
    )
    .bind(project_id)
    .bind(first_id)
    .fetch_one(&fixture.tenant_pool)
    .await
    .unwrap();

    rpc.mutation(
        "projects.contacts.set",
        json!({
            "projectId": project["id"],
            "contacts": [
                {"contactId": first["id"], "label": "Architekt"},
                {"contactId": third["id"], "label": null},
            ],
        }),
        Some(token),
    )
    .await;
    let replacement_history = rpc
        .query(
            "personalization.activity.list",
            json!({
                "resourceType": "project", "resourceId": project["id"],
            }),
            Some(token),
        )
        .await;
    assert_eq!(
        replacement_history.as_array().unwrap().len() as i64,
        after + 3
    );
    let recent_actions = replacement_history
        .as_array()
        .unwrap()
        .iter()
        .take(2)
        .map(|event| event["action"].as_str().unwrap())
        .collect::<std::collections::HashSet<_>>();
    assert_eq!(
        recent_actions,
        std::collections::HashSet::from(["created", "deleted"])
    );
    let still_retained: String = sqlx::query_scalar(
        "SELECT xmin::text FROM project_contacts WHERE project_id = $1 AND contact_id = $2",
    )
    .bind(project_id)
    .bind(first_id)
    .fetch_one(&fixture.tenant_pool)
    .await
    .unwrap();
    assert_eq!(still_retained, retained_version);

    rpc.mutation(
        "projects.contacts.set",
        json!({
            "projectId": project["id"], "contacts": [],
        }),
        Some(token),
    )
    .await;
    rpc.mutation(
        "projects.contacts.set",
        json!({
            "projectId": project["id"], "contacts": [],
        }),
        Some(token),
    )
    .await;
    let final_count: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM entity_changes WHERE resource_type = 'project' AND resource_id = $1",
    )
    .bind(project_id)
    .fetch_one(&fixture.tenant_pool)
    .await
    .unwrap();
    assert_eq!(final_count, after + 5);
    let remaining: i64 =
        sqlx::query_scalar("SELECT count(*) FROM project_contacts WHERE project_id = $1")
            .bind(project_id)
            .fetch_one(&fixture.tenant_pool)
            .await
            .unwrap();
    assert_eq!(remaining, 0);
}

#[tokio::test]
async fn core_legacy_scenarios_work_over_the_batched_wire_protocol() {
    let Some(environment) = TestEnvironment::from_env() else {
        eprintln!("skipping network scenarios: PG_MASTER_DSN is not configured");
        return;
    };

    let fixture = Fixture::create(&environment).await;
    let rpc = RpcClient::new(environment.api_base_url);

    rpc.assert_batching().await;

    let login = rpc
        .mutation(
            "auth.login",
            json!({
                "tenant": fixture.tenant,
                "username": fixture.admin_username,
                "password": fixture.admin_password,
            }),
            None,
        )
        .await;
    let token = login["token"]
        .as_str()
        .expect("login response must contain a token")
        .to_owned();

    assert_eq!(
        rpc.query("auth.sessionInfo", Value::Null, Some(&token))
            .await["user"]["username"],
        fixture.admin_username,
    );

    settings_scenarios(&rpc, &token).await;
    let user_id = user_scenarios(&rpc, &token).await;
    let customer_id = customer_scenarios(&rpc, &token).await;
    let contact_id = contact_scenarios(&rpc, &token).await;
    let project_id = project_scenarios(&rpc, &token, &customer_id, &contact_id).await;
    product_scenarios(&rpc, &token).await;
    tool_scenarios(&rpc, &token, &user_id, &project_id).await;
    regie_report_timezone_scenario(&rpc, &token, &user_id, &project_id).await;
    script_and_remark_scenarios(&rpc, &token, &project_id).await;

    rpc.mutation("auth.logout", Value::Null, Some(&token)).await;
    rpc.expect_error(
        "auth.check",
        Method::GET,
        Value::Null,
        Some(&token),
        "UNAUTHORIZED",
    )
    .await;
}

#[tokio::test]
async fn randomized_legacy_seed_uses_real_postgres_and_remains_login_capable() {
    let Some(environment) = TestEnvironment::from_env() else {
        eprintln!("skipping network scenarios: PG_MASTER_DSN is not configured");
        return;
    };

    let fixture = Fixture::create(&environment).await;
    let replay_seed = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap()
        .as_nanos() as u64;
    eprintln!("randomized fixture replay seed: {replay_seed}");

    let summary = seed::seed_randomized_data(&fixture.tenant_pool, replay_seed)
        .await
        .unwrap();
    seed::ensure_development_users(&fixture.tenant_pool)
        .await
        .unwrap();

    assert!((50..=54).contains(&summary.users));
    assert!((50..=79).contains(&summary.projects));
    assert!((50..=79).contains(&summary.tools));
    assert!((50..=59).contains(&summary.products));
    assert!((25..=34).contains(&summary.delivery_notes));
    assert!((80..=99).contains(&summary.deployments));
    assert!((24..=35).contains(&summary.vacations));
    assert!((10..=15).contains(&summary.unavailability_periods));
    assert!((60..=89).contains(&summary.financial_entries));
    assert!((40..=59).contains(&summary.remarks));

    let counts = sqlx::query_as::<_, (i64, i64, i64, i64, i64, i64, i64, i64, i64, i64, i64)>(
        r#"
        SELECT
            (SELECT COUNT(*) FROM projects),
            (SELECT COUNT(*) FROM tools),
            (SELECT COUNT(*) FROM products),
            (SELECT COUNT(*) FROM product_delivery_notes),
            (SELECT COUNT(*) FROM daily_project_reports),
            (SELECT COUNT(*) FROM regie_reports),
            (SELECT COUNT(*) FROM project_deployments),
            (SELECT COUNT(*) FROM user_vacations),
            (SELECT COUNT(*) FROM project_unavailability_periods),
            (SELECT COUNT(*) FROM project_financial_entries),
            (SELECT COUNT(*) FROM resource_notes)
        "#,
    )
    .fetch_one(&fixture.tenant_pool)
    .await
    .unwrap();
    assert_eq!(counts.0, summary.projects as i64);
    assert_eq!(counts.1, summary.tools as i64);
    assert_eq!(counts.2, summary.products as i64);
    assert_eq!(counts.3, summary.delivery_notes as i64);
    assert_eq!(counts.4, summary.daily_reports as i64);
    assert_eq!(counts.5, summary.regie_reports as i64);
    assert_eq!(counts.6, summary.deployments as i64 + 1);
    assert_eq!(counts.7, summary.vacations as i64 + 1);
    assert_eq!(counts.8, summary.unavailability_periods as i64);
    assert_eq!(counts.9, summary.financial_entries as i64);
    assert_eq!(counts.10, summary.remarks as i64);

    let poor_placeholder_rows = sqlx::query_as::<_, (i64, i64)>(
        r#"
        SELECT
            (SELECT COUNT(*) FROM customers WHERE name LIKE 'Bauunternehmen %'),
            (SELECT COUNT(*) FROM products WHERE description LIKE 'Baumaterial für Anwendung %')
        "#,
    )
    .fetch_one(&fixture.tenant_pool)
    .await
    .unwrap();
    assert_eq!(poor_placeholder_rows, (0, 0));

    let project_variety = sqlx::query_as::<_, (i64, i64)>(
        r#"
        SELECT
            COUNT(DISTINCT SPLIT_PART(title, ' – ', 1)),
            COUNT(DISTINCT REGEXP_REPLACE(address->>'streetAddress', ' [0-9]+$', ''))
        FROM projects
        "#,
    )
    .fetch_one(&fixture.tenant_pool)
    .await
    .unwrap();
    assert!(
        project_variety.0 >= summary.projects as i64 * 3 / 4,
        "expected varied project work and building combinations"
    );
    assert!(
        project_variety.1 >= summary.projects as i64 / 2,
        "expected varied generated street names"
    );

    let planning_rows = sqlx::query_as::<_, (i64, i64, i64)>(
        r#"
        SELECT
            (SELECT COUNT(*) FROM project_deployments WHERE "to" > NOW()),
            (SELECT COUNT(*) FROM user_vacations WHERE status = 'requested' AND "to" >= CURRENT_DATE),
            (SELECT COUNT(*) FROM project_unavailability_periods WHERE "to" >= CURRENT_DATE)
        "#,
    )
    .fetch_one(&fixture.tenant_pool)
    .await
    .unwrap();
    assert!(
        planning_rows.0 > 20,
        "expected useful upcoming deployment data"
    );
    assert!(planning_rows.1 > 0, "expected pending vacation requests");
    assert!(
        planning_rows.2 > 0,
        "expected current or future project blocks"
    );

    let rpc = RpcClient::new(environment.api_base_url);
    let john_login = rpc
        .mutation(
            "auth.login",
            json!({
                "tenant": fixture.tenant,
                "username": "john.doe",
                "password": "123456",
            }),
            None,
        )
        .await;
    let john_token = john_login["token"].as_str().unwrap();
    let john_session = rpc
        .query("auth.sessionInfo", Value::Null, Some(john_token))
        .await;
    assert_eq!(john_session["user"]["firstName"], "John");
    assert!(
        john_session["roles"]
            .as_array()
            .unwrap()
            .contains(&json!(":admin"))
    );

    let frank_login = rpc
        .mutation(
            "auth.login",
            json!({
                "tenant": fixture.tenant,
                "username": "frank.doe",
                "password": "123456",
            }),
            None,
        )
        .await;
    let frank_token = frank_login["token"].as_str().unwrap();
    let frank_session = rpc
        .query("auth.sessionInfo", Value::Null, Some(frank_token))
        .await;
    assert_eq!(frank_session["user"]["firstName"], "Frank");
    assert!(frank_session["roles"].as_array().unwrap().is_empty());

    assert_eq!(
        rpc.query("products.list", json!({}), Some(john_token))
            .await
            .as_array()
            .unwrap()
            .len(),
        summary.products,
    );
    assert_eq!(
        rpc.query("deliveryNotes.list", json!({}), Some(john_token))
            .await
            .as_array()
            .unwrap()
            .len(),
        summary.delivery_notes,
    );
    assert_eq!(
        rpc.query(
            "regieReports.list",
            json!({ "limit": 100 }),
            Some(john_token)
        )
        .await
        .as_array()
        .unwrap()
        .len(),
        summary.regie_reports,
    );
}

#[tokio::test]
async fn project_files_and_tenant_logo_use_real_postgres_and_s3() {
    let Some(environment) = TestEnvironment::from_env() else {
        eprintln!("skipping network scenarios: live infrastructure is not configured");
        return;
    };

    let fixture = Fixture::create(&environment).await;
    let rpc = RpcClient::new(environment.api_base_url.clone());
    let login = rpc
        .mutation(
            "auth.login",
            json!({
                "tenant": fixture.tenant,
                "username": fixture.admin_username,
                "password": fixture.admin_password,
            }),
            None,
        )
        .await;
    let token = login["token"].as_str().unwrap().to_owned();

    let project = rpc
        .mutation(
            "projects.create",
            json!({ "title": "Real S3 integration project" }),
            Some(&token),
        )
        .await;
    let project_id = project["id"].as_str().unwrap();
    let xml_file_id = exercise_browser_xml_files(&rpc, project_id, &token).await;
    let fetched_project = rpc
        .query("projects.get", json!({ "id": project_id }), Some(&token))
        .await;
    assert_eq!(fetched_project["title"], "Real S3 integration project");
    rpc.mutation(
        "projects.update",
        json!({ "id": project_id, "data": { "title": "Updated project lifecycle integration" } }),
        Some(&token),
    )
    .await;

    let file_bytes = include_bytes!("../../test-files/thispersondoesnotexist01.jpg");
    let created_file = rpc
        .mutation(
            "projects.files.createUpload",
            json!({
                "projectId": project_id,
                "fileName": "integration.jpg",
                "mimeType": "image/jpeg",
                "sizeBytes": file_bytes.len(),
            }),
            Some(&token),
        )
        .await;

    let upload_response = rpc
        .http
        .put(created_file["uploadUrl"].as_str().unwrap())
        .header("Content-Type", "image/jpeg")
        .body(file_bytes.as_slice())
        .send()
        .await
        .unwrap();
    assert!(upload_response.status().is_success());
    let file_etag = upload_response
        .headers()
        .get("etag")
        .and_then(|value| value.to_str().ok())
        .map(str::to_owned);

    rpc.mutation(
        "projects.files.completeUpload",
        json!({
            "projectId": project_id,
            "fileId": created_file["fileId"],
            "etag": file_etag,
        }),
        Some(&token),
    )
    .await;

    let file_id = sortsys_api::ids::Id::decode(created_file["fileId"].as_str().unwrap())
        .unwrap()
        .0;
    let stored_file = sqlx::query_as::<_, (String, Option<i64>)>(
        "SELECT status, size_bytes FROM project_files WHERE id = $1",
    )
    .bind(file_id)
    .fetch_one(&fixture.tenant_pool)
    .await
    .unwrap();
    assert_eq!(stored_file.0, "uploaded");
    assert_eq!(stored_file.1, Some(file_bytes.len() as i64));

    let listed_files = rpc
        .query(
            "projects.files.list",
            json!({ "projectId": project_id }),
            Some(&token),
        )
        .await;
    let listed_file = listed_files
        .as_array()
        .unwrap()
        .iter()
        .find(|file| file["id"] == created_file["fileId"])
        .expect("uploaded file must be returned from PostgreSQL");
    let downloaded_file = rpc
        .http
        .get(listed_file["downloadUrl"].as_str().unwrap())
        .send()
        .await
        .unwrap();
    assert!(downloaded_file.status().is_success());
    assert_eq!(downloaded_file.bytes().await.unwrap().as_ref(), file_bytes);

    let plans_folder = rpc
        .mutation(
            "projects.files.folders.create",
            json!({
                "projectId": project_id,
                "name": "Planung",
            }),
            Some(&token),
        )
        .await;
    let approvals_folder = rpc
        .mutation(
            "projects.files.folders.create",
            json!({
                "projectId": project_id,
                "parentFolderId": plans_folder["id"],
                "name": "Freigaben",
            }),
            Some(&token),
        )
        .await;

    let folders = rpc
        .query(
            "projects.files.folders.list",
            json!({ "projectId": project_id }),
            Some(&token),
        )
        .await;
    assert_eq!(folders.as_array().unwrap().len(), 2);
    let listed_approvals_folder = folders
        .as_array()
        .unwrap()
        .iter()
        .find(|folder| folder["id"] == approvals_folder["id"])
        .unwrap();
    assert_eq!(
        listed_approvals_folder["parentFolderId"],
        plans_folder["id"]
    );

    // The editor session is exercised without a Document Server process here:
    // its signed source request and save callbacks still traverse the real API,
    // PostgreSQL, and MinIO paths used in production.
    let document_bytes = include_bytes!("../../test-files/searchable-project-document.pdf");
    let created_document = rpc
        .mutation(
            "projects.files.createUpload",
            json!({
                "projectId": project_id,
                "folderId": plans_folder["id"],
                "fileName": "Baustellenbericht.pdf",
                "mimeType": "application/pdf",
                "sizeBytes": document_bytes.len(),
            }),
            Some(&token),
        )
        .await;
    let document_upload = rpc
        .http
        .put(created_document["uploadUrl"].as_str().unwrap())
        .header("Content-Type", "application/pdf")
        .body(document_bytes.as_slice())
        .send()
        .await
        .unwrap();
    assert!(document_upload.status().is_success());
    let document_etag = document_upload
        .headers()
        .get("etag")
        .and_then(|value| value.to_str().ok())
        .map(str::to_owned);

    rpc.mutation(
        "projects.files.completeUpload",
        json!({
            "projectId": project_id,
            "fileId": created_document["fileId"],
            "etag": document_etag,
        }),
        Some(&token),
    )
    .await;

    let document_file_id = Id::decode(created_document["fileId"].as_str().unwrap())
        .unwrap()
        .0;
    let mut extraction = None;

    for _ in 0..60 {
        extraction = sqlx::query_as::<_, (String, Option<String>, Option<String>)>(
            r#"
            SELECT
                text_extraction_status,
                extracted_text,
                text_extraction_method
            FROM project_files
            WHERE id = $1
            "#,
        )
        .bind(document_file_id)
        .fetch_optional(&fixture.tenant_pool)
        .await
        .unwrap();

        if extraction.as_ref().is_some_and(|row| row.0 == "ready") {
            break;
        }

        sleep(Duration::from_millis(500)).await;
    }

    let extraction = extraction.expect("uploaded PDF must have extraction state");
    assert_eq!(extraction.0, "ready");
    assert_eq!(extraction.2.as_deref(), Some("embedded_pdf_text"));
    assert!(
        extraction
            .1
            .as_deref()
            .is_some_and(|text| text.contains("Brandschutzabschottung"))
    );

    let search_results = rpc
        .query(
            "projects.files.search",
            json!({ "query": "Brandschutzabschottung", "limit": 20 }),
            Some(&token),
        )
        .await;
    assert!(search_results.as_array().unwrap().iter().any(|result| {
        result["id"] == created_document["fileId"]
            && result["excerpt"]
                .as_str()
                .is_some_and(|excerpt| excerpt.contains("Brandschutzabschottung"))
    }));

    let restricted_username = format!("document-reader-{}", unique_suffix());
    let restricted_password = "Document-Reader-123!";
    let restricted_password_hash = hash(restricted_password, 4).unwrap();
    let restricted_user_id: i64 = sqlx::query_scalar(
        r#"
        INSERT INTO users (username, first_name, password, deactivated_at)
        VALUES ($1, 'Document Reader', $2, NULL)
        RETURNING id
        "#,
    )
    .bind(&restricted_username)
    .bind(restricted_password_hash)
    .fetch_one(&fixture.tenant_pool)
    .await
    .unwrap();
    let restricted_login = rpc
        .mutation(
            "auth.login",
            json!({
                "tenant": fixture.tenant,
                "username": restricted_username,
                "password": restricted_password,
            }),
            None,
        )
        .await;
    let restricted_token = restricted_login["token"].as_str().unwrap();
    rpc.expect_error(
        "projects.files.xmlContent",
        Method::GET,
        json!({"projectId": project_id, "fileId": xml_file_id}),
        Some(restricted_token),
        "FORBIDDEN",
    )
    .await;
    rpc.expect_error(
        "projects.files.xmlSave",
        Method::POST,
        json!({"projectId": project_id, "fileId": xml_file_id, "version": 1, "xml": "<GAEB/>"}),
        Some(restricted_token),
        "FORBIDDEN",
    )
    .await;

    let hidden_results = rpc
        .query(
            "projects.files.search",
            json!({ "query": "Brandschutzabschottung", "limit": 20 }),
            Some(restricted_token),
        )
        .await;
    assert!(hidden_results.as_array().unwrap().is_empty());

    sqlx::query(
        "INSERT INTO project_user_assignments (project_id, user_id, type) VALUES ($1, $2, 'member')",
    )
    .bind(Id::decode(project_id).unwrap().0)
    .bind(restricted_user_id)
    .execute(&fixture.tenant_pool)
    .await
    .unwrap();

    let assigned_results = rpc
        .query(
            "projects.files.search",
            json!({ "query": "Brandschutzabschottung", "limit": 20 }),
            Some(restricted_token),
        )
        .await;
    assert_eq!(assigned_results.as_array().unwrap().len(), 1);

    rpc.mutation(
        "projects.files.rename",
        json!({
            "projectId": project_id,
            "fileId": created_document["fileId"],
            "fileName": "Baustellenbericht freigegeben.pdf",
        }),
        Some(&token),
    )
    .await;
    rpc.mutation(
        "projects.files.move",
        json!({
            "projectId": project_id,
            "fileIds": [created_document["fileId"].clone()],
            "folderId": approvals_folder["id"],
        }),
        Some(&token),
    )
    .await;
    rpc.mutation(
        "projects.files.folders.move",
        json!({
            "projectId": project_id,
            "folderId": approvals_folder["id"],
            "parentFolderId": null,
        }),
        Some(&token),
    )
    .await;
    rpc.mutation(
        "projects.files.folders.rename",
        json!({
            "projectId": project_id,
            "folderId": approvals_folder["id"],
            "name": "Freigegebene Pläne",
        }),
        Some(&token),
    )
    .await;
    rpc.mutation(
        "projects.files.folders.delete",
        json!({
            "projectId": project_id,
            "folderId": plans_folder["id"],
        }),
        Some(&token),
    )
    .await;

    let organized_files = rpc
        .query(
            "projects.files.list",
            json!({ "projectId": project_id }),
            Some(&token),
        )
        .await;
    let organized_document = organized_files
        .as_array()
        .unwrap()
        .iter()
        .find(|file| file["id"] == created_document["fileId"])
        .unwrap();
    assert_eq!(organized_document["folderId"], approvals_folder["id"]);
    assert_eq!(
        organized_document["fileName"],
        "Baustellenbericht freigegeben.pdf"
    );

    let office_config = rpc
        .query(
            "projects.files.officeConfig",
            json!({
                "projectId": project_id,
                "fileId": created_document["fileId"],
            }),
            Some(&token),
        )
        .await;
    assert_eq!(office_config["canEdit"], true);
    assert_eq!(office_config["config"]["documentType"], "pdf");
    assert_eq!(office_config["config"]["document"]["fileType"], "pdf");
    assert!(office_config["config"]["token"].is_string());
    assert!(
        office_config["config"]["editorConfig"]
            .get("plugins")
            .is_none()
    );
    assert_eq!(
        office_config["config"]["editorConfig"]["customization"]["autosave"],
        true
    );
    assert_eq!(
        office_config["config"]["editorConfig"]["customization"]["forcesave"],
        false
    );

    let onlyoffice_secret = env::var("ONLYOFFICE_JWT_SECRET").unwrap();
    let source_url = office_config["config"]["document"]["url"].as_str().unwrap();
    let source_request_token = encode(
        &Header::new(Algorithm::HS256),
        &json!({ "payload": { "url": source_url } }),
        &EncodingKey::from_secret(onlyoffice_secret.as_bytes()),
    )
    .unwrap();
    let office_source = rpc
        .http
        .get(source_url)
        .bearer_auth(source_request_token)
        .send()
        .await
        .unwrap();
    assert!(office_source.status().is_success());
    assert_eq!(
        office_source.bytes().await.unwrap().as_ref(),
        document_bytes
    );

    let document_key = office_config["config"]["document"]["key"].as_str().unwrap();
    let callback_url = office_config["config"]["editorConfig"]["callbackUrl"]
        .as_str()
        .unwrap();
    let replacement_url = organized_document["downloadUrl"].as_str().unwrap();
    let force_save_payload = json!({
        "key": document_key,
        "status": 6,
        "url": replacement_url,
    });
    let force_save_token = encode(
        &Header::new(Algorithm::HS256),
        &json!({ "payload": force_save_payload }),
        &EncodingKey::from_secret(onlyoffice_secret.as_bytes()),
    )
    .unwrap();
    let force_save = rpc
        .http
        .post(callback_url)
        .bearer_auth(force_save_token)
        .json(&force_save_payload)
        .send()
        .await
        .unwrap();
    assert!(force_save.status().is_success());
    assert_eq!(force_save.json::<Value>().await.unwrap()["error"], 0);

    let saved_document = sqlx::query_as::<_, (i64, Option<i64>, Option<i64>)>(
        r#"
        SELECT office_version, size_bytes, office_modified_by_user_id
        FROM project_files
        WHERE id = $1
        "#,
    )
    .bind(document_file_id)
    .fetch_one(&fixture.tenant_pool)
    .await
    .unwrap();
    assert_eq!(saved_document.0, 1);
    assert_eq!(saved_document.1, Some(document_bytes.len() as i64));
    assert!(saved_document.2.is_some());

    let files_after_force_save = rpc
        .query(
            "projects.files.list",
            json!({ "projectId": project_id }),
            Some(&token),
        )
        .await;
    let saved_file = files_after_force_save
        .as_array()
        .unwrap()
        .iter()
        .find(|file| file["id"] == created_document["fileId"])
        .unwrap();
    let saved_bytes = rpc
        .http
        .get(saved_file["downloadUrl"].as_str().unwrap())
        .send()
        .await
        .unwrap();
    assert!(saved_bytes.status().is_success());
    assert_eq!(saved_bytes.bytes().await.unwrap().as_ref(), document_bytes);

    let final_save_payload = json!({
        "key": document_key,
        "status": 2,
        "url": replacement_url,
    });
    let final_save_token = encode(
        &Header::new(Algorithm::HS256),
        &json!({ "payload": final_save_payload }),
        &EncodingKey::from_secret(onlyoffice_secret.as_bytes()),
    )
    .unwrap();
    let final_save = rpc
        .http
        .post(callback_url)
        .bearer_auth(final_save_token)
        .json(&final_save_payload)
        .send()
        .await
        .unwrap();
    assert!(final_save.status().is_success());
    assert_eq!(final_save.json::<Value>().await.unwrap()["error"], 0);

    let final_version: i64 =
        sqlx::query_scalar("SELECT office_version FROM project_files WHERE id = $1")
            .bind(document_file_id)
            .fetch_one(&fixture.tenant_pool)
            .await
            .unwrap();
    assert_eq!(final_version, 2);

    // Browser-generated workbooks use a temporary, user-owned S3 object. The
    // source request below exercises the signed handoff that Document Server
    // performs without requiring that large service in CI.
    let export_bytes = b"PK-sortsys-test-workbook";
    let created_export = rpc
        .mutation(
            "office.exports.createUpload",
            json!({
                "fileName": "Projektkosten.xlsx",
                "mimeType": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
                "sizeBytes": export_bytes.len(),
            }),
            Some(&token),
        )
        .await;
    let export_upload = rpc
        .http
        .put(created_export["uploadUrl"].as_str().unwrap())
        .header(
            "Content-Type",
            "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        )
        .body(export_bytes.as_slice())
        .send()
        .await
        .unwrap();
    assert!(export_upload.status().is_success());

    let export_config = rpc
        .query(
            "office.exports.officeConfig",
            json!({ "sessionToken": created_export["sessionToken"] }),
            Some(&token),
        )
        .await;
    assert_eq!(export_config["canEdit"], false);
    assert_eq!(export_config["config"]["documentType"], "cell");
    assert_eq!(export_config["config"]["document"]["fileType"], "xlsx");
    assert_eq!(export_config["config"]["editorConfig"]["mode"], "view");
    assert!(
        export_config["config"]["editorConfig"]
            .get("plugins")
            .is_none()
    );
    assert_eq!(
        export_config["config"]["document"]["permissions"]["edit"],
        false
    );
    assert_eq!(
        export_config["config"]["document"]["permissions"]["comment"],
        false
    );
    assert_eq!(
        export_config["config"]["document"]["permissions"]["download"],
        true
    );
    assert!(
        export_config["config"]["editorConfig"]
            .get("callbackUrl")
            .is_none()
    );

    let export_source_url = export_config["config"]["document"]["url"].as_str().unwrap();
    let export_source_token = encode(
        &Header::new(Algorithm::HS256),
        &json!({ "payload": { "url": export_source_url } }),
        &EncodingKey::from_secret(onlyoffice_secret.as_bytes()),
    )
    .unwrap();
    let export_source = rpc
        .http
        .get(export_source_url)
        .bearer_auth(&export_source_token)
        .send()
        .await
        .unwrap();
    assert!(export_source.status().is_success());
    assert_eq!(export_source.bytes().await.unwrap().as_ref(), export_bytes);

    let removed_export_callback = rpc
        .http
        .post(format!(
            "{}/internal/onlyoffice/export-callback",
            rpc.base_url
        ))
        .json(&json!({
            "key": export_config["config"]["document"]["key"],
            "status": 6,
            "url": replacement_url,
        }))
        .send()
        .await
        .unwrap();
    let removed_export_callback: Value = removed_export_callback.json().await.unwrap();
    assert_eq!(
        removed_export_callback["error"]["json"]["data"]["code"],
        "NOT_FOUND"
    );

    let photo_day = "2026-08-24T00:00:00.000+02:00";
    rpc.mutation(
        "projects.dailyReports.create",
        json!({ "projectId": project_id, "day": photo_day, "summary": "Photo relation test" }),
        Some(&token),
    )
    .await;
    rpc.mutation(
        "projects.dailyReports.photos.add",
        json!({ "projectId": project_id, "day": photo_day, "fileId": created_file["fileId"] }),
        Some(&token),
    )
    .await;
    let report_with_photo = rpc
        .query(
            "projects.dailyReports.get",
            json!({ "projectId": project_id, "day": photo_day }),
            Some(&token),
        )
        .await;
    assert_eq!(report_with_photo["photos"][0]["id"], created_file["fileId"]);
    rpc.mutation(
        "projects.dailyReports.photos.remove",
        json!({ "projectId": project_id, "day": photo_day, "fileId": created_file["fileId"] }),
        Some(&token),
    )
    .await;
    rpc.mutation(
        "projects.files.delete",
        json!({ "projectId": project_id, "fileId": created_document["fileId"] }),
        Some(&token),
    )
    .await;
    rpc.mutation(
        "projects.files.folders.delete",
        json!({
            "projectId": project_id,
            "folderId": approvals_folder["id"],
        }),
        Some(&token),
    )
    .await;
    rpc.mutation(
        "projects.files.delete",
        json!({ "projectId": project_id, "fileId": created_file["fileId"] }),
        Some(&token),
    )
    .await;
    let deleted_file_count =
        sqlx::query_scalar::<_, i64>("SELECT COUNT(*) FROM project_files WHERE id = $1")
            .bind(file_id)
            .fetch_one(&fixture.tenant_pool)
            .await
            .unwrap();
    assert_eq!(deleted_file_count, 0);

    let logo_bytes = include_bytes!("../../test-files/thispersondoesnotexist01.jpg");
    let created_logo = rpc
        .mutation(
            "settings.tenantLogo.createUpload",
            json!({
                "fileName": "integration-logo.jpg",
                "mimeType": "image/jpeg",
                "sizeBytes": logo_bytes.len(),
            }),
            Some(&token),
        )
        .await;
    let logo_upload_response = rpc
        .http
        .put(created_logo["uploadUrl"].as_str().unwrap())
        .header("Content-Type", "image/jpeg")
        .body(logo_bytes.as_slice())
        .send()
        .await
        .unwrap();
    assert!(logo_upload_response.status().is_success());
    let logo_etag = logo_upload_response
        .headers()
        .get("etag")
        .and_then(|value| value.to_str().ok())
        .map(str::to_owned);

    rpc.mutation(
        "settings.tenantLogo.completeUpload",
        json!({
            "generationId": created_logo["generationId"],
            "etag": logo_etag,
        }),
        Some(&token),
    )
    .await;

    let stored_logo = sqlx::query_scalar::<_, sqlx::types::Json<Value>>(
        "SELECT name FROM global_settings WHERE key = 'tenant_logo'",
    )
    .fetch_one(&fixture.tenant_pool)
    .await
    .unwrap()
    .0;
    let stored_logo: Value = serde_json::from_str(stored_logo.as_str().unwrap()).unwrap();
    assert_eq!(stored_logo["generationId"], created_logo["generationId"]);
    assert!(matches!(
        stored_logo["status"].as_str(),
        Some("queued" | "processing" | "ready")
    ));

    let master = PgPool::connect(&environment.master_dsn).await.unwrap();
    let logo_job_count = sqlx::query_scalar::<_, i64>(
        "SELECT COUNT(*) FROM __jobs WHERE tenant_name = $1 AND type = 'tenant_logo_generate'",
    )
    .bind(&fixture.tenant)
    .fetch_one(&master)
    .await
    .unwrap();
    assert_eq!(logo_job_count, 1);

    let mut ready_logo = None;
    for _ in 0..40 {
        let current = rpc
            .query("settings.tenantLogo.get", Value::Null, Some(&token))
            .await;

        match current["status"].as_str() {
            Some("ready") => {
                ready_logo = Some(current);
                break;
            }
            Some("failed") => panic!("logo job failed: {}", current["error"]),
            _ => sleep(Duration::from_millis(250)).await,
        }
    }

    let ready_logo = ready_logo.expect("job runner did not produce the tenant logo in time");
    assert_eq!(ready_logo["mimeType"], "image/webp");
    assert!(ready_logo["width"].as_i64().unwrap() > 0);
    assert!(ready_logo["height"].as_i64().unwrap() > 0);

    let generated_logo = rpc
        .http
        .get(ready_logo["downloadUrl"].as_str().unwrap())
        .send()
        .await
        .unwrap();
    assert!(generated_logo.status().is_success());
    let generated_logo = generated_logo.bytes().await.unwrap();
    assert!(generated_logo.len() > 12);
    assert_eq!(&generated_logo[0..4], b"RIFF");
    assert_eq!(&generated_logo[8..12], b"WEBP");

    // The session row proves this test used the public login endpoint rather
    // than constructing an authenticated request in-process.
    let session_count =
        sqlx::query_scalar::<_, i64>("SELECT COUNT(*) FROM user_sessions WHERE user_id = $1")
            .bind(fixture.user_id)
            .fetch_one(&fixture.tenant_pool)
            .await
            .unwrap();
    assert!(session_count > 0);
}

#[tokio::test]
async fn users_roles_and_vacations_use_real_postgres() {
    let Some(environment) = TestEnvironment::from_env() else {
        eprintln!("skipping network scenarios: live infrastructure is not configured");
        return;
    };

    let fixture = Fixture::create(&environment).await;
    let rpc = RpcClient::new(environment.api_base_url);
    let admin_login = rpc
        .mutation(
            "auth.login",
            json!({
                "tenant": fixture.tenant,
                "username": fixture.admin_username,
                "password": fixture.admin_password,
            }),
            None,
        )
        .await;
    let admin_token = admin_login["token"].as_str().unwrap().to_owned();

    let employee_password = "Employee-Password-123!";
    let employee_hash = hash(employee_password, 4).unwrap();
    let employee_id: i64 = sqlx::query_scalar(
        r#"
        INSERT INTO users (
            username,
            first_name,
            password,
            contract_type,
            cost_per_hour,
            vacation_days_per_year,
            supervisor_user_id,
            deactivated_at
        )
        VALUES ('integration.employee', 'Integration Employee', $1, 'internal', 37.5, 30, $2, NULL)
        RETURNING id
        "#,
    )
    .bind(employee_hash)
    .bind(fixture.user_id)
    .fetch_one(&fixture.tenant_pool)
    .await
    .unwrap();
    let employee_id = sortsys_api::ids::Id(employee_id).encode();

    let employee_login = rpc
        .mutation(
            "auth.login",
            json!({
                "tenant": fixture.tenant,
                "username": "integration.employee",
                "password": employee_password,
            }),
            None,
        )
        .await;
    let employee_token = employee_login["token"].as_str().unwrap().to_owned();

    rpc.expect_error("users.list", Method::GET, json!({}), None, "UNAUTHORIZED")
        .await;
    rpc.expect_error(
        "users.list",
        Method::GET,
        json!({ "includeArchived": true }),
        Some(&employee_token),
        "FORBIDDEN",
    )
    .await;

    let employee_before_role = rpc
        .query(
            "users.get",
            json!({ "id": employee_id }),
            Some(&employee_token),
        )
        .await;
    assert!(employee_before_role["costPerHour"].is_null());

    rpc.mutation(
        "users.roles.set",
        json!({
            "userId": employee_id,
            "assignments": { "view:users": true },
        }),
        Some(&admin_token),
    )
    .await;
    let roles = rpc
        .query(
            "users.roles.get",
            json!({ "userId": employee_id }),
            Some(&admin_token),
        )
        .await;
    assert!(roles.as_array().unwrap().contains(&json!("view:users")));

    let employee_after_role = rpc
        .query(
            "users.get",
            json!({ "id": employee_id }),
            Some(&employee_token),
        )
        .await;
    assert_eq!(employee_after_role["costPerHour"], 37.5);

    let vacation = rpc
        .mutation(
            "users.vacations.create",
            json!({
                "from": "2026-09-14T00:00:00.000+02:00",
                "to": "2026-09-18T00:00:00.000+02:00",
                "type": "vacation",
                "note": "Database integration vacation",
            }),
            Some(&employee_token),
        )
        .await;
    assert_eq!(vacation["status"], "requested");

    rpc.expect_error(
        "users.vacations.approve",
        Method::POST,
        json!({ "id": vacation["id"] }),
        Some(&employee_token),
        "FORBIDDEN",
    )
    .await;

    let requested_vacations = rpc
        .query(
            "users.vacations.list",
            json!({ "userId": employee_id }),
            Some(&admin_token),
        )
        .await;
    let requested_vacation = requested_vacations
        .as_array()
        .unwrap()
        .iter()
        .find(|entry| entry["id"] == vacation["id"])
        .unwrap();
    assert_eq!(requested_vacation["vacationUsage"][0]["allowanceDays"], 30);
    assert_eq!(requested_vacation["vacationUsage"][0]["approvedDays"], 0);
    assert_eq!(requested_vacation["vacationUsage"][0]["requestedDays"], 5);
    assert_eq!(
        requested_vacation["vacationUsage"][0]["remainingAfterApproval"],
        25
    );
    rpc.mutation(
        "users.vacations.approve",
        json!({ "id": vacation["id"] }),
        Some(&admin_token),
    )
    .await;

    let listed_absences = rpc
        .query(
            "users.vacations.list",
            json!({
                "from": "2026-09-14",
                "to": "2026-09-18",
            }),
            Some(&employee_token),
        )
        .await;
    assert!(listed_absences.as_array().unwrap().iter().any(|entry| {
        entry["id"] == vacation["id"] && entry["type"] == "vacation" && entry["label"].is_null()
    }));

    let vacation_state = sqlx::query_as::<_, (String, String, Option<String>)>(
        "SELECT status, absence_type, label FROM user_vacations WHERE id = $1",
    )
    .bind(
        sortsys_api::ids::Id::decode(vacation["id"].as_str().unwrap())
            .unwrap()
            .0,
    )
    .fetch_one(&fixture.tenant_pool)
    .await
    .unwrap();
    assert_eq!(
        vacation_state,
        ("approved".to_owned(), "vacation".to_owned(), None)
    );

    let created_user = rpc
        .mutation(
            "users.create",
            json!({
                "username": "integration.lifecycle",
                "firstName": "Lifecycle",
                "contractType": "external",
                "costPerHour": 48,
            }),
            Some(&admin_token),
        )
        .await;
    rpc.mutation(
        "users.update",
        json!({
            "id": created_user["id"],
            "data": { "firstName": "Updated Lifecycle", "costPerHour": 52.5 },
        }),
        Some(&admin_token),
    )
    .await;
    rpc.mutation(
        "users.deactivate",
        json!({ "id": created_user["id"] }),
        Some(&admin_token),
    )
    .await;
    rpc.mutation(
        "users.activate",
        json!({ "id": created_user["id"] }),
        Some(&admin_token),
    )
    .await;
    rpc.expect_error(
        "users.archive",
        Method::POST,
        json!({ "id": created_user["id"] }),
        Some(&admin_token),
        "CONFLICT",
    )
    .await;
    rpc.mutation(
        "users.deactivate",
        json!({ "id": created_user["id"] }),
        Some(&admin_token),
    )
    .await;
    rpc.mutation(
        "users.archive",
        json!({ "id": created_user["id"] }),
        Some(&admin_token),
    )
    .await;

    let lifecycle_row = sqlx::query_as::<_, (String, Option<f64>, bool, bool)>(
        r#"
        SELECT
            first_name,
            cost_per_hour,
            deactivated_at IS NULL,
            archived_at IS NOT NULL
        FROM users
        WHERE id = $1
        "#,
    )
    .bind(
        sortsys_api::ids::Id::decode(created_user["id"].as_str().unwrap())
            .unwrap()
            .0,
    )
    .fetch_one(&fixture.tenant_pool)
    .await
    .unwrap();
    assert_eq!(lifecycle_row.0, "Updated Lifecycle");
    assert_eq!(lifecycle_row.1, Some(52.5));
    assert!(!lifecycle_row.2);
    assert!(lifecycle_row.3);

    rpc.mutation(
        "users.unarchive",
        json!({ "id": created_user["id"] }),
        Some(&admin_token),
    )
    .await;
    let archived_at = sqlx::query_scalar::<_, Option<chrono::DateTime<chrono::Utc>>>(
        "SELECT archived_at FROM users WHERE id = $1",
    )
    .bind(
        sortsys_api::ids::Id::decode(created_user["id"].as_str().unwrap())
            .unwrap()
            .0,
    )
    .fetch_one(&fixture.tenant_pool)
    .await
    .unwrap();
    assert!(archived_at.is_none());

    let available_roles = rpc
        .query("users.roles.list", Value::Null, Some(&admin_token))
        .await;
    assert!(
        available_roles
            .as_array()
            .unwrap()
            .contains(&json!(":admin"))
    );

    rpc.mutation(
        "users.supervisors.setDefault",
        json!({ "userId": sortsys_api::ids::Id(fixture.user_id).encode() }),
        Some(&admin_token),
    )
    .await;
    let default_supervisor = rpc
        .query(
            "users.supervisors.getDefault",
            Value::Null,
            Some(&admin_token),
        )
        .await;
    assert_eq!(
        default_supervisor["userId"],
        sortsys_api::ids::Id(fixture.user_id).encode()
    );

    let denied_vacation = rpc
        .mutation(
            "users.vacations.create",
            json!({
                "from": "2026-10-05T00:00:00.000+02:00",
                "to": "2026-10-06T00:00:00.000+02:00",
                "type": "other",
                "label": "ÜLO",
                "note": "Deny this request",
            }),
            Some(&employee_token),
        )
        .await;
    rpc.mutation(
        "users.vacations.deny",
        json!({ "id": denied_vacation["id"], "reason": "Coverage conflict" }),
        Some(&admin_token),
    )
    .await;
    let vacations = rpc
        .query(
            "users.vacations.list",
            json!({ "userId": employee_id, "includeDenied": true }),
            Some(&admin_token),
        )
        .await;
    assert!(vacations.as_array().unwrap().iter().any(|entry| {
        entry["id"] == denied_vacation["id"]
            && entry["type"] == "other"
            && entry["label"] == "ÜLO"
            && entry["status"] == "denied"
    }));
    rpc.mutation(
        "users.vacations.delete",
        json!({ "id": denied_vacation["id"] }),
        Some(&admin_token),
    )
    .await;

    rpc.mutation(
        "auth.setPassword",
        json!({
            "username": "integration.employee",
            "password": "Replacement-Password-123!",
        }),
        Some(&employee_token),
    )
    .await;
    let relogin = rpc
        .mutation(
            "auth.login",
            json!({
                "tenant": fixture.tenant,
                "username": "integration.employee",
                "password": "Replacement-Password-123!",
            }),
            None,
        )
        .await;
    assert!(relogin["token"].as_str().is_some());

    let deletable_user = rpc
        .mutation(
            "users.create",
            json!({ "username": "integration.delete", "firstName": "Delete Me" }),
            Some(&admin_token),
        )
        .await;
    rpc.mutation(
        "users.delete",
        json!({ "id": deletable_user["id"] }),
        Some(&admin_token),
    )
    .await;
    let deleted_user_count =
        sqlx::query_scalar::<_, i64>("SELECT COUNT(*) FROM users WHERE id = $1")
            .bind(
                sortsys_api::ids::Id::decode(deletable_user["id"].as_str().unwrap())
                    .unwrap()
                    .0,
            )
            .fetch_one(&fixture.tenant_pool)
            .await
            .unwrap();
    assert_eq!(deleted_user_count, 0);
}

#[tokio::test]
async fn delivery_notes_use_the_earliest_price_when_no_historical_price_exists() {
    let Some(environment) = TestEnvironment::from_env() else {
        eprintln!("skipping network scenarios: live infrastructure is not configured");
        return;
    };

    let fixture = Fixture::create(&environment).await;
    let rpc = RpcClient::new(environment.api_base_url);
    let login = rpc
        .mutation(
            "auth.login",
            json!({
                "tenant": fixture.tenant,
                "username": fixture.admin_username,
                "password": fixture.admin_password,
            }),
            None,
        )
        .await;
    let token = login["token"].as_str().unwrap();

    let project = rpc
        .mutation(
            "projects.create",
            json!({ "title": "Historical delivery prices" }),
            Some(token),
        )
        .await;
    let product = rpc
        .mutation(
            "products.create",
            json!({
                "customId": 9102,
                "name": "Historical price test product",
                "baseUnit": "kg",
            }),
            Some(token),
        )
        .await;
    let note = rpc
        .mutation(
            "deliveryNotes.create",
            json!({
                "projectId": project["id"],
                "effectiveTimestamp": "2026-02-01T10:00:00.000Z",
                "records": [{
                    "productId": product["id"],
                    "quantity": 3,
                    "unit": "kg",
                }],
                "specialRecords": [],
            }),
            Some(token),
        )
        .await;

    // Insert the later price first so the fallback depends on its date, not insertion order.
    rpc.mutation(
        "products.priceRecords.create",
        json!({
            "productId": product["id"],
            "pricePerBaseUnit": 30,
            "timestamp": "2026-04-01T10:00:00.000Z",
            "isRealPurchase": true,
        }),
        Some(token),
    )
    .await;
    let earliest_price = rpc
        .mutation(
            "products.priceRecords.create",
            json!({
                "productId": product["id"],
                "pricePerBaseUnit": 20,
                "timestamp": "2026-03-01T10:00:00.000Z",
                "isRealPurchase": true,
            }),
            Some(token),
        )
        .await;

    async fn assert_selected_price(
        rpc: &RpcClient,
        token: &str,
        project: &Value,
        note: &Value,
        price: &Value,
        expected_cost: f64,
    ) {
        let note_costs = rpc
            .query(
                "deliveryNotes.costs.get",
                json!({ "id": note["id"] }),
                Some(token),
            )
            .await;
        assert_eq!(note_costs["totalCost"], expected_cost);
        assert_eq!(note_costs["records"][0]["priceRecord"]["id"], price["id"]);

        let project_costs = rpc
            .query(
                "projects.costs.get",
                json!({ "projectId": project["id"] }),
                Some(token),
            )
            .await;
        assert_eq!(
            project_costs["deliveryNotes"][0]["totalCost"],
            expected_cost
        );
        assert_eq!(
            project_costs["products"][0]["priceRecord"]["id"],
            price["id"]
        );

        let overview = rpc
            .query(
                "projects.costs.overview",
                json!({ "status": "all" }),
                Some(token),
            )
            .await;
        let project_overview = overview
            .as_array()
            .unwrap()
            .iter()
            .find(|entry| entry["projectId"] == project["id"])
            .unwrap();
        assert_eq!(project_overview["costs"], expected_cost);
        assert_eq!(
            project_overview["costBreakdown"],
            json!({
                "products": expected_cost,
                "specialRecords": 0.0,
                "workHours": 0.0,
                "subcontractorWorkHours": 0.0,
                "toolTrackings": 0.0,
                "laborOverhead": 0.0,
                "materialOverhead": 0.0,
                "subcontractorOverhead": 0.0,
            })
        );
    }

    assert_selected_price(&rpc, token, &project, &note, &earliest_price, 60.0).await;

    let historical_price = rpc
        .mutation(
            "products.priceRecords.create",
            json!({
                "productId": product["id"],
                "pricePerBaseUnit": 10,
                "timestamp": "2026-01-01T10:00:00.000Z",
                "isRealPurchase": true,
            }),
            Some(token),
        )
        .await;

    assert_selected_price(&rpc, token, &project, &note, &historical_price, 30.0).await;
}

#[tokio::test]
async fn products_delivery_notes_and_project_costs_use_real_postgres() {
    let Some(environment) = TestEnvironment::from_env() else {
        eprintln!("skipping network scenarios: live infrastructure is not configured");
        return;
    };

    let fixture = Fixture::create(&environment).await;
    let rpc = RpcClient::new(environment.api_base_url);
    let login = rpc
        .mutation(
            "auth.login",
            json!({
                "tenant": fixture.tenant,
                "username": fixture.admin_username,
                "password": fixture.admin_password,
            }),
            None,
        )
        .await;
    let token = login["token"].as_str().unwrap().to_owned();

    rpc.expect_error(
        "products.create",
        Method::POST,
        json!({ "customId": 9101, "name": "Forbidden", "baseUnit": "Stk" }),
        None,
        "UNAUTHORIZED",
    )
    .await;

    let project = rpc
        .mutation(
            "projects.create",
            json!({ "title": "Delivery cost integration" }),
            Some(&token),
        )
        .await;
    let product = rpc
        .mutation(
            "products.create",
            json!({
                "customId": 9101,
                "name": "Integration mortar",
                "description": "Haftbrücke für mineralische Untergründe",
                "regieReportName": "  Fassadenbeschichtung  ",
                "baseUnit": "kg",
                "brand": "Ferris",
                "otherUnits": { "Sack": 25 },
            }),
            Some(&token),
        )
        .await;
    rpc.mutation(
        "products.categories.set",
        json!({
            "id": product["id"],
            "categories": ["Baustoff", "Integration"],
        }),
        Some(&token),
    )
    .await;

    let vendor = rpc
        .mutation(
            "products.vendors.create",
            json!({
                "name": "Integration Vendor",
                "description": "Stored in PostgreSQL",
            }),
            Some(&token),
        )
        .await;
    let price = rpc
        .mutation(
            "products.priceRecords.create",
            json!({
                "productId": product["id"],
                "vendorId": vendor["id"],
                "pricePerBaseUnit": 12.5,
                "timestamp": "2026-01-01T10:00:00.000Z",
                "isRealPurchase": true,
                "comment": "Integration price",
            }),
            Some(&token),
        )
        .await;

    let delivery_note = rpc
        .mutation(
            "deliveryNotes.create",
            json!({
                "projectId": project["id"],
                "effectiveTimestamp": "2026-02-01T10:00:00.000Z",
                "comment": "Integration delivery",
                "records": [{
                    "productId": product["id"],
                    "quantity": 3,
                    "unit": "kg",
                    "comment": "Three kilograms",
                }],
                "specialRecords": [{
                    "name": "Freight",
                    "unit": "Stk",
                    "amount": 2,
                    "pricePerUnit": 4,
                    "comment": "Two freight units",
                }],
            }),
            Some(&token),
        )
        .await;

    let costs = rpc
        .query(
            "deliveryNotes.costs.get",
            json!({ "id": delivery_note["id"] }),
            Some(&token),
        )
        .await;
    assert_eq!(costs["totalCost"], 45.5);
    assert_eq!(costs["records"][0]["priceRecord"]["id"], price["id"]);

    let project_costs = rpc
        .query(
            "projects.costs.get",
            json!({ "projectId": project["id"] }),
            Some(&token),
        )
        .await;
    assert_eq!(project_costs["deliveryNotes"][0]["totalCost"], 45.5);

    let stored_counts = sqlx::query_as::<_, (i64, i64, i64, i64)>(
        r#"
        SELECT
            (SELECT COUNT(*) FROM products WHERE id = $1),
            (SELECT COUNT(*) FROM product_vendors WHERE id = $2),
            (SELECT COUNT(*) FROM product_price_records WHERE id = $3),
            (SELECT COUNT(*) FROM product_delivery_notes WHERE id = $4)
        "#,
    )
    .bind(
        sortsys_api::ids::Id::decode(product["id"].as_str().unwrap())
            .unwrap()
            .0,
    )
    .bind(
        sortsys_api::ids::Id::decode(vendor["id"].as_str().unwrap())
            .unwrap()
            .0,
    )
    .bind(
        sortsys_api::ids::Id::decode(price["id"].as_str().unwrap())
            .unwrap()
            .0,
    )
    .bind(
        sortsys_api::ids::Id::decode(delivery_note["id"].as_str().unwrap())
            .unwrap()
            .0,
    )
    .fetch_one(&fixture.tenant_pool)
    .await
    .unwrap();
    assert_eq!(stored_counts, (1, 1, 1, 1));

    rpc.mutation(
        "deliveryNotes.update",
        json!({
            "id": delivery_note["id"],
            "data": { "comment": "Updated integration delivery" },
        }),
        Some(&token),
    )
    .await;
    let updated_note = rpc
        .query(
            "deliveryNotes.get",
            json!({ "id": delivery_note["id"] }),
            Some(&token),
        )
        .await;
    assert_eq!(updated_note["comment"], "Updated integration delivery");

    let customer_named_product = rpc
        .query("products.get", json!({ "id": product["id"] }), Some(&token))
        .await;
    assert_eq!(
        customer_named_product["regieReportName"],
        "Fassadenbeschichtung"
    );
    let customer_search = rpc
        .query(
            "products.list",
            json!({ "search": "Fassadenbeschichtung" }),
            Some(&token),
        )
        .await;
    assert_eq!(customer_search.as_array().unwrap().len(), 1);
    assert_eq!(customer_search[0]["id"], product["id"]);

    let description_search = rpc
        .query("products.list", json!({ "search": "Haftbr" }), Some(&token))
        .await;
    assert_eq!(description_search.as_array().unwrap().len(), 1);
    assert_eq!(description_search[0]["id"], product["id"]);

    let listed_products = rpc
        .query(
            "products.list",
            json!({ "search": "Integration mortar" }),
            Some(&token),
        )
        .await;
    assert!(
        listed_products
            .as_array()
            .unwrap()
            .iter()
            .any(|entry| entry["id"] == product["id"])
    );
    assert!(
        rpc.query("products.brands.list", Value::Null, Some(&token))
            .await
            .as_array()
            .unwrap()
            .contains(&json!("Ferris"))
    );
    assert!(
        rpc.query("products.categories.list", Value::Null, Some(&token))
            .await
            .as_array()
            .unwrap()
            .contains(&json!("Integration"))
    );
    assert!(
        rpc.query("products.units.list", Value::Null, Some(&token))
            .await
            .as_array()
            .unwrap()
            .contains(&json!("kg"))
    );
    assert!(
        rpc.query("products.suggestNextCustomId", Value::Null, Some(&token))
            .await
            .as_i64()
            .unwrap()
            > 9101
    );

    rpc.mutation(
        "products.update",
        json!({
            "id": product["id"],
            "data": { "name": "Updated integration mortar", "description": "Updated through HTTP" },
        }),
        Some(&token),
    )
    .await;
    let preserved_product = rpc
        .query("products.get", json!({ "id": product["id"] }), Some(&token))
        .await;
    assert_eq!(preserved_product["regieReportName"], "Fassadenbeschichtung");
    let updated_description_search = rpc
        .query(
            "products.list",
            json!({ "search": "through" }),
            Some(&token),
        )
        .await;
    assert_eq!(updated_description_search[0]["id"], product["id"]);
    let old_description_search = rpc
        .query("products.list", json!({ "search": "Haftbr" }), Some(&token))
        .await;
    assert!(old_description_search.as_array().unwrap().is_empty());
    rpc.mutation(
        "products.update",
        json!({ "id": product["id"], "data": { "regieReportName": "Kundenmaterial" } }),
        Some(&token),
    )
    .await;
    let renamed_search = rpc
        .query(
            "products.list",
            json!({ "search": "Kundenmaterial" }),
            Some(&token),
        )
        .await;
    assert_eq!(renamed_search[0]["id"], product["id"]);
    let old_search = rpc
        .query(
            "products.list",
            json!({ "search": "Fassadenbeschichtung" }),
            Some(&token),
        )
        .await;
    assert!(old_search.as_array().unwrap().is_empty());
    rpc.mutation(
        "products.update",
        json!({ "id": product["id"], "data": { "regieReportName": null } }),
        Some(&token),
    )
    .await;
    let cleared_product = rpc
        .query("products.get", json!({ "id": product["id"] }), Some(&token))
        .await;
    assert!(cleared_product["regieReportName"].is_null());
    let cleared_search = rpc
        .query(
            "products.list",
            json!({ "search": "Kundenmaterial" }),
            Some(&token),
        )
        .await;
    assert!(cleared_search.as_array().unwrap().is_empty());

    rpc.mutation(
        "products.categories.untag",
        json!({ "id": product["id"], "category": "Integration" }),
        Some(&token),
    )
    .await;

    let vendor_before_update = rpc
        .query(
            "products.vendors.get",
            json!({ "id": vendor["id"] }),
            Some(&token),
        )
        .await;
    assert_eq!(vendor_before_update["name"], "Integration Vendor");
    rpc.mutation(
        "products.vendors.update",
        json!({ "id": vendor["id"], "data": { "name": "Updated Integration Vendor" } }),
        Some(&token),
    )
    .await;
    let listed_vendors = rpc
        .query(
            "products.vendors.list",
            json!({ "search": "Updated Integration" }),
            Some(&token),
        )
        .await;
    assert!(
        listed_vendors
            .as_array()
            .unwrap()
            .iter()
            .any(|entry| entry["id"] == vendor["id"])
    );

    let listed_prices = rpc
        .query(
            "products.priceRecords.list",
            json!({ "productId": product["id"], "vendorId": vendor["id"] }),
            Some(&token),
        )
        .await;
    assert!(
        listed_prices
            .as_array()
            .unwrap()
            .iter()
            .any(|entry| entry["id"] == price["id"])
    );
    rpc.mutation(
        "products.priceRecords.update",
        json!({ "id": price["id"], "data": { "pricePerBaseUnit": 12.5, "comment": "Updated integration price" } }),
        Some(&token),
    )
    .await;

    let filter_options = rpc
        .query("projects.costs.filterOptions", Value::Null, Some(&token))
        .await;
    assert!(filter_options["finishingYears"].is_array());

    for (kind, factor, constant) in [("fgk", 0.5, 5), ("mgk", 0.25, 4), ("ngk", 0.125, 6)] {
        rpc.mutation(
            "settings.costs.set",
            json!({
                "type": kind, "effectiveAt": "2026-01-01",
                "relativeFactor": factor, "constant": constant,
            }),
            Some(&token),
        )
        .await;
    }
    rpc.mutation(
        "projects.dailyReports.create",
        json!({
            "projectId": project["id"],
            "day": "2026-02-01",
            "workHours": [
                { "hours": 2, "costPerHour": 20, "contractType": "internal" },
                { "hours": 1, "costPerHour": 20, "contractType": "internal" },
                { "hours": 2, "costPerHour": 15, "contractType": "external" },
                { "hours": 2, "costPerHour": 40, "contractType": "subcontractor" }
            ],
        }),
        Some(&token),
    )
    .await;
    let tool = rpc
        .mutation(
            "tools.create",
            json!({ "customId": 9101, "brand": "Ferris", "category": "Mixer" }),
            Some(&token),
        )
        .await;
    sqlx::query(
        r#"
        INSERT INTO tool_trackings (
            tool_id, project_id, tool_usage_cost_per_day, started_at, ended_at
        )
        VALUES ($1, $2, 12.5, '2026-02-01T10:00:00Z', '2026-02-02T10:00:00Z')
        "#,
    )
    .bind(Id::decode(tool["id"].as_str().unwrap()).unwrap().0)
    .bind(Id::decode(project["id"].as_str().unwrap()).unwrap().0)
    .execute(&fixture.tenant_pool)
    .await
    .unwrap();

    let overview = rpc
        .query(
            "projects.costs.overview",
            json!({ "status": "all" }),
            Some(&token),
        )
        .await;
    let project_overview = overview
        .as_array()
        .unwrap()
        .iter()
        .find(|entry| entry["projectId"] == project["id"])
        .unwrap();
    assert_eq!(
        project_overview["costBreakdown"],
        json!({
            "products": 37.5,
            "specialRecords": 8.0,
            "workHours": 90.0,
            "subcontractorWorkHours": 80.0,
            "toolTrackings": 25.0,
            "laborOverhead": 35.0,
            "materialOverhead": 15.375,
            "subcontractorOverhead": 16.0,
        })
    );
    let project_costs = rpc
        .query(
            "projects.costs.get",
            json!({ "projectId": project["id"] }),
            Some(&token),
        )
        .await;
    assert_eq!(project_overview["costs"], 306.875);
    assert_eq!(
        project_overview["costs"],
        project_costs["totalCosts"]["overall"]
    );

    rpc.mutation(
        "deliveryNotes.delete",
        json!({ "id": delivery_note["id"] }),
        Some(&token),
    )
    .await;
    rpc.mutation(
        "products.priceRecords.delete",
        json!({ "id": price["id"] }),
        Some(&token),
    )
    .await;
    rpc.mutation(
        "products.vendors.delete",
        json!({ "id": vendor["id"] }),
        Some(&token),
    )
    .await;
    rpc.mutation(
        "products.delete",
        json!({ "id": product["id"] }),
        Some(&token),
    )
    .await;

    let remaining =
        sqlx::query_scalar::<_, i64>("SELECT COUNT(*) FROM product_delivery_notes WHERE id = $1")
            .bind(
                sortsys_api::ids::Id::decode(delivery_note["id"].as_str().unwrap())
                    .unwrap()
                    .0,
            )
            .fetch_one(&fixture.tenant_pool)
            .await
            .unwrap();
    assert_eq!(remaining, 0);
}

#[tokio::test]
async fn tool_tracking_transfers_and_inventories_use_real_postgres() {
    let Some(environment) = TestEnvironment::from_env() else {
        eprintln!("skipping network scenarios: live infrastructure is not configured");
        return;
    };

    let fixture = Fixture::create(&environment).await;
    let rpc = RpcClient::new(environment.api_base_url);
    let login = rpc
        .mutation(
            "auth.login",
            json!({
                "tenant": fixture.tenant,
                "username": fixture.admin_username,
                "password": fixture.admin_password,
            }),
            None,
        )
        .await;
    let token = login["token"].as_str().unwrap().to_owned();

    rpc.expect_error(
        "tools.create",
        Method::POST,
        json!({ "customId": 9201, "brand": "No", "category": "Auth" }),
        None,
        "UNAUTHORIZED",
    )
    .await;

    let recipient = rpc
        .mutation(
            "users.create",
            json!({
                "username": "integration.tool.recipient",
                "firstName": "Tool Recipient",
            }),
            Some(&token),
        )
        .await;
    let project = rpc
        .mutation(
            "projects.create",
            json!({ "title": "Tool transfer integration" }),
            Some(&token),
        )
        .await;
    let tool = rpc
        .mutation(
            "tools.create",
            json!({
                "customId": 9201,
                "brand": "Integration Brand",
                "category": "Integration Category",
                "label": "Database Tool",
                "purchasePrice": 250,
                "usageCostPerDay": 15,
            }),
            Some(&token),
        )
        .await;

    let fetched_tool = rpc
        .query("tools.get", json!({ "id": tool["id"] }), Some(&token))
        .await;
    assert_eq!(fetched_tool["label"], "Database Tool");
    rpc.mutation(
        "tools.update",
        json!({ "id": tool["id"], "data": { "label": "Updated Database Tool", "purchasePrice": 275 } }),
        Some(&token),
    )
    .await;
    let listed_tools = rpc
        .query(
            "tools.list",
            json!({ "search": "Updated Database Tool" }),
            Some(&token),
        )
        .await;
    assert!(
        listed_tools
            .as_array()
            .unwrap()
            .iter()
            .any(|entry| entry["id"] == tool["id"])
    );
    assert!(
        rpc.query("tools.suggestNextCustomId", Value::Null, Some(&token))
            .await
            .as_i64()
            .unwrap()
            > 9201
    );

    let tracking = rpc
        .mutation(
            "tools.track",
            json!({
                "id": tool["id"],
                "data": {
                    "projectId": project["id"],
                    "responsibleUserId": sortsys_api::ids::Id(fixture.user_id).encode(),
                    "comment": "Initial database tracking",
                },
            }),
            Some(&token),
        )
        .await;
    let transfer = rpc
        .mutation(
            "tools.trackings.transfers.request",
            json!({
                "toolTrackingId": tracking["trackingId"],
                "transferToUserId": recipient["id"],
                "projectId": project["id"],
                "notes": "Transfer through PostgreSQL",
            }),
            Some(&token),
        )
        .await;

    let open_transfers = rpc
        .query(
            "tools.trackings.transfers.list",
            json!({ "toolId": tool["id"], "status": "open" }),
            Some(&token),
        )
        .await;
    assert_eq!(open_transfers.as_array().unwrap().len(), 1);

    rpc.mutation(
        "tools.trackings.transfers.accept",
        json!({ "id": transfer["id"] }),
        Some(&token),
    )
    .await;

    let tracking_id = sortsys_api::ids::Id::decode(tracking["trackingId"].as_str().unwrap())
        .unwrap()
        .0;
    let transfer_id = sortsys_api::ids::Id::decode(transfer["id"].as_str().unwrap())
        .unwrap()
        .0;
    let transfer_state = sqlx::query_as::<_, (String, bool, i64)>(
        r#"
        SELECT
            transfer.status,
            original.ended_at IS NOT NULL,
            COUNT(continuation.id)
        FROM tool_tracking_transfer_requests AS transfer
        JOIN tool_trackings AS original ON original.id = transfer.tool_tracking_id
        LEFT JOIN tool_trackings AS continuation ON continuation.continuation_of = original.id
        WHERE transfer.id = $1 AND original.id = $2
        GROUP BY transfer.status, original.ended_at
        "#,
    )
    .bind(transfer_id)
    .bind(tracking_id)
    .fetch_one(&fixture.tenant_pool)
    .await
    .unwrap();
    assert_eq!(transfer_state, ("accepted".to_owned(), true, 1));

    let deny_tool = rpc
        .mutation(
            "tools.create",
            json!({ "customId": 9202, "brand": "Integration Brand", "category": "Transfer denial" }),
            Some(&token),
        )
        .await;
    let deny_tracking = rpc
        .mutation(
            "tools.track",
            json!({ "id": deny_tool["id"], "data": { "responsibleUserId": recipient["id"] } }),
            Some(&token),
        )
        .await;
    let denied_transfer = rpc
        .mutation(
            "tools.trackings.transfers.request",
            json!({ "toolTrackingId": deny_tracking["trackingId"], "transferToUserId": sortsys_api::ids::Id(fixture.user_id).encode() }),
            Some(&token),
        )
        .await;
    rpc.mutation(
        "tools.trackings.transfers.deny",
        json!({ "id": denied_transfer["id"] }),
        Some(&token),
    )
    .await;
    let denied_status = sqlx::query_scalar::<_, String>(
        "SELECT status FROM tool_tracking_transfer_requests WHERE id = $1",
    )
    .bind(
        sortsys_api::ids::Id::decode(denied_transfer["id"].as_str().unwrap())
            .unwrap()
            .0,
    )
    .fetch_one(&fixture.tenant_pool)
    .await
    .unwrap();
    assert_eq!(denied_status, "denied");

    let inventory = rpc
        .mutation(
            "tools.inventories.create",
            json!({
                "toolId": tool["id"],
                "comment": "Physically counted in integration test",
            }),
            Some(&token),
        )
        .await;
    let inventories = rpc
        .query(
            "tools.inventories.list",
            json!({ "toolId": tool["id"] }),
            Some(&token),
        )
        .await;
    assert_eq!(inventories.as_array().unwrap().len(), 1);
    let inventory_overview = rpc
        .query(
            "tools.inventories.overview",
            json!({ "hadInventory": true, "days": 30 }),
            Some(&token),
        )
        .await;
    assert!(
        inventory_overview
            .as_array()
            .unwrap()
            .iter()
            .any(|entry| entry["id"] == tool["id"])
    );
    assert_eq!(
        inventories[0]["comment"],
        "Physically counted in integration test"
    );

    let brands = rpc.query("tools.brands", Value::Null, Some(&token)).await;
    let categories = rpc
        .query("tools.categories", Value::Null, Some(&token))
        .await;
    assert!(
        brands
            .as_array()
            .unwrap()
            .contains(&json!("Integration Brand"))
    );
    assert!(
        categories
            .as_array()
            .unwrap()
            .contains(&json!("Integration Category"))
    );

    rpc.mutation(
        "tools.inventories.delete",
        json!({ "id": inventory["id"] }),
        Some(&token),
    )
    .await;
    rpc.mutation("tools.untrack", json!({ "id": tool["id"] }), Some(&token))
        .await;
    rpc.mutation("tools.archive", json!({ "id": tool["id"] }), Some(&token))
        .await;

    let tool_id = sortsys_api::ids::Id::decode(tool["id"].as_str().unwrap())
        .unwrap()
        .0;
    let stored_tool = sqlx::query_as::<_, (bool, i64, i64)>(
        r#"
        SELECT
            archived_since IS NOT NULL,
            (SELECT COUNT(*) FROM tool_trackings WHERE tool_id = tools.id),
            (SELECT COUNT(*) FROM tool_inventories WHERE tool_id = tools.id)
        FROM tools
        WHERE id = $1
        "#,
    )
    .bind(tool_id)
    .fetch_one(&fixture.tenant_pool)
    .await
    .unwrap();
    assert_eq!(stored_tool, (true, 2, 0));

    rpc.mutation("tools.unarchive", json!({ "id": tool["id"] }), Some(&token))
        .await;
    let archived =
        sqlx::query_scalar::<_, bool>("SELECT archived_since IS NOT NULL FROM tools WHERE id = $1")
            .bind(tool_id)
            .fetch_one(&fixture.tenant_pool)
            .await
            .unwrap();
    assert!(!archived);

    let deletable_tool = rpc
        .mutation(
            "tools.create",
            json!({ "customId": 9203, "brand": "Delete", "category": "Delete" }),
            Some(&token),
        )
        .await;
    rpc.mutation(
        "tools.delete",
        json!({ "id": deletable_tool["id"] }),
        Some(&token),
    )
    .await;
}

#[tokio::test]
async fn project_list_activity_order_uses_visible_related_changes() {
    let Some(environment) = TestEnvironment::from_env() else {
        eprintln!("skipping project activity order: live infrastructure is not configured");
        return;
    };

    let fixture = Fixture::create(&environment).await;
    let rpc = RpcClient::new(environment.api_base_url);
    let login = rpc
        .mutation(
            "auth.login",
            json!({
                "tenant": fixture.tenant,
                "username": fixture.admin_username,
                "password": fixture.admin_password,
            }),
            None,
        )
        .await;
    let token = login["token"].as_str().unwrap();
    let mut projects = Vec::new();

    for title in [
        "Alpha Oldest Site",
        "Zulu Planned Site",
        "Hidden Project",
        "Finished Project",
    ] {
        let created = rpc
            .mutation("projects.create", json!({ "title": title }), Some(token))
            .await;

        projects.push(created["id"].as_str().unwrap().to_owned());
    }

    rpc.mutation("projects.finish", json!({ "id": projects[3] }), Some(token))
        .await;

    let member_id = sqlx::query_scalar::<_, i64>(
        "INSERT INTO users (username, first_name, password, deactivated_at) \
         VALUES ('planning.member', 'Planning Member', $1, NULL) RETURNING id",
    )
    .bind(hash(&fixture.admin_password, 4).unwrap())
    .fetch_one(&fixture.tenant_pool)
    .await
    .unwrap();

    for project_id in &projects[..2] {
        sqlx::query(
            "INSERT INTO project_user_assignments (project_id, user_id, type) \
             VALUES ($1, $2, 'member')",
        )
        .bind(Id::decode(project_id).unwrap().0)
        .bind(member_id)
        .execute(&fixture.tenant_pool)
        .await
        .unwrap();
    }

    let member_login = rpc
        .mutation(
            "auth.login",
            json!({
                "tenant": fixture.tenant,
                "username": "planning.member",
                "password": fixture.admin_password,
            }),
            None,
        )
        .await;
    let member_token = member_login["token"].as_str().unwrap();
    let member_before = rpc
        .query(
            "projects.list",
            json!({ "orderBy": "activity" }),
            Some(member_token),
        )
        .await;

    assert_eq!(member_before[0]["id"], projects[1]);
    assert_eq!(member_before[1]["id"], projects[0]);
    assert_eq!(member_before.as_array().unwrap().len(), 2);

    let before = rpc
        .query("projects.get", json!({ "id": projects[0] }), Some(token))
        .await;

    // An older project becomes recent through a report, not a project edit.
    rpc.mutation(
        "projects.dailyReports.create",
        json!({
            "projectId": projects[0],
            "day": "2020-01-01",
            "summary": "Recent report on an older active project",
            "workHours": [],
        }),
        Some(token),
    )
    .await;

    let after = rpc
        .query("projects.get", json!({ "id": projects[0] }), Some(token))
        .await;
    let recent = rpc
        .query(
            "projects.list",
            json!({ "orderBy": "activity", "finished": false }),
            Some(token),
        )
        .await;

    assert_eq!(after["modifiedAt"], before["modifiedAt"]);
    assert_eq!(recent[0]["id"], projects[0]);
    assert_eq!(recent.as_array().unwrap().len(), 3);
    assert!(
        recent
            .as_array()
            .unwrap()
            .iter()
            .all(|project| project["finishedAt"].is_null())
    );

    // A member without report access must not be ranked by that hidden event.
    let member_after = rpc
        .query(
            "projects.list",
            json!({ "orderBy": "activity" }),
            Some(member_token),
        )
        .await;

    assert_eq!(member_after, member_before);

    let default_order = rpc.query("projects.list", json!({}), Some(token)).await;
    let title_order = rpc
        .query("projects.list", json!({ "orderBy": "title" }), Some(token))
        .await;
    let titles = default_order
        .as_array()
        .unwrap()
        .iter()
        .map(|project| project["title"].as_str().unwrap())
        .collect::<Vec<_>>();

    assert_eq!(default_order, title_order);
    assert_eq!(
        titles,
        [
            "Alpha Oldest Site",
            "Finished Project",
            "Hidden Project",
            "Zulu Planned Site"
        ]
    );

    let searched = rpc
        .query(
            "projects.list",
            json!({ "orderBy": "activity", "finished": false, "search": "Alpha" }),
            Some(token),
        )
        .await;

    assert_eq!(searched.as_array().unwrap().len(), 1);
    assert_eq!(searched[0]["id"], projects[0]);

    rpc.expect_error(
        "projects.list",
        Method::GET,
        json!({ "orderBy": "unknown" }),
        Some(token),
        "BAD_REQUEST",
    )
    .await;
}

#[tokio::test]
async fn project_schedule_reports_and_financial_entries_use_real_postgres() {
    let Some(environment) = TestEnvironment::from_env() else {
        eprintln!("skipping network scenarios: live infrastructure is not configured");
        return;
    };

    let fixture = Fixture::create(&environment).await;
    let rpc = RpcClient::new(environment.api_base_url);
    let login = rpc
        .mutation(
            "auth.login",
            json!({
                "tenant": fixture.tenant,
                "username": fixture.admin_username,
                "password": fixture.admin_password,
            }),
            None,
        )
        .await;
    let token = login["token"].as_str().unwrap().to_owned();
    let admin_user_id = sortsys_api::ids::Id(fixture.user_id).encode();

    let project = rpc
        .mutation(
            "projects.create",
            json!({ "title": "Project lifecycle integration" }),
            Some(&token),
        )
        .await;
    let project_id = project["id"].as_str().unwrap();
    let decoded_project_id = sortsys_api::ids::Id::decode(project_id).unwrap().0;

    let deployment = rpc
        .mutation(
            "projects.deployments.create",
            json!({
                "projectId": project_id,
                "userId": admin_user_id,
                "from": "2026-08-20T08:00:00.000Z",
                "to": "2026-08-20T16:00:00.000Z",
                "note": "Initial deployment",
            }),
            Some(&token),
        )
        .await;

    let deployments = rpc
        .query(
            "projects.deployments.list",
            json!({
                "projectId": project_id,
                "from": "2026-08-20T00:00:00.000Z",
                "to": "2026-08-21T00:00:00.000Z",
            }),
            Some(&token),
        )
        .await;
    assert_eq!(deployments.as_array().unwrap().len(), 1);
    assert_eq!(deployments[0]["note"], "Initial deployment");

    rpc.mutation(
        "projects.deployments.update",
        json!({
            "id": deployment["id"],
            "data": {
                "to": "2026-08-20T17:00:00.000Z",
                "note": "Extended deployment",
            },
        }),
        Some(&token),
    )
    .await;

    let unavailable = rpc
        .mutation(
            "projects.unavailability.create",
            json!({
                "projectId": project_id,
                "from": "2026-08-20T00:00:00.000+02:00",
                "to": "2026-08-21T00:00:00.000+02:00",
                "reason": "Site closed",
                "note": "Calendar dates retain their explicit offset",
            }),
            Some(&token),
        )
        .await;

    let unavailable_periods = rpc
        .query(
            "projects.unavailability.list",
            json!({
                "projectId": project_id,
                "from": "2026-08-20T00:00:00.000+02:00",
                "to": "2026-08-21T00:00:00.000+02:00",
            }),
            Some(&token),
        )
        .await;
    assert_eq!(unavailable_periods.as_array().unwrap().len(), 1);
    assert_eq!(unavailable_periods[0]["from"], "2026-08-20T00:00:00.000Z");

    rpc.mutation(
        "projects.unavailability.update",
        json!({
            "id": unavailable["id"],
            "data": { "reason": "Weather closure" },
        }),
        Some(&token),
    )
    .await;

    let report_day = "2026-08-20T00:00:00.000+02:00";
    rpc.mutation(
        "projects.dailyReports.create",
        json!({
            "projectId": project_id,
            "day": report_day,
            "summary": "Foundation completed",
            "weather": {
                "summary": "Sunny",
                "temperatureC": 24,
                "precipitationMm": 0,
                "windKph": 8,
            },
            "workHours": [{
                "userId": admin_user_id,
                "hours": 7.5,
                "costPerHour": 42,
                "contractType": "internal",
            }],
        }),
        Some(&token),
    )
    .await;

    let report = rpc
        .query(
            "projects.dailyReports.get",
            json!({ "projectId": project_id, "day": report_day }),
            Some(&token),
        )
        .await;
    assert_eq!(report["day"], "2026-08-20T00:00:00.000Z");
    assert_eq!(report["summary"], "Foundation completed");
    assert_eq!(report["workHours"][0]["hours"], 7.5);

    rpc.mutation(
        "projects.dailyReports.update",
        json!({
            "projectId": project_id,
            "day": report_day,
            "data": {
                "summary": "Foundation and drainage completed",
                "workHours": [{
                    "userId": admin_user_id,
                    "hours": 8,
                    "costPerHour": 42,
                    "contractType": "internal",
                }],
            },
        }),
        Some(&token),
    )
    .await;

    let reports = rpc
        .query(
            "projects.dailyReports.list",
            json!({
                "projectId": project_id,
                "from": report_day,
                "to": report_day,
            }),
            Some(&token),
        )
        .await;
    assert_eq!(reports.as_array().unwrap().len(), 1);
    assert_eq!(reports[0]["summary"], "Foundation and drainage completed");
    assert_eq!(reports[0]["workHours"][0]["hours"], 8.0);

    rpc.mutation(
        "projects.costs.entries.create",
        json!({
            "projectId": project_id,
            "type": "offer",
            "amount": 1000,
            "comment": "Original offer",
        }),
        Some(&token),
    )
    .await;

    let financial_entry_id = sqlx::query_scalar::<_, i64>(
        "SELECT id FROM project_financial_entries WHERE project_id = $1",
    )
    .bind(decoded_project_id)
    .fetch_one(&fixture.tenant_pool)
    .await
    .unwrap();
    let financial_entry_id = sortsys_api::ids::Id(financial_entry_id).encode();

    rpc.mutation(
        "projects.costs.entries.update",
        json!({
            "projectId": project_id,
            "id": financial_entry_id,
            "data": { "amount": 1200, "comment": "Accepted offer" },
        }),
        Some(&token),
    )
    .await;

    let costs = rpc
        .query(
            "projects.costs.get",
            json!({ "projectId": project_id }),
            Some(&token),
        )
        .await;
    assert_eq!(costs["offers"][0]["amount"], 1200.0);
    assert_eq!(costs["offers"][0]["comment"], "Accepted offer");
    assert_eq!(costs["totalCosts"]["offers"], 1200.0);
    assert_eq!(costs["workHours"][0]["totalCost"], 336.0);

    let regie_product = rpc
        .mutation(
            "products.create",
            json!({ "customId": 9401, "name": "Regie material", "baseUnit": "kg" }),
            Some(&token),
        )
        .await;
    rpc.mutation(
        "products.priceRecords.create",
        json!({
            "productId": regie_product["id"],
            "pricePerBaseUnit": 10,
            "timestamp": "2026-08-01T00:00:00.000Z",
            "isRealPurchase": true,
        }),
        Some(&token),
    )
    .await;
    let regie = rpc
        .mutation(
            "regieReports.create",
            json!({
                "projectId": project_id,
                "day": "2026-08-17T00:00:00.000+02:00",
                "summary": "Regie lifecycle",
                "products": [{ "productId": regie_product["id"], "quantity": 2 }],
                "workHours": [{ "userId": admin_user_id, "day": "2026-08-18T00:00:00.000+02:00", "hours": 3 }],
            }),
            Some(&token),
        )
        .await;
    let regie_costs = rpc
        .query(
            "regieReports.costs.get",
            json!({ "id": regie["id"] }),
            Some(&token),
        )
        .await;
    assert_eq!(regie_costs["products"][0]["priceRecord"]["price"], 10.0);
    rpc.mutation(
        "regieReports.update",
        json!({ "id": regie["id"], "data": { "summary": "Updated regie lifecycle" } }),
        Some(&token),
    )
    .await;
    rpc.mutation(
        "regieReports.delete",
        json!({ "id": regie["id"] }),
        Some(&token),
    )
    .await;

    rpc.mutation("projects.finish", json!({ "id": project_id }), Some(&token))
        .await;
    let finished =
        sqlx::query_scalar::<_, bool>("SELECT finished_at IS NOT NULL FROM projects WHERE id = $1")
            .bind(decoded_project_id)
            .fetch_one(&fixture.tenant_pool)
            .await
            .unwrap();
    assert!(finished);

    rpc.mutation("projects.resume", json!({ "id": project_id }), Some(&token))
        .await;
    let finished =
        sqlx::query_scalar::<_, bool>("SELECT finished_at IS NOT NULL FROM projects WHERE id = $1")
            .bind(decoded_project_id)
            .fetch_one(&fixture.tenant_pool)
            .await
            .unwrap();
    assert!(!finished);

    rpc.mutation(
        "projects.costs.entries.delete",
        json!({ "projectId": project_id, "id": financial_entry_id }),
        Some(&token),
    )
    .await;
    rpc.mutation(
        "projects.dailyReports.delete",
        json!({ "projectId": project_id, "day": report_day }),
        Some(&token),
    )
    .await;
    rpc.mutation(
        "projects.unavailability.delete",
        json!({ "id": unavailable["id"] }),
        Some(&token),
    )
    .await;
    rpc.mutation(
        "projects.deployments.delete",
        json!({ "id": deployment["id"] }),
        Some(&token),
    )
    .await;

    let remaining = sqlx::query_as::<_, (i64, i64, i64, i64)>(
        r#"
        SELECT
            (SELECT COUNT(*) FROM project_deployments WHERE project_id = $1),
            (SELECT COUNT(*) FROM project_unavailability_periods WHERE project_id = $1),
            (SELECT COUNT(*) FROM daily_project_reports WHERE project_id = $1),
            (SELECT COUNT(*) FROM project_financial_entries WHERE project_id = $1)
        "#,
    )
    .bind(decoded_project_id)
    .fetch_one(&fixture.tenant_pool)
    .await
    .unwrap();
    assert_eq!(remaining, (0, 0, 0, 0));

    let deletable_project = rpc
        .mutation(
            "projects.create",
            json!({ "title": "Delete project integration" }),
            Some(&token),
        )
        .await;
    rpc.mutation(
        "projects.delete",
        json!({ "id": deletable_project["id"] }),
        Some(&token),
    )
    .await;
}

#[tokio::test]
async fn settings_relationships_personalization_and_scripts_use_real_postgres() {
    let Some(environment) = TestEnvironment::from_env() else {
        eprintln!("skipping network scenarios: live infrastructure is not configured");
        return;
    };

    let fixture = Fixture::create(&environment).await;
    let rpc = RpcClient::new(environment.api_base_url.clone());
    let login = rpc
        .mutation(
            "auth.login",
            json!({
                "tenant": fixture.tenant,
                "username": fixture.admin_username,
                "password": fixture.admin_password,
            }),
            None,
        )
        .await;
    let token = login["token"].as_str().unwrap().to_owned();

    let profile = json!({"companyName": "  Angebotsbau GmbH  ", "address": {
        "streetAddress": "  Bauweg 12  ", "zip": "06108", "city": "Halle", "country": "Deutschland"
    }});
    rpc.expect_error(
        "settings.organization.get",
        Method::GET,
        Value::Null,
        None,
        "UNAUTHORIZED",
    )
    .await;
    rpc.mutation("settings.organization.set", profile.clone(), Some(&token))
        .await;
    let organization = rpc
        .query("settings.organization.get", Value::Null, Some(&token))
        .await;
    assert_eq!(organization["companyName"], "Angebotsbau GmbH");
    assert_eq!(organization["address"]["streetAddress"], "Bauweg 12");
    rpc.expect_error(
        "settings.organization.set",
        Method::POST,
        json!({"companyName":"Bau GmbH", "address":{"streetAddress":"", "city":"Halle"}}),
        Some(&token),
        "BAD_REQUEST",
    )
    .await;
    // Public postal details are available to offer creators without admin rights.
    let reader_name = format!("organization-reader-{}", unique_suffix());
    let reader_password = "Organization-Reader-123!";
    sqlx::query("INSERT INTO users (username, first_name, password, deactivated_at) VALUES ($1, 'Reader', $2, NULL)")
        .bind(&reader_name)
        .bind(hash(reader_password, 4).unwrap())
        .execute(&fixture.tenant_pool)
        .await
        .unwrap();
    let reader_login = rpc
        .mutation(
            "auth.login",
            json!({"tenant":fixture.tenant, "username":reader_name, "password":reader_password}),
            None,
        )
        .await;
    let reader_token = reader_login["token"].as_str().unwrap();
    assert_eq!(
        rpc.query("settings.organization.get", Value::Null, Some(reader_token))
            .await,
        organization
    );
    rpc.expect_error(
        "settings.organization.set",
        Method::POST,
        profile,
        Some(reader_token),
        "FORBIDDEN",
    )
    .await;
    rpc.mutation(
        "settings.tenantName.set",
        json!({"companyName":"Renamed GmbH"}),
        Some(&token),
    )
    .await;
    assert_eq!(
        rpc.query("settings.organization.get", Value::Null, Some(&token))
            .await["address"],
        organization["address"]
    );

    assert_eq!(
        rpc.query("settings.invoiceNumbering.get", Value::Null, Some(&token))
            .await,
        json!({"scheme":"sequential", "startNumber":"1"})
    );
    rpc.expect_error(
        "settings.invoiceNumbering.get",
        Method::GET,
        Value::Null,
        None,
        "UNAUTHORIZED",
    )
    .await;
    for scheme in [
        "sequential",
        "dateSeparated",
        "dateCompact",
        "projectLocal",
        "projectGlobal",
    ] {
        rpc.mutation(
            "settings.invoiceNumbering.set",
            json!({"scheme":scheme,"startNumber":"0005368"}),
            Some(&token),
        )
        .await;
        assert_eq!(
            rpc.query("settings.invoiceNumbering.get", Value::Null, Some(&token))
                .await,
            json!({"scheme":scheme,"startNumber":"5368"})
        );
    }
    for value in ["0", "-1", "1.5", "1e3", "9223372036854775808", ""] {
        rpc.expect_error(
            "settings.invoiceNumbering.set",
            Method::POST,
            json!({"scheme":"sequential", "startNumber":value}),
            Some(&token),
            "BAD_REQUEST",
        )
        .await;
    }
    rpc.expect_error(
        "settings.invoiceNumbering.set",
        Method::POST,
        json!({"scheme":"unsupported", "startNumber":"1"}),
        Some(&token),
        "BAD_REQUEST",
    )
    .await;
    rpc.expect_error(
        "settings.invoiceNumbering.get",
        Method::GET,
        Value::Null,
        Some(reader_token),
        "FORBIDDEN",
    )
    .await;
    rpc.expect_error(
        "settings.invoiceNumbering.set",
        Method::POST,
        json!({"scheme":"projectLocal", "startNumber":"1"}),
        Some(reader_token),
        "FORBIDDEN",
    )
    .await;
    rpc.mutation(
        "settings.invoiceNumbering.set",
        json!({"scheme":"sequential", "startNumber":"9007199254740993"}),
        Some(&token),
    )
    .await;
    assert_eq!(
        rpc.query("settings.invoiceNumbering.get", Value::Null, Some(&token))
            .await["startNumber"],
        "9007199254740993"
    );
    assert_eq!(
        rpc.query("settings.organization.get", Value::Null, Some(&token))
            .await["address"],
        organization["address"]
    );
    rpc.mutation(
        "settings.organization.set",
        json!({"companyName":"Numbered GmbH", "address":organization["address"]}),
        Some(&token),
    )
    .await;
    assert_eq!(
        rpc.query("settings.invoiceNumbering.get", Value::Null, Some(&token))
            .await["startNumber"],
        "9007199254740993"
    );

    let other_organization = Fixture::create(&environment).await;
    let other_login = rpc.mutation("auth.login", json!({
        "tenant":other_organization.tenant, "username":other_organization.admin_username, "password":other_organization.admin_password
    }), None).await;
    assert_eq!(
        rpc.query(
            "settings.invoiceNumbering.get",
            Value::Null,
            other_login["token"].as_str()
        )
        .await,
        json!({"scheme":"sequential", "startNumber":"1"}),
        "Invoice numbering is isolated per organization"
    );

    let view = json!({"showFields":false,"outlineOpen":false,"outlineWidth":450,"ribbonCollapsed":true,"zoom":1.5});
    rpc.mutation("personalization.gaebView.set", view.clone(), Some(&token))
        .await;
    assert_eq!(
        rpc.query("personalization.gaebView.get", Value::Null, Some(&token))
            .await,
        view
    );
    assert_eq!(
        rpc.query(
            "personalization.gaebView.get",
            Value::Null,
            Some(reader_token)
        )
        .await["showFields"],
        true
    );
    rpc.expect_error(
        "personalization.gaebView.get",
        Method::GET,
        Value::Null,
        None,
        "UNAUTHORIZED",
    )
    .await;
    rpc.expect_error(
        "personalization.gaebView.set",
        Method::POST,
        json!({"outlineWidth":199}),
        Some(&token),
        "BAD_REQUEST",
    )
    .await;
    rpc.expect_error(
        "personalization.gaebView.set",
        Method::POST,
        json!({"zoom":4}),
        Some(&token),
        "BAD_REQUEST",
    )
    .await;
    let template = rpc
        .query("settings.documentTemplate.get", Value::Null, Some(&token))
        .await;
    assert_eq!(template["revision"], "0");
    assert!(template["source"].is_null());
    rpc.expect_error(
        "settings.documentTemplate.get",
        Method::GET,
        Value::Null,
        None,
        "UNAUTHORIZED",
    )
    .await;
    rpc.expect_error(
        "settings.documentTemplate.set",
        Method::POST,
        json!({"source":"#let document-style(data,body)=body", "expectedRevision":"0"}),
        Some(reader_token),
        "FORBIDDEN",
    )
    .await;
    let saved = rpc
        .mutation(
            "settings.documentTemplate.set",
            json!({"source":"#let document-style(data,body)=body", "expectedRevision":"0"}),
            Some(&token),
        )
        .await;
    assert_eq!(saved["revision"].as_str().unwrap().len(), 64);
    assert_eq!(
        rpc.query(
            "settings.documentTemplate.get",
            Value::Null,
            Some(reader_token)
        )
        .await["source"],
        saved["source"]
    );
    rpc.expect_error(
        "settings.documentTemplate.set",
        Method::POST,
        json!({"source":"#let document-style(data,body)={body}", "expectedRevision":"0"}),
        Some(&token),
        "CONFLICT",
    )
    .await;
    assert!(
        rpc.query(
            "settings.documentTemplate.get",
            Value::Null,
            other_login["token"].as_str()
        )
        .await["source"]
            .is_null()
    );
    let png=STANDARD.decode("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jp1kAAAAASUVORK5CYII=").unwrap();
    let asset = rpc
        .mutation(
            "settings.documentTemplate.assets.createUpload",
            json!({"name":"logo.png","mimeType":"image/png","sizeBytes":png.len()}),
            Some(&token),
        )
        .await;
    let upload = reqwest::Client::new()
        .put(asset["uploadUrl"].as_str().unwrap())
        .header("Content-Type", "image/png")
        .body(png.clone())
        .send()
        .await
        .unwrap();
    assert!(upload.status().is_success());
    rpc.mutation(
        "settings.documentTemplate.assets.completeUpload",
        json!({"id":asset["id"]}),
        Some(&token),
    )
    .await;
    let configured = rpc
        .query("settings.documentTemplate.get", Value::Null, Some(&token))
        .await;
    assert_eq!(configured["assets"][0]["name"], "logo.png");
    let downloaded = reqwest::get(configured["assets"][0]["downloadUrl"].as_str().unwrap())
        .await
        .unwrap()
        .bytes()
        .await
        .unwrap();
    assert_eq!(downloaded.as_ref(), png);
    rpc.expect_error(
        "settings.documentTemplate.assets.delete",
        Method::POST,
        json!({"id":asset["id"]}),
        Some(reader_token),
        "FORBIDDEN",
    )
    .await;
    rpc.expect_error(
        "settings.documentTemplate.assets.completeUpload",
        Method::POST,
        json!({"id":asset["id"]}),
        other_login["token"].as_str(),
        "NOT_FOUND",
    )
    .await;
    rpc.mutation(
        "settings.documentTemplate.assets.delete",
        json!({"id":asset["id"]}),
        Some(&token),
    )
    .await;
    assert!(
        rpc.query("settings.documentTemplate.get", Value::Null, Some(&token))
            .await["assets"]
            .as_array()
            .unwrap()
            .is_empty()
    );

    rpc.expect_error(
        "personalization.visits.list",
        Method::GET,
        json!({ "limit": 1 }),
        None,
        "UNAUTHORIZED",
    )
    .await;

    rpc.mutation(
        "settings.costs.set",
        json!({
            "type": "fgk",
            "effectiveAt": "2026-05-01T00:00:00.000Z",
            "relativeFactor": 0.25,
            "constant": 10,
        }),
        Some(&token),
    )
    .await;
    rpc.mutation(
        "settings.costs.set",
        json!({
            "type": "fgk",
            "effectiveAt": "2026-10-21",
            "relativeFactor": 1.6,
            "constant": 0,
        }),
        Some(&token),
    )
    .await;

    let costs_with_calendar_date = rpc
        .query("settings.costs.get", Value::Null, Some(&token))
        .await;
    let calendar_entry = costs_with_calendar_date["history"]
        .as_array()
        .unwrap()
        .iter()
        .find(|entry| entry["type"] == "fgk" && entry["relativeFactor"] == 1.6)
        .expect("date-only overhead entry was persisted");

    assert_eq!(calendar_entry["effectiveAt"], "2026-10-21T00:00:00Z");
    assert_eq!(calendar_entry["constant"], 0.0);

    rpc.mutation(
        "settings.costs.update",
        json!({
            "productOverheadFactor": 1.4,
            "specialRecordOverheadFactor": 1.2,
            "workHourOverheadFactor": 1.5,
        }),
        Some(&token),
    )
    .await;

    let common_costs = rpc
        .query("settings.costs.get", Value::Null, Some(&token))
        .await;
    assert_eq!(common_costs["fgk"]["relativeFactor"], 0.5);
    let mgk_factor = common_costs["mgk"]["relativeFactor"].as_f64().unwrap();
    assert!((mgk_factor - 0.3).abs() < f64::EPSILON * 4.0);
    assert!(common_costs["history"].as_array().unwrap().len() >= 3);

    rpc.mutation(
        "settings.global.set",
        json!({ "key": "dashboard", "name": { "title": "Internal" } }),
        Some(&token),
    )
    .await;
    rpc.mutation(
        "settings.publicGlobal.set",
        json!({ "key": "branding", "name": { "title": "Public" } }),
        Some(&token),
    )
    .await;

    let global = rpc
        .query(
            "settings.global.get",
            json!({ "key": "dashboard" }),
            Some(&token),
        )
        .await;
    let public = rpc
        .query(
            "settings.publicGlobal.get",
            json!({ "key": "branding" }),
            Some(&token),
        )
        .await;
    assert_eq!(global["name"]["title"], "Internal");
    assert_eq!(public["name"]["title"], "Public");

    let customer = rpc
        .mutation(
            "customers.create",
            json!({ "name": "Relationship customer" }),
            Some(&token),
        )
        .await;
    let first_contact = rpc
        .mutation(
            "contacts.create",
            json!({ "firstName": "First", "lastName": "Contact" }),
            Some(&token),
        )
        .await;
    let second_contact = rpc
        .mutation(
            "contacts.create",
            json!({ "firstName": "Second", "lastName": "Contact" }),
            Some(&token),
        )
        .await;
    let project = rpc
        .mutation(
            "projects.create",
            json!({ "title": "Relationship and activity project" }),
            Some(&token),
        )
        .await;

    rpc.mutation(
        "customers.contacts.add",
        json!({
            "customerId": customer["id"],
            "contactId": first_contact["id"],
        }),
        Some(&token),
    )
    .await;
    let customer_contacts = rpc
        .query(
            "customers.contacts.list",
            json!({ "customerId": customer["id"] }),
            Some(&token),
        )
        .await;
    assert_eq!(customer_contacts[0]["id"], first_contact["id"]);

    let contact_customers = rpc
        .query(
            "contacts.customers.list",
            json!({ "contactId": first_contact["id"] }),
            Some(&token),
        )
        .await;
    assert_eq!(contact_customers[0]["id"], customer["id"]);

    rpc.mutation(
        "customers.contacts.set",
        json!({
            "customerId": customer["id"],
            "contactIds": [second_contact["id"], second_contact["id"]],
        }),
        Some(&token),
    )
    .await;

    rpc.mutation(
        "projects.contacts.add",
        json!({
            "projectId": project["id"],
            "contactId": first_contact["id"],
            "label": "Planning",
        }),
        Some(&token),
    )
    .await;
    let contact_projects = rpc
        .query(
            "contacts.projects.list",
            json!({ "contactId": first_contact["id"] }),
            Some(&token),
        )
        .await;
    assert_eq!(contact_projects[0]["id"], project["id"]);

    rpc.mutation(
        "projects.contacts.set",
        json!({
            "projectId": project["id"],
            "contacts": [{
                "contactId": second_contact["id"],
                "label": "Site management",
            }],
        }),
        Some(&token),
    )
    .await;
    let project_contacts = rpc
        .query(
            "projects.contacts.list",
            json!({ "projectId": project["id"] }),
            Some(&token),
        )
        .await;
    assert_eq!(project_contacts.as_array().unwrap().len(), 1);
    assert_eq!(project_contacts[0]["id"], second_contact["id"]);
    assert_eq!(project_contacts[0]["label"], "Site management");

    let remark = rpc
        .mutation(
            "remarks.create",
            json!({
                "resourceType": "project",
                "resourceId": project["id"],
                "body": "Initial integration note",
            }),
            Some(&token),
        )
        .await;
    rpc.mutation(
        "remarks.update",
        json!({ "id": remark["id"], "body": "Updated integration note" }),
        Some(&token),
    )
    .await;
    let remarks = rpc
        .query(
            "remarks.list",
            json!({ "resourceType": "project", "resourceId": project["id"] }),
            Some(&token),
        )
        .await;
    assert_eq!(remarks[0]["body"], "Updated integration note");

    let script = rpc
        .mutation(
            "clientScripts.create",
            json!({
                "name": "Integration enhancer",
                "description": "Stored executable customization",
                "code": "window.__integration = true;",
                "enabled": true,
            }),
            Some(&token),
        )
        .await;
    assert_eq!(script["code"], "window.__integration = true;");

    let fetched_script = rpc
        .query(
            "clientScripts.get",
            json!({ "id": script["id"] }),
            Some(&token),
        )
        .await;
    assert_eq!(fetched_script["code"], "window.__integration = true;");

    let script_summaries = rpc
        .query(
            "clientScripts.list",
            json!({ "search": "Integration enhancer", "includeDisabled": true }),
            Some(&token),
        )
        .await;
    assert_eq!(script_summaries.as_array().unwrap().len(), 1);
    assert!(script_summaries[0].get("code").is_none());

    let updated_script = rpc
        .mutation(
            "clientScripts.update",
            json!({
                "id": script["id"],
                "data": { "description": null, "enabled": false },
            }),
            Some(&token),
        )
        .await;
    assert_eq!(updated_script["description"], Value::Null);
    assert_eq!(updated_script["enabled"], false);

    rpc.mutation(
        "personalization.visits.append",
        json!({ "path": "/projects", "title": "Projekte" }),
        Some(&token),
    )
    .await;
    for index in 0..105 {
        rpc.mutation(
            "personalization.visits.append",
            json!({
                "path": format!("/projects/{index}"),
                "title": format!("Projekt {index}"),
            }),
            Some(&token),
        )
        .await;
    }
    let visits = rpc
        .query(
            "personalization.visits.list",
            json!({ "limit": 100 }),
            Some(&token),
        )
        .await;
    assert_eq!(visits.as_array().unwrap().len(), 100);
    assert!(
        !visits
            .as_array()
            .unwrap()
            .iter()
            .any(|visit| visit["path"] == "/projects")
    );

    rpc.mutation(
        "personalization.actions.append",
        json!({ "actionId": "tools.track", "label": "Werkzeuge einbuchen" }),
        Some(&token),
    )
    .await;
    for index in 0..205 {
        rpc.mutation(
            "personalization.actions.append",
            json!({
                "actionId": format!("integration.action.{index}"),
                "label": format!("Aktion {index}"),
                "href": format!("/actions/{index}"),
            }),
            Some(&token),
        )
        .await;
    }
    let actions = rpc
        .query(
            "personalization.actions.list",
            json!({ "limit": 200 }),
            Some(&token),
        )
        .await;
    assert_eq!(actions.as_array().unwrap().len(), 200);
    assert!(
        !actions
            .as_array()
            .unwrap()
            .iter()
            .any(|action| action["actionId"] == "tools.track")
    );

    let activity = rpc
        .query(
            "personalization.activity.list",
            json!({
                "limit": 10,
                "resourceType": "project",
                "resourceId": project["id"],
                "includeProjectContext": true,
            }),
            Some(&token),
        )
        .await;
    assert!(!activity.as_array().unwrap().is_empty());
    assert!(
        activity.as_array().unwrap().iter().all(
            |entry| entry["resourceId"] == project["id"] || entry["contextId"] == project["id"]
        )
    );

    let project_id = sortsys_api::ids::Id::decode(project["id"].as_str().unwrap())
        .unwrap()
        .0;
    let relation_and_history_counts = sqlx::query_as::<_, (i64, i64, i64, i64, i64, i64)>(
        r#"
        SELECT
            (SELECT COUNT(*) FROM customer_contacts),
            (SELECT COUNT(*) FROM project_contacts),
            (SELECT COUNT(*) FROM resource_notes WHERE project_id = $1),
            (SELECT COUNT(*) FROM client_scripts),
            (SELECT COUNT(*) FROM user_visit_history WHERE user_id = $2),
            (SELECT COUNT(*) FROM user_action_history WHERE user_id = $2)
        "#,
    )
    .bind(project_id)
    .bind(fixture.user_id)
    .fetch_one(&fixture.tenant_pool)
    .await
    .unwrap();
    assert_eq!(relation_and_history_counts, (1, 1, 1, 1, 100, 200));

    rpc.mutation(
        "remarks.delete",
        json!({ "id": remark["id"] }),
        Some(&token),
    )
    .await;
    rpc.mutation(
        "clientScripts.delete",
        json!({ "id": script["id"] }),
        Some(&token),
    )
    .await;
    rpc.mutation(
        "projects.contacts.remove",
        json!({
            "projectId": project["id"],
            "contactId": second_contact["id"],
        }),
        Some(&token),
    )
    .await;
    rpc.mutation(
        "customers.contacts.remove",
        json!({
            "customerId": customer["id"],
            "contactId": second_contact["id"],
        }),
        Some(&token),
    )
    .await;
    rpc.mutation(
        "settings.global.delete",
        json!({ "key": "dashboard" }),
        Some(&token),
    )
    .await;
    rpc.mutation(
        "settings.publicGlobal.delete",
        json!({ "key": "branding" }),
        Some(&token),
    )
    .await;
    rpc.mutation(
        "settings.costs.delete",
        json!({
            "type": "fgk",
            "effectiveAt": "2026-05-01T00:00:00.000Z",
        }),
        Some(&token),
    )
    .await;
    rpc.mutation(
        "settings.costs.delete",
        json!({
            "type": "fgk",
            "effectiveAt": "2026-10-21",
        }),
        Some(&token),
    )
    .await;

    let costs_after_delete = rpc
        .query("settings.costs.get", Value::Null, Some(&token))
        .await;

    assert!(
        costs_after_delete["history"]
            .as_array()
            .unwrap()
            .iter()
            .all(|entry| entry["effectiveAt"] != "2026-10-21T00:00:00Z")
    );
}

#[tokio::test]
async fn global_admin_tenants_users_and_errors_use_real_databases() {
    let Some(environment) = TestEnvironment::from_env() else {
        eprintln!("skipping network scenarios: live infrastructure is not configured");
        return;
    };

    let admin_password = env::var("TEST_ADMIN_PASSWORD")
        .expect("scripts/test-api must provide the global test admin password");
    let fixture = Fixture::create(&environment).await;
    let rpc = RpcClient::new(environment.api_base_url);

    rpc.expect_error(
        "admin.tenants.list",
        Method::GET,
        Value::Null,
        None,
        "UNAUTHORIZED",
    )
    .await;

    let admin_login = rpc
        .mutation(
            "admin.login",
            json!({ "tenant": null, "password": admin_password }),
            None,
        )
        .await;
    let admin_token = admin_login["token"].as_str().unwrap().to_owned();

    let tenants_before = rpc
        .query("admin.tenants.list", Value::Null, Some(&admin_token))
        .await;
    assert!(
        tenants_before
            .as_array()
            .unwrap()
            .iter()
            .any(|tenant| tenant["name"] == fixture.tenant)
    );

    let temporary_tenant = format!("admin-integration-{}", unique_suffix());
    let created_tenant = rpc
        .mutation(
            "admin.tenants.create",
            json!({
                "name": temporary_tenant,
                "contact_details": {
                    "email": format!("{temporary_tenant}@example.test"),
                    "companyName": "Temporary integration tenant",
                },
                "connection_details": {},
                "options": { "integration": true },
            }),
            Some(&admin_token),
        )
        .await;
    assert!(created_tenant["adminPassword"].as_str().unwrap().len() >= 72);

    let created_tenant = rpc
        .query(
            "admin.tenants.get",
            json!({ "name": temporary_tenant }),
            Some(&admin_token),
        )
        .await;
    assert_eq!(
        created_tenant["contact_details"]["companyName"],
        "Temporary integration tenant"
    );

    rpc.mutation(
        "admin.tenants.update",
        json!({
            "name": temporary_tenant,
            "data": {
                "contact_details": {
                    "email": format!("updated-{temporary_tenant}@example.test"),
                    "companyName": "Updated integration tenant",
                },
            },
        }),
        Some(&admin_token),
    )
    .await;

    rpc.mutation(
        "admin.tenants.deactivate",
        json!({ "name": temporary_tenant }),
        Some(&admin_token),
    )
    .await;
    let tenant_state = rpc
        .query(
            "admin.tenants.get",
            json!({ "name": temporary_tenant }),
            Some(&admin_token),
        )
        .await;
    assert!(!tenant_state["deactivated_at"].is_null());

    rpc.mutation(
        "admin.tenants.activate",
        json!({ "name": temporary_tenant }),
        Some(&admin_token),
    )
    .await;
    rpc.mutation(
        "admin.tenants.lock",
        json!({ "name": temporary_tenant }),
        Some(&admin_token),
    )
    .await;
    rpc.mutation(
        "admin.tenants.unlock",
        json!({ "name": temporary_tenant }),
        Some(&admin_token),
    )
    .await;
    rpc.mutation(
        "admin.tenants.activate",
        json!({ "name": temporary_tenant }),
        Some(&admin_token),
    )
    .await;
    rpc.mutation(
        "admin.tenants.delete",
        json!({ "name": temporary_tenant }),
        Some(&admin_token),
    )
    .await;
    rpc.mutation(
        "admin.tenants.undelete",
        json!({ "name": temporary_tenant }),
        Some(&admin_token),
    )
    .await;

    let created_admin = rpc
        .mutation(
            "admin.users.create",
            json!({
                "tenant": fixture.tenant,
                "username": "cross.tenant.admin",
                "firstName": "Cross Tenant",
                "lastName": "Administrator",
                "email": "cross.tenant.admin@example.test",
                "contractType": "internal",
                "password": "Initial-Admin-Password-2026",
            }),
            Some(&admin_token),
        )
        .await;
    assert_eq!(created_admin["password"], "Initial-Admin-Password-2026");
    let previous_admin_login = rpc
        .mutation(
            "auth.login",
            json!({
                "tenant": fixture.tenant,
                "username": "cross.tenant.admin",
                "password": "Initial-Admin-Password-2026",
            }),
            None,
        )
        .await;

    let admin_users = rpc
        .query(
            "admin.users.list",
            json!({
                "tenant": fixture.tenant,
                "search": "cross.tenant.admin",
                "includeArchived": true,
            }),
            Some(&admin_token),
        )
        .await;
    assert_eq!(admin_users.as_array().unwrap().len(), 1);
    assert_eq!(admin_users[0]["isAdmin"], true);

    rpc.mutation(
        "admin.users.setAdmin",
        json!({
            "tenant": fixture.tenant,
            "userId": created_admin["userId"],
            "admin": false,
        }),
        Some(&admin_token),
    )
    .await;
    rpc.expect_error(
        "admin.users.resetPassword",
        Method::POST,
        json!({
            "tenant": fixture.tenant,
            "userId": created_admin["userId"],
            "password": "Rejected-Admin-Password-2026",
        }),
        Some(&admin_token),
        "FORBIDDEN",
    )
    .await;

    rpc.mutation(
        "admin.users.setAdmin",
        json!({
            "tenant": fixture.tenant,
            "userId": created_admin["userId"],
            "admin": true,
        }),
        Some(&admin_token),
    )
    .await;
    let reset = rpc
        .mutation(
            "admin.users.resetPassword",
            json!({
                "tenant": fixture.tenant,
                "userId": created_admin["userId"],
                "password": "Reset-Admin-Password-2026",
            }),
            Some(&admin_token),
        )
        .await;
    assert_eq!(reset["password"], "Reset-Admin-Password-2026");
    rpc.expect_error(
        "auth.check",
        Method::GET,
        Value::Null,
        previous_admin_login["token"].as_str(),
        "UNAUTHORIZED",
    )
    .await;

    let tenant_login = rpc
        .mutation(
            "auth.login",
            json!({
                "tenant": fixture.tenant,
                "username": "cross.tenant.admin",
                "password": "Reset-Admin-Password-2026",
            }),
            None,
        )
        .await;
    let tenant_token = tenant_login["token"].as_str().unwrap().to_owned();

    rpc.mutation(
        "errorReports.report",
        json!({
            "level": "warning",
            "source": "integration-test",
            "message": "Visible to the global administrator",
            "stack": "integration stack",
            "path": "/projects/integration",
            "componentStack": "ProjectRoute",
            "metadata": { "scenario": "admin-errors" },
        }),
        Some(&tenant_token),
    )
    .await;

    let errors = rpc
        .query(
            "admin.errors.list",
            json!({ "tenant": fixture.tenant, "limit": 10 }),
            Some(&admin_token),
        )
        .await;
    assert_eq!(errors.as_array().unwrap().len(), 1);
    assert_eq!(errors[0]["tenant"], fixture.tenant);
    assert_eq!(errors[0]["message"], "Visible to the global administrator");
    assert_eq!(errors[0]["username"], "cross.tenant.admin");

    let stored_admin_state = sqlx::query_as::<_, (bool, i64, i64)>(
        r#"
        SELECT
            EXISTS (
                SELECT 1
                FROM user_role_assignments
                WHERE user_id = $1 AND role_name = ':admin'
            ),
            (SELECT COUNT(*) FROM user_sessions WHERE user_id = $1),
            (SELECT COUNT(*) FROM client_error_reports WHERE created_by_user_id = $1)
        "#,
    )
    .bind(
        sortsys_api::ids::Id::decode(created_admin["userId"].as_str().unwrap())
            .unwrap()
            .0,
    )
    .fetch_one(&fixture.tenant_pool)
    .await
    .unwrap();
    assert!(stored_admin_state.0);
    assert!(stored_admin_state.1 >= 1);
    assert_eq!(stored_admin_state.2, 1);

    rpc.mutation(
        "admin.tenants.deleteForever",
        json!({ "name": temporary_tenant }),
        Some(&admin_token),
    )
    .await;

    let master = PgPool::connect(&environment.master_dsn).await.unwrap();
    let temporary_tenant_exists =
        sqlx::query_scalar::<_, bool>("SELECT EXISTS (SELECT 1 FROM __tenants WHERE name = $1)")
            .bind(&temporary_tenant)
            .fetch_one(&master)
            .await
            .unwrap();
    assert!(!temporary_tenant_exists);
}

#[tokio::test]
async fn llm_configuration_access_chats_proposals_and_usage_use_real_postgres() {
    let Some(environment) = TestEnvironment::from_env() else {
        eprintln!("skipping network scenarios: live infrastructure is not configured");
        return;
    };

    let admin_password = env::var("TEST_ADMIN_PASSWORD")
        .expect("scripts/test-api must provide the global test admin password");
    let fixture = Fixture::create(&environment).await;
    let rpc = RpcClient::new(environment.api_base_url.clone());
    let (openai_base_url, openai_requests) = start_openai_responses_mock().await;

    let admin_login = rpc
        .mutation(
            "admin.login",
            json!({ "tenant": null, "password": admin_password }),
            None,
        )
        .await;
    let admin_token = admin_login["token"].as_str().unwrap();

    let configured = rpc
        .mutation(
            "admin.llm.providers.update",
            json!({
                "provider": "openai",
                "baseUrl": openai_base_url,
                "apiKey": "integration-secret-that-must-not-leak",
            }),
            Some(admin_token),
        )
        .await;
    assert_eq!(configured["hasApiKey"], true);

    let configured_meta = rpc
        .mutation(
            "admin.llm.providers.update",
            json!({
                "provider": "meta",
                "baseUrl": openai_base_url,
                "apiKey": "second-integration-secret-that-must-not-leak",
            }),
            Some(admin_token),
        )
        .await;
    assert_eq!(configured_meta["hasApiKey"], true);

    let provider_accounts = rpc
        .query("admin.llm.providers.list", Value::Null, Some(admin_token))
        .await;
    let provider_accounts = provider_accounts.as_array().unwrap();
    assert_eq!(provider_accounts.len(), 2);
    assert!(
        provider_accounts
            .iter()
            .any(|account| { account["provider"] == "openai" && account.get("apiKey").is_none() })
    );
    assert!(
        provider_accounts
            .iter()
            .any(|account| account["provider"] == "meta" && account.get("apiKey").is_none())
    );

    let models = rpc
        .query(
            "admin.llm.providers.models",
            json!({ "provider": "openai" }),
            Some(admin_token),
        )
        .await;
    assert_eq!(
        models,
        json!([{
            "id": "gpt-5.6-luna",
            "name": "GPT-5.6 Luna",
            "supportsImageInput": true,
        }, {
            "id": "text-only-fixture",
            "name": "Text-only fixture",
            "supportsImageInput": false,
        }])
    );

    let meta_models = rpc
        .query(
            "admin.llm.providers.models",
            json!({ "provider": "meta" }),
            Some(admin_token),
        )
        .await;
    assert_eq!(meta_models, models);

    rpc.mutation(
        "admin.llm.useCases.update",
        json!({
            "useCase": "chat",
            "provider": "openai",
            "model": "gpt-5.6-luna",
        }),
        Some(admin_token),
    )
    .await;
    rpc.expect_error(
        "admin.llm.useCases.update",
        Method::POST,
        json!({
            "useCase": "documentImport",
            "provider": "meta",
            "model": "gpt-5.6-luna",
        }),
        Some(admin_token),
        "BAD_REQUEST",
    )
    .await;

    for model in ["text-only-fixture", "unavailable-fixture"] {
        rpc.expect_error(
            "admin.llm.useCases.update",
            Method::POST,
            json!({
                "useCase": "documentImport",
                "provider": "openai",
                "model": model,
            }),
            Some(admin_token),
            "PRECONDITION_FAILED",
        )
        .await;
    }

    rpc.mutation(
        "admin.llm.providers.update",
        json!({
            "provider": "anthropic",
            "baseUrl": openai_base_url,
            "apiKey": "anthropic-integration-fixture",
        }),
        Some(admin_token),
    )
    .await;
    let anthropic_models = rpc
        .query(
            "admin.llm.providers.models",
            json!({ "provider": "anthropic" }),
            Some(admin_token),
        )
        .await;
    assert_eq!(
        anthropic_models,
        json!([{
            "id": "claude-integration-fixture",
            "name": "Claude integration fixture",
            "supportsImageInput": true,
        }])
    );
    rpc.mutation(
        "admin.llm.useCases.update",
        json!({
            "useCase": "documentImport",
            "provider": "anthropic",
            "model": "claude-integration-fixture",
        }),
        Some(admin_token),
    )
    .await;

    rpc.expect_error(
        "admin.llm.useCases.update",
        Method::POST,
        json!({
            "useCase": "onlyoffice",
            "provider": "openai",
            "model": "gpt-5.6-luna",
        }),
        Some(admin_token),
        "BAD_REQUEST",
    )
    .await;

    let use_cases = rpc
        .query("admin.llm.useCases.list", Value::Null, Some(admin_token))
        .await;
    assert_eq!(use_cases.as_array().unwrap().len(), 2);
    assert!(use_cases.as_array().unwrap().iter().any(|settings| {
        settings["useCase"] == "chat"
            && settings["provider"] == "openai"
            && settings["model"] == "gpt-5.6-luna"
    }));
    assert!(use_cases.as_array().unwrap().iter().any(|settings| {
        settings["useCase"] == "documentImport"
            && settings["provider"] == "anthropic"
            && settings["model"] == "claude-integration-fixture"
    }));

    let public_settings = rpc
        .query("admin.llm.settings.get", Value::Null, Some(admin_token))
        .await;
    assert!(public_settings.get("apiKey").is_none());
    assert_eq!(public_settings["model"], "gpt-5.6-luna");

    let public_scan_settings = rpc
        .query("admin.llm.scanSettings.get", Value::Null, Some(admin_token))
        .await;
    assert!(public_scan_settings.get("apiKey").is_none());
    assert_eq!(public_scan_settings["model"], "claude-integration-fixture");
    assert_eq!(public_scan_settings["provider"], "anthropic");

    // The remaining scan scenarios use the OpenAI Responses mock. Switching
    // only this use case also verifies that the chat assignment stays intact.
    rpc.mutation(
        "admin.llm.useCases.update",
        json!({
            "useCase": "documentImport",
            "provider": "openai",
            "model": "gpt-5.6-luna",
        }),
        Some(admin_token),
    )
    .await;

    let tenants = rpc
        .query("admin.llm.tenants.list", Value::Null, Some(admin_token))
        .await;
    assert!(
        tenants
            .as_array()
            .unwrap()
            .iter()
            .any(|row| { row["name"] == fixture.tenant && row["enabled"] == false })
    );

    rpc.mutation(
        "admin.llm.tenants.update",
        json!({
            "name": fixture.tenant,
            "enabled": true,
            "monthlyTokenQuota": 50_000,
        }),
        Some(admin_token),
    )
    .await;

    let login = rpc
        .mutation(
            "auth.login",
            json!({
                "tenant": fixture.tenant,
                "username": fixture.admin_username,
                "password": fixture.admin_password,
            }),
            None,
        )
        .await;
    let token = login["token"].as_str().unwrap();

    for (method, path) in [
        (Method::GET, "plugin/config.json"),
        (Method::GET, "plugin/index.html"),
        (Method::GET, "plugin/bridge.js"),
        (Method::GET, "v1/models"),
        (Method::POST, "v1/chat/completions"),
    ] {
        let response = rpc
            .http
            .request(
                method,
                format!("{}/internal/onlyoffice/ai/{path}", rpc.base_url),
            )
            .bearer_auth(token)
            .json(&json!({}))
            .send()
            .await
            .unwrap();
        let body: Value = response.json().await.unwrap();

        assert_eq!(body["error"]["json"]["data"]["code"], "NOT_FOUND");
    }

    let scan_product_id: i64 = sqlx::query_scalar(
        r#"
        INSERT INTO products (
          custom_id,
          name,
          brand,
          description,
          base_unit,
          other_units
        )
        VALUES (
          99101,
          'Kalkzementputz MEP-it',
          'Knauf',
          'Mineralischer Maschinenputz',
          'kg',
          '{"Sack": 25}'::JSONB
        )
        RETURNING id
        "#,
    )
    .fetch_one(&fixture.tenant_pool)
    .await
    .unwrap();

    let perlfix_id: i64 = sqlx::query_scalar(
        r#"
        INSERT INTO products (
          custom_id, name, brand, description, base_unit, other_units
        )
        VALUES (
          99102, 'Perlfix', 'Knauf', 'Ansetzgips 30 kg', 'kg',
          '{"Sack": 30, "Palette": 1200}'::JSONB
        )
        RETURNING id
        "#,
    )
    .fetch_one(&fixture.tenant_pool)
    .await
    .unwrap();
    sqlx::query(
        r#"
        INSERT INTO products (custom_id, name, brand, base_unit, other_units)
        VALUES (99103, 'Maxit IP 15 E', 'Maxit', 'kg', '{"Sack": 30}'::JSONB)
        "#,
    )
    .execute(&fixture.tenant_pool)
    .await
    .unwrap();

    let scan_bytes = include_bytes!("fixtures/delivery-note-ocr.png").to_vec();
    let upload = rpc
        .mutation(
            "deliveryNotes.scan.createUpload",
            json!({
                "fileName": "handschriftlicher-lieferschein.png",
                "mimeType": "image/png",
                "sizeBytes": scan_bytes.len(),
            }),
            Some(token),
        )
        .await;
    let upload_response = Client::new()
        .put(upload["uploadUrl"].as_str().unwrap())
        .header("content-type", "image/png")
        .body(scan_bytes.to_vec())
        .send()
        .await
        .unwrap();
    assert!(upload_response.status().is_success());

    let pdf_bytes = include_bytes!("../../test-files/blank.pdf").to_vec();
    let pdf_upload = rpc
        .mutation(
            "deliveryNotes.scan.createUpload",
            json!({
                "fileName": "lieferschein-seite-2.pdf",
                "mimeType": "application/pdf",
                "sizeBytes": pdf_bytes.len(),
            }),
            Some(token),
        )
        .await;
    let pdf_upload_response = Client::new()
        .put(pdf_upload["uploadUrl"].as_str().unwrap())
        .header("content-type", "application/pdf")
        .body(pdf_bytes.clone())
        .send()
        .await
        .unwrap();
    assert!(pdf_upload_response.status().is_success());

    let scan_document = json!({
        "objectKey": upload["objectKey"],
        "fileName": "handschriftlicher-lieferschein.png",
        "mimeType": "image/png",
        "sizeBytes": scan_bytes.len(),
    });
    let pdf_document = json!({
        "objectKey": pdf_upload["objectKey"],
        "fileName": "lieferschein-seite-2.pdf",
        "mimeType": "application/pdf",
        "sizeBytes": pdf_bytes.len(),
    });
    let scan_job = rpc
        .mutation(
            "deliveryNotes.scan.start",
            json!({ "documents": [scan_document, pdf_document] }),
            Some(token),
        )
        .await;
    let scan_id = scan_job["scanId"].as_str().unwrap();
    let decoded_scan_id = Id::decode(scan_id).unwrap().0;
    let master = PgPool::connect(&environment.master_dsn).await.unwrap();
    let scan_deadline = tokio::time::Instant::now() + Duration::from_secs(30);

    // Observe PostgreSQL directly: no browser request is needed to advance the scan.
    loop {
        let state = sqlx::query_scalar::<_, String>(
            "SELECT state FROM __delivery_note_scans WHERE id = $1",
        )
        .bind(decoded_scan_id)
        .fetch_one(&master)
        .await
        .unwrap();

        if state == "completed" {
            break;
        }

        assert!(matches!(state.as_str(), "queued" | "ocr" | "matching"));
        assert!(
            tokio::time::Instant::now() < scan_deadline,
            "delivery-note scan did not finish in the background"
        );
        sleep(Duration::from_millis(100)).await;
    }

    let status = rpc
        .query(
            "deliveryNotes.scan.status",
            json!({ "scanId": scan_id }),
            Some(token),
        )
        .await;
    assert_eq!(status["state"], "completed");

    let scan_history = rpc
        .query("deliveryNotes.scan.list", Value::Null, Some(token))
        .await;
    let history_entry = scan_history
        .as_array()
        .unwrap()
        .iter()
        .find(|entry| entry["id"] == scan_id)
        .expect("completed scan should remain in the user history");
    assert_eq!(
        history_entry["fileName"],
        "handschriftlicher-lieferschein.png"
    );
    assert_eq!(history_entry["fileNames"].as_array().unwrap().len(), 2);
    assert_eq!(history_entry["state"], "completed");
    assert_eq!(history_entry["documentType"], "deliveryNote");

    let parsed_scan = rpc
        .mutation(
            "deliveryNotes.scan.complete",
            json!({ "scanId": scan_id }),
            Some(token),
        )
        .await;

    assert_eq!(parsed_scan["documentType"], "deliveryNote");
    let parsed_scan = &parsed_scan["deliveryNote"];
    assert_eq!(parsed_scan["supplier"], "Baustoffhandel Muster");
    assert_eq!(
        parsed_scan["records"][0]["productId"],
        Id(scan_product_id).encode()
    );
    assert_eq!(parsed_scan["records"][0]["displayQuantity"], 2.0);
    assert_eq!(parsed_scan["records"][0]["quantity"], 50.0);
    assert_eq!(parsed_scan["records"][0]["unit"], "Sack");
    assert_eq!(parsed_scan["records"][0]["baseUnit"], "kg");
    assert_eq!(parsed_scan["specialRecords"][0]["name"], "Handschuhe");
    assert_eq!(parsed_scan["specialRecords"][0]["unit"], "Paar");

    let scan_requests = openai_requests.lock().await;
    assert_eq!(scan_requests.len(), 2);
    assert_eq!(scan_requests[0]["text"]["format"]["name"], "document_scan");
    assert_eq!(scan_requests[0]["service_tier"], "fast");
    assert!(
        scan_requests[0]["instructions"]
            .as_str()
            .unwrap()
            .contains("human-readable values in German")
    );
    let scan_content = scan_requests[0]["input"][0]["content"].as_array().unwrap();
    assert!(scan_content.iter().any(|item| item["type"] == "input_file"));

    let transcript = scan_content
        .iter()
        .find(|item| item["type"] == "input_text")
        .and_then(|item| item["text"].as_str())
        .unwrap();
    assert!(transcript.contains("2 Sack Kalkzementputz MEP-it"));
    assert!(transcript.contains("handschriftlicher-lieferschein.png"));
    assert!(transcript.contains("lieferschein-seite-2.pdf"));
    assert!(transcript.contains("Original attached: true"));
    let product_search_output = last_mcp_output(&scan_requests[1]);
    assert_eq!(product_search_output["records"][0]["baseUnit"], "kg");
    assert_eq!(
        product_search_output["records"][0]["otherUnits"]["Sack"],
        25
    );
    drop(scan_requests);

    let price_upload = rpc
        .mutation(
            "deliveryNotes.scan.createUpload",
            json!({
                "fileName": "preisliste-september.png",
                "mimeType": "image/png",
                "sizeBytes": scan_bytes.len(),
            }),
            Some(token),
        )
        .await;
    let upload_response = Client::new()
        .put(price_upload["uploadUrl"].as_str().unwrap())
        .header("content-type", "image/png")
        .body(scan_bytes.to_vec())
        .send()
        .await
        .unwrap();
    assert!(upload_response.status().is_success());

    let parsed_prices = rpc
        .mutation(
            "deliveryNotes.scan.parse",
            json!({
                "objectKey": price_upload["objectKey"],
                "fileName": "preisliste-september.png",
                "mimeType": "image/png",
                "sizeBytes": scan_bytes.len(),
            }),
            Some(token),
        )
        .await;
    assert_eq!(parsed_prices["documentType"], "priceList");
    let prices = &parsed_prices["priceList"];
    assert_eq!(prices["supplier"], "Baustoffhandel Muster");
    assert_eq!(prices["rows"][0]["productId"], Id(scan_product_id).encode());
    assert_eq!(prices["rows"][0]["pricePerBaseUnit"], 0.5);
    assert_eq!(prices["rows"][1]["productId"], Value::Null);
    assert_eq!(prices["rows"][1]["productName"], "Arbeitshandschuhe, Paar");
    assert_eq!(prices["rows"][2]["productId"], Id(perlfix_id).encode());
    assert_eq!(prices["rows"][2]["baseUnit"], "kg");
    assert!((prices["rows"][2]["pricePerBaseUnit"].as_f64().unwrap() - 0.28).abs() < 1e-9);
    assert_eq!(prices["rows"][3]["productId"], Value::Null);
    assert_eq!(prices["rows"][3]["otherUnits"]["Sack"].as_f64(), Some(30.0));
    assert_eq!(
        prices["rows"][3]["otherUnits"]["Palette"].as_f64(),
        Some(1200.0)
    );
    assert!((prices["rows"][3]["pricePerBaseUnit"].as_f64().unwrap() - 0.5).abs() < 1e-9);
    assert_eq!(prices["rows"][4]["productId"], Value::Null);
    assert_eq!(prices["rows"][4]["productName"], "Maxit IP 18 E");
    assert_eq!(prices["rows"][4]["brand"], "Maxit");
    assert!((prices["rows"][4]["pricePerBaseUnit"].as_f64().unwrap() - 0.243).abs() < 1e-9);

    let vendor = rpc
        .mutation(
            "products.vendors.create",
            json!({
                "name": "Baustoffhandel Muster",
                "description": null,
            }),
            Some(token),
        )
        .await;
    let vendor_id = vendor["id"].as_str().unwrap();
    let imported = rpc
        .mutation(
            "products.priceImports.apply",
            json!({
                "vendorId": vendor_id,
                "effectiveAt": "2026-09-01T10:00:00.000Z",
                "isRealPurchase": false,
                "rows": prices["rows"].as_array().unwrap().iter().map(|row| json!({
                    "productId": row["productId"],
                    "productName": row["productName"],
                    "brand": row["brand"],
                    "description": row["description"],
                    "baseUnit": row["baseUnit"],
                    "otherUnits": row["otherUnits"],
                    "pricePerBaseUnit": row["pricePerBaseUnit"],
                    "comment": row["comment"],
                })).collect::<Vec<_>>(),
            }),
            Some(token),
        )
        .await;
    assert_eq!(imported["createdProducts"], 3);
    assert_eq!(imported["createdPriceRecords"], 5);

    let imported_product_count: i64 =
        sqlx::query_scalar("SELECT COUNT(*) FROM products WHERE name = 'Arbeitshandschuhe, Paar'")
            .fetch_one(&fixture.tenant_pool)
            .await
            .unwrap();
    assert_eq!(imported_product_count, 1);

    let imported_price_count: i64 =
        sqlx::query_scalar("SELECT COUNT(*) FROM product_price_records WHERE vendor_id = $1")
            .bind(Id::decode(vendor_id).unwrap().0)
            .fetch_one(&fixture.tenant_pool)
            .await
            .unwrap();
    assert_eq!(imported_price_count, 5);
    let maxit_net_price: f64 = sqlx::query_scalar(
        r#"
        SELECT price.price
        FROM product_price_records AS price
        JOIN products AS product ON product.id = price.product_id
        WHERE product.name = 'Maxit IP 18 E'
          AND price.vendor_id = $1
        "#,
    )
    .bind(Id::decode(vendor_id).unwrap().0)
    .fetch_one(&fixture.tenant_pool)
    .await
    .unwrap();
    assert!((maxit_net_price - 0.243).abs() < 1e-9);

    let created: (Option<String>, Option<String>, String, sqlx::types::Json<Value>) =
        sqlx::query_as(
            "SELECT brand, description, base_unit, other_units FROM products WHERE name = 'Schnellspachtel X30'",
        )
        .fetch_one(&fixture.tenant_pool)
        .await
        .unwrap();
    assert_eq!(created.0.as_deref(), Some("Knauf"));
    assert_eq!(created.1.as_deref(), Some("Spachtelmasse, 30 kg"));
    assert_eq!(created.2, "kg");
    assert_eq!(created.3.0["Sack"].as_f64(), Some(30.0));
    assert_eq!(created.3.0["Palette"].as_f64(), Some(1200.0));

    // The remaining chat assertions intentionally use their historical request
    // indexes. The price-list scan has already been asserted independently.
    let mut requests = openai_requests.lock().await;
    assert_eq!(requests.len(), 4);
    requests.truncate(2);
    drop(requests);

    let status = rpc.query("llm.status", Value::Null, Some(token)).await;
    assert_eq!(status["available"], true);
    assert_eq!(status["scanProviderConfigured"], true);
    assert_eq!(status["monthlyTokenQuota"], 50_000);

    let chat = rpc
        .mutation("llm.chats.create", json!({}), Some(token))
        .await;
    let chat_id = chat["id"].as_str().unwrap();
    let chat_id_sql = Id::decode(chat_id).unwrap().0;

    let chat_id_default: Option<String> = sqlx::query_scalar(
        r#"
        SELECT column_default
        FROM information_schema.columns
        WHERE table_schema = 'public'
          AND table_name = 'llm_chats'
          AND column_name = 'id'
        "#,
    )
    .fetch_one(&fixture.tenant_pool)
    .await
    .unwrap();

    assert_eq!(chat_id_default.as_deref(), Some("id64()"));
    assert!(chat_id_sql > 0);

    let chats = rpc.query("llm.chats.list", Value::Null, Some(token)).await;
    assert!(
        chats
            .as_array()
            .unwrap()
            .iter()
            .any(|row| row["id"] == chat_id)
    );

    let chat_detail = rpc
        .query("llm.chats.get", json!({ "chatId": chat_id }), Some(token))
        .await;
    assert_eq!(chat_detail["messages"].as_array().unwrap().len(), 0);

    let cost_project = rpc
        .mutation(
            "projects.create",
            json!({
                "title": "Sanierung Verwaltungsgebäude – Kostenprüfung",
                "address": {
                    "streetAddress": "Prüfstraße 12",
                    "zip": "90402",
                    "city": "Nürnberg",
                    "country": "Deutschland"
                }
            }),
            Some(token),
        )
        .await;
    let cost_project_id = cost_project["id"].clone();
    let admin_user_id: i64 = sqlx::query_scalar("SELECT id FROM users WHERE username = $1")
        .bind(&fixture.admin_username)
        .fetch_one(&fixture.tenant_pool)
        .await
        .unwrap();

    rpc.mutation(
        "projects.costs.entries.create",
        json!({
            "projectId": cost_project_id,
            "type": "offer",
            "amount": 12_500,
            "comment": "Beauftragtes Nettoangebot"
        }),
        Some(token),
    )
    .await;
    rpc.mutation(
        "projects.costs.entries.create",
        json!({
            "projectId": cost_project_id,
            "type": "invoice",
            "amount": 6_800,
            "comment": "Bisherige Nettorechnung"
        }),
        Some(token),
    )
    .await;
    rpc.mutation(
        "projects.dailyReports.create",
        json!({
            "projectId": cost_project_id,
            "day": "2026-08-20T00:00:00.000+02:00",
            "summary": "Untergrund vorbereitet und erste Flächen beschichtet.",
            "workHours": [{
                "userId": Id(admin_user_id).encode(),
                "hours": 7.5,
                "costPerHour": 42,
                "contractType": "internal"
            }]
        }),
        Some(token),
    )
    .await;

    let completed_chat = rpc
        .mutation(
            "llm.messages.send",
            json!({
                "chatId": chat_id,
                "content": "Wie ist der aktuelle Kostenstand der Projekte?"
            }),
            Some(token),
        )
        .await;
    assert_eq!(
        completed_chat["messages"]
            .as_array()
            .unwrap()
            .last()
            .unwrap()["content"],
        "Die aktuelle Projektkostenübersicht wurde geladen."
    );

    let requests = openai_requests.lock().await;
    assert_eq!(requests.len(), 4);
    assert_eq!(requests[2]["model"], "gpt-5.6-luna");
    assert_eq!(requests[2]["max_output_tokens"], 1200);
    assert!(requests[2].get("messages").is_none());
    assert!(requests[2].get("reasoning_effort").is_none());
    assert!(
        requests[2]["instructions"]
            .as_str()
            .unwrap()
            .contains("Ressource project_costs")
    );
    assert!(requests[2]["tools"].as_array().unwrap().iter().any(|tool| {
        tool["type"] == "mcp"
            && tool["server_label"] == "sortsys"
            && tool.get("parameters").is_none()
    }));

    let tool_output = requests[3]["input"]
        .as_array()
        .unwrap()
        .iter()
        .find(|item| item["type"] == "mcp_tool_result")
        .and_then(|item| item["output"].as_str())
        .map(|output| serde_json::from_str::<Value>(output).unwrap())
        .expect("the second MCP model turn must contain the project-cost tool result");
    assert_eq!(tool_output["amountsAreNet"], true);
    assert_eq!(tool_output["scope"], "activeProjects");
    assert!(tool_output["projectCount"].as_u64().unwrap() > 0);
    assert!(tool_output["totals"]["costs"].as_f64().unwrap() > 0.0);
    assert!(!tool_output["records"].as_array().unwrap().is_empty());
    drop(requests);

    let proposed_chat = rpc
        .mutation(
            "llm.messages.send",
            json!({
                "chatId": chat_id,
                "content": "Lege das Projekt „Test Projekt LLM“ mit der Adresse „Musterstr. 42, Musterstadt“ an.",
                "locale": "de"
            }),
            Some(token),
        )
        .await;
    assert_eq!(
        proposed_chat["messages"]
            .as_array()
            .unwrap()
            .last()
            .unwrap()["content"],
        ""
    );
    let proposal = proposed_chat["proposals"]
        .as_array()
        .unwrap()
        .last()
        .expect("the schema-backed proposal must be persisted");
    assert_eq!(proposal["operations"][0]["path"], "projects.create");
    assert_eq!(
        proposal["operations"][0]["input"],
        json!({
            "title": "Test Projekt LLM",
            "address": {
                "streetAddress": "Musterstr. 42",
                "city": "Musterstadt"
            }
        })
    );

    let requests = openai_requests.lock().await;
    assert_eq!(requests.len(), 8);

    let schema = last_mcp_output(&requests[5]);
    assert_eq!(schema["path"], "projects.create");
    assert_eq!(schema["kind"], "mutation");
    assert_eq!(
        schema["inputSchema"]["properties"]["address"]["anyOf"][1]["type"],
        "object"
    );
    assert_eq!(
        schema["inputSchema"]["properties"]["address"]["anyOf"][1]["required"],
        json!(["city", "streetAddress"])
    );
    assert!(
        schema["inputType"]
            .as_str()
            .unwrap()
            .contains("title: string")
    );
    assert!(
        !schema["inputType"]
            .as_str()
            .unwrap()
            .contains("name: string")
    );

    let validation_error = last_mcp_output(&requests[6]);
    assert_eq!(validation_error["error"]["code"], "BAD_REQUEST");
    assert!(
        validation_error["error"]["message"]
            .as_str()
            .unwrap()
            .contains("input.address must be an object")
    );

    let proposal_result = last_mcp_output(&requests[7]);
    assert!(proposal_result["proposalId"].is_string());
    drop(requests);

    let declined_proposal_id = proposal["id"].as_str().unwrap().to_owned();
    rpc.mutation(
        "llm.proposals.review",
        json!({
            "proposalId": declined_proposal_id,
            "decision": "decline",
            "comment": null,
        }),
        Some(token),
    )
    .await;

    let reloaded_chat = rpc
        .query("llm.chats.get", json!({ "chatId": chat_id }), Some(token))
        .await;
    let declined_proposal = reloaded_chat["proposals"]
        .as_array()
        .unwrap()
        .iter()
        .find(|candidate| candidate["id"] == declined_proposal_id)
        .expect("declined proposals must remain in the persisted chat history");
    assert_eq!(declined_proposal["status"], "declined");
    assert!(declined_proposal["assistantMessageId"].is_string());

    let tobias_id: i64 = sqlx::query_scalar(
        r#"
        INSERT INTO users (username, first_name, last_name, password)
        VALUES ('tobias.schneider', 'Tobias', 'Schneider', 'nicht-zum-anmelden')
        RETURNING id
        "#,
    )
    .fetch_one(&fixture.tenant_pool)
    .await
    .unwrap();
    let assigned_tool_id: i64 = sqlx::query_scalar(
        r#"
        INSERT INTO tools (custom_id, brand, category, label)
        VALUES (9851, 'Bosch Professional', 'Bohrhammer', 'GBH 18V-26')
        RETURNING id
        "#,
    )
    .fetch_one(&fixture.tenant_pool)
    .await
    .unwrap();

    sqlx::query(
        r#"
        INSERT INTO tool_trackings (
          tool_id,
          responsible_user_id,
          started_by_user_id,
          comment
        )
        VALUES ($1, $2, $3, 'Ausgabe für Baustelleneinsatz')
        "#,
    )
    .bind(assigned_tool_id)
    .bind(tobias_id)
    .bind(fixture.user_id)
    .execute(&fixture.tenant_pool)
    .await
    .unwrap();

    let tracking_chat = rpc
        .mutation(
            "llm.messages.send",
            json!({
                "chatId": chat_id,
                "content": "Welches Werkzeug hat Tobias Schneider aktuell?"
            }),
            Some(token),
        )
        .await;
    assert_eq!(
        tracking_chat["messages"]
            .as_array()
            .unwrap()
            .last()
            .unwrap()["content"],
        "Tobias Schneider hat aktuell den Bohrhammer GBH 18V-26 von Bosch Professional."
    );

    let requests = openai_requests.lock().await;
    assert_eq!(requests.len(), 10);
    let tracking_output = last_mcp_output(&requests[9]);
    assert_eq!(
        tracking_output["records"][0]["responsible_first_name"],
        "Tobias"
    );
    assert_eq!(
        tracking_output["records"][0]["responsible_last_name"],
        "Schneider"
    );
    assert_eq!(
        tracking_output["records"][0]["tool_brand"],
        "Bosch Professional"
    );
    assert_eq!(tracking_output["records"][0]["tool_label"], "GBH 18V-26");
    drop(requests);
    rpc.mutation(
        "tools.inventories.create",
        json!({
            "toolId": Id(assigned_tool_id).encode(),
            "comment": "Inventurprüfung durch Integrationstest"
        }),
        Some(token),
    )
    .await;

    let inventory_chat = rpc
        .mutation(
            "llm.messages.send",
            json!({
                "chatId": chat_id,
                "content": "Wurde der Bosch-Bohrhammer in den letzten 30 Tagen inventarisiert?"
            }),
            Some(token),
        )
        .await;
    assert_eq!(
        inventory_chat["messages"]
            .as_array()
            .unwrap()
            .last()
            .unwrap()["content"],
        "Der Bosch-Bohrhammer wurde innerhalb der letzten 30 Tage inventarisiert."
    );

    let requests = openai_requests.lock().await;
    assert_eq!(requests.len(), 12);
    let inventory_output = last_mcp_output(&requests[11]);
    assert_eq!(inventory_output["days"], 30);
    assert_eq!(inventory_output["hadInventory"], true);
    assert_eq!(
        inventory_output["records"][0]["tool_brand"],
        "Bosch Professional"
    );
    assert_eq!(
        inventory_output["records"][0]["last_inventory_comment"],
        "Inventurprüfung durch Integrationstest"
    );
    drop(requests);

    for (cost_type, relative_factor, constant) in
        [("fgk", 0.15, 12.0), ("mgk", 0.08, 5.0), ("ngk", 0.04, 3.0)]
    {
        rpc.mutation(
            "settings.costs.set",
            json!({
                "type": cost_type,
                "effectiveAt": "2026-08-25T00:00:00.000+02:00",
                "relativeFactor": relative_factor,
                "constant": constant
            }),
            Some(token),
        )
        .await;
    }

    let common_costs_chat = rpc
        .mutation(
            "llm.messages.send",
            json!({
                "chatId": chat_id,
                "content": "Wie hoch sind die aktuellen Gemeinkosten?"
            }),
            Some(token),
        )
        .await;
    assert_eq!(
        common_costs_chat["messages"]
            .as_array()
            .unwrap()
            .last()
            .unwrap()["content"],
        "Die aktuellen Gemeinkosten wurden aus den Mandanteneinstellungen geladen."
    );

    let requests = openai_requests.lock().await;
    assert_eq!(requests.len(), 16);

    let catalog_output = last_mcp_output(&requests[13]);
    assert!(
        catalog_output["procedures"]
            .as_array()
            .unwrap()
            .iter()
            .any(|procedure| procedure["path"] == "settings.costs.get")
    );

    let common_cost_schema = last_mcp_output(&requests[14]);
    assert_eq!(common_cost_schema["path"], "settings.costs.get");
    assert_eq!(common_cost_schema["kind"], "query");

    let common_cost_output = last_mcp_output(&requests[15]);
    assert_eq!(common_cost_output["path"], "settings.costs.get");
    assert_eq!(common_cost_output["data"]["fgk"]["relativeFactor"], 0.15);
    assert_eq!(common_cost_output["data"]["fgk"]["constant"], 12.0);
    assert_eq!(common_cost_output["data"]["mgk"]["relativeFactor"], 0.08);
    assert_eq!(common_cost_output["data"]["mgk"]["constant"], 5.0);
    assert_eq!(common_cost_output["data"]["ngk"]["relativeFactor"], 0.04);
    assert_eq!(common_cost_output["data"]["ngk"]["constant"], 3.0);
    drop(requests);

    // Keep covering failed provider requests and their quota records separately.
    rpc.mutation(
        "admin.llm.settings.update",
        json!({
            "provider": "openai",
            "model": "integration-unavailable-model",
            "baseUrl": "http://127.0.0.1:9",
            "apiKey": "integration-secret-that-must-not-leak",
        }),
        Some(admin_token),
    )
    .await;
    rpc.expect_error(
        "llm.messages.send",
        Method::POST,
        json!({ "chatId": chat_id, "content": "Zeige meine Projekte." }),
        Some(token),
        "INTERNAL_SERVER_ERROR",
    )
    .await;

    let proposal_id: i64 = sqlx::query_scalar(
        r#"
        INSERT INTO llm_change_proposals (
          chat_id,
          title,
          summary,
          operations
        )
        VALUES (
          $1,
          'Projekt anlegen',
          'Legt ein Projekt über die normale Benutzer-API an.',
          '[{"path":"projects.create","input":{"title":"Prüfprojekt"},"description":"Projekt anlegen"}]'::JSONB
        )
        RETURNING id
        "#,
    )
    .bind(chat_id_sql)
    .fetch_one(&fixture.tenant_pool)
    .await
    .unwrap();

    rpc.mutation(
        "llm.proposals.review",
        json!({
            "proposalId": Id(proposal_id).encode(),
            "decision": "requestRevision",
            "comment": "Bitte eine Adresse ergänzen.",
        }),
        Some(token),
    )
    .await;

    let reviewed_status: String =
        sqlx::query_scalar("SELECT status FROM llm_change_proposals WHERE id = $1")
            .bind(proposal_id)
            .fetch_one(&fixture.tenant_pool)
            .await
            .unwrap();
    assert_eq!(reviewed_status, "revision_requested");

    let accepted_proposal_id: i64 = sqlx::query_scalar(
        r#"
        INSERT INTO llm_change_proposals (
          chat_id,
          title,
          summary,
          operations
        )
        VALUES (
          $1,
          'Projekt anlegen',
          'Vorschau für einen Schreibvorgang im Benutzerkontext.',
          '[{"path":"projects.create","input":{"title":"LLM Prüfprojekt"},"description":"Projekt anlegen"}]'::JSONB
        )
        RETURNING id
        "#,
    )
    .bind(chat_id_sql)
    .fetch_one(&fixture.tenant_pool)
    .await
    .unwrap();

    // This mirrors the browser's accept flow: execute the ordinary mutation
    // with the user's token first, then mark the preview as accepted.
    let created_project = rpc
        .mutation(
            "projects.create",
            json!({ "title": "LLM Prüfprojekt" }),
            Some(token),
        )
        .await;
    let created_project = rpc
        .query(
            "projects.get",
            json!({ "id": created_project["id"] }),
            Some(token),
        )
        .await;
    assert_eq!(created_project["title"], "LLM Prüfprojekt");

    rpc.mutation(
        "llm.proposals.review",
        json!({
            "proposalId": Id(accepted_proposal_id).encode(),
            "decision": "accept",
            "comment": null,
            "executionResults": [{
                "path": "projects.create",
                "output": { "id": created_project["id"] }
            }],
        }),
        Some(token),
    )
    .await;

    let accepted_status: String =
        sqlx::query_scalar("SELECT status FROM llm_change_proposals WHERE id = $1")
            .bind(accepted_proposal_id)
            .fetch_one(&fixture.tenant_pool)
            .await
            .unwrap();
    assert_eq!(accepted_status, "accepted");

    let execution_results: Value =
        sqlx::query_scalar("SELECT execution_results FROM llm_change_proposals WHERE id = $1")
            .bind(accepted_proposal_id)
            .fetch_one(&fixture.tenant_pool)
            .await
            .unwrap();
    assert_eq!(execution_results[0]["path"], "projects.create");
    assert_eq!(execution_results[0]["output"]["id"], created_project["id"]);

    let tenant_usage = rpc.query("llm.admin.usage", Value::Null, Some(token)).await;
    assert!(tenant_usage.as_array().unwrap().iter().any(|row| {
        row["provider"] == "openai"
            && row["model"] == "gpt-5.6-luna"
            && row["purpose"] == "chat"
            && row["requestCount"] == 5
            && row["failedRequests"] == 0
    }));
    assert!(tenant_usage.as_array().unwrap().iter().any(|row| {
        row["provider"] == "openai"
            && row["model"] == "gpt-5.6-luna"
            && row["purpose"] == "delivery_note_scan"
            && row["requestCount"] == 2
            && row["failedRequests"] == 0
    }));
    assert!(tenant_usage.as_array().unwrap().iter().any(|row| {
        row["provider"] == "openai"
            && row["model"] == "integration-unavailable-model"
            && row["purpose"] == "chat"
            && row["failedRequests"] == 1
    }));

    let global_usage = rpc
        .query("admin.llm.usage", Value::Null, Some(admin_token))
        .await;
    assert!(
        global_usage
            .as_array()
            .unwrap()
            .iter()
            .any(|row| { row["tenant"] == fixture.tenant && row["failedRequests"] == 1 })
    );

    rpc.mutation(
        "admin.llm.settings.update",
        json!({
            "provider": "openai",
            "model": "gpt-5.6-luna",
            "baseUrl": openai_base_url,
            "apiKey": "integration-secret-that-must-not-leak",
        }),
        Some(admin_token),
    )
    .await;
    sqlx::query(
        r#"
        INSERT INTO products (custom_id, name, brand, description, base_unit, other_units)
        VALUES (
          (SELECT COALESCE(MAX(custom_id), 0) + 1 FROM products),
          'MIP-02F',
          'Mipa',
          'Feinspachtel',
          'kg',
          '{}'::JSONB
        )
        "#,
    )
    .execute(&fixture.tenant_pool)
    .await
    .unwrap();

    let fuzzy_product_chat = rpc
        .mutation(
            "llm.messages.send",
            json!({
                "chatId": chat_id,
                "content": "Finde das Produkt Mip 02f."
            }),
            Some(token),
        )
        .await;
    assert_eq!(
        fuzzy_product_chat["messages"]
            .as_array()
            .unwrap()
            .last()
            .unwrap()["content"],
        "Das Katalogprodukt MIP-02F wurde gefunden."
    );

    let requests = openai_requests.lock().await;
    let fuzzy_product_output = last_mcp_output(requests.last().unwrap());
    assert_eq!(fuzzy_product_output["records"][0]["name"], "MIP-02F");
    assert_eq!(fuzzy_product_output["records"][0]["baseUnit"], "kg");
    drop(requests);

    let last_assistant_message_id: i64 = sqlx::query_scalar(
        r#"
        SELECT id
        FROM llm_messages
        WHERE chat_id = $1
          AND role = 'assistant'
        ORDER BY created_at DESC, id DESC
        LIMIT 1
        "#,
    )
    .bind(chat_id_sql)
    .fetch_one(&fixture.tenant_pool)
    .await
    .unwrap();
    let continued_proposal_id: i64 = sqlx::query_scalar(
        r#"
        INSERT INTO llm_change_proposals (
          chat_id,
          assistant_message_id,
          title,
          summary,
          operations
        )
        VALUES (
          $1,
          $2,
          'Ersten Schritt ausführen',
          'Danach ist noch ein Folgeauftrag offen.',
          '[{"path":"projects.create","input":{"title":"Mehrschritt-Projekt"},"description":"Projekt anlegen"}]'::JSONB
        )
        RETURNING id
        "#,
    )
    .bind(chat_id_sql)
    .bind(last_assistant_message_id)
    .fetch_one(&fixture.tenant_pool)
    .await
    .unwrap();

    rpc.mutation(
        "llm.proposals.review",
        json!({
            "proposalId": Id(continued_proposal_id).encode(),
            "decision": "accept",
            "comment": null,
            "executionResults": [{
                "path": "projects.create",
                "output": { "id": created_project["id"] }
            }],
            "continueConversation": true
        }),
        Some(token),
    )
    .await;

    let continued_chat = rpc
        .query("llm.chats.get", json!({ "chatId": chat_id }), Some(token))
        .await;
    assert_eq!(
        continued_chat["messages"]
            .as_array()
            .unwrap()
            .last()
            .unwrap()["content"],
        "Der offene Folgeauftrag wird jetzt fortgesetzt."
    );

    let requests = openai_requests.lock().await;
    let continuation_request = requests.last().unwrap();
    assert!(
        continuation_request["input"]
            .as_array()
            .unwrap()
            .iter()
            .any(|turn| {
                turn["role"] == "assistant"
                    && turn["content"]
                        .as_str()
                        .is_some_and(|content| content.contains("<trusted-proposal-result>"))
            })
    );
    drop(requests);

    documents::verify(&rpc, &fixture, token, &openai_requests).await;
    openrouter::verify(&rpc, &fixture, admin_token, token, scan_product_id).await;

    rpc.mutation(
        "llm.chats.delete",
        json!({ "chatId": chat_id }),
        Some(token),
    )
    .await;
}

async fn age_automatic_backup_history(master: &PgPool, database_id: i64) {
    sqlx::query(
        r#"
        UPDATE __postgres_database_backups
        SET created_at = NOW() - INTERVAL '2 days'
        WHERE database_id = $1 AND kind = 'auto'
        "#,
    )
    .bind(database_id)
    .execute(master)
    .await
    .unwrap();
    sqlx::query(
        r#"
        UPDATE __postgres_databases
        SET last_automatic_backup_at = NOW() - INTERVAL '2 days'
        WHERE id = $1
        "#,
    )
    .bind(database_id)
    .execute(master)
    .await
    .unwrap();
}

async fn verify_automatic_database_backups(
    environment: &TestEnvironment,
    rpc: &RpcClient,
    admin_token: &str,
    database: &Value,
    host: &Value,
    master: &PgPool,
) {
    let database_id = database["id"].as_str().unwrap().parse::<i64>().unwrap();
    let host_id = host["id"].as_str().unwrap().parse::<i64>().unwrap();
    let first_replica = AppState::connect(Config::from_env().unwrap())
        .await
        .unwrap();
    let second_replica = AppState::connect(Config::from_env().unwrap())
        .await
        .unwrap();
    let now = chrono::Utc::now();
    let required_since = backup_scheduler::daily_backup_cutoff(now);

    let (first, second) = tokio::join!(
        backup_scheduler::backup_database_if_due(&first_replica, database_id, now, required_since),
        backup_scheduler::backup_database_if_due(&second_replica, database_id, now, required_since),
    );
    let results = [first.unwrap(), second.unwrap()];
    let uploaded: Vec<_> = results.iter().flatten().collect();

    assert_eq!(
        uploaded.len(),
        1,
        "concurrent replicas must create only one automatic backup"
    );
    assert_eq!(uploaded[0].kind, "auto");
    assert_eq!(uploaded[0].state, "uploaded");

    let download = rpc
        .query(
            "admin.databases.backups.downloadUrl",
            json!({ "backupId": uploaded[0].id, "expiresInSec": 300 }),
            Some(admin_token),
        )
        .await;
    let response = Client::new()
        .get(download["downloadUrl"].as_str().unwrap())
        .send()
        .await
        .unwrap();

    assert!(response.status().is_success());

    let bytes = response.bytes().await.unwrap();
    let mut sql = String::new();
    GzDecoder::new(bytes.as_ref())
        .read_to_string(&mut sql)
        .unwrap();

    assert!(sql.contains("backup_probe"));
    assert!(sql.contains("baseline"));

    // Retention can prune the backup row. Its successful daily-run marker
    // must survive so a later sweep or the repeated DST hour cannot run again.
    let last_success = sqlx::query_scalar::<_, Option<chrono::DateTime<chrono::Utc>>>(
        "SELECT last_automatic_backup_at FROM __postgres_databases WHERE id = $1",
    )
    .bind(database_id)
    .fetch_one(master)
    .await
    .unwrap();

    assert_eq!(last_success, Some(uploaded[0].created_at));

    let uploaded_backup_id: i64 = uploaded[0].id.as_str().parse().unwrap();
    sqlx::query("DELETE FROM __postgres_database_backups WHERE id = $1")
        .bind(uploaded_backup_id)
        .execute(master)
        .await
        .unwrap();
    let after_retention = backup_scheduler::backup_database_if_due(
        &second_replica,
        database_id,
        chrono::Utc::now(),
        required_since,
    )
    .await
    .unwrap();

    assert!(after_retention.is_none());

    // Manual and scheduled backups must share the same replica-wide lock.
    let mut lock = PgConnection::connect(&environment.master_dsn)
        .await
        .unwrap();
    sqlx::query("SELECT pg_advisory_lock(hashtextextended($1::text, 0))")
        .bind(format!("sortsys.database-backup:{database_id}"))
        .execute(&mut lock)
        .await
        .unwrap();
    rpc.expect_error(
        "admin.databases.backups.createNow",
        Method::POST,
        json!({ "databaseId": database["id"], "kind": "manual" }),
        Some(admin_token),
        "CONFLICT",
    )
    .await;
    lock.close().await.unwrap();

    // Age only the automatic history so the recent manual snapshots cannot
    // accidentally satisfy automatic scheduling or hide a failed dump.
    age_automatic_backup_history(master, database_id).await;

    // A nonexistent database fails even when PostgreSQL uses trust authentication.
    let missing_database_name = format!("missing_backup_{}", unique_suffix());
    let database_exists = sqlx::query_scalar::<_, bool>(
        "SELECT EXISTS (SELECT 1 FROM pg_database WHERE datname = $1)",
    )
    .bind(&missing_database_name)
    .fetch_one(master)
    .await
    .unwrap();

    assert!(!database_exists);

    sqlx::query("UPDATE __postgres_databases SET name = $2 WHERE id = $1")
        .bind(database_id)
        .bind(&missing_database_name)
        .execute(master)
        .await
        .unwrap();

    let failed = backup_scheduler::backup_database_if_due(
        &first_replica,
        database_id,
        chrono::Utc::now(),
        required_since,
    )
    .await;

    // Restore the fixture's real database name before making assertions.
    sqlx::query("UPDATE __postgres_databases SET name = $2 WHERE id = $1")
        .bind(database_id)
        .bind(database["name"].as_str().unwrap())
        .execute(master)
        .await
        .unwrap();

    assert!(failed.is_err());

    let failed_record = sqlx::query_as::<_, (i64, String, Option<String>)>(
        "SELECT id, state, error FROM __postgres_database_backups \
         WHERE database_id = $1 AND kind = 'auto' ORDER BY created_at DESC, id DESC LIMIT 1",
    )
    .bind(database_id)
    .fetch_one(master)
    .await
    .unwrap();

    assert_eq!(failed_record.1, "failed");

    let failure_message = failed_record.2.as_deref().unwrap();

    assert!(failure_message.contains("pg_dump failed"));
    assert!(failure_message.contains(&missing_database_name));
    assert!(failure_message.contains("does not exist"));

    let retried_too_soon = backup_scheduler::backup_database_if_due(
        &second_replica,
        database_id,
        chrono::Utc::now(),
        required_since,
    )
    .await
    .unwrap();

    assert!(
        retried_too_soon.is_none(),
        "failed attempts must survive a replica change"
    );

    sqlx::query(
        "UPDATE __postgres_database_backups SET created_at = NOW() - INTERVAL '2 days' \
         WHERE id = $1",
    )
    .bind(failed_record.0)
    .execute(master)
    .await
    .unwrap();
    let interrupted_id = sqlx::query_scalar::<_, i64>(
        "INSERT INTO __postgres_database_backups (database_id, kind, state, created_at) \
         VALUES ($1, 'auto', 'processing', NOW() - INTERVAL '1 hour') RETURNING id",
    )
    .bind(database_id)
    .fetch_one(master)
    .await
    .unwrap();
    let recovered = backup_scheduler::backup_database_if_due(
        &second_replica,
        database_id,
        chrono::Utc::now(),
        required_since,
    )
    .await
    .unwrap()
    .unwrap();
    let interrupted = sqlx::query_as::<_, (String, Option<String>, bool)>(
        "SELECT state, error, completed_at IS NOT NULL FROM __postgres_database_backups \
         WHERE id = $1",
    )
    .bind(interrupted_id)
    .fetch_one(master)
    .await
    .unwrap();

    assert_eq!(recovered.state, "uploaded");
    assert_eq!(interrupted.0, "failed");
    assert!(interrupted.1.as_deref().unwrap().contains("interrupted"));
    assert!(interrupted.2);

    age_automatic_backup_history(master, database_id).await;
    sqlx::query(
        "UPDATE __postgres_hosts SET backup_details = \
         jsonb_set(backup_details, '{enabled}', 'false'::jsonb) WHERE id = $1",
    )
    .bind(host_id)
    .execute(master)
    .await
    .unwrap();
    let disabled = backup_scheduler::backup_database_if_due(
        &first_replica,
        database_id,
        chrono::Utc::now(),
        required_since,
    )
    .await
    .unwrap();
    sqlx::query(
        "UPDATE __postgres_hosts SET backup_details = \
         jsonb_set(backup_details, '{enabled}', 'true'::jsonb) WHERE id = $1",
    )
    .bind(host_id)
    .execute(master)
    .await
    .unwrap();

    assert!(disabled.is_none());

    let retention = sqlx::query_as::<_, (i32, i32, i32, i32)>(
        "SELECT retention_daily, retention_weekly, retention_monthly, retention_yearly \
         FROM __postgres_databases WHERE id = $1",
    )
    .bind(database_id)
    .fetch_one(master)
    .await
    .unwrap();
    sqlx::query(
        "UPDATE __postgres_databases SET retention_daily = 0, retention_weekly = 0, \
         retention_monthly = 0, retention_yearly = 0 WHERE id = $1",
    )
    .bind(database_id)
    .execute(master)
    .await
    .unwrap();
    let no_retention = backup_scheduler::backup_database_if_due(
        &first_replica,
        database_id,
        chrono::Utc::now(),
        required_since,
    )
    .await
    .unwrap();
    sqlx::query(
        "UPDATE __postgres_databases SET retention_daily = $2, retention_weekly = $3, \
         retention_monthly = $4, retention_yearly = $5 WHERE id = $1",
    )
    .bind(database_id)
    .bind(retention.0)
    .bind(retention.1)
    .bind(retention.2)
    .bind(retention.3)
    .execute(master)
    .await
    .unwrap();

    assert!(no_retention.is_none());

    first_replica.tenants.close().await;
    second_replica.tenants.close().await;
}

#[tokio::test]
async fn managed_database_backups_restore_and_fork_use_real_postgres_and_s3() {
    let Some(environment) = TestEnvironment::from_env() else {
        eprintln!("skipping network scenarios: live infrastructure is not configured");
        return;
    };

    let admin_password = env::var("TEST_ADMIN_PASSWORD")
        .expect("scripts/test-api must provide the global test admin password");
    let rpc = RpcClient::new(environment.api_base_url.clone());
    let login = rpc
        .mutation(
            "admin.login",
            json!({ "tenant": null, "password": admin_password }),
            None,
        )
        .await;
    let admin_token = login["token"].as_str().unwrap().to_owned();

    let master_url = Url::parse(&environment.master_dsn).unwrap();
    let postgres_host = master_url.host_str().unwrap();
    let postgres_port = master_url.port().unwrap_or(5432);
    let postgres_user = master_url.username();
    let postgres_password = master_url.password().unwrap_or("dev-postgres");
    let suffix = unique_suffix();

    let host = rpc
        .mutation(
            "admin.databases.hosts.create",
            json!({
                "name": format!("backup-host-{suffix}"),
                "connectionDetails": {
                    "host": postgres_host,
                    "port": postgres_port,
                    "adminDatabase": "postgres",
                    "adminUsername": postgres_user,
                    "adminPassword": postgres_password,
                },
                "backupDetails": {
                    "enabled": true,
                    "bucket": environment.s3_bucket,
                    "region": environment.s3_region,
                    "endpoint": environment.s3_endpoint,
                    "publicBaseUrl": environment.s3_public_base_url,
                    "forcePathStyle": true,
                    "accessKeyId": environment.s3_access_key_id,
                    "secretAccessKey": environment.s3_secret_access_key,
                    "keyPrefix": format!("integration/backups/{suffix}"),
                },
            }),
            Some(&admin_token),
        )
        .await;

    let disposable_host = rpc
        .mutation(
            "admin.databases.hosts.create",
            json!({
                "name": format!("disposable-host-{suffix}"),
                "connectionDetails": {
                    "host": postgres_host,
                    "port": postgres_port,
                    "adminDatabase": "postgres",
                    "adminUsername": postgres_user,
                    "adminPassword": postgres_password,
                },
                "backupDetails": { "enabled": false },
            }),
            Some(&admin_token),
        )
        .await;
    let updated_disposable_host = rpc
        .mutation(
            "admin.databases.hosts.update",
            json!({
                "hostId": disposable_host["id"],
                "data": { "name": format!("updated-disposable-host-{suffix}") },
            }),
            Some(&admin_token),
        )
        .await;
    assert_eq!(
        updated_disposable_host["name"],
        format!("updated-disposable-host-{suffix}")
    );
    let hosts = rpc
        .query(
            "admin.databases.hosts.list",
            Value::Null,
            Some(&admin_token),
        )
        .await;
    assert!(
        hosts
            .as_array()
            .unwrap()
            .iter()
            .any(|entry| entry["id"] == host["id"])
    );
    rpc.mutation(
        "admin.databases.hosts.delete",
        json!({ "hostId": disposable_host["id"] }),
        Some(&admin_token),
    )
    .await;

    let database_name = format!("backup_{suffix}");
    let database_username = format!("backup_user_{suffix}");
    let database = rpc
        .mutation(
            "admin.databases.create",
            json!({
                "hostId": host["id"],
                "name": database_name,
                "username": database_username,
                "retentionDaily": 7,
                "retentionWeekly": 4,
                "retentionMonthly": 12,
                "retentionYearly": 1,
            }),
            Some(&admin_token),
        )
        .await;

    let databases = rpc
        .query("admin.databases.list", Value::Null, Some(&admin_token))
        .await;
    assert!(
        databases
            .as_array()
            .unwrap()
            .iter()
            .any(|entry| entry["id"] == database["id"])
    );
    let retention = rpc
        .mutation(
            "admin.databases.updateRetention",
            json!({
                "databaseId": database["id"],
                "data": {
                    "retentionDaily": 8,
                    "retentionWeekly": 5,
                    "retentionMonthly": 13,
                    "retentionYearly": 2,
                },
            }),
            Some(&admin_token),
        )
        .await;
    assert_eq!(retention["retentionDaily"], 8);

    let database_dsn = managed_database_dsn(
        &environment.master_dsn,
        database["name"].as_str().unwrap(),
        database["username"].as_str().unwrap(),
        database["password"].as_str().unwrap(),
    );
    let database_pool = PgPool::connect(&database_dsn).await.unwrap();
    sqlx::query("CREATE TABLE backup_probe (id BIGINT PRIMARY KEY, value TEXT NOT NULL)")
        .execute(&database_pool)
        .await
        .unwrap();
    sqlx::query("INSERT INTO backup_probe (id, value) VALUES (1, 'baseline')")
        .execute(&database_pool)
        .await
        .unwrap();

    let backup = rpc
        .mutation(
            "admin.databases.backups.createNow",
            json!({ "databaseId": database["id"], "kind": "manual" }),
            Some(&admin_token),
        )
        .await;
    assert_eq!(backup["state"], "uploaded");
    assert!(backup["sizeBytes"].as_i64().unwrap() > 0);

    let backups = rpc
        .query(
            "admin.databases.backups.list",
            json!({ "databaseId": database["id"], "includeFailed": true }),
            Some(&admin_token),
        )
        .await;
    assert!(
        backups
            .as_array()
            .unwrap()
            .iter()
            .any(|entry| entry["id"] == backup["id"])
    );

    let download = rpc
        .query(
            "admin.databases.backups.downloadUrl",
            json!({ "backupId": backup["id"], "expiresInSec": 300 }),
            Some(&admin_token),
        )
        .await;
    let downloaded_backup = rpc
        .http
        .get(download["downloadUrl"].as_str().unwrap())
        .send()
        .await
        .unwrap();
    assert!(downloaded_backup.status().is_success());
    let downloaded_backup = downloaded_backup.bytes().await.unwrap();
    assert!(downloaded_backup.starts_with(&[0x1f, 0x8b]));
    let mut dumped_sql = String::new();
    GzDecoder::new(downloaded_backup.as_ref())
        .read_to_string(&mut dumped_sql)
        .unwrap();
    assert!(
        dumped_sql.contains("backup_probe"),
        "downloaded dump did not contain the probe table:\n{dumped_sql}"
    );
    assert!(dumped_sql.contains("baseline"));

    sqlx::query("DELETE FROM backup_probe")
        .execute(&database_pool)
        .await
        .unwrap();
    sqlx::query("INSERT INTO backup_probe (id, value) VALUES (2, 'changed')")
        .execute(&database_pool)
        .await
        .unwrap();
    database_pool.close().await;

    let restore = rpc
        .mutation(
            "admin.databases.backups.restore",
            json!({
                "backupId": backup["id"],
                "targetDatabaseId": database["id"],
            }),
            Some(&admin_token),
        )
        .await;
    assert_eq!(restore["backupId"], backup["id"]);
    assert_eq!(restore["targetDatabaseId"], database["id"]);

    let restored_pool = PgPool::connect(&database_dsn).await.unwrap();
    let restored_tables = sqlx::query_as::<_, (String, String)>(
        "SELECT table_schema, table_name FROM information_schema.tables WHERE table_schema NOT IN ('pg_catalog', 'information_schema') ORDER BY 1, 2",
    )
    .fetch_all(&restored_pool)
    .await
    .unwrap();
    assert!(
        restored_tables
            .iter()
            .any(|(schema, table)| schema == "public" && table == "backup_probe"),
        "restored tables: {restored_tables:?}"
    );

    let restored_rows =
        sqlx::query_as::<_, (i64, String)>("SELECT id, value FROM backup_probe ORDER BY id")
            .fetch_all(&restored_pool)
            .await
            .unwrap();
    assert_eq!(restored_rows, vec![(1, "baseline".to_owned())]);
    restored_pool.close().await;

    let fork_name = format!("backup_fork_{suffix}");
    let fork_username = format!("backup_fork_user_{suffix}");
    let fork = rpc
        .mutation(
            "admin.databases.forkFromBackup",
            json!({
                "backupId": backup["id"],
                "name": fork_name,
                "username": fork_username,
            }),
            Some(&admin_token),
        )
        .await;
    assert_eq!(fork["restoredFromBackupId"], backup["id"]);

    let fork_dsn = managed_database_dsn(
        &environment.master_dsn,
        fork["name"].as_str().unwrap(),
        fork["username"].as_str().unwrap(),
        fork["password"].as_str().unwrap(),
    );
    let fork_pool = PgPool::connect(&fork_dsn).await.unwrap();
    let fork_rows =
        sqlx::query_as::<_, (i64, String)>("SELECT id, value FROM backup_probe ORDER BY id")
            .fetch_all(&fork_pool)
            .await
            .unwrap();
    assert_eq!(fork_rows, vec![(1, "baseline".to_owned())]);
    fork_pool.close().await;

    let uploaded_sql = b"CREATE TABLE uploaded_probe (value TEXT NOT NULL);\n\
INSERT INTO uploaded_probe (value) VALUES ('uploaded backup');\n";
    let uploaded = rpc
        .mutation(
            "admin.databases.backups.upload",
            json!({
                "databaseId": database["id"],
                "fileName": "manual.sql",
                "fileBase64": STANDARD.encode(uploaded_sql),
            }),
            Some(&admin_token),
        )
        .await;
    assert_eq!(uploaded["state"], "uploaded");

    let upload_fork_name = format!("upload_fork_{suffix}");
    let upload_fork_username = format!("upload_fork_user_{suffix}");
    let upload_fork = rpc
        .mutation(
            "admin.databases.forkFromBackup",
            json!({
                "backupId": uploaded["id"],
                "name": upload_fork_name,
                "username": upload_fork_username,
            }),
            Some(&admin_token),
        )
        .await;

    let upload_fork_dsn = managed_database_dsn(
        &environment.master_dsn,
        upload_fork["name"].as_str().unwrap(),
        upload_fork["username"].as_str().unwrap(),
        upload_fork["password"].as_str().unwrap(),
    );
    let upload_fork_pool = PgPool::connect(&upload_fork_dsn).await.unwrap();
    let uploaded_value = sqlx::query_scalar::<_, String>("SELECT value FROM uploaded_probe")
        .fetch_one(&upload_fork_pool)
        .await
        .unwrap();
    assert_eq!(uploaded_value, "uploaded backup");
    upload_fork_pool.close().await;

    let master = PgPool::connect(&environment.master_dsn).await.unwrap();
    let stored_backup_count = sqlx::query_scalar::<_, i64>(
        "SELECT COUNT(*) FROM __postgres_database_backups WHERE database_id = $1",
    )
    .bind(database["id"].as_str().unwrap().parse::<i64>().unwrap())
    .fetch_one(&master)
    .await
    .unwrap();
    assert_eq!(stored_backup_count, 2);

    verify_automatic_database_backups(&environment, &rpc, &admin_token, &database, &host, &master)
        .await;

    let rotated = rpc
        .mutation(
            "admin.databases.rotateCredentials",
            json!({ "databaseId": database["id"] }),
            Some(&admin_token),
        )
        .await;
    assert_ne!(rotated["password"], database["password"]);
    let rotated_dsn = managed_database_dsn(
        &environment.master_dsn,
        database["name"].as_str().unwrap(),
        database["username"].as_str().unwrap(),
        rotated["password"].as_str().unwrap(),
    );
    let rotated_pool = PgPool::connect(&rotated_dsn).await.unwrap();
    assert_eq!(
        sqlx::query_scalar::<_, String>("SELECT value FROM backup_probe WHERE id = 1")
            .fetch_one(&rotated_pool)
            .await
            .unwrap(),
        "baseline",
    );
    rotated_pool.close().await;
}

#[tokio::test]
async fn passkey_registration_and_both_login_modes_use_real_postgres() {
    let Some(environment) = TestEnvironment::from_env() else {
        eprintln!("skipping network scenarios: live infrastructure is not configured");
        return;
    };

    let fixture = Fixture::create(&environment).await;
    let rpc = RpcClient::new(environment.api_base_url.clone());
    let origin = environment.api_base_url;

    rpc.expect_error(
        "auth.passkeys.list",
        Method::GET,
        Value::Null,
        None,
        "UNAUTHORIZED",
    )
    .await;

    let login = rpc
        .mutation(
            "auth.login",
            json!({
                "tenant": fixture.tenant,
                "username": fixture.admin_username,
                "password": fixture.admin_password,
            }),
            None,
        )
        .await;
    let token = login["token"].as_str().unwrap().to_owned();

    let initial = rpc
        .query("auth.passkeys.list", Value::Null, Some(&token))
        .await;
    assert!(initial.as_array().unwrap().is_empty());

    let registration_start = rpc
        .mutation_with_origin(
            "auth.passkeys.registerOptions",
            Value::Null,
            Some(&token),
            &origin,
        )
        .await;
    let rp_id = registration_start["options"]["rp"]["id"].as_str().unwrap();
    assert_eq!(rp_id, "127.0.0.1");

    let passkey = PasskeyFixture::new();
    rpc.mutation_with_origin(
        "auth.passkeys.register",
        json!({
            "challengeToken": registration_start["challengeToken"],
            "label": "Integration Passkey",
            "credential": passkey.registration_credential(
                registration_start["options"]["challenge"].as_str().unwrap(),
                &origin,
                rp_id,
            ),
        }),
        Some(&token),
        &origin,
    )
    .await;

    let registered = rpc
        .query("auth.passkeys.list", Value::Null, Some(&token))
        .await;
    assert_eq!(registered.as_array().unwrap().len(), 1);
    assert_eq!(registered[0]["label"], "Integration Passkey");

    let login_start = rpc
        .mutation_with_origin(
            "auth.passkeys.loginOptions",
            json!({
                "tenant": fixture.tenant,
                "username": fixture.admin_username,
            }),
            None,
            &origin,
        )
        .await;
    assert_eq!(
        login_start["options"]["allowCredentials"][0]["id"],
        passkey.credential_id
    );

    let passkey_login = rpc
        .mutation_with_origin(
            "auth.passkeys.login",
            json!({
                "challengeToken": login_start["challengeToken"],
                "credential": passkey.assertion_credential(
                    login_start["options"]["challenge"].as_str().unwrap(),
                    &origin,
                    login_start["options"]["rpId"].as_str().unwrap(),
                    1,
                    None,
                ),
            }),
            None,
            &origin,
        )
        .await;
    let passkey_token = passkey_login["token"].as_str().unwrap();
    let session = rpc
        .query("auth.sessionInfo", Value::Null, Some(passkey_token))
        .await;
    assert_eq!(session["user"]["username"], fixture.admin_username);

    let discoverable_start = rpc
        .mutation_with_origin("auth.passkeys.loginOptions", Value::Null, None, &origin)
        .await;
    assert!(
        discoverable_start["options"]["allowCredentials"]
            .as_array()
            .unwrap()
            .is_empty()
    );

    let discoverable_login = rpc
        .mutation_with_origin(
            "auth.passkeys.login",
            json!({
                "challengeToken": discoverable_start["challengeToken"],
                "credential": passkey.assertion_credential(
                    discoverable_start["options"]["challenge"].as_str().unwrap(),
                    &origin,
                    discoverable_start["options"]["rpId"].as_str().unwrap(),
                    2,
                    registration_start["options"]["user"]["id"].as_str(),
                ),
            }),
            None,
            &origin,
        )
        .await;
    assert!(discoverable_login["token"].as_str().is_some());

    let stored_passkey = sqlx::query_as::<_, (String, i64, bool)>(
        "SELECT credential_id, sign_count, last_used_at IS NOT NULL FROM user_passkeys WHERE user_id = $1",
    )
    .bind(fixture.user_id)
    .fetch_one(&fixture.tenant_pool)
    .await
    .unwrap();
    assert_eq!(stored_passkey.0, passkey.credential_id);
    assert_eq!(stored_passkey.1, 2);
    assert!(stored_passkey.2);

    rpc.mutation(
        "auth.passkeys.delete",
        json!({ "id": registered[0]["id"] }),
        Some(&token),
    )
    .await;
    let remaining =
        sqlx::query_scalar::<_, i64>("SELECT COUNT(*) FROM user_passkeys WHERE user_id = $1")
            .bind(fixture.user_id)
            .fetch_one(&fixture.tenant_pool)
            .await
            .unwrap();
    assert_eq!(remaining, 0);
}

async fn settings_scenarios(rpc: &RpcClient, token: &str) {
    let mut session = rpc
        .query("auth.sessionInfo", Value::Null, Some(token))
        .await;
    assert_eq!(session["user"]["locale"], "de");

    rpc.mutation(
        "settings.language.set",
        json!({ "locale": "en" }),
        Some(token),
    )
    .await;

    session = rpc
        .query("auth.sessionInfo", Value::Null, Some(token))
        .await;
    assert_eq!(session["user"]["locale"], "en");

    rpc.expect_error(
        "settings.language.set",
        Method::POST,
        json!({ "locale": "fr" }),
        Some(token),
        "BAD_REQUEST",
    )
    .await;

    rpc.mutation(
        "settings.tenantName.set",
        json!({ "companyName": "Rust Scenario GmbH" }),
        Some(token),
    )
    .await;

    let tenant_name = rpc
        .query("settings.tenantName.get", Value::Null, Some(token))
        .await;

    assert_eq!(tenant_name["companyName"], "Rust Scenario GmbH");
}

async fn user_scenarios(rpc: &RpcClient, token: &str) -> String {
    let created = rpc
        .mutation(
            "users.create",
            json!({
                "username": "scenario.user",
                "firstName": "Scenario",
                "lastName": "User",
                "email": "scenario.user@example.test",
                "contractType": "internal",
                "costPerHour": 42.5,
            }),
            Some(token),
        )
        .await;
    let id = created["id"].as_str().unwrap().to_owned();

    let user = rpc
        .query("users.get", json!({ "id": id }), Some(token))
        .await;
    assert_eq!(user["username"], "scenario.user");
    assert_eq!(user["costPerHour"], 42.5);

    rpc.mutation(
        "users.update",
        json!({
            "id": id,
            "data": {
                "firstName": "Updated",
                "phone": "+49 123 456",
            },
        }),
        Some(token),
    )
    .await;

    let users = rpc
        .query(
            "users.list",
            json!({
                "search": "scenario.user",
                "includeArchived": true,
            }),
            Some(token),
        )
        .await;
    assert_eq!(users.as_array().unwrap().len(), 1);
    assert_eq!(users[0]["firstName"], "Updated");

    id
}

async fn customer_scenarios(rpc: &RpcClient, token: &str) -> String {
    let created = rpc
        .mutation(
            "customers.create",
            json!({
                "name": "Scenario Customer",
                "leitwegId": " 01234567-ABC-01 ",
                "address": {
                    "streetAddress": "Rustweg 1",
                    "zip": "12345",
                    "city": "Berlin",
                    "country": "DE",
                },
                "phoneNumbers": [{ "name": "Büro", "number": "+49 30 123" }],
                "emailAddresses": [{ "name": "Büro", "email": "customer@example.test" }],
            }),
            Some(token),
        )
        .await;
    let id = created["id"].as_str().unwrap().to_owned();

    let listed = rpc
        .query(
            "customers.list",
            json!({ "search": "Scenario Customer" }),
            Some(token),
        )
        .await;
    assert_eq!(listed.as_array().unwrap().len(), 1);
    assert_eq!(listed[0]["leitwegId"], "01234567-ABC-01");

    rpc.mutation(
        "customers.update",
        json!({
            "id": id,
            "data": { "salutation": "Firma" },
        }),
        Some(token),
    )
    .await;
    let fetched = rpc
        .query("customers.get", json!({ "id": id }), Some(token))
        .await;
    assert_eq!(fetched["salutation"], "Firma");
    assert_eq!(fetched["leitwegId"], "01234567-ABC-01");

    for leitweg_id in [json!("00123456-DEF-02"), Value::Null] {
        rpc.mutation(
            "customers.update",
            json!({ "id": id, "data": { "leitwegId": leitweg_id } }),
            Some(token),
        )
        .await;
        let fetched = rpc
            .query("customers.get", json!({ "id": id }), Some(token))
            .await;
        assert_eq!(fetched["leitwegId"], leitweg_id);
    }

    let deletable = rpc
        .mutation(
            "customers.create",
            json!({ "name": "Delete Customer" }),
            Some(token),
        )
        .await;
    rpc.mutation(
        "customers.delete",
        json!({ "id": deletable["id"] }),
        Some(token),
    )
    .await;

    id
}

async fn contact_scenarios(rpc: &RpcClient, token: &str) -> String {
    let created = rpc
        .mutation(
            "contacts.create",
            json!({
                "firstName": "Ferris",
                "lastName": "Rust",
                "emailAddresses": [{ "email": "ferris@example.test" }],
            }),
            Some(token),
        )
        .await;
    let id = created["id"].as_str().unwrap().to_owned();

    let contact = rpc
        .query("contacts.get", json!({ "id": id }), Some(token))
        .await;
    assert_eq!(contact["lastName"], "Rust");

    rpc.mutation(
        "contacts.update",
        json!({ "id": id, "data": { "firstName": "Updated Ferris" } }),
        Some(token),
    )
    .await;
    let listed = rpc
        .query(
            "contacts.list",
            json!({ "search": "Updated Ferris" }),
            Some(token),
        )
        .await;
    assert!(
        listed
            .as_array()
            .unwrap()
            .iter()
            .any(|entry| entry["id"] == id)
    );

    let deletable = rpc
        .mutation(
            "contacts.create",
            json!({ "firstName": "Delete", "lastName": "Contact" }),
            Some(token),
        )
        .await;
    rpc.mutation(
        "contacts.delete",
        json!({ "id": deletable["id"] }),
        Some(token),
    )
    .await;

    id
}

async fn project_scenarios(
    rpc: &RpcClient,
    token: &str,
    customer_id: &str,
    contact_id: &str,
) -> String {
    let created = rpc
        .mutation(
            "projects.create",
            json!({
                "title": "Rust Migration Scenario",
                "customerId": customer_id,
                "address": {
                    "streetAddress": "Borrow Checker 7",
                    "city": "Leipzig",
                },
            }),
            Some(token),
        )
        .await;
    let id = created["id"].as_str().unwrap().to_owned();

    rpc.mutation(
        "projects.contacts.add",
        json!({
            "projectId": id,
            "contactId": contact_id,
            "label": "Bauleitung",
        }),
        Some(token),
    )
    .await;

    let contacts = rpc
        .query(
            "projects.contacts.list",
            json!({ "projectId": id }),
            Some(token),
        )
        .await;
    assert_eq!(contacts.as_array().unwrap().len(), 1);

    let projects = rpc
        .query(
            "projects.list",
            json!({ "search": "Rust Migration" }),
            Some(token),
        )
        .await;
    assert_eq!(projects.as_array().unwrap().len(), 1);

    id
}

async fn product_scenarios(rpc: &RpcClient, token: &str) {
    let created = rpc
        .mutation(
            "products.create",
            json!({
                "customId": 7001,
                "name": "Rust Schraube",
                "baseUnit": "Stk",
                "brand": "Ferris",
                "otherUnits": { "Karton": 100 },
            }),
            Some(token),
        )
        .await;
    let id = created["id"].as_str().unwrap();

    rpc.mutation(
        "products.categories.tag",
        json!({
            "id": id,
            "category": "Migration",
        }),
        Some(token),
    )
    .await;

    let product = rpc
        .query("products.get", json!({ "id": id }), Some(token))
        .await;
    assert_eq!(product["name"], "Rust Schraube");
    assert_eq!(product["categories"], json!(["Migration"]));
}

async fn tool_scenarios(rpc: &RpcClient, token: &str, user_id: &str, project_id: &str) {
    let created = rpc
        .mutation(
            "tools.create",
            json!({
                "customId": 8001,
                "brand": "Rust",
                "category": "Compiler",
                "label": "Clippy",
                "usageCostPerDay": 12.5,
            }),
            Some(token),
        )
        .await;
    let tool_id = created["id"].as_str().unwrap().to_owned();

    let tracking = rpc
        .mutation(
            "tools.track",
            json!({
                "id": tool_id,
                "data": {
                    "responsibleUserId": user_id,
                    "projectId": project_id,
                    "comment": "Network scenario",
                },
            }),
            Some(token),
        )
        .await;
    assert!(tracking["trackingId"].as_str().is_some());

    let listed = rpc
        .query(
            "tools.trackings.list",
            json!({
                "toolId": tool_id,
                "finished": false,
            }),
            Some(token),
        )
        .await;
    assert_eq!(listed.as_array().unwrap().len(), 1);

    rpc.mutation("tools.untrack", json!({ "id": tool_id }), Some(token))
        .await;
}

async fn regie_report_timezone_scenario(
    rpc: &RpcClient,
    token: &str,
    user_id: &str,
    project_id: &str,
) {
    // The browser sends local midnight together with the offset that applied
    // on that specific day. The UTC API container must preserve the selected
    // Monday-through-Wednesday calendar dates.
    let input = json!({
        "json": {
            "projectId": project_id,
            "day": "2026-08-17T00:00:00.000+02:00",
            "summary": "Timezone regression scenario",
            "products": [],
            "specialRecords": [],
            "workHours": [
                {
                    "userId": user_id,
                    "day": "2026-08-17T00:00:00.000+02:00",
                    "hours": 2,
                },
                {
                    "userId": user_id,
                    "day": "2026-08-18T00:00:00.000+02:00",
                    "hours": 1,
                },
                {
                    "userId": user_id,
                    "day": "2026-08-19T00:00:00.000+02:00",
                    "hours": 3.5,
                },
            ],
        },
    });

    let created = rpc
        .mutation_envelope("regieReports.create", input, Some(token))
        .await;
    let report_id = created["id"].as_str().unwrap();

    let report = rpc
        .query("regieReports.get", json!({ "id": report_id }), Some(token))
        .await;

    assert_eq!(report["day"], "2026-08-17T00:00:00.000Z");

    let mut stored_days = report["workHours"]
        .as_array()
        .unwrap()
        .iter()
        .map(|entry| entry["day"].as_str().unwrap())
        .collect::<Vec<_>>();
    stored_days.sort_unstable();

    assert_eq!(
        stored_days,
        [
            "2026-08-17T00:00:00.000Z",
            "2026-08-18T00:00:00.000Z",
            "2026-08-19T00:00:00.000Z",
        ],
    );
}

async fn script_and_remark_scenarios(rpc: &RpcClient, token: &str, project_id: &str) {
    let script = rpc
        .mutation(
            "clientScripts.create",
            json!({
                "name": "Scenario Script",
                "description": "Created by the Rust network suite",
                "code": "return true;",
                "enabled": true,
            }),
            Some(token),
        )
        .await;
    assert_eq!(script["name"], "Scenario Script");

    let remark = rpc
        .mutation(
            "remarks.create",
            json!({
                "resourceType": "project",
                "resourceId": project_id,
                "body": "The native Rust wire path works.",
            }),
            Some(token),
        )
        .await;
    assert!(remark["id"].is_string());

    let remarks = rpc
        .query(
            "remarks.list",
            json!({
                "resourceType": "project",
                "resourceId": project_id,
            }),
            Some(token),
        )
        .await;
    assert_eq!(remarks.as_array().unwrap().len(), 1);
}

#[derive(Clone)]
struct TestEnvironment {
    master_dsn: String,
    api_base_url: String,
    s3_endpoint: String,
    s3_public_base_url: String,
    s3_region: String,
    s3_bucket: String,
    s3_access_key_id: String,
    s3_secret_access_key: String,
}

impl TestEnvironment {
    fn from_env() -> Option<Self> {
        let s3_endpoint = env::var("TEST_S3_ENDPOINT").ok()?;

        Some(Self {
            master_dsn: env::var("PG_MASTER_DSN").ok()?,
            api_base_url: env::var("TEST_API_BASE_URL")
                .unwrap_or_else(|_| "http://127.0.0.1:3000".to_owned()),
            s3_public_base_url: env::var("TEST_S3_PUBLIC_BASE_URL")
                .unwrap_or_else(|_| s3_endpoint.clone()),
            s3_endpoint,
            s3_region: env::var("TEST_S3_REGION").ok()?,
            s3_bucket: env::var("TEST_S3_BUCKET").ok()?,
            s3_access_key_id: env::var("TEST_S3_ACCESS_KEY_ID").ok()?,
            s3_secret_access_key: env::var("TEST_S3_SECRET_ACCESS_KEY").ok()?,
        })
    }
}

struct Fixture {
    tenant: String,
    admin_username: String,
    admin_password: String,
    tenant_pool: PgPool,
    user_id: i64,
}

impl Fixture {
    async fn create(environment: &TestEnvironment) -> Self {
        let unique = unique_suffix();
        let tenant = format!("rust-scenario-{unique}");
        let database_name = format!("rust_scenario_{unique}");
        let admin_username = "scenario.admin".to_owned();
        let admin_password = "Scenario-Password-123!".to_owned();

        let master = PgPoolOptions::new()
            .max_connections(2)
            .connect(&environment.master_dsn)
            .await
            .unwrap();
        let mut postgres_url = Url::parse(&environment.master_dsn).unwrap();
        postgres_url.set_path("/postgres");
        let postgres = PgPoolOptions::new()
            .max_connections(1)
            .connect(postgres_url.as_str())
            .await
            .unwrap();

        sqlx::query(&format!("CREATE DATABASE \"{database_name}\""))
            .execute(&postgres)
            .await
            .unwrap();

        let mut tenant_url = Url::parse(&environment.master_dsn).unwrap();
        tenant_url.set_path(&format!("/{database_name}"));
        let tenant_dsn = tenant_url.to_string();
        let tenant_pool = PgPool::connect(&tenant_dsn).await.unwrap();

        migrations::apply(tenant_pool.clone()).await.unwrap();

        sqlx::query(
            r#"
            INSERT INTO __tenants (
                name,
                admin_hash,
                disabled,
                contact_details,
                connection_details,
                options
            )
            VALUES ($1, $2, FALSE, $3, $4, '{}'::JSONB)
            "#,
        )
        .bind(&tenant)
        .bind("not-used-by-user-login")
        .bind(json!({
            "email": "scenario@example.test",
            "companyName": "Initial Scenario GmbH",
        }))
        .bind(json!({
            "postgresDSN": tenant_dsn,
            "objectStorage": {
                "enabled": true,
                "provider": "s3",
                "bucket": environment.s3_bucket,
                "region": environment.s3_region,
                "endpoint": environment.s3_endpoint,
                "publicBaseUrl": environment.s3_public_base_url,
                "forcePathStyle": true,
                "accessKeyId": environment.s3_access_key_id,
                "secretAccessKey": environment.s3_secret_access_key,
                "keyPrefix": format!("integration/{tenant}"),
                "uploadUrlTtlSec": 300,
                "downloadUrlTtlSec": 300,
            },
        }))
        .execute(&master)
        .await
        .unwrap();

        let password_hash = hash(&admin_password, 4).unwrap();
        let user_id: i64 = sqlx::query_scalar(
            r#"
            INSERT INTO users (
                username,
                first_name,
                password,
                deactivated_at
            )
            VALUES ($1, 'Scenario Admin', $2, NULL)
            RETURNING id
            "#,
        )
        .bind(&admin_username)
        .bind(password_hash)
        .fetch_one(&tenant_pool)
        .await
        .unwrap();

        sqlx::query("INSERT INTO user_role_assignments (user_id, role_name) VALUES ($1, ':admin')")
            .bind(user_id)
            .execute(&tenant_pool)
            .await
            .unwrap();

        Self {
            tenant,
            admin_username,
            admin_password,
            tenant_pool,
            user_id,
        }
    }
}

type OpenAiRequestLog = std::sync::Arc<Mutex<Vec<Value>>>;

async fn start_openai_responses_mock() -> (String, OpenAiRequestLog) {
    let requests = OpenAiRequestLog::default();
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = listener.local_addr().unwrap();
    let app = Router::new()
        .route("/v1/responses", post(mock_openai_response))
        .route("/v1/models", get(mock_provider_models))
        .with_state(std::sync::Arc::clone(&requests));

    tokio::spawn(async move {
        axum::serve(listener, app).await.unwrap();
    });

    (format!("http://{address}"), requests)
}

async fn mock_provider_models(headers: HeaderMap) -> Json<Value> {
    if headers.contains_key("x-api-key") {
        return Json(json!({
            "data": [{
                "id": "claude-integration-fixture",
                "type": "model",
                "display_name": "Claude integration fixture",
                "capabilities": { "image_input": { "supported": true } },
            }]
        }));
    }

    Json(json!({
        "object": "list",
        "data": [{
            "id": "gpt-5.6-luna",
            "object": "model",
            "display_name": "GPT-5.6 Luna",
            "input_modalities": ["text", "image"],
        }, {
            "id": "text-only-fixture",
            "object": "model",
            "display_name": "Text-only fixture",
            "input_modalities": ["text"],
        }]
    }))
}

async fn mock_openai_response(
    State(rounds): State<OpenAiRequestLog>,
    Json(mut request): Json<Value>,
) -> Json<Value> {
    let tool = request["tools"][0].clone();
    assert_eq!(request["tools"].as_array().unwrap().len(), 1);
    assert_eq!(tool["type"], "mcp");
    assert_eq!(tool["require_approval"], "never");
    assert!(tool.get("parameters").is_none());

    let url = tool["server_url"].as_str().unwrap();
    let token = tool["authorization"].as_str().unwrap();
    let client = Client::new();
    let initialize = mock_provider_mcp_request(
        &client,
        url,
        token,
        "initialize",
        json!({
            "protocolVersion": "2025-06-18",
            "capabilities": {},
            "clientInfo": { "name": "test-native-provider", "version": "1" },
        }),
    )
    .await;
    assert_eq!(initialize["result"]["protocolVersion"], "2025-06-18");

    let initialized = client
        .post(url)
        .bearer_auth(token)
        .json(&json!({
            "jsonrpc": "2.0",
            "method": "notifications/initialized",
        }))
        .send()
        .await
        .unwrap();

    let status = initialized.status();
    let body = initialized.bytes().await.unwrap();

    assert_eq!(
        status,
        reqwest::StatusCode::ACCEPTED,
        "MCP initialization notification failed: {}",
        String::from_utf8_lossy(&body),
    );
    assert!(body.is_empty());

    let tools = mock_provider_mcp_request(&client, url, token, "tools/list", json!({})).await;
    let names = tools["result"]["tools"]
        .as_array()
        .unwrap()
        .iter()
        .map(|tool| tool["name"].as_str().unwrap())
        .collect::<Vec<_>>();

    if request.pointer("/text/format/name") == Some(&json!("document_scan")) {
        assert_eq!(names, vec!["sortsys_search_products"]);
        assert_eq!(tool["allowed_tools"], json!(["sortsys_search_products"]));

        let forbidden = mock_provider_mcp_request(
            &client,
            url,
            token,
            "tools/call",
            json!({
                "name": "sortsys_query",
                "arguments": { "path": "projects.list", "input": null },
            }),
        )
        .await;
        assert_eq!(forbidden["result"]["isError"], true);
    } else {
        assert!(names.contains(&"sortsys_search"));
        assert!(names.contains(&"sortsys_propose_change"));

        // Native providers discover tool schemas through MCP, not Responses tools.
        let schema_tool = tools["result"]["tools"]
            .as_array()
            .unwrap()
            .iter()
            .find(|tool| tool["name"] == "sortsys_get_schema")
            .expect("the provider must discover the on-demand schema tool through MCP");

        assert_eq!(
            schema_tool["inputSchema"]["properties"]["path"]["type"],
            "string"
        );
    }

    let mut mcp_output = Vec::new();

    loop {
        rounds.lock().await.push(request.clone());
        let mut response = mock_openai_model_turn(&request);
        let output = response["output"].as_array().unwrap();
        let calls = output
            .iter()
            .filter(|item| item["type"] == "mcp_call")
            .collect::<Vec<_>>();

        if calls.is_empty() {
            mcp_output.extend(output.iter().cloned());
            response["output"] = json!(mcp_output);

            return Json(response);
        }

        for call in calls {
            let name = call["name"].as_str().unwrap();
            let arguments: Value =
                serde_json::from_str(call["arguments"].as_str().unwrap()).unwrap();
            let reply = mock_provider_mcp_request(
                &client,
                url,
                token,
                "tools/call",
                json!({
                    "name": name,
                    "arguments": arguments,
                }),
            )
            .await;
            assert!(reply.get("error").is_none(), "MCP protocol error: {reply}");

            let result = &reply["result"];
            let output = if result["isError"] == true {
                let message = result["content"][0]["text"].as_str().unwrap();
                let (code, message) = message.split_once(": ").unwrap();

                json!({ "error": { "code": code, "message": message } })
            } else {
                result["structuredContent"].clone()
            };
            request["input"].as_array_mut().unwrap().push(json!({
                "type": "mcp_tool_result",
                "name": name,
                "output": output.to_string(),
            }));
            mcp_output.push(json!({
                "type": "mcp_call",
                "name": name,
                "arguments": call["arguments"],
                "output": output.to_string(),
                "error": null,
            }));
        }
    }
}

async fn mock_provider_mcp_request(
    client: &Client,
    url: &str,
    token: &str,
    method: &str,
    params: Value,
) -> Value {
    client
        .post(url)
        .bearer_auth(token)
        .header("mcp-protocol-version", "2025-06-18")
        .json(&json!({ "jsonrpc": "2.0", "id": 1, "method": method, "params": params }))
        .send()
        .await
        .unwrap()
        .error_for_status()
        .unwrap()
        .json()
        .await
        .unwrap()
}

fn mock_openai_model_turn(request: &Value) -> Value {
    let input = request["input"].as_array().unwrap();
    let latest_user_content = input
        .iter()
        .rev()
        .find(|item| item["role"] == "user")
        .and_then(|item| item["content"].as_str());
    let is_scan_request =
        request.pointer("/text/format/name").and_then(Value::as_str) == Some("document_scan");
    let scan_text = input
        .iter()
        .flat_map(|item| item["content"].as_array().into_iter().flatten())
        .find(|item| item["type"] == "input_text")
        .and_then(|item| item["text"].as_str())
        .unwrap_or("");
    let is_price_scan = scan_text.contains("preisliste-september.png");
    let is_proposal_request = latest_user_content
        == Some(
            "Lege das Projekt „Test Projekt LLM“ mit der Adresse „Musterstr. 42, Musterstadt“ an.",
        );
    let is_tracking_request =
        latest_user_content == Some("Welches Werkzeug hat Tobias Schneider aktuell?");
    let is_inventory_request = latest_user_content
        == Some("Wurde der Bosch-Bohrhammer in den letzten 30 Tagen inventarisiert?");
    let is_common_costs_request =
        latest_user_content == Some("Wie hoch sind die aktuellen Gemeinkosten?");
    let is_fuzzy_product_request = latest_user_content == Some("Finde das Produkt Mip 02f.");
    let is_continuation_request = latest_user_content.is_some_and(|content| {
        content.contains("unmittelbar vorhergehenden vertrauenswürdigen Ergebnis")
    });
    let last_tool_output = input
        .iter()
        .rev()
        .find(|item| item["type"] == "mcp_tool_result")
        .and_then(|item| item["output"].as_str())
        .and_then(|output| serde_json::from_str::<Value>(output).ok());

    let output = if latest_user_content == Some(documents::ACCESS_PROBE) {
        json!([{
            "type": "message",
            "role": "assistant",
            "content": [{ "type": "output_text", "text": "MCP connector ready." }]
        }])
    } else if is_scan_request {
        match last_tool_output {
            None => json!([{
                "type": "mcp_call",
                "id": "fc_scan_products",
                "call_id": "call_scan_products",
                "name": "sortsys_search_products",
                "arguments": r#"{"query":"Kalkzementputz MEP","limit":10}"#
            }]),
            Some(result) => {
                let product_id = result["records"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .find(|product| product["name"] == "Kalkzementputz MEP-it")
                    .and_then(|product| product["id"].as_str())
                    .unwrap();

                let result = if is_price_scan {
                    json!({
                        "documentType": "priceList",
                        "supplier": "Baustoffhandel Muster",
                        "documentNumber": "PL-09-2026",
                        "documentDate": "2026-09-01",
                        "comment": null,
                        "lines": [{
                            "sourceText": "Kalkzementputz MEP-it, Sack 12,50 EUR",
                            "name": "Kalkzementputz MEP-it",
                            "quantity": 1,
                            "unit": "Sack",
                            "productId": product_id,
                            "pricePerUnit": 12.5,
                            "confidence": 0.99,
                            "comment": null
                        }, {
                            "sourceText": "Arbeitshandschuhe Paar 4,90 EUR",
                            "name": "Arbeitshandschuhe, Paar",
                            "quantity": 1,
                            "unit": "Paar",
                            "productId": null,
                            "pricePerUnit": 4.9,
                            "confidence": 0.94,
                            "comment": null
                        }, {
                            "sourceText": "KNAUF-ANSETZB.-PERLFIX A 30 KG (1 PAL. = 40 SACK)",
                            "name": "Knauf Perlfix",
                            "brand": "Knauf",
                            "description": "Ansetzgips 30 kg",
                            "quantity": 1,
                            "unit": "Sack",
                            "baseUnit": "kg",
                            "unitConversions": [
                                {"unit": "Sack", "quantity": 30, "inUnit": "kg"},
                                {"unit": "Palette", "quantity": 40, "inUnit": "Sack"}
                            ],
                            "productId": null,
                            "pricePerUnit": 8.4,
                            "confidence": 0.95,
                            "comment": null
                        }, {
                            "sourceText": "KNAUF-SCHNELLSPACHTEL X30 30 KG (1 PAL. = 40 SACK)",
                            "name": "Schnellspachtel X30",
                            "brand": "Knauf",
                            "description": "Spachtelmasse, 30 kg",
                            "quantity": 1,
                            "unit": "Sack",
                            "baseUnit": "Sack",
                            "unitConversions": [
                                {"unit": "Palette", "quantity": 40, "inUnit": "Sack"},
                                {"unit": "Sack", "quantity": 30, "inUnit": "kg"}
                            ],
                            "productId": null,
                            "pricePerUnit": 15.0,
                            "confidence": 0.93,
                            "comment": null
                        }, {
                            "sourceText": "126600 MAXIT IP18 E A 30 KG (1 Pal = 42 Sack)_x000D_ KALKZEMENTPUTZ LEICHT | 8.1 | Sack | 10 | 7.2899999999999991",
                            "name": "IP 18 E",
                            "brand": "MAXIT",
                            "description": "Kalkzementputz leicht, 30 kg",
                            "quantity": 1,
                            "unit": "Sack",
                            "baseUnit": "kg",
                            "unitConversions": [
                                {"unit": "Sack", "quantity": 30, "inUnit": "kg"},
                                {"unit": "Palette", "quantity": 42, "inUnit": "Sack"}
                            ],
                            "productId": null,
                            "pricePerUnit": 8.1,
                            "confidence": 0.94,
                            "comment": null
                        }]
                    })
                } else {
                    json!({
                        "documentType": "deliveryNote",
                        "supplier": "Baustoffhandel Muster",
                        "documentNumber": "LS-2026-1042",
                        "documentDate": "2026-08-28",
                        "comment": "Handschriftlicher Zusatz erkannt",
                        "lines": [{
                            "sourceText": "2 Sack MEP it Kalkzementputz",
                            "name": "Kalkzementputz MEP-it",
                            "quantity": 2,
                            "unit": "Sack",
                            "productId": product_id,
                            "pricePerUnit": null,
                            "confidence": 0.97,
                            "comment": null
                        }, {
                            "sourceText": "3 Paar Handschuhe (handschriftlich)",
                            "name": "Handschuhe",
                            "quantity": 3,
                            "unit": "Paar",
                            "productId": null,
                            "pricePerUnit": null,
                            "confidence": 0.72,
                            "comment": "handschriftlich"
                        }]
                    })
                };

                json!([{
                    "type": "message",
                    "role": "assistant",
                    "content": [{
                        "type": "output_text",
                        "text": serde_json::to_string(&result).unwrap()
                    }]
                }])
            }
        }
    } else if is_proposal_request {
        match last_tool_output {
            None => json!([{
                "type": "mcp_call",
                "id": "fc_project_schema",
                "call_id": "call_project_schema",
                "name": "sortsys_get_schema",
                "arguments": r#"{"path":"projects.create"}"#
            }]),
            Some(result) if result["path"] == "projects.create" => json!([{
                "type": "mcp_call",
                "id": "fc_invalid_address_proposal",
                "call_id": "call_invalid_address_proposal",
                "name": "sortsys_propose_change",
                "arguments": serde_json::to_string(&json!({
                    "title": "Test Projekt LLM",
                    "summary": "Legt das gewünschte Projekt nach Freigabe an.",
                    "operations": [{
                        "path": "projects.create",
                        "input": {
                            "title": "Test Projekt LLM",
                            "address": "Musterstr. 42, Musterstadt"
                        },
                        "description": "Projekt mit Adresse anlegen"
                    }]
                })).unwrap()
            }]),
            Some(result) if result.get("error").is_some() => json!([{
                "type": "mcp_call",
                "id": "fc_corrected_address_proposal",
                "call_id": "call_corrected_address_proposal",
                "name": "sortsys_propose_change",
                "arguments": serde_json::to_string(&json!({
                    "title": "Test Projekt LLM",
                    "summary": "Legt das gewünschte Projekt nach Freigabe an.",
                    "operations": [{
                        "path": "projects.create",
                        "input": {
                            "title": "Test Projekt LLM",
                            "address": {
                                "streetAddress": "Musterstr. 42",
                                "city": "Musterstadt"
                            }
                        },
                        "description": "Projekt mit Adresse anlegen"
                    }]
                })).unwrap()
            }]),
            Some(result) if result.get("proposalId").is_some() => json!([{
                "type": "message",
                "role": "assistant",
                "content": [{
                    "type": "output_text",
                    "text": "<proposal-only>"
                }]
            }]),
            Some(result) => panic!("unexpected proposal tool result: {result}"),
        }
    } else if is_tracking_request {
        match last_tool_output {
            None => json!([{
                "type": "mcp_call",
                "id": "fc_tool_trackings",
                "call_id": "call_tool_trackings",
                "name": "sortsys_search",
                "arguments": r#"{"resource":"tool_trackings","query":"Tobias Schneider","limit":10}"#
            }]),
            Some(result) if !result["records"].as_array().unwrap().is_empty() => json!([{
                "type": "message",
                "role": "assistant",
                "content": [{
                    "type": "output_text",
                    "text": "Tobias Schneider hat aktuell den Bohrhammer GBH 18V-26 von Bosch Professional."
                }]
            }]),
            Some(result) => panic!("unexpected tool-tracking result: {result}"),
        }
    } else if is_inventory_request {
        match last_tool_output {
            None => json!([{
                "type": "mcp_call",
                "id": "fc_tool_inventories",
                "call_id": "call_tool_inventories",
                "name": "sortsys_search",
                "arguments": r#"{"resource":"tool_inventories","query":"Bosch","limit":10,"days":30,"hadInventory":true}"#
            }]),
            Some(result) if !result["records"].as_array().unwrap().is_empty() => json!([{
                "type": "message",
                "role": "assistant",
                "content": [{
                    "type": "output_text",
                    "text": "Der Bosch-Bohrhammer wurde innerhalb der letzten 30 Tage inventarisiert."
                }]
            }]),
            Some(result) => panic!("unexpected tool-inventory result: {result}"),
        }
    } else if is_common_costs_request {
        match last_tool_output {
            None => json!([{
                "type": "mcp_call",
                "id": "fc_common_cost_catalog",
                "call_id": "call_common_cost_catalog",
                "name": "sortsys_find_procedures",
                "arguments": r#"{"query":"Gemeinkosten","kind":"query"}"#
            }]),
            Some(result) if result.get("procedures").is_some() => json!([{
                "type": "mcp_call",
                "id": "fc_common_cost_schema",
                "call_id": "call_common_cost_schema",
                "name": "sortsys_get_schema",
                "arguments": r#"{"path":"settings.costs.get"}"#
            }]),
            Some(result)
                if result["path"] == "settings.costs.get"
                    && result.get("inputSchema").is_some() =>
            {
                json!([{
                    "type": "mcp_call",
                    "id": "fc_common_cost_query",
                    "call_id": "call_common_cost_query",
                    "name": "sortsys_query",
                    "arguments": r#"{"path":"settings.costs.get"}"#
                }])
            }
            Some(result)
                if result["path"] == "settings.costs.get" && result.get("data").is_some() =>
            {
                json!([{
                    "type": "message",
                    "role": "assistant",
                    "content": [{
                        "type": "output_text",
                        "text": "Die aktuellen Gemeinkosten wurden aus den Mandanteneinstellungen geladen."
                    }]
                }])
            }
            Some(result) => panic!("unexpected common-cost result: {result}"),
        }
    } else if is_continuation_request {
        json!([{
            "type": "message",
            "role": "assistant",
            "content": [{
                "type": "output_text",
                "text": "Der offene Folgeauftrag wird jetzt fortgesetzt."
            }]
        }])
    } else if is_fuzzy_product_request {
        match last_tool_output {
            None => json!([{
                "type": "mcp_call",
                "id": "fc_fuzzy_product",
                "call_id": "call_fuzzy_product",
                "name": "sortsys_search",
                "arguments": r#"{"resource":"products","query":"Mip 02f","limit":10}"#
            }]),
            Some(result)
                if result["records"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .any(|product| product["name"] == "MIP-02F") =>
            {
                json!([{
                    "type": "message",
                    "role": "assistant",
                    "content": [{
                        "type": "output_text",
                        "text": "Das Katalogprodukt MIP-02F wurde gefunden."
                    }]
                }])
            }
            Some(result) => panic!("unexpected fuzzy product result: {result}"),
        }
    } else if last_tool_output.is_some() {
        json!([{
            "type": "message",
            "role": "assistant",
            "content": [{
                "type": "output_text",
                "text": "Die aktuelle Projektkostenübersicht wurde geladen."
            }]
        }])
    } else {
        json!([{
            "type": "mcp_call",
            "id": "fc_project_costs",
            "call_id": "call_project_costs",
            "name": "sortsys_search",
            "arguments": "{\"resource\":\"project_costs\",\"limit\":25}"
        }])
    };

    json!({
        "id": "resp_test",
        "object": "response",
        "model": "gpt-5.6-luna",
        "output": output,
        "usage": {
            "input_tokens": 100,
            "output_tokens": 20,
            "total_tokens": 120
        }
    })
}

fn last_mcp_output(request: &Value) -> Value {
    request["input"]
        .as_array()
        .unwrap()
        .iter()
        .rev()
        .find(|item| item["type"] == "mcp_tool_result")
        .and_then(|item| item["output"].as_str())
        .map(|output| serde_json::from_str(output).unwrap())
        .expect("MCP model turn must contain a tool result")
}

struct RpcClient {
    http: Client,
    base_url: String,
}

impl RpcClient {
    fn new(base_url: String) -> Self {
        Self {
            http: Client::new(),
            base_url: base_url.trim_end_matches('/').to_owned(),
        }
    }

    async fn assert_batching(&self) {
        let input = json!({
            "0": { "json": null },
            "1": { "json": null },
        });

        let response: Value = self
            .http
            .get(format!("{}/ping,ping", self.base_url))
            .query(&[
                ("batch", "1"),
                ("input", &serde_json::to_string(&input).unwrap()),
            ])
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();

        assert_eq!(response[0]["result"]["data"]["json"], "pong");
        assert_eq!(response[1]["result"]["data"]["json"], "pong");
    }

    async fn query(&self, path: &str, input: Value, token: Option<&str>) -> Value {
        self.call(path, Method::GET, input, token)
            .await
            .unwrap_or_else(|error| panic!("{path} failed: {error}"))
    }

    async fn mutation(&self, path: &str, input: Value, token: Option<&str>) -> Value {
        self.call(path, Method::POST, input, token)
            .await
            .unwrap_or_else(|error| panic!("{path} failed: {error}"))
    }

    async fn mutation_with_origin(
        &self,
        path: &str,
        input: Value,
        token: Option<&str>,
        origin: &str,
    ) -> Value {
        self.call_envelope_with_origin(
            path,
            Method::POST,
            json!({ "json": input }),
            token,
            Some(origin),
        )
        .await
        .unwrap_or_else(|error| panic!("{path} failed: {error}"))
    }

    async fn mutation_envelope(&self, path: &str, envelope: Value, token: Option<&str>) -> Value {
        self.call_envelope_with_origin(path, Method::POST, envelope, token, None)
            .await
            .unwrap_or_else(|error| panic!("{path} failed: {error}"))
    }

    async fn expect_error(
        &self,
        path: &str,
        method: Method,
        input: Value,
        token: Option<&str>,
        expected_code: &str,
    ) {
        let error = self
            .call(path, method, input, token)
            .await
            .expect_err("RPC call unexpectedly succeeded");

        assert_eq!(error.code, expected_code);
    }

    async fn call(
        &self,
        path: &str,
        method: Method,
        input: Value,
        token: Option<&str>,
    ) -> Result<Value, RpcFailure> {
        self.call_envelope_with_origin(path, method, json!({ "json": input }), token, None)
            .await
    }

    async fn call_envelope_with_origin(
        &self,
        path: &str,
        method: Method,
        input_envelope: Value,
        token: Option<&str>,
        origin: Option<&str>,
    ) -> Result<Value, RpcFailure> {
        let envelope = json!({ "0": input_envelope });
        let mut request = self
            .http
            .request(method.clone(), format!("{}/{path}", self.base_url));

        request = if method == Method::GET {
            request.query(&[
                ("batch", "1"),
                ("input", &serde_json::to_string(&envelope).unwrap()),
            ])
        } else {
            request.query(&[("batch", "1")]).json(&envelope)
        };

        if let Some(origin) = origin {
            request = request.header("Origin", origin);
        }

        if let Some(token) = token {
            request = request.bearer_auth(token);
        }

        let response: Value = request.send().await.unwrap().json().await.unwrap();
        let response = &response[0];

        if let Some(error) = response.get("error") {
            return Err(RpcFailure {
                code: error["json"]["data"]["code"]
                    .as_str()
                    .unwrap_or("UNKNOWN")
                    .to_owned(),
                message: error["json"]["message"]
                    .as_str()
                    .unwrap_or("unknown RPC error")
                    .to_owned(),
            });
        }

        Ok(response["result"]["data"]["json"].clone())
    }
}

#[derive(Debug)]
struct RpcFailure {
    code: String,
    message: String,
}

impl std::fmt::Display for RpcFailure {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(formatter, "{}: {}", self.code, self.message)
    }
}

#[test]
fn passkey_fixture_retains_sec1_key_and_ecdsa_signature_compatibility() {
    use p256::ecdsa::{VerifyingKey, signature::Verifier};

    let fixture = PasskeyFixture::new();
    let point = fixture.signing_key.verifying_key().to_sec1_point(false);
    let key = VerifyingKey::from_sec1_bytes(point.as_bytes()).unwrap();
    let message = b"passkey dependency compatibility";
    let signature: Signature = fixture.signing_key.sign(message);
    key.verify(message, &signature).unwrap();
    assert!(key.verify(b"tampered", &signature).is_err());
}

#[test]
fn retains_existing_bcrypt_test_admin_hash_compatibility() {
    let hash = "$2y$04$xUemhNQXp2VbrgKfIppnS.5nj9ovs9zOMPZuo.5rg4cyQvIDn5c2.";
    assert!(bcrypt::verify("test-admin-password", hash).unwrap());
    assert!(!bcrypt::verify("incorrect-password", hash).unwrap());
}

struct PasskeyFixture {
    credential_id: String,
    credential_id_bytes: Vec<u8>,
    signing_key: SigningKey,
}

impl PasskeyFixture {
    fn new() -> Self {
        let signing_key = SigningKey::generate();
        let mut credential_id_bytes = vec![0_u8; 32];
        getrandom::fill(&mut credential_id_bytes).unwrap();
        let credential_id = URL_SAFE_NO_PAD.encode(&credential_id_bytes);

        Self {
            credential_id,
            credential_id_bytes,
            signing_key,
        }
    }

    fn registration_credential(&self, challenge: &str, origin: &str, rp_id: &str) -> Value {
        let encoded_point = self.signing_key.verifying_key().to_sec1_point(false);
        let cose_public_key = encode_cbor(&CborValue::Map(vec![
            (cbor_integer(1), cbor_integer(2)),
            (cbor_integer(3), cbor_integer(-7)),
            (cbor_integer(-1), cbor_integer(1)),
            (
                cbor_integer(-2),
                CborValue::Bytes(encoded_point.x().unwrap().to_vec()),
            ),
            (
                cbor_integer(-3),
                CborValue::Bytes(encoded_point.y().unwrap().to_vec()),
            ),
        ]));
        let authenticator_data = test_authenticator_data(
            rp_id,
            0,
            Some((&self.credential_id_bytes, &cose_public_key)),
        );
        let attestation = encode_cbor(&CborValue::Map(vec![
            (
                CborValue::Text("fmt".to_owned()),
                CborValue::Text("none".to_owned()),
            ),
            (
                CborValue::Text("attStmt".to_owned()),
                CborValue::Map(Vec::new()),
            ),
            (
                CborValue::Text("authData".to_owned()),
                CborValue::Bytes(authenticator_data),
            ),
        ]));
        let client_data = credential_client_data("webauthn.create", challenge, origin);

        json!({
            "id": self.credential_id,
            "rawId": self.credential_id,
            "type": "public-key",
            "response": {
                "clientDataJSON": URL_SAFE_NO_PAD.encode(client_data),
                "attestationObject": URL_SAFE_NO_PAD.encode(attestation),
            },
            "transports": ["internal"],
        })
    }

    fn assertion_credential(
        &self,
        challenge: &str,
        origin: &str,
        rp_id: &str,
        counter: u32,
        user_handle: Option<&str>,
    ) -> Value {
        let authenticator_data = test_authenticator_data(rp_id, counter, None);
        let client_data = credential_client_data("webauthn.get", challenge, origin);
        let mut signed_data = authenticator_data.clone();
        signed_data.extend_from_slice(&Sha256::digest(&client_data));
        let signature: Signature = self.signing_key.sign(&signed_data);

        json!({
            "id": self.credential_id,
            "rawId": self.credential_id,
            "type": "public-key",
            "response": {
                "clientDataJSON": URL_SAFE_NO_PAD.encode(client_data),
                "authenticatorData": URL_SAFE_NO_PAD.encode(authenticator_data),
                "signature": URL_SAFE_NO_PAD.encode(signature.to_der().as_bytes()),
                "userHandle": user_handle,
            },
        })
    }
}

fn credential_client_data(kind: &str, challenge: &str, origin: &str) -> Vec<u8> {
    serde_json::to_vec(&json!({
        "type": kind,
        "challenge": challenge,
        "origin": origin,
    }))
    .unwrap()
}

fn test_authenticator_data(
    rp_id: &str,
    counter: u32,
    attested_credential: Option<(&[u8], &[u8])>,
) -> Vec<u8> {
    let mut data = Sha256::digest(rp_id.as_bytes()).to_vec();
    data.push(if attested_credential.is_some() {
        0x45
    } else {
        0x05
    });
    data.extend_from_slice(&counter.to_be_bytes());

    if let Some((credential_id, cose_public_key)) = attested_credential {
        data.extend_from_slice(&[0_u8; 16]);
        data.extend_from_slice(&(credential_id.len() as u16).to_be_bytes());
        data.extend_from_slice(credential_id);
        data.extend_from_slice(cose_public_key);
    }

    data
}

fn cbor_integer(value: i64) -> CborValue {
    CborValue::Integer(value.into())
}

fn encode_cbor(value: &CborValue) -> Vec<u8> {
    let mut encoded = Vec::new();
    ciborium::ser::into_writer(value, &mut encoded).unwrap();

    encoded
}

fn managed_database_dsn(
    master_dsn: &str,
    database: &str,
    username: &str,
    password: &str,
) -> String {
    let mut url = Url::parse(master_dsn).expect("valid master PostgreSQL URL");
    url.set_path(&format!("/{database}"));
    url.set_username(username).expect("valid managed username");
    url.set_password(Some(password))
        .expect("valid managed password");

    url.to_string()
}

fn unique_suffix() -> String {
    let timestamp = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap()
        .as_millis();
    let sequence = DATABASE_SEQUENCE.fetch_add(1, Ordering::Relaxed);

    format!("{:x}{sequence:x}", timestamp % 0xffff_ffff)
}
