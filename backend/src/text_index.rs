use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{SystemTime, UNIX_EPOCH};

use serde::Serialize;
use tokio::sync::mpsc;

use crate::db::Db;

pub const MAX_INDEXED_PAGES: usize = 2_000;
pub const MAX_PAGE_CHARS: usize = 50_000;
pub const MAX_DOC_CHARS: usize = 3_000_000;

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize)]
pub struct TextIndexStats {
    pub total: usize,
    pub indexed: usize,
    pub failed: usize,
    pub pending: usize,
    pub running: bool,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ExtractedPage {
    pub page: i64,
    pub text: String,
}

fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

pub fn clean_page_text(raw: &str) -> String {
    let normalized = raw.replace("\r\n", "\n").replace('\r', "\n");
    let mut out = String::with_capacity(normalized.len());
    let mut blank = false;
    for line in normalized.lines() {
        let line = line.replace('\u{000c}', "");
        let trimmed = line.trim();
        if trimmed.is_empty() {
            if !out.is_empty() && !blank {
                out.push('\n');
                blank = true;
            }
            continue;
        }
        blank = false;
        if !out.is_empty() && !out.ends_with('\n') {
            out.push('\n');
        }
        out.push_str(trimmed);
        out.push('\n');
    }
    out.trim().to_string()
}

pub fn split_text_pages(raw: &str) -> Vec<ExtractedPage> {
    let mut pages = Vec::new();
    let mut total_chars = 0usize;
    for (index, part) in raw.split('\u{000c}').enumerate() {
        if pages.len() >= MAX_INDEXED_PAGES || total_chars >= MAX_DOC_CHARS {
            break;
        }
        let mut text = clean_page_text(part);
        if text.is_empty() {
            continue;
        }
        if text.chars().count() > MAX_PAGE_CHARS {
            text = text.chars().take(MAX_PAGE_CHARS).collect();
        }
        let remaining = MAX_DOC_CHARS.saturating_sub(total_chars);
        if text.chars().count() > remaining {
            text = text.chars().take(remaining).collect();
            if text.is_empty() {
                break;
            }
        }
        total_chars += text.chars().count();
        pages.push(ExtractedPage {
            page: index as i64 + 1,
            text,
        });
    }
    pages
}

pub fn extract_page_from_pdf(pdf_path: &Path, page: i64) -> Result<String, String> {
    if page < 1 {
        return Err("page must be positive".into());
    }
    if !pdf_path.is_file() {
        return Err("PDF file is missing".into());
    }
    let page_arg = page.to_string();
    let output = Command::new("pdftotext")
        .args(["-f", &page_arg, "-l", &page_arg, "-enc", "UTF-8"])
        .arg(pdf_path)
        .arg("-")
        .output()
        .map_err(|error| format!("could not run pdftotext: {error}"))?;
    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        let detail = stderr.trim();
        return Err(if detail.is_empty() {
            format!("pdftotext exited {}", output.status)
        } else {
            format!("pdftotext exited {}: {detail}", output.status)
        });
    }
    let raw = String::from_utf8_lossy(&output.stdout);
    Ok(split_text_pages(&raw)
        .into_iter()
        .next()
        .map(|page| page.text)
        .unwrap_or_default())
}

pub fn extract_pages_from_pdf(pdf_path: &Path) -> Result<Vec<ExtractedPage>, String> {
    if !pdf_path.is_file() {
        return Err("PDF file is missing".into());
    }
    let output = Command::new("pdftotext")
        .args(["-enc", "UTF-8"])
        .arg(pdf_path)
        .arg("-")
        .output()
        .map_err(|error| format!("could not run pdftotext: {error}"))?;
    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        let detail = stderr.trim();
        return Err(if detail.is_empty() {
            format!("pdftotext exited {}", output.status)
        } else {
            format!("pdftotext exited {}: {detail}", output.status)
        });
    }
    let raw = String::from_utf8_lossy(&output.stdout);
    Ok(split_text_pages(&raw))
}

#[derive(Clone, Debug)]
struct TextJob {
    doc_id: i64,
    hash: String,
    abs_path: PathBuf,
}

