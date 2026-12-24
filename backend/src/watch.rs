use std::collections::{HashMap, HashSet};
use std::sync::mpsc;
use std::time::Duration;

use notify::{Event, RecursiveMode, Watcher};

use crate::state::{AppState, now_ms, run_reconcile};

pub struct Coalescer {
    idle_ms: i64,
    pending: HashMap<String, i64>,
}

impl Coalescer {
    pub fn new(idle_ms: i64) -> Self {
        Self {
            idle_ms,
            pending: HashMap::new(),
        }
    }

    pub fn mark(&mut self, path: &str, now_ms: i64) {
        self.pending.insert(path.to_string(), now_ms);
    }

    pub fn ready(&mut self, now_ms: i64) -> Vec<String> {
        let idle = self.idle_ms;
        let mut out: Vec<String> = self
            .pending
            .iter()
            .filter(|(_, ts)| now_ms - **ts >= idle)
            .map(|(p, _)| p.clone())
            .collect();
        out.sort();
        for p in &out {
            self.pending.remove(p);
        }
        out
    }

    pub fn has_pending(&self) -> bool {
        !self.pending.is_empty()
    }
}

pub(crate) fn watch_keys_for_event(
    books_dir: &std::path::Path,
    event: &Event,
    ignore_dirs: &[String],
) -> Vec<String> {
    // Our own scans, hashing, and thumbnail jobs open files; only real
    // content/name changes matter.
    if matches!(
        event.kind,
        notify::EventKind::Access(_) | notify::EventKind::Other
    ) {
        return Vec::new();
    }
    let mut keys = Vec::new();
    for path in &event.paths {
        let Ok(rel) = path.strip_prefix(books_dir) else {
            tracing::debug!(?event.kind, ?path, "watch event outside root");
            continue;
        };
        let rel_str = rel.to_string_lossy().replace('\\', "/");
        if rel_str.is_empty() || rel_str.split('/').any(|seg| seg.starts_with('.')) {
            continue;
        }
        if crate::index::is_ignored(&rel_str, ignore_dirs) {
            continue;
        }
        let is_pdf = path
            .extension()
            .map(|e| e.eq_ignore_ascii_case("pdf"))
            .unwrap_or(false);
        if is_pdf {
            keys.push(rel_str);
        } else if path.is_dir() {
            // Directory creates/renames can move PDFs inside; full rescan.
            keys.push("__full__".into());
        }
    }
    keys
}

pub fn start_watcher(state: AppState) -> Result<(), String> {
    let books_dir = state.config.books_dir.clone();
    let ignore_dirs = state.config.ignore_dirs.clone();
    let (event_tx, event_rx) = mpsc::channel::<notify::Result<Event>>();
    let mut watcher = notify::recommended_watcher(move |res| {
        let _ = event_tx.send(res);
    })
    .map_err(|e| e.to_string())?;
    watcher
        .watch(&books_dir, RecursiveMode::Recursive)
        .map_err(|e| format!("watching {}: {e}", books_dir.display()))?;

    let handle = tokio::runtime::Handle::current();
    std::thread::Builder::new()
        .name("book-reader-watch".into())
        .spawn(move || {
            let _watcher = watcher;
            let mut coalescer = Coalescer::new(500);
            let mut last_reconcile_err_log = 0i64;
            loop {
                match event_rx.recv_timeout(Duration::from_millis(100)) {
                    Ok(Ok(event)) => {
                        for key in watch_keys_for_event(&books_dir, &event, &ignore_dirs) {
                            tracing::debug!(?event.kind, %key, "watcher marked");
                            coalescer.mark(&key, now_ms());
                        }
                    }
                    Ok(Err(e)) => tracing::warn!("watcher error: {e}"),
                    Err(mpsc::RecvTimeoutError::Timeout) => {}
                    Err(mpsc::RecvTimeoutError::Disconnected) => break,
                }
                let ready = coalescer.ready(now_ms());
                if !ready.is_empty() {
                    tracing::debug!(?ready, "watcher reconcile triggered");
                    if let Err(e) = handle.block_on(run_reconcile(&state, HashSet::new())) {
                        let now = now_ms();
                        if now - last_reconcile_err_log > 10_000 {
                            last_reconcile_err_log = now;
                            tracing::error!("watcher reconcile error: {e}");
                        }
                    }
                }
            }
        })
        .map_err(|e| e.to_string())?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use std::path::PathBuf;

    use notify::event::{AccessKind, CreateKind, ModifyKind};
    use notify::{Event, EventKind};

    use super::{Coalescer, watch_keys_for_event};

    #[test]
    fn waits_for_idle_window() {
        let mut c = Coalescer::new(500);
        c.mark("a.pdf", 1_000);
        assert!(c.ready(1_499).is_empty());
        assert_eq!(c.ready(1_500), vec!["a.pdf"]);
        assert!(c.ready(1_600).is_empty());
    }

    #[test]
    fn repeated_marks_reset_idle_window() {
        let mut c = Coalescer::new(500);
        c.mark("a.pdf", 0);
        c.mark("a.pdf", 200);
        assert!(c.ready(699).is_empty());
        assert_eq!(c.ready(700), vec!["a.pdf"]);
    }

    #[test]
    fn ready_is_sorted_and_partial() {
        let mut c = Coalescer::new(100);
        c.mark("b.pdf", 0);
        c.mark("a.pdf", 50);
        assert_eq!(c.ready(100), vec!["b.pdf"]);
        assert!(c.has_pending());
        assert_eq!(c.ready(150), vec!["a.pdf"]);
        assert!(!c.has_pending());
    }

    #[test]
    fn event_filter_ignores_access_dotfiles_non_pdfs_and_outside_paths() {
        let root = tempfile::tempdir().unwrap();
        let sub = root.path().join("math");
        std::fs::create_dir_all(&sub).unwrap();

        let access =
            Event::new(EventKind::Access(AccessKind::Any)).add_path(root.path().join("a.pdf"));
        assert!(watch_keys_for_event(root.path(), &access, &[]).is_empty());

        let create_pdf = Event::new(EventKind::Create(CreateKind::File))
            .add_path(sub.join("Book.PDF"))
            .add_path(sub.join("notes.txt"))
            .add_path(sub.join(".hidden.pdf"))
            .add_path(root.path().join(".git/a.pdf"))
            .add_path(PathBuf::from("/outside/other.pdf"));
        assert_eq!(
            watch_keys_for_event(root.path(), &create_pdf, &[]),
            vec!["math/Book.PDF"]
        );

        let dir_modify = Event::new(EventKind::Modify(ModifyKind::Any)).add_path(sub);
        assert_eq!(
            watch_keys_for_event(root.path(), &dir_modify, &[]),
            vec!["__full__"]
        );
    }

    #[test]
    fn event_filter_skips_ignored_folders() {
        let root = tempfile::tempdir().unwrap();
        let ignored = root.path().join("electronics/rf-antenna/ARRL");
        std::fs::create_dir_all(&ignored).unwrap();

        let create_pdf = Event::new(EventKind::Create(CreateKind::File))
            .add_path(ignored.join("book.pdf"))
            .add_path(root.path().join("electronics/rf-antenna/ARRL-book.pdf"));
        let ignore = vec!["electronics/rf-antenna/ARRL".to_string()];
        assert_eq!(
            watch_keys_for_event(root.path(), &create_pdf, &ignore),
            vec!["electronics/rf-antenna/ARRL-book.pdf"]
        );
    }
}
