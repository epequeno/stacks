use std::collections::{HashMap, HashSet};
use std::fs::{self, File};
use std::io::{self, Read};
use std::path::{Path, PathBuf};
use std::time::UNIX_EPOCH;

use serde_json::json;

use crate::db::Db;
use crate::model::{DocRecord, IgnoredFile};

#[derive(Clone, Debug)]
pub struct ScannedFile {
    pub path: String,
    pub abs_path: PathBuf,
    pub size: i64,
    pub mtime_ms: i64,
}

#[derive(Clone, Debug, serde::Serialize)]
pub struct EmittedEvent {
    pub id: i64,
    pub doc_id: i64,
    pub kind: String,
    pub ts_ms: i64,
    pub detail: Option<serde_json::Value>,
}

#[derive(Clone, Debug, Default)]
pub struct ReconcileOutcome {
    pub added: usize,
    pub modified: usize,
    pub moved: usize,
    pub deleted: usize,
    pub hashed: usize,
    pub events: Vec<EmittedEvent>,
}

pub fn mtime_ms(meta: &fs::Metadata) -> i64 {
    meta.modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

pub fn scan_books(root: &Path, ignore_dirs: &[String]) -> io::Result<Vec<ScannedFile>> {
    let mut out = Vec::new();
    walk_dir(root, "", ignore_dirs, &mut out)?;
    out.sort_by(|a, b| a.path.cmp(&b.path));
    Ok(out)
}

/// Whether a books-relative path is an ignored folder or lies inside one.
pub(crate) fn is_ignored(rel: &str, ignore_dirs: &[String]) -> bool {
    ignore_dirs.iter().any(|dir| {
        rel == dir
            || rel
                .strip_prefix(dir.as_str())
                .is_some_and(|rest| rest.starts_with('/'))
    })
}

fn walk_dir(
    dir: &Path,
    rel_prefix: &str,
    ignore_dirs: &[String],
    out: &mut Vec<ScannedFile>,
) -> io::Result<()> {
    let entries = match fs::read_dir(dir) {
        Ok(e) => e,
        Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(()),
        Err(e) => return Err(e),
    };
    for entry in entries {
        let entry = match entry {
            Ok(e) => e,
            Err(_) => continue,
        };
        let name = entry.file_name();
        let name = name.to_string_lossy();
        if name.starts_with('.') {
            continue;
        }
        let file_type = match entry.file_type() {
            Ok(ft) => ft,
            Err(_) => continue,
        };
        if file_type.is_symlink() {
            continue;
        }
        let abs_path = entry.path();
        let rel = if rel_prefix.is_empty() {
            name.to_string()
        } else {
            format!("{rel_prefix}/{name}")
        };
        if file_type.is_dir() {
            if is_ignored(&rel, ignore_dirs) {
                continue;
            }
            walk_dir(&abs_path, &rel, ignore_dirs, out)?;
        } else if file_type.is_file() {
            let is_pdf = abs_path
                .extension()
                .map(|e| e.eq_ignore_ascii_case("pdf"))
                .unwrap_or(false);
            if !is_pdf {
                continue;
            }
            let meta = match entry.metadata() {
                Ok(m) => m,
                Err(_) => continue,
            };
            out.push(ScannedFile {
                path: rel,
                abs_path,
                size: meta.len() as i64,
                mtime_ms: mtime_ms(&meta),
            });
        }
    }
    Ok(())
}

pub fn hash_file(path: &Path) -> io::Result<String> {
    let mut file = File::open(path)?;
    let mut hasher = blake3::Hasher::new();
    let mut buf = vec![0u8; 64 * 1024];
    loop {
        let n = file.read(&mut buf)?;
        if n == 0 {
            break;
        }
        hasher.update(&buf[..n]);
    }
    Ok(hasher.finalize().to_hex().to_string())
}

#[derive(Clone)]
struct FileEntry {
    path: String,
    size: i64,
    mtime_ms: i64,
    hash: String,
    unchanged: bool,
}

fn emit(
    db: &Db,
    events: &mut Vec<EmittedEvent>,
    doc_id: i64,
    kind: &str,
    ts_ms: i64,
    detail: Option<serde_json::Value>,
) -> rusqlite::Result<()> {
    let id = db.add_event(doc_id, kind, ts_ms, detail.as_ref())?;
    events.push(EmittedEvent {
        id,
        doc_id,
        kind: kind.to_string(),
        ts_ms,
        detail,
    });
    Ok(())
}

/// Reconcile the filesystem state under `root` with the DB, at timestamp `now` (unix ms).
///
/// Computes the full pass before emitting events so a move is never reported as delete+add.
pub fn reconcile(
    db: &Db,
    root: &Path,
    now: i64,
    ignore_dirs: &[String],
) -> io::Result<ReconcileOutcome> {
    let scanned = scan_books(root, ignore_dirs)?;
    let docs = db
        .documents_snapshot()
        .map_err(|e| io::Error::other(e.to_string()))?;
    let ignored = db
        .ignored_files_snapshot()
        .map_err(|e| io::Error::other(e.to_string()))?;

    let mut doc_by_path: HashMap<&str, &DocRecord> = HashMap::new();
    let mut doc_by_hash: HashMap<&str, &DocRecord> = HashMap::new();
    for d in &docs {
        doc_by_path.entry(d.path.as_str()).or_insert(d);
        doc_by_hash.entry(d.hash.as_str()).or_insert(d);
    }
    let mut ignored_by_path: HashMap<&str, &IgnoredFile> = HashMap::new();
    for ig in &ignored {
        ignored_by_path.entry(ig.path.as_str()).or_insert(ig);
    }

    let mut hashed = 0usize;
    let mut entries: Vec<FileEntry> = Vec::with_capacity(scanned.len());
    let mut scanned_by_path: HashMap<String, (i64, i64)> = HashMap::new();
    for f in &scanned {
        scanned_by_path.insert(f.path.clone(), (f.size, f.mtime_ms));
        if let Some(doc) = doc_by_path.get(f.path.as_str())
            && doc.size == f.size
            && doc.mtime_ms == f.mtime_ms
        {
            entries.push(FileEntry {
                path: f.path.clone(),
                size: f.size,
                mtime_ms: f.mtime_ms,
                hash: doc.hash.clone(),
                unchanged: true,
            });
            continue;
        }
        if let Some(ig) = ignored_by_path.get(f.path.as_str())
            && ig.size == f.size
            && ig.mtime_ms == f.mtime_ms
        {
            // Previously seen duplicate bytes; reuse the stored hash without reading.
            entries.push(FileEntry {
                path: f.path.clone(),
                size: f.size,
                mtime_ms: f.mtime_ms,
                hash: ig.hash.clone(),
                unchanged: false,
            });
            continue;
        }
        let Ok(hash) = hash_file(&f.abs_path) else {
            // File vanished or unreadable mid-scan; treat as not present.
            continue;
        };
        hashed += 1;
        entries.push(FileEntry {
            path: f.path.clone(),
            size: f.size,
            mtime_ms: f.mtime_ms,
            hash,
            unchanged: false,
        });
    }

    // Dedupe by hash: prefer the path already assigned to the document, then an unchanged
    // entry, then the lexicographically first path.
    let score = |e: &FileEntry| -> u8 {
        let is_doc_path = doc_by_hash
            .get(e.hash.as_str())
            .is_some_and(|d| d.path == e.path);
        match (is_doc_path, e.unchanged) {
            (true, true) => 3,
            (true, false) => 2,
            (false, true) => 1,
            (false, false) => 0,
        }
    };
    let all_entries = entries;
    let mut unique: HashMap<String, FileEntry> = HashMap::new();
    for e in &all_entries {
        match unique.get(&e.hash) {
            None => {
                unique.insert(e.hash.clone(), e.clone());
            }
            Some(prev) => {
                let better =
                    score(e) > score(prev) || (score(e) == score(prev) && e.path < prev.path);
                if better {
                    unique.insert(e.hash.clone(), e.clone());
                }
            }
        }
    }
    let mut unique_entries: Vec<FileEntry> = unique.into_values().collect();
    unique_entries.sort_by(|a, b| a.path.cmp(&b.path));

    let mut outcome = ReconcileOutcome {
        hashed,
        ..Default::default()
    };
    let mut present_hashes: HashSet<String> = HashSet::new();

    let db_err = |e: rusqlite::Error| io::Error::other(e.to_string());

    // Assign files with known/unknown hashes to documents.
    for entry in &unique_entries {
        present_hashes.insert(entry.hash.clone());
        if let Some(doc) = doc_by_hash.get(entry.hash.as_str()) {
            if doc.path != entry.path {
                let from = doc.path.clone();
                db.update_document_path(doc.id, &entry.path, entry.size, entry.mtime_ms, now)
                    .map_err(db_err)?;
                emit(
                    db,
                    &mut outcome.events,
                    doc.id,
                    "moved",
                    now,
                    Some(json!({"from": from, "to": entry.path})),
                )
                .map_err(db_err)?;
                outcome.moved += 1;
            } else {
                db.touch_document(doc.id, entry.size, entry.mtime_ms, now)
                    .map_err(db_err)?;
            }
        } else {
            let id = db
                .insert_document(&entry.hash, &entry.path, entry.size, entry.mtime_ms, now)
                .map_err(db_err)?;
            emit(db, &mut outcome.events, id, "added", now, None).map_err(db_err)?;
            outcome.added += 1;
        }
    }

    // Documents whose folder is ignored leave the library entirely, along with
    // their reading data, so un-ignoring starts them fresh.
    let mut ignored_docs: Vec<&DocRecord> = docs
        .iter()
        .filter(|d| is_ignored(&d.path, ignore_dirs))
        .collect();
    ignored_docs.sort_by(|a, b| a.path.cmp(&b.path).then_with(|| a.id.cmp(&b.id)));
    if !ignored_docs.is_empty() {
        let ids: Vec<i64> = ignored_docs.iter().map(|d| d.id).collect();
        db.delete_documents(&ids).map_err(db_err)?;
        outcome.deleted += ids.len();
    }

    // Documents whose bytes are no longer present anywhere.
    let mut vanished: Vec<&DocRecord> = docs
        .iter()
        .filter(|d| !present_hashes.contains(&d.hash) && !is_ignored(&d.path, ignore_dirs))
        .collect();
    vanished.sort_by(|a, b| a.path.cmp(&b.path).then_with(|| a.id.cmp(&b.id)));
    for doc in vanished {
        if doc.missing_ms.is_some() {
            continue;
        }
        if let Some((size, mtime)) = scanned_by_path.get(&doc.path) {
            db.set_document_missing(doc.id, now).map_err(db_err)?;
            emit(
                db,
                &mut outcome.events,
                doc.id,
                "modified",
                now,
                Some(json!({"size": size, "mtime": mtime})),
            )
            .map_err(db_err)?;
            outcome.modified += 1;
        } else {
            db.set_document_missing(doc.id, now).map_err(db_err)?;
            emit(db, &mut outcome.events, doc.id, "deleted", now, None).map_err(db_err)?;
            outcome.deleted += 1;
        }
    }

    // Remember file paths whose bytes duplicate an indexed document, so future scans do
    // not rehash them.
    let final_docs = db
        .documents_snapshot()
        .map_err(|e| io::Error::other(e.to_string()))?;
    let doc_paths: HashSet<&str> = final_docs.iter().map(|d| d.path.as_str()).collect();
    let ignored_rows: Vec<IgnoredFile> = all_entries
        .into_iter()
        .filter(|e| !doc_paths.contains(e.path.as_str()))
        .map(|e| IgnoredFile {
            path: e.path,
            size: e.size,
            mtime_ms: e.mtime_ms,
            hash: e.hash,
        })
        .collect();
    db.replace_ignored_files(&ignored_rows).map_err(db_err)?;

    Ok(outcome)
}