#[derive(Clone)]
pub struct TextIndexer {
    sender: mpsc::UnboundedSender<TextJob>,
    queued: Arc<Mutex<HashSet<i64>>>,
    failed: Arc<Mutex<HashSet<i64>>>,
    active: Arc<AtomicUsize>,
    db: Arc<Db>,
    cache_dir: PathBuf,
}

impl TextIndexer {
    pub fn start(db: Arc<Db>, cache_dir: PathBuf, count: usize) -> Self {
        let (sender, receiver) = mpsc::unbounded_channel::<TextJob>();
        let manager = Self {
            sender,
            queued: Arc::new(Mutex::new(HashSet::new())),
            failed: Arc::new(Mutex::new(HashSet::new())),
            active: Arc::new(AtomicUsize::new(0)),
            db,
            cache_dir,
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

    pub fn stats(&self) -> TextIndexStats {
        let mut stats = self.db.text_index_stats().unwrap_or_default();
        stats.running =
            self.active.load(Ordering::SeqCst) > 0 || !self.queued.lock().unwrap().is_empty();
        stats
    }

    pub fn enqueue_if_needed(&self, doc_id: i64, hash: &str, abs_path: PathBuf, retry: bool) {
        if let Ok(Some(state)) = self.db.text_index_state(doc_id)
            && (state.status == "indexed" || state.status == "empty")
        {
            return;
        }
        {
            let mut failed = self.failed.lock().unwrap();
            if retry {
                failed.remove(&doc_id);
            } else if failed.contains(&doc_id) {
                return;
            }
        }
        {
            let mut queued = self.queued.lock().unwrap();
            if !queued.insert(doc_id) {
                return;
            }
        }
        let job = TextJob {
            doc_id,
            hash: hash.to_string(),
            abs_path,
        };
        if self.sender.send(job).is_err() {
            self.queued.lock().unwrap().remove(&doc_id);
        }
    }

    async fn process(&self, job: TextJob) {
        self.active.fetch_add(1, Ordering::SeqCst);
        let result = self.process_inner(&job).await;
        self.active.fetch_sub(1, Ordering::SeqCst);
        self.queued.lock().unwrap().remove(&job.doc_id);
        match result {
            Ok(true) => {
                self.failed.lock().unwrap().remove(&job.doc_id);
            }
            Ok(false) => {
                self.failed.lock().unwrap().remove(&job.doc_id);
            }
            Err(error) => {
                tracing::warn!(
                    "text indexing failed for {}: {error}",
                    job.abs_path.display()
                );
                self.failed.lock().unwrap().insert(job.doc_id);
            }
        }
    }

    async fn process_inner(&self, job: &TextJob) -> Result<bool, String> {
        if !job.abs_path.is_file() {
            return Ok(false);
        }
        let path = job.abs_path.clone();
        let outline_path = path.clone();
        let outline_hash = job.hash.clone();
        let cache_dir = self.cache_dir.clone();
        let joined = tokio::task::spawn_blocking(move || {
            let extracted = extract_pages_from_pdf(&path);
            if extracted.is_ok() {
                let _ = crate::ai::ensure_outline_cache(&cache_dir, &outline_hash, &outline_path);
            }
            extracted
        })
        .await;
        let extracted = match joined {
            Ok(Ok(pages)) => pages,
            Ok(Err(error)) => {
                let _ = self
                    .db
                    .mark_text_index_failed(job.doc_id, &job.hash, &error, now_ms());
                return Err(error);
            }
            Err(error) => {
                let message = format!("text extraction task failed: {error}");
                let _ = self
                    .db
                    .mark_text_index_failed(job.doc_id, &job.hash, &message, now_ms());
                return Err(message);
            }
        };
        let saved = self
            .db
            .replace_text_index(job.doc_id, &job.hash, &extracted, now_ms())
            .map_err(|error| error.to_string())?;
        Ok(saved)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn splits_pages_on_form_feed_and_preserves_page_numbers() {
        let raw = "First page line\r\n\r\n\r\n\u{000c}\n \u{000c}Third page (with parens)\n";
        let pages = split_text_pages(raw);
        assert_eq!(pages.len(), 2);
        assert_eq!(pages[0].page, 1);
        assert_eq!(pages[0].text, "First page line");
        assert_eq!(pages[1].page, 3);
        assert_eq!(pages[1].text, "Third page (with parens)");
        assert!(split_text_pages("\u{000c}\u{000c}").is_empty());
    }
}
