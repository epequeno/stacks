mod common;

use std::collections::HashSet;
use std::fs;
use std::path::PathBuf;
use std::sync::Arc;
use std::sync::atomic::AtomicBool;

use axum::Router;
use axum::body::Body;
use axum::http::{Request, StatusCode, header};
use book_reader::ai::AiService;
use book_reader::api::build_router;
use book_reader::config::Config;
use book_reader::db::Db;
use book_reader::state::{AppState, run_reconcile};
use book_reader::text_index::TextIndexer;
use book_reader::thumbs::ThumbManager;
use http_body_util::BodyExt;
use serde_json::json;
use tower::ServiceExt;

struct TestEnv {
    app: Router,
    state: AppState,
    _root: tempfile::TempDir,
}

async fn setup() -> TestEnv {
    let root = tempfile::tempdir().unwrap();
    let books = root.path().join("books");
    fs::create_dir_all(&books).unwrap();
    let db = Arc::new(Db::open_memory().unwrap());
    let (tx, _) = tokio::sync::broadcast::channel(64);
    let thumbs = ThumbManager::start(db.clone(), root.path().join("cache/thumbs"), tx.clone(), 1);
    let config = Config {
        books_dir: books,
        port: 0,
        data_dir: root.path().join("data"),
        cache_dir: root.path().join("cache"),
        screenshots_dir: root.path().join("screenshots"),
        frontend_dist: None,
        openrouter_api_key: None,
        openrouter_base_url: "http://127.0.0.1:1".into(),
        ignore_dirs: Vec::new(),
    };
    let ai = AiService::new(&config);
    let text_index = TextIndexer::start(db.clone(), root.path().join("cache"), 1);
    let state = AppState {
        config: Arc::new(config),
        db,
        tx,
        indexing: Arc::new(AtomicBool::new(false)),
        thumbs,
        text_index,
        ai,
    };
    let app = build_router(state.clone());
    TestEnv {
        app,
        state,
        _root: root,
    }
}

async fn send(app: &Router, req: Request<Body>) -> (StatusCode, axum::http::HeaderMap, Vec<u8>) {
    let resp = app.clone().oneshot(req).await.unwrap();
    let status = resp.status();
    let headers = resp.headers().clone();
    let bytes = resp
        .into_body()
        .collect()
        .await
        .unwrap()
        .to_bytes()
        .to_vec();
    (status, headers, bytes)
}

fn json_body(method: &str, uri: &str, value: serde_json::Value) -> Request<Body> {
    Request::builder()
        .method(method)
        .uri(uri)
        .header(header::CONTENT_TYPE, "application/json")
        .body(Body::from(value.to_string()))
        .unwrap()
}

