use std::path::Path;
use std::sync::Mutex;

use rusqlite::{Connection, OptionalExtension, params};
use serde_json::Value;

use crate::model::{
    ActivityEvent, Annotation, AnnotationCounts, AnnotationPatch, DirCount, DocRecord,
    DocumentDetail, DocumentSummary, EventRow, IgnoredFile, LibraryQuery, ReadingState,
};

pub type Result<T, E = rusqlite::Error> = std::result::Result<T, E>;

const SCHEMA: &str = r#"
CREATE TABLE IF NOT EXISTS documents (
  id INTEGER PRIMARY KEY,
  hash TEXT NOT NULL UNIQUE,
  path TEXT NOT NULL,
  size INTEGER NOT NULL,
  mtime_ms INTEGER NOT NULL,
  pages INTEGER,
  title TEXT,
  author TEXT,
  added_ms INTEGER NOT NULL,
  last_seen_ms INTEGER NOT NULL,
  missing_ms INTEGER
);
CREATE TABLE IF NOT EXISTS events (
  id INTEGER PRIMARY KEY,
  doc_id INTEGER NOT NULL REFERENCES documents(id),
  kind TEXT NOT NULL,
  ts_ms INTEGER NOT NULL,
  detail TEXT
);
CREATE TABLE IF NOT EXISTS reading_state (
  doc_id INTEGER PRIMARY KEY REFERENCES documents(id),
  page INTEGER NOT NULL,
  offset REAL NOT NULL,
  zoom REAL,
  updated_ms INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS ignored_files (
  path TEXT PRIMARY KEY,
  size INTEGER NOT NULL,
  mtime_ms INTEGER NOT NULL,
  hash TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS annotations (
  id INTEGER PRIMARY KEY,
  doc_id INTEGER NOT NULL REFERENCES documents(id),
  kind TEXT NOT NULL,
  page INTEGER NOT NULL,
  quads TEXT,
  color TEXT,
  text TEXT,
  anchor_x REAL,
  anchor_y REAL,
  created_ms INTEGER NOT NULL,
  updated_ms INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_documents_path ON documents(path);
CREATE INDEX IF NOT EXISTS idx_documents_missing ON documents(missing_ms);
CREATE INDEX IF NOT EXISTS idx_events_doc_ts ON events(doc_id, ts_ms DESC);
CREATE INDEX IF NOT EXISTS idx_events_ts ON events(ts_ms DESC);
CREATE INDEX IF NOT EXISTS idx_annotations_doc_page ON annotations(doc_id, page);
"#;

pub struct Db {
    conn: Mutex<Connection>,
}

pub fn display_title(title: &Option<String>, path: &str) -> String {
    if let Some(t) = title {
        let t = t.trim();
        if !t.is_empty() {
            return t.to_string();
        }
    }
    Path::new(path)
        .file_stem()
        .map(|s| s.to_string_lossy().to_string())
        .unwrap_or_else(|| path.to_string())
}

fn parse_detail(detail: Option<String>) -> Option<Value> {
    detail.and_then(|s| serde_json::from_str(&s).ok())
}

fn row_to_doc(row: &rusqlite::Row<'_>) -> rusqlite::Result<DocRecord> {
    Ok(DocRecord {
        id: row.get(0)?,
        hash: row.get(1)?,
        path: row.get(2)?,
        size: row.get(3)?,
        mtime_ms: row.get(4)?,
        pages: row.get(5)?,
        title: row.get(6)?,
        author: row.get(7)?,
        added_ms: row.get(8)?,
        last_seen_ms: row.get(9)?,
        missing_ms: row.get(10)?,
    })
}

const DOC_COLS: &str =
    "id, hash, path, size, mtime_ms, pages, title, author, added_ms, last_seen_ms, missing_ms";

impl Db {
    pub fn open(path: &Path) -> Result<Self> {
        if let Some(parent) = path.parent() {
            let _ = std::fs::create_dir_all(parent);
        }
        let conn = Connection::open(path)?;
        let _ = conn.pragma_update(None, "journal_mode", "WAL");
        Self::init(conn)
    }

    pub fn open_memory() -> Result<Self> {
        let conn = Connection::open_in_memory()?;
        Self::init(conn)
    }

    fn init(conn: Connection) -> Result<Self> {
        conn.pragma_update(None, "foreign_keys", "ON")?;
        let version: i64 = conn.query_row("PRAGMA user_version", [], |r| r.get(0))?;
        if version == 0 {
            conn.execute_batch(SCHEMA)?;
            conn.pragma_update(None, "user_version", 1)?;
        } else if version == 1 {
            conn.execute_batch(SCHEMA)?;
        } else {
            return Err(rusqlite::Error::InvalidQuery);
        }
        Ok(Self {
            conn: Mutex::new(conn),
        })
    }

    pub fn ignored_files_snapshot(&self) -> Result<Vec<IgnoredFile>> {
        let conn = self.conn.lock().unwrap();
        let mut stmt =
            conn.prepare("SELECT path, size, mtime_ms, hash FROM ignored_files ORDER BY path ASC")?;
        let rows = stmt.query_map([], |r| {
            Ok(IgnoredFile {
                path: r.get(0)?,
                size: r.get(1)?,
                mtime_ms: r.get(2)?,
                hash: r.get(3)?,
            })
        })?;
        rows.collect()
    }

    pub fn replace_ignored_files(&self, files: &[IgnoredFile]) -> Result<()> {
        let mut conn = self.conn.lock().unwrap();
        let tx = conn.transaction()?;
        tx.execute("DELETE FROM ignored_files", [])?;
        {
            let mut stmt = tx.prepare(
                "INSERT INTO ignored_files (path, size, mtime_ms, hash) VALUES (?1, ?2, ?3, ?4)",
            )?;
            for f in files {
                stmt.execute(params![f.path, f.size, f.mtime_ms, f.hash])?;
            }
        }
        tx.commit()?;
        Ok(())
    }

    pub fn documents_snapshot(&self) -> Result<Vec<DocRecord>> {
        let conn = self.conn.lock().unwrap();
        let mut stmt = conn.prepare(&format!(
            "SELECT {DOC_COLS} FROM documents ORDER BY path ASC, id ASC"
        ))?;
        let rows = stmt.query_map([], row_to_doc)?;
        rows.collect()
    }

    pub fn document(&self, id: i64) -> Result<Option<DocRecord>> {
        let conn = self.conn.lock().unwrap();
        conn.query_row(
            &format!("SELECT {DOC_COLS} FROM documents WHERE id = ?1"),
            params![id],
            row_to_doc,
        )
        .optional()
    }

    pub fn insert_document(
        &self,
        hash: &str,
        path: &str,
        size: i64,
        mtime_ms: i64,
        now: i64,
    ) -> Result<i64> {
        let conn = self.conn.lock().unwrap();
        conn.execute(
            "INSERT INTO documents (hash, path, size, mtime_ms, added_ms, last_seen_ms) VALUES (?1, ?2, ?3, ?4, ?5, ?5)",
            params![hash, path, size, mtime_ms, now],
        )?;
        Ok(conn.last_insert_rowid())
    }

    pub fn touch_document(
        &self,
        id: i64,
        size: i64,
        mtime_ms: i64,
        last_seen_ms: i64,
    ) -> Result<()> {
        let conn = self.conn.lock().unwrap();
        conn.execute(
            "UPDATE documents SET size = ?1, mtime_ms = ?2, last_seen_ms = ?3, missing_ms = NULL WHERE id = ?4",
            params![size, mtime_ms, last_seen_ms, id],
        )?;
        Ok(())
    }

    pub fn update_document_path(
        &self,
        id: i64,
        path: &str,
        size: i64,
        mtime_ms: i64,
        last_seen_ms: i64,
    ) -> Result<()> {
        let conn = self.conn.lock().unwrap();
        conn.execute(
            "UPDATE documents SET path = ?1, size = ?2, mtime_ms = ?3, last_seen_ms = ?4, missing_ms = NULL WHERE id = ?5",
            params![path, size, mtime_ms, last_seen_ms, id],
        )?;
        Ok(())
    }

    pub fn set_document_missing(&self, id: i64, missing_ms: i64) -> Result<()> {
        let conn = self.conn.lock().unwrap();
        conn.execute(
            "UPDATE documents SET missing_ms = ?1 WHERE id = ?2",
            params![missing_ms, id],
        )?;
        Ok(())
    }

    pub fn update_document_metadata(
        &self,
        id: i64,
        pages: Option<i64>,
        title: Option<&str>,
        author: Option<&str>,
    ) -> Result<()> {
        let conn = self.conn.lock().unwrap();
        conn.execute(
            "UPDATE documents SET pages = COALESCE(?1, pages), title = COALESCE(?2, title), author = COALESCE(?3, author) WHERE id = ?4",
            params![pages, title, author, id],
        )?;
        Ok(())
    }

    pub fn add_event(
        &self,
        doc_id: i64,
        kind: &str,
        ts_ms: i64,
        detail: Option<&Value>,
    ) -> Result<i64> {
        let conn = self.conn.lock().unwrap();
        let detail_str = detail.map(|v| v.to_string());
        conn.execute(
            "INSERT INTO events (doc_id, kind, ts_ms, detail) VALUES (?1, ?2, ?3, ?4)",
            params![doc_id, kind, ts_ms, detail_str],
        )?;
        Ok(conn.last_insert_rowid())
    }

    pub fn events_for_doc(&self, doc_id: i64, limit: i64) -> Result<Vec<EventRow>> {
        let conn = self.conn.lock().unwrap();
        let mut stmt = conn.prepare(
            "SELECT id, doc_id, kind, ts_ms, detail FROM events WHERE doc_id = ?1 ORDER BY ts_ms DESC, id DESC LIMIT ?2",
        )?;
        let rows = stmt.query_map(params![doc_id, limit.clamp(1, 1000)], |r| {
            let detail: Option<String> = r.get(4)?;
            Ok(EventRow {
                id: r.get(0)?,
                doc_id: r.get(1)?,
                kind: r.get(2)?,
                ts_ms: r.get(3)?,
                detail: parse_detail(detail),
            })
        })?;
        rows.collect()
    }

    pub fn activity_events(
        &self,
        limit: i64,
        before_ms: Option<i64>,
        before_id: Option<i64>,
    ) -> Result<Vec<ActivityEvent>> {
        let conn = self.conn.lock().unwrap();
        let sql = "SELECT e.id, e.doc_id, d.title, d.path, e.kind, e.ts_ms, e.detail
                   FROM events e JOIN documents d ON d.id = e.doc_id
                   WHERE (
                       ?1 IS NULL
                       OR e.ts_ms < ?1
                       OR (?3 IS NOT NULL AND e.ts_ms = ?1 AND e.id < ?3)
                   )
                   ORDER BY e.ts_ms DESC, e.id DESC LIMIT ?2";
        let mut stmt = conn.prepare(sql)?;
        let rows = stmt.query_map(params![before_ms, limit.clamp(1, 500), before_id], |r| {
            let title: Option<String> = r.get(2)?;
            let path: String = r.get(3)?;
            let detail: Option<String> = r.get(6)?;
            Ok(ActivityEvent {
                id: r.get(0)?,
                doc_id: r.get(1)?,
                doc_title: display_title(&title, &path),
                kind: r.get(4)?,
                ts_ms: r.get(5)?,
                detail: parse_detail(detail),
            })
        })?;
        rows.collect()
    }

    pub fn reading_state(&self, doc_id: i64) -> Result<Option<ReadingState>> {
        let conn = self.conn.lock().unwrap();
        conn.query_row(
            "SELECT page, offset, zoom, updated_ms FROM reading_state WHERE doc_id = ?1",
            params![doc_id],
            |r| {
                Ok(ReadingState {
                    page: r.get(0)?,
                    offset: r.get(1)?,
                    zoom: r.get(2)?,
                    updated_ms: r.get(3)?,
                })
            },
        )
        .optional()
    }

    pub fn upsert_reading_state(
        &self,
        doc_id: i64,
        page: i64,
        offset: f64,
        zoom: Option<f64>,
        now: i64,
    ) -> Result<ReadingState> {
        let conn = self.conn.lock().unwrap();
        conn.execute(
            "INSERT INTO reading_state (doc_id, page, offset, zoom, updated_ms) VALUES (?1, ?2, ?3, ?4, ?5)
             ON CONFLICT(doc_id) DO UPDATE SET page = excluded.page, offset = excluded.offset, zoom = excluded.zoom, updated_ms = excluded.updated_ms",
            params![doc_id, page, offset, zoom, now],
        )?;
        Ok(ReadingState {
            page,
            offset,
            zoom,
            updated_ms: now,
        })
    }

    #[allow(clippy::too_many_arguments)]
    pub fn insert_annotation(
        &self,
        doc_id: i64,
        kind: &str,
        page: i64,
        quads: Option<&Value>,
        color: Option<&str>,
        text: Option<&str>,
        anchor_x: Option<f64>,
        anchor_y: Option<f64>,
        now: i64,
    ) -> Result<Annotation> {
        let conn = self.conn.lock().unwrap();
        let quads_str = quads.map(|v| v.to_string());
        conn.execute(
            "INSERT INTO annotations (doc_id, kind, page, quads, color, text, anchor_x, anchor_y, created_ms, updated_ms)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?9)",
            params![doc_id, kind, page, quads_str, color, text, anchor_x, anchor_y, now],
        )?;
        let id = conn.last_insert_rowid();
        drop(conn);
        Ok(Annotation {
            id,
            doc_id,
            kind: kind.to_string(),
            page,
            quads: quads.cloned(),
            color: color.map(str::to_string),
            text: text.map(str::to_string),
            anchor_x,
            anchor_y,
            created_ms: now,
            updated_ms: now,
        })
    }

    pub fn annotation(&self, id: i64) -> Result<Option<Annotation>> {
        let conn = self.conn.lock().unwrap();
        conn.query_row(
            "SELECT id, doc_id, kind, page, quads, color, text, anchor_x, anchor_y, created_ms, updated_ms FROM annotations WHERE id = ?1",
            params![id],
            |r| {
                let quads: Option<String> = r.get(4)?;
                Ok(Annotation {
                    id: r.get(0)?,
                    doc_id: r.get(1)?,
                    kind: r.get(2)?,
                    page: r.get(3)?,
                    quads: parse_detail(quads),
                    color: r.get(5)?,
                    text: r.get(6)?,
                    anchor_x: r.get(7)?,
                    anchor_y: r.get(8)?,
                    created_ms: r.get(9)?,
                    updated_ms: r.get(10)?,
                })
            },
        )
        .optional()
    }

    pub fn annotations_for_doc(&self, doc_id: i64) -> Result<Vec<Annotation>> {
        let conn = self.conn.lock().unwrap();
        let mut stmt = conn.prepare(
            "SELECT id, doc_id, kind, page, quads, color, text, anchor_x, anchor_y, created_ms, updated_ms
             FROM annotations WHERE doc_id = ?1 ORDER BY page ASC, id ASC",
        )?;
        let rows = stmt.query_map(params![doc_id], |r| {
            let quads: Option<String> = r.get(4)?;
            Ok(Annotation {
                id: r.get(0)?,
                doc_id: r.get(1)?,
                kind: r.get(2)?,
                page: r.get(3)?,
                quads: parse_detail(quads),
                color: r.get(5)?,
                text: r.get(6)?,
                anchor_x: r.get(7)?,
                anchor_y: r.get(8)?,
                created_ms: r.get(9)?,
                updated_ms: r.get(10)?,
            })
        })?;
        rows.collect()
    }

    pub fn update_annotation(
        &self,
        id: i64,
        patch: &AnnotationPatch,
        now: i64,
    ) -> Result<Option<Annotation>> {
        let Some(existing) = self.annotation(id)? else {
            return Ok(None);
        };
        let quads = patch.quads.clone().or(existing.quads);
        let color = patch.color.clone().or(existing.color);
        let text = patch.text.clone().or(existing.text);
        let anchor_x = patch.anchor_x.or(existing.anchor_x);
        let anchor_y = patch.anchor_y.or(existing.anchor_y);
        let conn = self.conn.lock().unwrap();
        let quads_str = quads.as_ref().map(|v| v.to_string());
        conn.execute(
            "UPDATE annotations SET quads = ?1, color = ?2, text = ?3, anchor_x = ?4, anchor_y = ?5, updated_ms = ?6 WHERE id = ?7",
            params![quads_str, color, text, anchor_x, anchor_y, now, id],
        )?;
        drop(conn);
        self.annotation(id)
    }

    pub fn delete_annotation(&self, id: i64) -> Result<bool> {
        let conn = self.conn.lock().unwrap();
        let n = conn.execute("DELETE FROM annotations WHERE id = ?1", params![id])?;
        Ok(n > 0)
    }

    pub fn finished_since_last_open(&self, doc_id: i64) -> Result<bool> {
        let conn = self.conn.lock().unwrap();
        let last_open_id: Option<i64> = conn.query_row(
            "SELECT MAX(id) FROM events WHERE doc_id = ?1 AND kind = 'opened'",
            params![doc_id],
            |r| r.get(0),
        )?;
        let cutoff = last_open_id.unwrap_or(0);
        let count: i64 = conn.query_row(
            "SELECT COUNT(*) FROM events WHERE doc_id = ?1 AND kind = 'finished' AND id > ?2",
            params![doc_id, cutoff],
            |r| r.get(0),
        )?;
        Ok(count > 0)
    }

    pub fn annotation_counts(&self, doc_id: i64) -> Result<AnnotationCounts> {
        let conn = self.conn.lock().unwrap();
        let mut counts = AnnotationCounts {
            highlight: 0,
            note: 0,
            bookmark: 0,
        };
        let mut stmt =
            conn.prepare("SELECT kind, COUNT(*) FROM annotations WHERE doc_id = ?1 GROUP BY kind")?;
        let rows = stmt.query_map(params![doc_id], |r| {
            Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)?))
        })?;
        for row in rows {
            let (kind, n) = row?;
            match kind.as_str() {
                "highlight" => counts.highlight = n,
                "note" => counts.note = n,
                "bookmark" => counts.bookmark = n,
                _ => {}
            }
        }
        Ok(counts)
    }

    pub fn counts(&self) -> Result<(i64, i64, i64)> {
        let conn = self.conn.lock().unwrap();
        let documents: i64 = conn.query_row("SELECT COUNT(*) FROM documents", [], |r| r.get(0))?;
        let missing: i64 = conn.query_row(
            "SELECT COUNT(*) FROM documents WHERE missing_ms IS NOT NULL",
            [],
            |r| r.get(0),
        )?;
        Ok((documents, documents - missing, missing))
    }

    pub fn library(&self, query: &LibraryQuery) -> Result<Vec<DocumentSummary>> {
        // Fetch with last-opened/read info; library is a few thousand rows, filter/sort in Rust.
        let conn = self.conn.lock().unwrap();
        let mut stmt = conn.prepare(
            "SELECT d.id, d.hash, d.path, d.title, d.author, d.pages, d.size, d.mtime_ms, d.added_ms, d.missing_ms,
                    (SELECT MAX(ts_ms) FROM events e WHERE e.doc_id = d.id AND e.kind = 'opened') AS last_opened_ms,
                    (SELECT MAX(ts_ms) FROM events e WHERE e.doc_id = d.id AND e.kind IN ('opened','progress','finished')) AS last_read_ms,
                    rs.page AS read_page
             FROM documents d LEFT JOIN reading_state rs ON rs.doc_id = d.id",
        )?;
        let rows = stmt.query_map([], |r| {
            Ok((
                DocumentSummary {
                    id: r.get(0)?,
                    hash: r.get(1)?,
                    path: r.get(2)?,
                    title: r.get(3)?,
                    author: r.get(4)?,
                    pages: r.get(5)?,
                    size: r.get(6)?,
                    mtime_ms: r.get(7)?,
                    added_ms: r.get(8)?,
                    missing: r.get::<_, Option<i64>>(9)?.is_some(),
                    last_opened_ms: r.get(10)?,
                    read_page: r.get(12)?,
                    has_thumb: false,
                },
                r.get::<_, Option<i64>>(11)?,
            ))
        })?;
        let mut items: Vec<(DocumentSummary, Option<i64>)> =
            rows.collect::<rusqlite::Result<_>>()?;

        if let Some(dir) = query.dir.as_deref().map(|d| d.trim_matches('/'))
            && !dir.is_empty()
        {
            let prefix = format!("{dir}/");
            items.retain(|(d, _)| d.path == dir || d.path.starts_with(&prefix));
        }
        if let Some(q) = query.q.as_deref().map(|s| s.trim().to_lowercase())
            && !q.is_empty()
        {
            items.retain(|(d, _)| {
                let title = display_title(&d.title, &d.path).to_lowercase();
                d.path.to_lowercase().contains(&q)
                    || title.contains(&q)
                    || d.author
                        .as_deref()
                        .is_some_and(|a| a.to_lowercase().contains(&q))
            });
        }
        match query.filter.as_str() {
            "missing" => items.retain(|(d, _)| d.missing),
            "unread" => items.retain(|(d, last_read)| d.read_page.is_none() && last_read.is_none()),
            _ => {}
        }
        match query.sort.as_str() {
            "recent_read" => items.sort_by(|a, b| {
                let ka = a.1;
                let kb = b.1;
                match (ka, kb) {
                    (Some(x), Some(y)) => y.cmp(&x).then_with(|| b.0.mtime_ms.cmp(&a.0.mtime_ms)),
                    (Some(_), None) => std::cmp::Ordering::Less,
                    (None, Some(_)) => std::cmp::Ordering::Greater,
                    (None, None) => b.0.mtime_ms.cmp(&a.0.mtime_ms),
                }
                .then_with(|| a.0.path.cmp(&b.0.path))
            }),
            "title" => items.sort_by(|a, b| {
                let ta = display_title(&a.0.title, &a.0.path).to_lowercase();
                let tb = display_title(&b.0.title, &b.0.path).to_lowercase();
                ta.cmp(&tb).then_with(|| a.0.path.cmp(&b.0.path))
            }),
            "added" => items.sort_by(|a, b| {
                b.0.added_ms
                    .cmp(&a.0.added_ms)
                    .then_with(|| a.0.path.cmp(&b.0.path))
            }),
            _ => items.sort_by(|a, b| {
                b.0.mtime_ms
                    .cmp(&a.0.mtime_ms)
                    .then_with(|| a.0.path.cmp(&b.0.path))
            }),
        }
        let limit = query.limit.clamp(1, 500) as usize;
        let offset = query.offset.max(0) as usize;
        Ok(items
            .into_iter()
            .skip(offset)
            .take(limit)
            .map(|(d, _)| d)
            .collect())
    }

    pub fn dirs(&self) -> Result<Vec<DirCount>> {
        let conn = self.conn.lock().unwrap();
        let mut stmt = conn.prepare("SELECT path FROM documents")?;
        let mut counts: std::collections::HashMap<String, i64> = std::collections::HashMap::new();
        let rows = stmt.query_map([], |r| r.get::<_, String>(0))?;
        for row in rows {
            let path = row?;
            let parts: Vec<&str> = path.split('/').collect();
            if parts.len() < 2 {
                continue;
            }
            let mut prefix = String::new();
            for part in &parts[..parts.len() - 1] {
                if !prefix.is_empty() {
                    prefix.push('/');
                }
                prefix.push_str(part);
                *counts.entry(prefix.clone()).or_insert(0) += 1;
            }
        }
        let mut out: Vec<DirCount> = counts
            .into_iter()
            .map(|(path, count)| DirCount { path, count })
            .collect();
        out.sort_by(|a, b| a.path.cmp(&b.path));
        Ok(out)
    }

    pub fn document_detail(&self, id: i64) -> Result<Option<DocumentDetail>> {
        let Some(d) = self.document(id)? else {
            return Ok(None);
        };
        let read_state = self.reading_state(id)?;
        let annotation_counts = self.annotation_counts(id)?;
        let conn = self.conn.lock().unwrap();
        let last_opened_ms: Option<i64> = conn.query_row(
            "SELECT MAX(ts_ms) FROM events WHERE doc_id = ?1 AND kind = 'opened'",
            params![id],
            |r| r.get(0),
        )?;
        Ok(Some(DocumentDetail {
            id: d.id,
            hash: d.hash,
            path: d.path,
            title: d.title,
            author: d.author,
            pages: d.pages,
            size: d.size,
            mtime_ms: d.mtime_ms,
            added_ms: d.added_ms,
            last_seen_ms: d.last_seen_ms,
            missing: d.missing_ms.is_some(),
            missing_ms: d.missing_ms,
            read_state,
            annotation_counts,
            last_opened_ms,
            has_thumb: false,
        }))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::LibraryQuery;

    fn add_doc(db: &Db, hash: &str, path: &str, mtime: i64, added: i64) -> i64 {
        db.insert_document(hash, path, 100, mtime, added).unwrap()
    }

    #[test]
    fn library_filters_and_sorts() {
        let db = Db::open_memory().unwrap();
        let a = add_doc(&db, "h1", "math/algebra.pdf", 100, 1);
        let b = add_doc(&db, "h2", "physics/mechanics.pdf", 300, 2);
        let c = add_doc(&db, "h3", "math/geometry.pdf", 200, 3);
        db.update_document_metadata(a, Some(10), Some("Algebra"), Some("Ada"))
            .unwrap();
        db.set_document_missing(b, 500).unwrap();
        db.upsert_reading_state(c, 4, 0.5, None, 600).unwrap();
        db.add_event(c, "progress", 600, None).unwrap();

        let base = |sort: &str, dir: Option<&str>, q: Option<&str>, filter: &str| LibraryQuery {
            sort: sort.into(),
            dir: dir.map(str::to_string),
            q: q.map(str::to_string),
            filter: filter.into(),
            limit: 50,
            offset: 0,
        };

        let recent = db
            .library(&base("recent_modified", None, None, "all"))
            .unwrap();
        assert_eq!(
            recent.iter().map(|d| d.path.as_str()).collect::<Vec<_>>(),
            vec![
                "physics/mechanics.pdf",
                "math/geometry.pdf",
                "math/algebra.pdf"
            ]
        );
        let recent_read = db.library(&base("recent_read", None, None, "all")).unwrap();
        assert_eq!(recent_read[0].path, "math/geometry.pdf");
        let dir = db
            .library(&base("recent_modified", Some("math"), None, "all"))
            .unwrap();
        assert_eq!(dir.len(), 2);
        let q = db
            .library(&base("recent_modified", None, Some("mech"), "all"))
            .unwrap();
        assert_eq!(q[0].id, b);
        let title = db.library(&base("title", None, None, "all")).unwrap();
        assert_eq!(title[0].title.as_deref(), Some("Algebra"));
        let missing = db
            .library(&base("recent_modified", None, None, "missing"))
            .unwrap();
        assert_eq!(missing.len(), 1);
        let unread = db
            .library(&base("recent_modified", None, None, "unread"))
            .unwrap();
        assert_eq!(unread.len(), 2);

        let dirs = db.dirs().unwrap();
        assert_eq!(dirs.iter().find(|d| d.path == "math").unwrap().count, 2);
        assert_eq!(dirs.iter().find(|d| d.path == "physics").unwrap().count, 1);
    }

    #[test]
    fn library_matches_subject_paths_and_keeps_tied_pages_stable() {
        let db = Db::open_memory().unwrap();
        let ids = [
            add_doc(&db, "h1", "math/algebra.pdf", 500, 1),
            add_doc(&db, "h2", "math/geometry.pdf", 500, 2),
            add_doc(&db, "h3", "mathematics/analysis.pdf", 500, 3),
            add_doc(&db, "h4", "physics/mechanics.pdf", 500, 4),
            add_doc(&db, "h5", "physics/optics.pdf", 500, 5),
        ];
        for id in ids {
            db.update_document_metadata(id, None, Some("Same title"), None)
                .unwrap();
        }
        let query = |dir: Option<&str>, sort: &str, limit: i64, offset: i64| LibraryQuery {
            sort: sort.into(),
            dir: dir.map(str::to_string),
            q: None,
            filter: "all".into(),
            limit,
            offset,
        };

        // "math" must not absorb the sibling whose name starts with the same letters.
        let math = db
            .library(&query(Some("math"), "recent_modified", 50, 0))
            .unwrap();
        assert_eq!(
            math.iter().map(|d| d.path.as_str()).collect::<Vec<_>>(),
            vec!["math/algebra.pdf", "math/geometry.pdf"]
        );

        // Equal sort keys use a deterministic path tie-break across page boundaries.
        let full = db.library(&query(None, "title", 50, 0)).unwrap();
        let mut paged = Vec::new();
        for offset in [0, 2, 4] {
            paged.extend(
                db.library(&query(None, "title", 2, offset))
                    .unwrap()
                    .into_iter()
                    .map(|d| d.id),
            );
        }
        assert_eq!(paged, full.iter().map(|d| d.id).collect::<Vec<_>>());
        assert_eq!(paged.len(), 5);

        // Missing metadata remains representable and gets a filename fallback.
        let bare = add_doc(&db, "h6", "misc/bare.pdf", 100, 6);
        let row = db
            .library(&query(Some("misc"), "title", 50, 0))
            .unwrap()
            .into_iter()
            .next()
            .unwrap();
        assert_eq!(row.id, bare);
        assert!(row.title.is_none());
        assert!(row.author.is_none());
        assert_eq!(display_title(&row.title, &row.path), "bare");
    }

    #[test]
    fn activity_cursor_handles_tied_timestamps() {
        let db = Db::open_memory().unwrap();
        let doc = add_doc(&db, "h", "a.pdf", 1, 1);
        let a = db.add_event(doc, "added", 1_000, None).unwrap();
        let b = db.add_event(doc, "progress", 1_000, None).unwrap();
        let c = db.add_event(doc, "progress", 2_000, None).unwrap();
        let d = db.add_event(doc, "progress", 2_000, None).unwrap();

        let ids = |events: Vec<ActivityEvent>| {
            events.into_iter().map(|event| event.id).collect::<Vec<_>>()
        };
        assert_eq!(ids(db.activity_events(2, None, None).unwrap()), vec![d, c]);
        // Pair cursor: continue inside the 2000ms tie group.
        assert_eq!(
            ids(db.activity_events(2, Some(2_000), Some(d)).unwrap()),
            vec![c, b]
        );
        assert_eq!(
            ids(db.activity_events(5, Some(2_000), Some(d)).unwrap()),
            vec![c, b, a]
        );
        // Legacy timestamp-only cursor stays exclusive of the tied timestamp.
        assert_eq!(
            ids(db.activity_events(5, Some(2_000), None).unwrap()),
            vec![b, a]
        );
    }

    #[test]
    fn annotation_crud_and_counts() {
        let db = Db::open_memory().unwrap();
        let id = add_doc(&db, "h", "a.pdf", 1, 1);
        let quads = serde_json::json!([[1, 2, 3, 4]]);
        let a = db
            .insert_annotation(
                id,
                "highlight",
                3,
                Some(&quads),
                Some("yellow"),
                Some("text"),
                None,
                None,
                10,
            )
            .unwrap();
        let b = db
            .insert_annotation(
                id,
                "note",
                1,
                None,
                None,
                Some("n"),
                Some(0.1),
                Some(0.2),
                11,
            )
            .unwrap();
        assert_eq!(db.annotation_counts(id).unwrap().highlight, 1);
        let patched = db
            .update_annotation(
                a.id,
                &AnnotationPatch {
                    quads: None,
                    color: Some("green".into()),
                    text: Some("edited".into()),
                    anchor_x: None,
                    anchor_y: None,
                },
                12,
            )
            .unwrap()
            .unwrap();
        assert_eq!(patched.color.as_deref(), Some("green"));
        assert_eq!(patched.text.as_deref(), Some("edited"));
        assert_eq!(patched.quads, Some(quads));
        assert_eq!(patched.updated_ms, 12);
        let all = db.annotations_for_doc(id).unwrap();
        assert_eq!(
            all.iter().map(|x| x.id).collect::<Vec<_>>(),
            vec![b.id, a.id]
        );
        assert!(db.delete_annotation(a.id).unwrap());
        assert!(!db.delete_annotation(a.id).unwrap());
        assert_eq!(db.annotation_counts(id).unwrap().highlight, 0);
    }
}
