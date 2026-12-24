use std::collections::{BTreeSet, HashSet};
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{SystemTime, UNIX_EPOCH};

use serde_json::json;
use tokio::sync::broadcast;

use crate::ai::AiService;
use crate::config::Config;
use crate::db::{Db, display_title};
use crate::index::{ReconcileOutcome, reconcile};
use crate::model::{DocumentSummary, ReadingState};
use crate::text_index::TextIndexer;
use crate::thumbs::ThumbManager;

#[derive(Clone, Debug)]
pub struct SseMessage {
    pub event: String,
    pub data: String,
}

#[derive(Clone)]
pub struct AppState {
    pub config: Arc<Config>,
    pub db: Arc<Db>,
    pub tx: broadcast::Sender<SseMessage>,
    pub indexing: Arc<AtomicBool>,
    pub thumbs: ThumbManager,
    pub text_index: TextIndexer,
    pub ai: AiService,
}

pub fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

impl AppState {
    pub fn broadcast(&self, event: &str, data: serde_json::Value) {
        let _ = self.tx.send(SseMessage {
            event: event.to_string(),
            data: data.to_string(),
        });
    }
}

pub fn summary_from_state(state: &AppState, id: i64) -> Option<DocumentSummary> {
    let detail = state.db.document_detail(id).ok()??;
    let summary = DocumentSummary {
        id: detail.id,
        hash: detail.hash.clone(),
        path: detail.path,
        title: detail.title,
        author: detail.author,
        pages: detail.pages,
        size: detail.size,
        mtime_ms: detail.mtime_ms,
        added_ms: detail.added_ms,
        missing: detail.missing,
        last_opened_ms: detail.last_opened_ms,
        read_page: detail.read_state.map(|s: ReadingState| s.page),
        has_thumb: state.thumbs.exists(&detail.hash),
        shelved: detail.shelved,
    };
    Some(summary)
}

pub fn broadcast_activity_row(
    state: &AppState,
    doc_id: i64,
    event_id: i64,
    kind: &str,
    ts_ms: i64,
    detail: Option<&serde_json::Value>,
) {
    let Ok(Some(doc)) = state.db.document(doc_id) else {
        return;
    };
    let title = display_title(&doc.title, &doc.path);
    state.broadcast(
        "activity",
        json!({
            "id": event_id,
            "doc_id": doc_id,
            "doc_title": title,
            "kind": kind,
            "ts_ms": ts_ms,
            "detail": detail,
        }),
    );
}

pub fn broadcast_doc(state: &AppState, doc_id: i64) {
    if let Some(summary) = summary_from_state(state, doc_id)
        && let Ok(value) = serde_json::to_value(&summary)
    {
        state.broadcast("doc", value);
    }
}

/// Run a full reconcile pass unless one is already running.
pub async fn run_reconcile(
    state: &AppState,
    retry_hashes: HashSet<String>,
) -> Result<Option<ReconcileOutcome>, String> {
    if state
        .indexing
        .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
        .is_err()
    {
        return Ok(None);
    }
    state.broadcast("indexing", json!({ "active": true }));

    let db = state.db.clone();
    let books_dir = state.config.books_dir.clone();
    let ignore_dirs = state.config.ignore_dirs.clone();
    let now = now_ms();
    let joined =
        tokio::task::spawn_blocking(move || reconcile(&db, &books_dir, now, &ignore_dirs)).await;

    let result = match joined {
        Ok(Ok(outcome)) => Ok(outcome),
        Ok(Err(e)) => Err(format!("reconcile failed: {e}")),
        Err(e) => Err(format!("reconcile task failed: {e}")),
    };

    let outcome = match result {
        Ok(o) => o,
        Err(e) => {
            state.indexing.store(false, Ordering::SeqCst);
            state.broadcast("indexing", json!({ "active": false, "error": e }));
            tracing::error!("{e}");
            return Err(e);
        }
    };
    if let Err(error) = state.db.set_last_indexed_ms(now_ms()) {
        tracing::warn!("failed to record last indexed time: {error}");
    }

    let mut affected: BTreeSet<i64> = BTreeSet::new();
    for ev in &outcome.events {
        affected.insert(ev.doc_id);
        broadcast_activity_row(
            state,
            ev.doc_id,
            ev.id,
            &ev.kind,
            ev.ts_ms,
            ev.detail.as_ref(),
        );
    }
    for id in &affected {
        broadcast_doc(state, *id);
    }

    // Queue thumbnails/metadata for every non-missing document without a cover.
    if let Ok(docs) = state.db.documents_snapshot() {
        let thumbs_dir = state.config.thumbs_dir();
        let _ = std::fs::create_dir_all(&thumbs_dir);
        for doc in docs {
            if doc.missing_ms.is_some() {
                continue;
            }
            let retry = retry_hashes.contains(&doc.hash);
            let abs_path = state.config.books_dir.join(&doc.path);
            state
                .thumbs
                .enqueue_if_needed(doc.id, &doc.hash, abs_path.clone(), retry);
            if state.ai.configured() {
                state
                    .text_index
                    .enqueue_if_needed(doc.id, &doc.hash, abs_path, retry);
            }
        }
    }

    state.indexing.store(false, Ordering::SeqCst);
    state.broadcast("indexing", json!({ "active": false }));
    Ok(Some(outcome))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn reconcile_failure_broadcasts_indexing_error() {
        let dir = tempfile::tempdir().unwrap();
        let books_path = dir.path().join("not-a-directory");
        std::fs::write(&books_path, b"file").unwrap();
        let config = Arc::new(Config {
            books_dir: books_path,
            port: 0,
            data_dir: dir.path().join("data"),
            cache_dir: dir.path().join("cache"),
            screenshots_dir: dir.path().join("screenshots"),
            frontend_dist: None,
            openrouter_api_key: None,
            openrouter_base_url: "http://127.0.0.1:1".into(),
            ignore_dirs: Vec::new(),
        });
        let ai = AiService::new(&config);
        let db = Arc::new(Db::open_memory().unwrap());
        let (tx, mut rx) = broadcast::channel(16);
        let thumbs =
            ThumbManager::start(db.clone(), config.cache_dir.join("thumbs"), tx.clone(), 1);
        let text_index = TextIndexer::start(db.clone(), dir.path().join("cache"), 1);
        let state = AppState {
            config,
            db,
            tx,
            indexing: Arc::new(AtomicBool::new(false)),
            thumbs,
            text_index,
            ai,
        };
        // Ensure concurrent reconcile calls skip while indexing is already active.
        state.indexing.store(true, Ordering::SeqCst);
        let skipped = run_reconcile(&state, HashSet::new()).await.unwrap();
        assert!(skipped.is_none());
        state.indexing.store(false, Ordering::SeqCst);

        let error = run_reconcile(&state, HashSet::new()).await.unwrap_err();
        assert!(error.contains("reconcile failed"), "{error}");
        let mut saw_active = false;
        let mut saw_error = false;
        while let Ok(message) = rx.try_recv() {
            if message.event != "indexing" {
                continue;
            }
            let data: serde_json::Value = serde_json::from_str(&message.data).unwrap();
            if data["active"] == json!(true) {
                saw_active = true;
            }
            if data["active"] == json!(false) && data["error"] == json!(error) {
                saw_error = true;
            }
        }
        assert!(saw_active);
        assert!(saw_error);
        assert!(!state.indexing.load(Ordering::SeqCst));
    }
}