#[tokio::test]
async fn health_reports_last_indexed_time_after_reconcile() {
    let env = setup().await;
    let (status, _, body) = send(
        &env.app,
        Request::builder()
            .uri("/api/health")
            .body(Body::empty())
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    let before: serde_json::Value = serde_json::from_slice(&body).unwrap();
    assert!(before["last_indexed_ms"].is_null());

    let outcome = run_reconcile(&env.state, HashSet::new()).await.unwrap();
    assert!(outcome.is_some());

    let (status, _, body) = send(
        &env.app,
        Request::builder()
            .uri("/api/health")
            .body(Body::empty())
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    let after: serde_json::Value = serde_json::from_slice(&body).unwrap();
    let last_indexed = after["last_indexed_ms"].as_i64().unwrap();
    assert!(last_indexed > 0);
    assert_eq!(env.state.db.last_indexed_ms().unwrap(), Some(last_indexed));
}

#[tokio::test]
async fn health_and_unknown_api_route() {
    let env = setup().await;
    let (status, _, body) = send(
        &env.app,
        Request::builder()
            .uri("/api/health")
            .body(Body::empty())
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    let v: serde_json::Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(v["ok"], true);
    assert_eq!(v["counts"]["documents"], 0);
    assert_eq!(v["indexing"], false);
    assert_eq!(v["port"], env.state.config.port);

    let (status, _, body) = send(
        &env.app,
        Request::builder()
            .uri("/api/nope")
            .body(Body::empty())
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::NOT_FOUND);
    let v: serde_json::Value = serde_json::from_slice(&body).unwrap();
    assert!(v["error"].is_string());
}

#[tokio::test]
async fn range_serving_returns_206_and_416() {
    let env = setup().await;
    let bytes = b"0123456789";
    fs::write(env.state.config.books_dir.join("a.pdf"), bytes).unwrap();
    let id = env
        .state
        .db
        .insert_document("hash-a", "a.pdf", bytes.len() as i64, 1, 1)
        .unwrap();

    let (status, headers, body) = send(
        &env.app,
        Request::builder()
            .uri(format!("/api/docs/{id}/file"))
            .header(header::RANGE, "bytes=2-5")
            .body(Body::empty())
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::PARTIAL_CONTENT);
    assert_eq!(headers.get(header::ACCEPT_RANGES).unwrap(), "bytes");
    assert_eq!(headers.get(header::CONTENT_RANGE).unwrap(), "bytes 2-5/10");
    assert_eq!(headers.get(header::CONTENT_LENGTH).unwrap(), "4");
    assert_eq!(body, b"2345");

    let (status, headers, body) = send(
        &env.app,
        Request::builder()
            .uri(format!("/api/docs/{id}/file"))
            .body(Body::empty())
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(
        headers.get(header::CONTENT_TYPE).unwrap(),
        "application/pdf"
    );
    assert_eq!(headers.get(header::ACCEPT_RANGES).unwrap(), "bytes");
    assert_eq!(body, bytes);

    let (status, headers, _) = send(
        &env.app,
        Request::builder()
            .uri(format!("/api/docs/{id}/file"))
            .header(header::RANGE, "bytes=50-")
            .body(Body::empty())
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::RANGE_NOT_SATISFIABLE);
    assert_eq!(headers.get(header::CONTENT_RANGE).unwrap(), "bytes */10");
}

#[tokio::test]
async fn annotation_parent_validation_and_detach() {
    let env = setup().await;
    let doc1 = env
        .state
        .db
        .insert_document("hash-1", "one.pdf", 10, 1, 1)
        .unwrap();
    let doc2 = env
        .state
        .db
        .insert_document("hash-2", "two.pdf", 10, 1, 1)
        .unwrap();
    let highlight = env
        .state
        .db
        .insert_annotation(
            doc1,
            "highlight",
            1,
            Some(&serde_json::json!([[0.1, 0.2, 0.3, 0.4]])),
            Some("yellow"),
            Some("excerpt"),
            None,
            None,
            None,
            1,
        )
        .unwrap();
    let second_highlight = env
        .state
        .db
        .insert_annotation(
            doc1,
            "highlight",
            1,
            Some(&serde_json::json!([[0.1, 0.2, 0.3, 0.4]])),
            Some("green"),
            Some("second excerpt"),
            None,
            None,
            None,
            2,
        )
        .unwrap();
    let other_doc_highlight = env
        .state
        .db
        .insert_annotation(
            doc2,
            "highlight",
            1,
            Some(&serde_json::json!([[0.1, 0.2, 0.3, 0.4]])),
            Some("yellow"),
            Some("other doc"),
            None,
            None,
            None,
            3,
        )
        .unwrap();
    let standalone_note = env
        .state
        .db
        .insert_annotation(
            doc1,
            "note",
            1,
            None,
            None,
            Some("standalone"),
            None,
            None,
            None,
            4,
        )
        .unwrap();

    for (doc, body, expected) in [
        (
            doc2,
            serde_json::json!({"kind": "note", "page": 1, "text": "cross doc", "parent_id": highlight.id}),
            StatusCode::BAD_REQUEST,
        ),
        (
            doc1,
            serde_json::json!({"kind": "note", "page": 1, "text": "missing", "parent_id": 99999}),
            StatusCode::BAD_REQUEST,
        ),
        (
            doc1,
            serde_json::json!({"kind": "note", "page": 1, "text": "not highlight", "parent_id": standalone_note.id}),
            StatusCode::BAD_REQUEST,
        ),
        (
            doc1,
            serde_json::json!({"kind": "highlight", "page": 1, "text": "bad kind", "parent_id": highlight.id}),
            StatusCode::BAD_REQUEST,
        ),
    ] {
        let (status, _, _) = send(
            &env.app,
            json_body("POST", &format!("/api/docs/{doc}/annotations"), body),
        )
        .await;
        assert_eq!(status, expected);
    }

    let (status, _, body) = send(
        &env.app,
        json_body(
            "POST",
            &format!("/api/docs/{doc1}/annotations"),
            serde_json::json!({
                "kind": "note",
                "page": 1,
                "text": "attached",
                "anchor_x": 0.1,
                "anchor_y": 0.4,
                "parent_id": highlight.id
            }),
        ),
    )
    .await;
    assert_eq!(status, StatusCode::CREATED);
    let note: serde_json::Value = serde_json::from_slice(&body).unwrap();
    let note_id = note["id"].as_i64().unwrap();
    assert_eq!(note["parent_id"], highlight.id);

    let (status, _, body) = send(
        &env.app,
        json_body(
            "PATCH",
            &format!("/api/annotations/{note_id}"),
            serde_json::json!({"parent_id": second_highlight.id}),
        ),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    let patched: serde_json::Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(patched["parent_id"], second_highlight.id);

    let (status, _, body) = send(
        &env.app,
        json_body(
            "PATCH",
            &format!("/api/annotations/{note_id}"),
            serde_json::json!({"parent_id": null}),
        ),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    let detached: serde_json::Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(detached["parent_id"], serde_json::Value::Null);

    let (status, _, body) = send(
        &env.app,
        json_body(
            "PATCH",
            &format!("/api/annotations/{note_id}"),
            serde_json::json!({"parent_id": second_highlight.id}),
        ),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    let reattached: serde_json::Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(reattached["parent_id"], second_highlight.id);

    let (status, _, _) = send(
        &env.app,
        json_body(
            "PATCH",
            &format!("/api/annotations/{note_id}"),
            serde_json::json!({"parent_id": other_doc_highlight.id}),
        ),
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);

    let (status, _, _) = send(
        &env.app,
        Request::builder()
            .method("DELETE")
            .uri(format!("/api/annotations/{}", second_highlight.id))
            .body(Body::empty())
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::NO_CONTENT);
    let retained = env.state.db.annotation(note_id).unwrap().unwrap();
    assert_eq!(retained.parent_id, None);
    assert_eq!(retained.text.as_deref(), Some("attached"));
    assert!(
        env.state
            .db
            .annotation(second_highlight.id)
            .unwrap()
            .is_none()
    );
}

#[tokio::test]
async fn annotation_crud_via_api() {
    let env = setup().await;
    let id = env
        .state
        .db
        .insert_document("hash-a", "a.pdf", 10, 1, 1)
        .unwrap();

    let (status, _, _) = send(
        &env.app,
        json_body(
            "POST",
            &format!("/api/docs/{id}/annotations"),
            serde_json::json!({"kind": "bogus", "page": 1}),
        ),
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);

    let quads = serde_json::json!([[0.1, 0.2, 0.3, 0.4]]);
    let (status, _, body) = send(
        &env.app,
        json_body(
            "POST",
            &format!("/api/docs/{id}/annotations"),
            serde_json::json!({
                "kind": "highlight",
                "page": 2,
                "quads": quads,
                "color": "yellow",
                "text": "excerpt"
            }),
        ),
    )
    .await;
    assert_eq!(status, StatusCode::CREATED);
    let created: serde_json::Value = serde_json::from_slice(&body).unwrap();
    let ann_id = created["id"].as_i64().unwrap();
    assert_eq!(created["quads"], quads);
    assert_eq!(created["color"], "yellow");

    let (status, _, body) = send(
        &env.app,
        json_body(
            "PATCH",
            &format!("/api/annotations/{ann_id}"),
            serde_json::json!({"color": "green", "text": "updated"}),
        ),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    let patched: serde_json::Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(patched["color"], "green");
    assert_eq!(patched["text"], "updated");
    assert_eq!(patched["quads"], quads);

    let (status, _, body) = send(
        &env.app,
        Request::builder()
            .uri(format!("/api/docs/{id}/annotations"))
            .body(Body::empty())
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    let list: serde_json::Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(list.as_array().unwrap().len(), 1);
    assert_eq!(list[0]["id"], ann_id);

    let (status, _, _) = send(
        &env.app,
        Request::builder()
            .method("DELETE")
            .uri(format!("/api/annotations/{ann_id}"))
            .body(Body::empty())
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::NO_CONTENT);

    let (status, _, _) = send(
        &env.app,
        json_body(
            "PATCH",
            &format!("/api/annotations/{ann_id}"),
            serde_json::json!({"color": "red"}),
        ),
    )
    .await;
    assert_eq!(status, StatusCode::NOT_FOUND);
}

#[tokio::test]
async fn reading_state_logs_progress_only_when_page_changes() {
    let env = setup().await;
    let id = env
        .state
        .db
        .insert_document("hash-a", "a.pdf", 10, 1, 1)
        .unwrap();

    let (status, _, body) = send(
        &env.app,
        json_body(
            "PUT",
            &format!("/api/docs/{id}/state"),
            serde_json::json!({"page": 3, "offset": 0.1, "zoom": null}),
        ),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    let saved: serde_json::Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(saved["page"], 3);

    // Same page, different offset: no new progress event.
    let (status, _, _) = send(
        &env.app,
        json_body(
            "PUT",
            &format!("/api/docs/{id}/state"),
            serde_json::json!({"page": 3, "offset": 0.5}),
        ),
    )
    .await;
    assert_eq!(status, StatusCode::OK);

    let (status, _, _) = send(
        &env.app,
        json_body(
            "PUT",
            &format!("/api/docs/{id}/state"),
            serde_json::json!({"page": 7, "offset": 0.0, "zoom": 1.5}),
        ),
    )
    .await;
    assert_eq!(status, StatusCode::OK);

    let (status, _, body) = send(
        &env.app,
        Request::builder()
            .uri(format!("/api/docs/{id}/state"))
            .body(Body::empty())
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    let state: serde_json::Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(state["page"], 7);
    assert_eq!(state["zoom"], 1.5);

    let (status, _, _) = send(
        &env.app,
        Request::builder()
            .method("POST")
            .uri(format!("/api/docs/{id}/opened"))
            .body(Body::empty())
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::NO_CONTENT);

    let events = env.state.db.events_for_doc(id, 100).unwrap();
    let kinds: Vec<&str> = events.iter().map(|e| e.kind.as_str()).collect();
    assert_eq!(kinds, vec!["opened", "progress", "progress"]);
    let pages: Vec<i64> = events
        .iter()
        .filter(|e| e.kind == "progress")
        .map(|e| e.detail.as_ref().unwrap()["page"].as_i64().unwrap())
        .collect();
    assert_eq!(pages, vec![7, 3]);
}

#[tokio::test]
async fn finishing_last_page_logs_finished_once_per_open() {
    let env = setup().await;
    let id = env
        .state
        .db
        .insert_document("hash-a", "a.pdf", 10, 1, 1)
        .unwrap();
    env.state
        .db
        .update_document_metadata(id, Some(10), None, None)
        .unwrap();

    let body = serde_json::json!({"page": 10, "offset": 0.97, "zoom": null});
    for _ in 0..2 {
        let (status, _, _) = send(
            &env.app,
            json_body("PUT", &format!("/api/docs/{id}/state"), body.clone()),
        )
        .await;
        assert_eq!(status, StatusCode::OK);
    }
    let finished = || {
        env.state
            .db
            .events_for_doc(id, 100)
            .unwrap()
            .into_iter()
            .filter(|e| e.kind == "finished")
            .count()
    };
    assert_eq!(finished(), 1);

    let (status, _, _) = send(
        &env.app,
        Request::builder()
            .method("POST")
            .uri(format!("/api/docs/{id}/opened"))
            .body(Body::empty())
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::NO_CONTENT);
    let (status, _, _) = send(
        &env.app,
        json_body("PUT", &format!("/api/docs/{id}/state"), body),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(finished(), 2);
}

#[tokio::test]
async fn global_events_cursor_pages_events_with_equal_timestamps() {
    let env = setup().await;
    let id = env
        .state
        .db
        .insert_document("hash-cursor", "books/cursor.pdf", 10, 1, 1)
        .unwrap();
    let mut ids = Vec::new();
    for (kind, ts) in [
        ("added", 1_000),
        ("progress", 1_000),
        ("progress", 2_000),
        ("progress", 2_000),
        ("finished", 1_000),
    ] {
        ids.push(env.state.db.add_event(id, kind, ts, None).unwrap());
    }

    let get_ids = |uri: String| {
        let app = env.app.clone();
        async move {
            let (status, _, body) = send(
                &app,
                Request::builder().uri(uri).body(Body::empty()).unwrap(),
            )
            .await;
            assert_eq!(status, StatusCode::OK);
            let value: serde_json::Value = serde_json::from_slice(&body).unwrap();
            value
                .as_array()
                .unwrap()
                .iter()
                .map(|event| event["id"].as_i64().unwrap())
                .collect::<Vec<_>>()
        }
    };

    // Newest first: ids[3] and ids[2] share timestamp 2000, then the three
    // events at timestamp 1000 follow in descending id order.
    assert_eq!(
        get_ids("/api/events?limit=3".to_string()).await,
        vec![ids[3], ids[2], ids[4]]
    );
    // The old timestamp-only cursor remains exclusive: it skips the rest of the
    // tied second on purpose, preserving existing behavior for old clients.
    assert_eq!(
        get_ids("/api/events?limit=5&before_ms=2000".to_string()).await,
        vec![ids[4], ids[1], ids[0]]
    );
    // The new pair cursor continues within equal timestamps without skipping.
    assert_eq!(
        get_ids(format!(
            "/api/events?limit=2&before_ms=2000&before_id={}",
            ids[3]
        ))
        .await,
        vec![ids[2], ids[4]]
    );
    assert_eq!(
        get_ids(format!(
            "/api/events?limit=5&before_ms=1000&before_id={}",
            ids[4]
        ))
        .await,
        vec![ids[1], ids[0]]
    );
}

#[tokio::test]
async fn document_lookup_by_hash_validates_and_distinguishes_editions() {
    let env = setup().await;
    let hash = "a".repeat(64);
    let other_hash = "b".repeat(64);
    let id = env
        .state
        .db
        .insert_document(&hash, "book.pdf", 100, 1, 1)
        .unwrap();
    env.state
        .db
        .update_document_metadata(id, Some(220), Some("Hash Edition"), Some("Ada"))
        .unwrap();

    for bad in ["abc", &"a".repeat(63), &"g".repeat(64)] {
        let (status, _, body) = send(
            &env.app,
            Request::builder()
                .uri(format!("/api/docs/by-hash/{bad}"))
                .body(Body::empty())
                .unwrap(),
        )
        .await;
        assert_eq!(status, StatusCode::BAD_REQUEST, "hash {bad}");
        let error: serde_json::Value = serde_json::from_slice(&body).unwrap();
        assert!(error["error"].as_str().unwrap_or("").contains("64"));
    }

    let (status, _, _) = send(
        &env.app,
        Request::builder()
            .uri(format!("/api/docs/by-hash/{other_hash}"))
            .body(Body::empty())
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::NOT_FOUND);

    for candidate in [hash.clone(), hash.to_ascii_uppercase()] {
        let (status, _, body) = send(
            &env.app,
            Request::builder()
                .uri(format!("/api/docs/by-hash/{candidate}"))
                .body(Body::empty())
                .unwrap(),
        )
        .await;
        assert_eq!(status, StatusCode::OK);
        let detail: serde_json::Value = serde_json::from_slice(&body).unwrap();
        assert_eq!(detail["id"], id);
        assert_eq!(detail["hash"], hash);
        assert_eq!(detail["missing"], false);
    }

    env.state.db.set_document_missing(id, 500).unwrap();
    let (status, _, body) = send(
        &env.app,
        Request::builder()
            .uri(format!("/api/docs/by-hash/{hash}"))
            .body(Body::empty())
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    let missing: serde_json::Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(missing["id"], id);
    assert_eq!(missing["missing"], true);

    env.state
        .db
        .update_document_path(id, "renamed.pdf", 100, 2, 600)
        .unwrap();
    let replacement = env
        .state
        .db
        .insert_document(&other_hash, "renamed.pdf", 120, 3, 700)
        .unwrap();
    let (_, _, old_body) = send(
        &env.app,
        Request::builder()
            .uri(format!("/api/docs/by-hash/{hash}"))
            .body(Body::empty())
            .unwrap(),
    )
    .await;
    let old: serde_json::Value = serde_json::from_slice(&old_body).unwrap();
    assert_eq!(old["id"], id);
    assert_eq!(old["missing"], false);
    let (_, _, new_body) = send(
        &env.app,
        Request::builder()
            .uri(format!("/api/docs/by-hash/{other_hash}"))
            .body(Body::empty())
            .unwrap(),
    )
    .await;
    let new_doc: serde_json::Value = serde_json::from_slice(&new_body).unwrap();
    assert_eq!(new_doc["id"], replacement);
    assert_ne!(new_doc["id"], old["id"]);
}

#[tokio::test]
async fn book_folder_mapping_crud_validation_rollback_and_unlink() {
    let env = setup().await;
    let first = env
        .state
        .db
        .insert_document("hash-first", "first.pdf", 100, 1, 1)
        .unwrap();
    env.state
        .db
        .update_document_metadata(first, Some(220), Some("The Algorithm Design Manual"), None)
        .unwrap();
    let second = env
        .state
        .db
        .insert_document("hash-second", "second.pdf", 100, 1, 2)
        .unwrap();
    env.state
        .db
        .update_document_metadata(second, Some(220), None, None)
        .unwrap();

    let (status, _, _) = send(
        &env.app,
        Request::builder()
            .uri("/api/docs/999/book-folder")
            .body(Body::empty())
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::NOT_FOUND);
    let (status, _, _) = send(
        &env.app,
        json_body(
            "PUT",
            "/api/docs/999/book-folder",
            serde_json::json!({"vault":"Fieldbook","folder":"Books","chapters":[]}),
        ),
    )
    .await;
    assert_eq!(status, StatusCode::NOT_FOUND);

    let (status, _, body) = send(
        &env.app,
        Request::builder()
            .uri(format!("/api/docs/{first}/book-folder"))
            .body(Body::empty())
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(
        serde_json::from_slice::<serde_json::Value>(&body).unwrap(),
        serde_json::Value::Null
    );

    let mapping = serde_json::json!({
        "vault": "Fieldbook",
        "folder": "Books/The Algorithm Design Manual",
        "chapters": [
            {"first_page": 125, "last_page": 170, "filename": "05 - Graph traversal.md"},
            {"first_page": 97, "last_page": 124, "filename": "04 - Sorting and searching.md"},
            {"first_page": 171, "last_page": 220, "filename": "06 - Weighted graphs.md"}
        ]
    });
    let invalid_cases = [
        (
            serde_json::json!({"vault": " ", "folder": "Books", "chapters": []}),
            "vault",
        ),
        (
            serde_json::json!({"vault": "Fieldbook", "folder": "../Books", "chapters": []}),
            "folder",
        ),
        (
            serde_json::json!({"vault": "Fieldbook", "folder": "Books", "chapters": [{"first_page": 1, "last_page": 1, "filename": "notes.txt"}]}),
            "filename",
        ),
        (
            serde_json::json!({"vault": "Fieldbook", "folder": "Books", "chapters": [{"first_page": 1, "last_page": 221, "filename": "a.md"}]}),
            "exceeds",
        ),
        (
            serde_json::json!({"vault": "Fieldbook", "folder": "Books", "chapters": [
                {"first_page": 10, "last_page": 20, "filename": "a.md"},
                {"first_page": 15, "last_page": 25, "filename": "b.md"}
            ]}),
            "overlap",
        ),
        (
            serde_json::json!({"vault": "Fieldbook", "folder": "Books", "chapters": [
                {"first_page": 10, "last_page": 20, "filename": "a.md"},
                {"first_page": 21, "last_page": 30, "filename": "a.md"}
            ]}),
            "duplicate chapter filename",
        ),
        (
            serde_json::json!({"vault": "Fieldbook", "folder": "Books", "chapters": [
                {"first_page": 10, "last_page": 20, "filename": "a.md"},
                {"first_page": 10, "last_page": 25, "filename": "b.md"}
            ]}),
            "duplicate chapter start",
        ),
    ];
    for (bad, needle) in invalid_cases {
        let (status, _, body) = send(
            &env.app,
            json_body("PUT", &format!("/api/docs/{first}/book-folder"), bad),
        )
        .await;
        assert_eq!(
            status,
            StatusCode::BAD_REQUEST,
            "expected rejection for {needle}"
        );
        let error = serde_json::from_slice::<serde_json::Value>(&body).unwrap();
        assert!(
            error["error"].as_str().unwrap_or_default().contains(needle),
            "error {:?} should contain {:?}",
            error["error"],
            needle
        );
    }

    let (status, _, body) = send(
        &env.app,
        json_body(
            "PUT",
            &format!("/api/docs/{first}/book-folder"),
            mapping.clone(),
        ),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    let saved: serde_json::Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(saved["vault"], "Fieldbook");
    assert_eq!(saved["chapters"][0]["first_page"], 97);
    assert_eq!(saved["chapters"].as_array().unwrap().len(), 3);

    let (status, _, body) = send(
        &env.app,
        Request::builder()
            .uri(format!("/api/docs/{first}/book-folder"))
            .body(Body::empty())
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(
        serde_json::from_slice::<serde_json::Value>(&body).unwrap(),
        saved
    );

    // A rejected replacement leaves the saved mapping untouched.
    let (status, _, _) = send(
        &env.app,
        json_body(
            "PUT",
            &format!("/api/docs/{first}/book-folder"),
            serde_json::json!({"vault":"Changed","folder":"Changed","chapters":[
                {"first_page": 10, "last_page": 20, "filename": "x.txt"}
            ]}),
        ),
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    let (_, _, body) = send(
        &env.app,
        Request::builder()
            .uri(format!("/api/docs/{first}/book-folder"))
            .body(Body::empty())
            .unwrap(),
    )
    .await;
    assert_eq!(
        serde_json::from_slice::<serde_json::Value>(&body).unwrap(),
        saved
    );

    // Same chapter names are valid on a second document.
    let (status, _, _) = send(
        &env.app,
        json_body(
            "PUT",
            &format!("/api/docs/{second}/book-folder"),
            mapping.clone(),
        ),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    let (status, _, _) = send(
        &env.app,
        Request::builder()
            .uri(format!("/api/docs/{second}/book-folder"))
            .body(Body::empty())
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::OK);

    env.state
        .db
        .upsert_reading_state(first, 8, 0.2, None, 200)
        .unwrap();
    env.state.db.add_event(first, "opened", 201, None).unwrap();
    env.state
        .db
        .insert_annotation(
            first,
            "note",
            8,
            None,
            None,
            Some("keep"),
            None,
            None,
            None,
            202,
        )
        .unwrap();
    let external = env
        ._root
        .path()
        .join("Fieldbook/Books/The Algorithm Design Manual/05 - Graph traversal.md");
    fs::create_dir_all(external.parent().unwrap()).unwrap();
    fs::write(&external, "external text").unwrap();

    let (status, _, body) = send(
        &env.app,
        Request::builder()
            .method("DELETE")
            .uri(format!("/api/docs/{first}/book-folder"))
            .body(Body::empty())
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::NO_CONTENT);
    assert!(body.is_empty());
    let (_, _, body) = send(
        &env.app,
        Request::builder()
            .uri(format!("/api/docs/{first}/book-folder"))
            .body(Body::empty())
            .unwrap(),
    )
    .await;
    assert_eq!(
        serde_json::from_slice::<serde_json::Value>(&body).unwrap(),
        serde_json::Value::Null
    );
    assert_eq!(env.state.db.reading_state(first).unwrap().unwrap().page, 8);
    assert_eq!(env.state.db.annotations_for_doc(first).unwrap().len(), 1);
    assert_eq!(env.state.db.events_for_doc(first, 10).unwrap().len(), 1);
    assert_eq!(fs::read_to_string(&external).unwrap(), "external text");
    let (status, _, _) = send(
        &env.app,
        Request::builder()
            .uri(format!("/api/docs/{second}/book-folder"))
            .body(Body::empty())
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::OK);

    // Partial setup with no confirmed chapter rows is valid.
    let (status, _, _) = send(
        &env.app,
        json_body(
            "PUT",
            &format!("/api/docs/{second}/book-folder"),
            serde_json::json!({"vault":"Fieldbook","folder":"Books","chapters":[]}),
        ),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    let (status, _, body) = send(
        &env.app,
        Request::builder()
            .uri(format!("/api/docs/{second}/book-folder"))
            .body(Body::empty())
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    let cleared: serde_json::Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(cleared["chapters"], serde_json::json!([]));
    let (status, _, _) = send(
        &env.app,
        Request::builder()
            .method("DELETE")
            .uri("/api/docs/999/book-folder")
            .body(Body::empty())
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::NOT_FOUND);
}

#[tokio::test]
async fn book_folder_follows_rename_missing_return_and_not_changed_edition() {
    let env = setup().await;
    let file = env.state.config.books_dir.join("book.pdf");
    fs::write(&file, b"%PDF-1.4 original edition").unwrap();
    book_reader::index::reconcile(&env.state.db, &env.state.config.books_dir, 1_000, &[]).unwrap();
    let original = env
        .state
        .db
        .documents_snapshot()
        .unwrap()
        .into_iter()
        .find(|d| d.path == "book.pdf")
        .unwrap()
        .id;
    let mapping = serde_json::json!({
        "vault": "Fieldbook",
        "folder": "Books/Algorithm",
        "chapters": [{"first_page": 97, "last_page": 124, "filename": "04 - Sorting.md"}]
    });
    let (status, _, _) = send(
        &env.app,
        json_body(
            "PUT",
            &format!("/api/docs/{original}/book-folder"),
            mapping.clone(),
        ),
    )
    .await;
    assert_eq!(status, StatusCode::OK);

    let renamed = env.state.config.books_dir.join("renamed.pdf");
    fs::rename(&file, &renamed).unwrap();
    book_reader::index::reconcile(&env.state.db, &env.state.config.books_dir, 2_000, &[]).unwrap();
    let doc = env.state.db.document(original).unwrap().unwrap();
    assert_eq!(doc.path, "renamed.pdf");
    let (status, _, body) = send(
        &env.app,
        Request::builder()
            .uri(format!("/api/docs/{original}/book-folder"))
            .body(Body::empty())
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(
        serde_json::from_slice::<serde_json::Value>(&body).unwrap(),
        mapping
    );

    fs::remove_file(&renamed).unwrap();
    book_reader::index::reconcile(&env.state.db, &env.state.config.books_dir, 3_000, &[]).unwrap();
    assert!(
        env.state
            .db
            .document(original)
            .unwrap()
            .unwrap()
            .missing_ms
            .is_some()
    );
    let (_, _, body) = send(
        &env.app,
        Request::builder()
            .uri(format!("/api/docs/{original}/book-folder"))
            .body(Body::empty())
            .unwrap(),
    )
    .await;
    assert_eq!(
        serde_json::from_slice::<serde_json::Value>(&body).unwrap(),
        mapping
    );

    fs::write(&renamed, b"%PDF-1.4 original edition").unwrap();
    book_reader::index::reconcile(&env.state.db, &env.state.config.books_dir, 4_000, &[]).unwrap();
    assert!(
        env.state
            .db
            .document(original)
            .unwrap()
            .unwrap()
            .missing_ms
            .is_none()
    );

    fs::write(&renamed, b"%PDF-1.4 changed edition with different bytes").unwrap();
    book_reader::index::reconcile(&env.state.db, &env.state.config.books_dir, 5_000, &[]).unwrap();
    let docs = env.state.db.documents_snapshot().unwrap();
    let replacement = docs
        .into_iter()
        .find(|d| d.path == "renamed.pdf" && d.missing_ms.is_none())
        .unwrap();
    assert_ne!(replacement.id, original);
    let (status, _, body) = send(
        &env.app,
        Request::builder()
            .uri(format!("/api/docs/{}/book-folder", replacement.id))
            .body(Body::empty())
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(
        serde_json::from_slice::<serde_json::Value>(&body).unwrap(),
        serde_json::Value::Null
    );
}

#[tokio::test]
async fn spa_fallback_serves_index_for_client_routes() {
    let mut env = setup().await;
    let dist: PathBuf = env._root.path().join("dist");
    fs::create_dir_all(&dist).unwrap();
    fs::write(dist.join("index.html"), "<html>app</html>").unwrap();
    fs::write(dist.join("asset.js"), "console.log(1)").unwrap();
    let mut config = (*env.state.config).clone();
    config.frontend_dist = Some(dist);
    env.state.config = Arc::new(config);
    env.app = build_router(env.state.clone());

    let (status, headers, body) = send(
        &env.app,
        Request::builder()
            .uri("/read/42")
            .body(Body::empty())
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert!(
        headers
            .get(header::CONTENT_TYPE)
            .unwrap()
            .to_str()
            .unwrap()
            .starts_with("text/html")
    );
    assert_eq!(body, b"<html>app</html>");

    let citation = format!("/read/by-hash/{}?page=142", "a".repeat(64));
    let (status, headers, body) = send(
        &env.app,
        Request::builder()
            .uri(&citation)
            .body(Body::empty())
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert!(
        headers
            .get(header::CONTENT_TYPE)
            .unwrap()
            .to_str()
            .unwrap()
            .starts_with("text/html")
    );
    assert_eq!(body, b"<html>app</html>");

    let (status, _, body) = send(
        &env.app,
        Request::builder()
            .uri("/asset.js")
            .body(Body::empty())
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body, b"console.log(1)");

    let (status, _, _) = send(
        &env.app,
        Request::builder()
            .uri("/api/unknown")
            .body(Body::empty())
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::NOT_FOUND);
}

#[tokio::test]
async fn screenshots_save_to_local_folder_and_are_served() {
    const TINY_PNG: &str = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
    let env = setup().await;
    let id = env
        .state
        .db
        .insert_document("hash-shot", "ml/book.pdf", 100, 1, 1)
        .unwrap();
    env.state
        .db
        .update_document_metadata(id, Some(10), Some("Optimization Notes"), None)
        .unwrap();
    let (status, _, body) = send(
        &env.app,
        json_body(
            "POST",
            "/api/screenshots",
            json!({
                "doc_id": id,
                "page": 2,
                "media_type": "image/png",
                "data_base64": TINY_PNG
            }),
        ),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    let record: serde_json::Value = serde_json::from_slice(&body).unwrap();
    let filename = record["filename"].as_str().unwrap();
    assert!(filename.starts_with("optimization-notes-p002-"));
    assert!(filename.ends_with(".png"));
    assert_eq!(record["doc_id"], id);
    assert_eq!(record["page"], 2);
    assert_eq!(record["bytes"], 68);
    let saved_path = env.state.config.screenshots_dir.join(filename);
    assert!(saved_path.is_file());
    assert_eq!(fs::read(&saved_path).unwrap(), {
        use base64::Engine as _;
        base64::engine::general_purpose::STANDARD
            .decode(TINY_PNG)
            .unwrap()
    });
    assert_eq!(record["url"], format!("/api/screenshots/{filename}"));

    let (status, _, body) = send(
        &env.app,
        Request::builder()
            .uri("/api/screenshots")
            .body(Body::empty())
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    let listing: serde_json::Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(
        listing["directory"],
        env.state.config.screenshots_dir.to_string_lossy().as_ref()
    );
    assert_eq!(listing["screenshots"][0]["filename"], filename);
    assert_eq!(listing["screenshots"][0]["bytes"], 68);
    assert_eq!(
        listing["screenshots"][0]["url"],
        format!("/api/screenshots/{filename}")
    );

    let (status, headers, body) = send(
        &env.app,
        Request::builder()
            .uri(format!("/api/screenshots/{filename}"))
            .body(Body::empty())
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(
        headers.get(header::CONTENT_TYPE).unwrap().to_str().unwrap(),
        "image/png"
    );
    assert!(!body.is_empty());
    let (status, _, _) = send(
        &env.app,
        Request::builder()
            .uri("/api/screenshots/missing.png")
            .body(Body::empty())
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::NOT_FOUND);

    let (status, _, _) = send(
        &env.app,
        json_body(
            "POST",
            "/api/screenshots",
            json!({
                "doc_id": id,
                "page": 2,
                "media_type": "image/jpeg",
                "data_base64": TINY_PNG
            }),
        ),
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    let (status, _, _) = send(
        &env.app,
        json_body(
            "POST",
            "/api/screenshots",
            json!({
                "doc_id": id,
                "page": 11,
                "media_type": "image/png",
                "data_base64": TINY_PNG
            }),
        ),
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    let (status, _, _) = send(
        &env.app,
        json_body(
            "POST",
            "/api/screenshots",
            json!({
                "doc_id": 9999,
                "page": 1,
                "media_type": "image/png",
                "data_base64": TINY_PNG
            }),
        ),
    )
    .await;
    assert_eq!(status, StatusCode::NOT_FOUND);
}

#[tokio::test]
async fn screenshots_reject_malformed_or_mislabeled_images() {
    use base64::Engine as _;
    const TINY_PNG: &str = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
    let env = setup().await;
    let jpeg = base64::engine::general_purpose::STANDARD.encode(b"\xff\xd8\xff\xe0rest");
    let text = base64::engine::general_purpose::STANDARD.encode(b"<html><script>alert(1)</script>");
    let cases = [
        ("image/png", jpeg.as_str()),
        ("image/png", text.as_str()),
        ("image/png", "not base64!!!"),
        ("image/png", ""),
        ("image/jpeg", TINY_PNG),
    ];
    for (media_type, data_base64) in cases {
        let (status, _, body) = send(
            &env.app,
            json_body(
                "POST",
                "/api/screenshots",
                json!({
                    "media_type": media_type,
                    "data_base64": data_base64
                }),
            ),
        )
        .await;
        assert_eq!(
            status,
            StatusCode::BAD_REQUEST,
            "media_type={media_type} data={data_base64}"
        );
        assert!(String::from_utf8_lossy(&body).contains("error"));
    }
    let dir = &env.state.config.screenshots_dir;
    assert!(
        !dir.exists() || fs::read_dir(dir).unwrap().next().is_none(),
        "rejected screenshots must not be written"
    );
}

#[tokio::test]
async fn shelf_pin_filter_detail_and_removal() {
    let env = setup().await;
    let a = env
        .state
        .db
        .insert_document("hash-shelf-a", "shelf/a.pdf", 100, 1, 1)
        .unwrap();
    let b = env
        .state
        .db
        .insert_document("hash-shelf-b", "shelf/b.pdf", 100, 1, 1)
        .unwrap();

    let (status, _, body) = send(
        &env.app,
        Request::builder()
            .method("PUT")
            .uri(format!("/api/docs/{a}/shelf"))
            .body(Body::empty())
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    let value: serde_json::Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(value["shelved"], true);
    assert_eq!(value["shelf_count"], 1);
    let (_, _, body) = send(
        &env.app,
        Request::builder()
            .uri("/api/health")
            .body(Body::empty())
            .unwrap(),
    )
    .await;
    let health: serde_json::Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(health["counts"]["shelf"], 1);

    let (status, _, body) = send(
        &env.app,
        Request::builder()
            .uri(format!("/api/docs/{a}"))
            .body(Body::empty())
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    let detail: serde_json::Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(detail["shelved"], true);

    let (status, _, body) = send(
        &env.app,
        Request::builder()
            .uri("/api/library?filter=shelf&sort=recent_read")
            .body(Body::empty())
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    let list: serde_json::Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(list.as_array().unwrap().len(), 1);
    assert_eq!(list[0]["id"], a);
    assert_eq!(list[0]["shelved"], true);

    let (status, _, body) = send(
        &env.app,
        Request::builder()
            .uri("/api/library?filter=shelf")
            .body(Body::empty())
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(
        serde_json::from_slice::<serde_json::Value>(&body)
            .unwrap()
            .as_array()
            .unwrap()
            .len(),
        1
    );

    let (status, _, body) = send(
        &env.app,
        Request::builder()
            .method("DELETE")
            .uri(format!("/api/docs/{a}/shelf"))
            .body(Body::empty())
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    let value: serde_json::Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(value["shelved"], false);
    assert_eq!(value["shelf_count"], 0);

    let (status, _, body) = send(
        &env.app,
        Request::builder()
            .uri("/api/library?filter=shelf")
            .body(Body::empty())
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(
        serde_json::from_slice::<serde_json::Value>(&body)
            .unwrap()
            .as_array()
            .unwrap()
            .len(),
        0
    );

    let (_, _, body) = send(
        &env.app,
        Request::builder()
            .uri(format!("/api/docs/{b}"))
            .body(Body::empty())
            .unwrap(),
    )
    .await;
    let detail: serde_json::Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(detail["shelved"], false);

    let (status, _, _) = send(
        &env.app,
        Request::builder()
            .method("PUT")
            .uri("/api/docs/999/shelf")
            .body(Body::empty())
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::NOT_FOUND);
}

#[tokio::test]
async fn library_dirs_doc_events_and_validation() {
    let env = setup().await;
    let a = env
        .state
        .db
        .insert_document("hash-lib-a", "math/calculus/a.pdf", 200, 10, 100)
        .unwrap();
    let b = env
        .state
        .db
        .insert_document("hash-lib-b", "cs/systems/b.pdf", 300, 20, 200)
        .unwrap();
    env.state
        .db
        .update_document_metadata(a, Some(100), Some("Alpha Calculus"), Some("Ada"))
        .unwrap();
    env.state
        .db
        .update_document_metadata(b, Some(50), Some("Beta Systems"), Some("Grace"))
        .unwrap();
    env.state.db.add_event(a, "added", 100, None).unwrap();
    env.state.db.add_event(a, "opened", 150, None).unwrap();

    // Invalid sort and filter are rejected with 400.
    let (status, _, _) = send(
        &env.app,
        Request::builder()
            .uri("/api/library?sort=bogus")
            .body(Body::empty())
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);

    let (status, _, _) = send(
        &env.app,
        Request::builder()
            .uri("/api/library?filter=bogus")
            .body(Body::empty())
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);

    // Search + sort + dir filtering work over HTTP.
    let (status, _, body) = send(
        &env.app,
        Request::builder()
            .uri("/api/library?dir=math&q=Alpha&sort=title&limit=10&offset=0")
            .body(Body::empty())
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    let list: serde_json::Value = serde_json::from_slice(&body).unwrap();
    let rows = list.as_array().unwrap();
    assert_eq!(rows.len(), 1);
    assert_eq!(rows[0]["id"], a);
    assert_eq!(rows[0]["title"], "Alpha Calculus");

    // /api/dirs returns folder counts.
    let (status, _, body) = send(
        &env.app,
        Request::builder()
            .uri("/api/dirs")
            .body(Body::empty())
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    let dirs: serde_json::Value = serde_json::from_slice(&body).unwrap();
    let paths: Vec<&str> = dirs
        .as_array()
        .unwrap()
        .iter()
        .filter_map(|row| row["path"].as_str())
        .collect();
    assert!(paths.contains(&"math/calculus"));
    assert!(paths.contains(&"cs/systems"));

    // /api/docs/{id}/events returns per-doc events and 404 for unknown doc.
    let (status, _, body) = send(
        &env.app,
        Request::builder()
            .uri(format!("/api/docs/{a}/events?limit=1"))
            .body(Body::empty())
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    let events: serde_json::Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(events.as_array().unwrap().len(), 1);
    assert_eq!(events[0]["kind"], "opened");

    let (status, _, _) = send(
        &env.app,
        Request::builder()
            .uri("/api/docs/9999/events")
            .body(Body::empty())
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::NOT_FOUND);
}

#[tokio::test]
async fn path_traversal_and_missing_file_boundaries_are_enforced() {
    let mut env = setup().await;
    let dist = env._root.path().join("dist");
    fs::create_dir_all(&dist).unwrap();
    fs::write(dist.join("index.html"), "<html>app</html>").unwrap();
    fs::write(env._root.path().join("secret.txt"), "top-secret").unwrap();
    fs::write(
        env.state
            .config
            .screenshots_dir
            .parent()
            .unwrap()
            .join("escape.png"),
        b"nope",
    )
    .unwrap();
    let mut config = (*env.state.config).clone();
    config.frontend_dist = Some(dist);
    env.state.config = Arc::new(config);
    env.app = build_router(env.state.clone());

    // SPA handler must not traverse outside frontend_dist and must 404 missing dotted assets.
    let (status, _, body) = send(
        &env.app,
        Request::builder()
            .uri("/..%2Fsecret.txt")
            .body(Body::empty())
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::NOT_FOUND);
    assert!(!body.windows(10).any(|w| w == b"top-secret"));

    let (status, _, _) = send(
        &env.app,
        Request::builder()
            .uri("/missing-chunk.js")
            .body(Body::empty())
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::NOT_FOUND);

    // Screenshot serving rejects traversal and invalid filenames.
    for bad in ["..%2Fescape.png", "not-a-png.txt", ".hidden.png"] {
        let (status, _, _) = send(
            &env.app,
            Request::builder()
                .uri(format!("/api/screenshots/{bad}"))
                .body(Body::empty())
                .unwrap(),
        )
        .await;
        assert_eq!(status, StatusCode::NOT_FOUND, "bad screenshot {bad}");
    }

    // Document file serving rejects missing flag and traversal paths stored in DB.
    let traversal_id = env
        .state
        .db
        .insert_document("hash-trav", "../secret.txt", 10, 1, 1)
        .unwrap();
    let (status, _, _) = send(
        &env.app,
        Request::builder()
            .uri(format!("/api/docs/{traversal_id}/file"))
            .body(Body::empty())
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::NOT_FOUND);

    let missing_id = env
        .state
        .db
        .insert_document("hash-miss", "gone.pdf", 10, 1, 1)
        .unwrap();
    env.state.db.set_document_missing(missing_id, 50).unwrap();
    let (status, _, _) = send(
        &env.app,
        Request::builder()
            .uri(format!("/api/docs/{missing_id}/file"))
            .body(Body::empty())
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::NOT_FOUND);
}

#[tokio::test]
async fn rescan_triggers_reconcile_and_events_stream_delivers_live_sse() {
    let env = setup().await;
    let pdf_path = env.state.config.books_dir.join("live/book.pdf");
    common::write_test_pdf(&pdf_path, &["Live stream page one"]);

    // Connect to /api/events/stream before triggering rescan.
    let resp = env
        .app
        .clone()
        .oneshot(
            Request::builder()
                .uri("/api/events/stream")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(resp.status(), StatusCode::OK);
    assert!(
        resp.headers()
            .get(header::CONTENT_TYPE)
            .unwrap()
            .to_str()
            .unwrap()
            .starts_with("text/event-stream")
    );
    let mut body = resp.into_body();

    let (status, _, _) = send(
        &env.app,
        Request::builder()
            .method("POST")
            .uri("/api/rescan")
            .body(Body::empty())
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::ACCEPTED);

    let mut collected = String::new();
    let deadline = tokio::time::Instant::now() + std::time::Duration::from_secs(5);
    while tokio::time::Instant::now() < deadline {
        let remaining = deadline.saturating_duration_since(tokio::time::Instant::now());
        match tokio::time::timeout(remaining, body.frame()).await {
            Ok(Some(Ok(frame))) => {
                if let Some(data) = frame.data_ref() {
                    collected.push_str(&String::from_utf8_lossy(data));
                    if collected.contains("event: doc")
                        && collected.contains("event: activity")
                        && collected.contains("\"active\":false")
                    {
                        break;
                    }
                }
            }
            _ => break,
        }
    }
    assert!(
        collected.contains("event: indexing"),
        "expected indexing SSE event: {collected}"
    );
    assert!(
        collected.contains("event: doc"),
        "expected doc SSE event: {collected}"
    );
    assert!(
        collected.contains("event: activity"),
        "expected activity SSE event: {collected}"
    );
    assert_eq!(env.state.db.counts().unwrap().0, 1);
}

#[tokio::test]
async fn thumbnail_worker_renders_cover_broadcasts_sse_and_recovers_on_retry() {
    let env = setup().await;
    let mut rx = env.state.tx.subscribe();

    // Missing thumbnail returns 404 before enqueue.
    let broken_path = env.state.config.books_dir.join("broken.pdf");
    fs::write(&broken_path, b"not a valid pdf").unwrap();
    let broken_id = env
        .state
        .db
        .insert_document("hash-thumb-broken", "broken.pdf", 15, 1, 1)
        .unwrap();
    let (status, _, _) = send(
        &env.app,
        Request::builder()
            .uri(format!("/api/docs/{broken_id}/thumb"))
            .body(Body::empty())
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::NOT_FOUND);

    // Enqueue broken file: worker marks failure and does not serve a PNG.
    env.state
        .thumbs
        .enqueue_if_needed(broken_id, "hash-thumb-broken", broken_path.clone(), false);
    for _ in 0..80 {
        if !env.state.thumbs.is_queued("hash-thumb-broken") {
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(25)).await;
    }
    assert!(!env.state.thumbs.exists("hash-thumb-broken"));

    // Replace with a real PDF: retry=false stays skipped; retry=true renders and broadcasts SSE.
    common::write_test_pdf(&broken_path, &["Cover page one", "Page two"]);
    env.state
        .thumbs
        .enqueue_if_needed(broken_id, "hash-thumb-broken", broken_path.clone(), false);
    assert!(!env.state.thumbs.is_queued("hash-thumb-broken"));

    env.state
        .thumbs
        .enqueue_if_needed(broken_id, "hash-thumb-broken", broken_path, true);
    let mut saw_thumb_event = false;
    let deadline = tokio::time::Instant::now() + std::time::Duration::from_secs(5);
    while tokio::time::Instant::now() < deadline {
        if env.state.thumbs.exists("hash-thumb-broken") && saw_thumb_event {
            break;
        }
        if let Ok(Ok(msg)) =
            tokio::time::timeout(std::time::Duration::from_millis(100), rx.recv()).await
            && msg.event == "thumb"
            && msg.data.contains(&broken_id.to_string())
        {
            saw_thumb_event = true;
        }
    }
    assert!(env.state.thumbs.exists("hash-thumb-broken"));
    assert!(saw_thumb_event);

    let (status, headers, body) = send(
        &env.app,
        Request::builder()
            .uri(format!("/api/docs/{broken_id}/thumb"))
            .body(Body::empty())
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(headers.get(header::CONTENT_TYPE).unwrap(), "image/png");
    assert!(body.starts_with(b"\x89PNG\r\n\x1a\n"));

    // Metadata extraction via pdfinfo updated page count.
    assert_eq!(
        env.state.db.document(broken_id).unwrap().unwrap().pages,
        Some(2)
    );
}
