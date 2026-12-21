use std::collections::HashSet;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};

use serde_json::json;
use tokio::process::Command;
use tokio::sync::mpsc;

use crate::db::Db;
use crate::state::{SseMessage, now_ms};

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct PdfMetadata {
    pub pages: Option<i64>,
    pub title: Option<String>,
    pub author: Option<String>,
}

pub fn parse_pdfinfo(stdout: &str) -> PdfMetadata {
    let mut meta = PdfMetadata::default();
    for line in stdout.lines() {
        let Some((key, value)) = line.split_once(':') else {
            continue;
        };
        let key = key.trim();
        let value = value.trim();
        match key {
            "Pages" => meta.pages = value.parse().ok(),
            "Title" if !value.is_empty() => meta.title = Some(value.to_string()),
            "Author" if !value.is_empty() => meta.author = Some(value.to_string()),
            _ => {}
        }
    }
    meta
}

#[derive(Clone, Debug)]
struct ThumbJob {
    doc_id: i64,
    hash: String,
    abs_path: PathBuf,
}

#[derive(Clone)]
pub struct ThumbManager {
    sender: mpsc::UnboundedSender<ThumbJob>,
    queued: Arc<Mutex<HashSet<String>>>,
    failed: Arc<Mutex<HashSet<String>>>,
    thumbs_dir: PathBuf,
    db: Arc<Db>,
    tx: tokio::sync::broadcast::Sender<SseMessage>,
}

impl ThumbManager {
    /// Create the manager and spawn `count` worker tasks on the current runtime.
    pub fn start(
        db: Arc<Db>,
        thumbs_dir: PathBuf,
        tx: tokio::sync::broadcast::Sender<SseMessage>,
        count: usize,
    ) -> Self {
        let (sender, receiver) = mpsc::unbounded_channel::<ThumbJob>();
        let manager = Self {
            sender,
            queued: Arc::new(Mutex::new(HashSet::new())),
            failed: Arc::new(Mutex::new(HashSet::new())),
            thumbs_dir,
            db,
            tx,
        };
        let receiver = Arc::new(tokio::sync::Mutex::new(receiver));
        for _ in 0..count.max(1) {
            let mgr = manager.clone();
            let rx = receiver.clone();
            tokio::spawn(async move {
                loop {
                    let job = {
                        let mut guard = rx.lock().await;
                        guard.recv().await
                    };
                    let Some(job) = job else { break };
                    mgr.process(job).await;
                }
            });
        }
        manager
    }

    pub fn thumb_path(&self, hash: &str) -> PathBuf {
        self.thumbs_dir.join(format!("{hash}.png"))
    }

    pub fn exists(&self, hash: &str) -> bool {
        self.thumb_path(hash).is_file()
    }

    pub fn is_queued(&self, hash: &str) -> bool {
        self.queued.lock().unwrap().contains(hash)
    }

    pub fn enqueue_if_needed(&self, doc_id: i64, hash: &str, abs_path: PathBuf, retry: bool) {
        if self.exists(hash) {
            return;
        }
        {
            let mut failed = self.failed.lock().unwrap();
            if retry {
                failed.remove(hash);
            } else if failed.contains(hash) {
                return;
            }
        }
        {
            let mut queued = self.queued.lock().unwrap();
            if !queued.insert(hash.to_string()) {
                return;
            }
        }
        let job = ThumbJob {
            doc_id,
            hash: hash.to_string(),
            abs_path,
        };
        if self.sender.send(job).is_err() {
            self.queued.lock().unwrap().remove(hash);
        }
    }

    async fn process(&self, job: ThumbJob) {
        let result = self.process_inner(&job).await;
        match result {
            Ok(true) => {
                self.queued.lock().unwrap().remove(&job.hash);
                self.failed.lock().unwrap().remove(&job.hash);
                let _ = self.tx.send(SseMessage {
                    event: "thumb".into(),
                    data: json!({ "doc_id": job.doc_id }).to_string(),
                });
            }
            Ok(false) => {
                // File absent; allow a future pass to retry when it returns.
                self.queued.lock().unwrap().remove(&job.hash);
            }
            Err(e) => {
                tracing::warn!("thumbnail failed for {}: {e}", job.hash);
                self.queued.lock().unwrap().remove(&job.hash);
                self.failed.lock().unwrap().insert(job.hash.clone());
            }
        }
    }

    async fn process_inner(&self, job: &ThumbJob) -> Result<bool, String> {
        if !job.abs_path.is_file() {
            return Ok(false);
        }
        // Metadata first (best effort).
        if let Ok(output) = Command::new("pdfinfo").arg(&job.abs_path).output().await
            && output.status.success()
        {
            let meta = parse_pdfinfo(&String::from_utf8_lossy(&output.stdout));
            if meta.pages.is_some() || meta.title.is_some() || meta.author.is_some() {
                let _ = self.db.update_document_metadata(
                    job.doc_id,
                    meta.pages,
                    meta.title.as_deref(),
                    meta.author.as_deref(),
                );
            }
        }

        let final_path = self.thumb_path(&job.hash);
        if final_path.is_file() {
            return Ok(true);
        }
        std::fs::create_dir_all(&self.thumbs_dir).map_err(|e| e.to_string())?;
        let tmp_base = self
            .thumbs_dir
            .join(format!(".{}.tmp-{}", job.hash, now_ms()));
        let tmp_base_str = tmp_base.to_string_lossy().to_string();
        let abs_str = job.abs_path.to_string_lossy().to_string();
        let output = Command::new("pdftoppm")
            .args([
                "-f",
                "1",
                "-l",
                "1",
                "-scale-to",
                "400",
                "-png",
                "-singlefile",
                &abs_str,
                &tmp_base_str,
            ])
            .output()
            .await
            .map_err(|e| e.to_string())?;
        if !output.status.success() {
            let _ = std::fs::remove_file(format!("{tmp_base_str}.png"));
            let stderr = String::from_utf8_lossy(&output.stderr);
            return Err(format!(
                "pdftoppm exited {}: {}",
                output.status,
                stderr.trim()
            ));
        }
        let tmp_png = PathBuf::from(format!("{tmp_base_str}.png"));
        if !tmp_png.is_file() {
            return Err("pdftoppm produced no output".into());
        }
        if let Err(e) = std::fs::rename(&tmp_png, &final_path) {
            let _ = std::fs::remove_file(&tmp_png);
            return Err(e.to_string());
        }
        Ok(true)
    }
}

#[cfg(test)]
mod tests {
    use super::parse_pdfinfo;

    #[test]
    fn parses_standard_pdfinfo_output() {
        let out = "Title:          A Book: Subtitle\nAuthor:         Ada Lovelace\nProducer:       x\nPages:          321\n";
        let m = parse_pdfinfo(out);
        assert_eq!(m.pages, Some(321));
        assert_eq!(m.title.as_deref(), Some("A Book: Subtitle"));
        assert_eq!(m.author.as_deref(), Some("Ada Lovelace"));
    }

    #[test]
    fn handles_missing_and_empty_fields() {
        let out = "Title:\nAuthor:   \nPages:          1\n";
        let m = parse_pdfinfo(out);
        assert_eq!(m.pages, Some(1));
        assert_eq!(m.title, None);
        assert_eq!(m.author, None);
    }
}
