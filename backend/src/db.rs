use std::collections::HashMap;
use std::path::Path;
use std::sync::Mutex;

use rusqlite::{Connection, OptionalExtension, params, params_from_iter};
use serde_json::Value;

use crate::model::{
    ActivityEvent, Annotation, AnnotationCounts, AnnotationPatch, BookFolderMapping, ChapterNote,
    DirCount, DocRecord, DocumentDetail, DocumentSummary, EventRow, IgnoredFile, LibraryQuery,
    ReadingState, TextIndexState, TextPageMatch,
};
use crate::text_index::TextIndexStats;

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
  parent_id INTEGER REFERENCES annotations(id) ON DELETE SET NULL,
  created_ms INTEGER NOT NULL,
  updated_ms INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_documents_path ON documents(path);
CREATE INDEX IF NOT EXISTS idx_documents_missing ON documents(missing_ms);
CREATE INDEX IF NOT EXISTS idx_events_doc_ts ON events(doc_id, ts_ms DESC);
CREATE INDEX IF NOT EXISTS idx_events_ts ON events(ts_ms DESC);
CREATE INDEX IF NOT EXISTS idx_annotations_doc_page ON annotations(doc_id, page);
CREATE TABLE IF NOT EXISTS book_folders (
  doc_id INTEGER PRIMARY KEY REFERENCES documents(id),
  vault TEXT NOT NULL,
  folder TEXT NOT NULL,
  updated_ms INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS chapter_notes (
  doc_id INTEGER NOT NULL REFERENCES book_folders(doc_id) ON DELETE CASCADE,
  first_page INTEGER NOT NULL CHECK (first_page >= 1),
  last_page INTEGER NOT NULL CHECK (last_page >= first_page),
  filename TEXT NOT NULL,
  PRIMARY KEY (doc_id, first_page),
  UNIQUE (doc_id, filename)
);
CREATE TABLE IF NOT EXISTS shelf_items (
  doc_id INTEGER PRIMARY KEY REFERENCES documents(id) ON DELETE CASCADE,
  added_ms INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS doc_text_index (
  doc_id INTEGER PRIMARY KEY REFERENCES documents(id) ON DELETE CASCADE,
  pages INTEGER NOT NULL,
  chars INTEGER NOT NULL,
  indexed_ms INTEGER NOT NULL,
  status TEXT NOT NULL,
  error TEXT
);
CREATE VIRTUAL TABLE IF NOT EXISTS doc_pages_fts USING fts5(
  doc_id UNINDEXED,
  page UNINDEXED,
  text,
  tokenize = "porter unicode61 remove_diacritics 2"
);
CREATE TABLE IF NOT EXISTS app_meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
"#;

pub struct Db {
    conn: Mutex<Connection>,
}

fn is_bad_pdf_title(title: &str) -> bool {
    let lower = title.to_ascii_lowercase();
    if matches!(
        lower.as_str(),
        "untitled" | "untitled document" | "unknown" | "unknown title"
    ) {
        return true;
    }
    if [".pdf", ".djvu", ".djv", ".epub", ".mobi", ".azw3"]
        .iter()
        .any(|ext| lower.ends_with(ext))
    {
        return true;
    }
    let compact: Vec<char> = lower
        .chars()
        .filter(|c| !c.is_whitespace() && *c != '-')
        .collect();
    let isbn10 = compact.len() == 10
        && compact[..9].iter().all(|c| c.is_ascii_digit())
        && (compact[9].is_ascii_digit() || compact[9] == 'x');
    let isbn13 = compact.len() == 13 && compact.iter().all(|c| c.is_ascii_digit());
    isbn10 || isbn13
}

pub fn display_title(title: &Option<String>, path: &str) -> String {
    if let Some(t) = title {
        let t = t.trim();
        if !t.is_empty() && !is_bad_pdf_title(t) {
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

fn highlight_anchor(quads: Option<&str>) -> Option<(f64, f64)> {
    let value: Value = serde_json::from_str(quads?).ok()?;
    let first = value.as_array()?.first()?.as_array()?;
    if first.len() < 4 {
        return None;
    }
    Some((first[0].as_f64()?, first[3].as_f64()?))
}

type HighlightAnchor = (i64, f64, f64);

fn migrate_v1_to_v2(conn: &mut Connection) -> Result<()> {
    let tx = conn.transaction()?;
    tx.execute_batch(
        "ALTER TABLE annotations ADD COLUMN parent_id INTEGER REFERENCES annotations(id) ON DELETE SET NULL;",
    )?;

    let mut highlights: HashMap<(i64, i64), Vec<HighlightAnchor>> = HashMap::new();
    {
        let mut stmt = tx.prepare(
            "SELECT id, doc_id, page, quads FROM annotations WHERE kind = 'highlight' AND quads IS NOT NULL",
        )?;
        let rows = stmt.query_map([], |r| {
            Ok((
                r.get::<_, i64>(0)?,
                r.get::<_, i64>(1)?,
                r.get::<_, i64>(2)?,
                r.get::<_, Option<String>>(3)?,
            ))
        })?;
        for row in rows {
            let (id, doc_id, page, quads) = row?;
            if let Some((x, y)) = highlight_anchor(quads.as_deref()) {
                highlights
                    .entry((doc_id, page))
                    .or_default()
                    .push((id, x, y));
            }
        }
    }

    let notes: Vec<(i64, i64, i64, f64, f64)> = {
        let mut stmt = tx.prepare(
            "SELECT id, doc_id, page, anchor_x, anchor_y FROM annotations
             WHERE kind = 'note' AND anchor_x IS NOT NULL AND anchor_y IS NOT NULL",
        )?;
        let rows = stmt.query_map([], |r| {
            Ok((
                r.get::<_, i64>(0)?,
                r.get::<_, i64>(1)?,
                r.get::<_, i64>(2)?,
                r.get::<_, f64>(3)?,
                r.get::<_, f64>(4)?,
            ))
        })?;
        rows.collect::<rusqlite::Result<Vec<_>>>()?
    };

    for (note_id, doc_id, page, x, y) in notes {
        if let Some(candidates) = highlights.get(&(doc_id, page)) {
            let mut matching = candidates
                .iter()
                .filter(|(_, hx, hy)| (hx - x).abs() <= 0.05 && (hy - y).abs() <= 0.05);
            let first = matching.next();
            if let Some((highlight_id, _, _)) = first
                && matching.next().is_none()
            {
                tx.execute(
                    "UPDATE annotations SET parent_id = ?1 WHERE id = ?2",
                    params![highlight_id, note_id],
                )?;
            }
        }
    }

    tx.commit()?;
    Ok(())
}

const CHAPTER_SCHEMA: &str = r#"
CREATE TABLE IF NOT EXISTS book_folders (
  doc_id INTEGER PRIMARY KEY REFERENCES documents(id),
  vault TEXT NOT NULL,
  folder TEXT NOT NULL,
  updated_ms INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS chapter_notes (
  doc_id INTEGER NOT NULL REFERENCES book_folders(doc_id) ON DELETE CASCADE,
  first_page INTEGER NOT NULL CHECK (first_page >= 1),
  last_page INTEGER NOT NULL CHECK (last_page >= first_page),
  filename TEXT NOT NULL,
  PRIMARY KEY (doc_id, first_page),
  UNIQUE (doc_id, filename)
);
"#;

fn migrate_v2_to_v3(conn: &mut Connection) -> Result<()> {
    let tx = conn.transaction()?;
    tx.execute_batch(CHAPTER_SCHEMA)?;
    tx.commit()?;
    Ok(())
}

const SHELF_SCHEMA: &str = r#"
CREATE TABLE IF NOT EXISTS shelf_items (
  doc_id INTEGER PRIMARY KEY REFERENCES documents(id) ON DELETE CASCADE,
  added_ms INTEGER NOT NULL
);
"#;

fn migrate_v3_to_v4(conn: &mut Connection) -> Result<()> {
    let tx = conn.transaction()?;
    tx.execute_batch(SHELF_SCHEMA)?;
    tx.commit()?;
    Ok(())
}

const TEXT_INDEX_SCHEMA: &str = r#"
CREATE TABLE IF NOT EXISTS doc_text_index (
  doc_id INTEGER PRIMARY KEY REFERENCES documents(id) ON DELETE CASCADE,
  pages INTEGER NOT NULL,
  chars INTEGER NOT NULL,
  indexed_ms INTEGER NOT NULL,
  status TEXT NOT NULL,
  error TEXT
);
CREATE VIRTUAL TABLE IF NOT EXISTS doc_pages_fts USING fts5(
  doc_id UNINDEXED,
  page UNINDEXED,
  text,
  tokenize = "porter unicode61 remove_diacritics 2"
);
"#;

fn migrate_v4_to_v5(conn: &mut Connection) -> Result<()> {
    let tx = conn.transaction()?;
    tx.execute_batch(TEXT_INDEX_SCHEMA)?;
    tx.commit()?;
    Ok(())
}

const APP_META_SCHEMA: &str = r#"
CREATE TABLE IF NOT EXISTS app_meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
"#;

fn migrate_v5_to_v6(conn: &mut Connection) -> Result<()> {
    let tx = conn.transaction()?;
    tx.execute_batch(APP_META_SCHEMA)?;
    tx.commit()?;
    Ok(())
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

    fn init(mut conn: Connection) -> Result<Self> {
        conn.pragma_update(None, "foreign_keys", "ON")?;
        let version: i64 = conn.query_row("PRAGMA user_version", [], |r| r.get(0))?;
        match version {
            0 => {
                conn.execute_batch(SCHEMA)?;
                conn.pragma_update(None, "user_version", 6)?;
            }
            1 => {
                migrate_v1_to_v2(&mut conn)?;
                conn.pragma_update(None, "user_version", 2)?;
                migrate_v2_to_v3(&mut conn)?;
                conn.pragma_update(None, "user_version", 3)?;
                migrate_v3_to_v4(&mut conn)?;
                conn.pragma_update(None, "user_version", 4)?;
                migrate_v4_to_v5(&mut conn)?;
                conn.pragma_update(None, "user_version", 5)?;
                migrate_v5_to_v6(&mut conn)?;
                conn.pragma_update(None, "user_version", 6)?;
            }
            2 => {
                migrate_v2_to_v3(&mut conn)?;
                conn.pragma_update(None, "user_version", 3)?;
                migrate_v3_to_v4(&mut conn)?;
                conn.pragma_update(None, "user_version", 4)?;
                migrate_v4_to_v5(&mut conn)?;
                conn.pragma_update(None, "user_version", 5)?;
                migrate_v5_to_v6(&mut conn)?;
                conn.pragma_update(None, "user_version", 6)?;
            }
            3 => {
                migrate_v3_to_v4(&mut conn)?;
                conn.pragma_update(None, "user_version", 4)?;
                migrate_v4_to_v5(&mut conn)?;
                conn.pragma_update(None, "user_version", 5)?;
                migrate_v5_to_v6(&mut conn)?;
                conn.pragma_update(None, "user_version", 6)?;
            }
            4 => {
                migrate_v4_to_v5(&mut conn)?;
                conn.pragma_update(None, "user_version", 5)?;
                migrate_v5_to_v6(&mut conn)?;
                conn.pragma_update(None, "user_version", 6)?;
            }
            5 => {
                migrate_v5_to_v6(&mut conn)?;
                conn.pragma_update(None, "user_version", 6)?;
            }
            6 => {}
            _ => return Err(rusqlite::Error::InvalidQuery),
        }
        Ok(Self {
            conn: Mutex::new(conn),
        })
    }

    pub fn last_indexed_ms(&self) -> Result<Option<i64>> {
        let conn = self.conn.lock().unwrap();
        let raw: Option<String> = conn
            .query_row(
                "SELECT value FROM app_meta WHERE key = 'last_indexed_ms'",
                [],
                |row| row.get(0),
            )
            .optional()?;
        Ok(raw.and_then(|value| value.parse().ok()))
    }

    pub fn set_last_indexed_ms(&self, ms: i64) -> Result<()> {
        let conn = self.conn.lock().unwrap();
        conn.execute(
            "INSERT INTO app_meta (key, value) VALUES ('last_indexed_ms', ?1)
             ON CONFLICT(key) DO UPDATE SET value = excluded.value",
            params![ms.to_string()],
        )?;
        Ok(())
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

    pub fn document_by_hash(&self, hash: &str) -> Result<Option<DocRecord>> {
        let conn = self.conn.lock().unwrap();
        conn.query_row(
            &format!("SELECT {DOC_COLS} FROM documents WHERE hash = ?1"),
            params![hash],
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

    /// Remove documents and every row that references them.
    pub fn delete_documents(&self, ids: &[i64]) -> Result<()> {
        if ids.is_empty() {
            return Ok(());
        }
        let mut conn = self.conn.lock().unwrap();
        let tx = conn.transaction()?;
        let placeholders = std::iter::repeat_n("?", ids.len())
            .collect::<Vec<_>>()
            .join(",");
        for table in [
            "doc_pages_fts",
            "doc_text_index",
            "chapter_notes",
            "book_folders",
            "shelf_items",
            "annotations",
            "reading_state",
            "events",
        ] {
            let sql = format!("DELETE FROM {table} WHERE doc_id IN ({placeholders})");
            tx.execute(&sql, params_from_iter(ids.iter()))?;
        }
        let sql = format!("DELETE FROM documents WHERE id IN ({placeholders})");
        tx.execute(&sql, params_from_iter(ids.iter()))?;
        tx.commit()?;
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
        parent_id: Option<i64>,
        now: i64,
    ) -> Result<Annotation> {
        let conn = self.conn.lock().unwrap();
        let quads_str = quads.map(|v| v.to_string());
        conn.execute(
            "INSERT INTO annotations (doc_id, kind, page, quads, color, text, anchor_x, anchor_y, parent_id, created_ms, updated_ms)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?10)",
            params![doc_id, kind, page, quads_str, color, text, anchor_x, anchor_y, parent_id, now],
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
            parent_id,
            created_ms: now,
            updated_ms: now,
        })
    }

    pub fn annotation(&self, id: i64) -> Result<Option<Annotation>> {
        let conn = self.conn.lock().unwrap();
        conn.query_row(
            "SELECT id, doc_id, kind, page, quads, color, text, anchor_x, anchor_y, parent_id, created_ms, updated_ms FROM annotations WHERE id = ?1",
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
                    parent_id: r.get(9)?,
                    created_ms: r.get(10)?,
                    updated_ms: r.get(11)?,
                })
            },
        )
        .optional()
    }

    pub fn annotations_for_doc(&self, doc_id: i64) -> Result<Vec<Annotation>> {
        let conn = self.conn.lock().unwrap();
        let mut stmt = conn.prepare(
            "SELECT id, doc_id, kind, page, quads, color, text, anchor_x, anchor_y, parent_id, created_ms, updated_ms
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
                parent_id: r.get(9)?,
                created_ms: r.get(10)?,
                updated_ms: r.get(11)?,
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
        let parent_id = match patch.parent_id {
            None => existing.parent_id,
            Some(value) => value,
        };
        let conn = self.conn.lock().unwrap();
        let quads_str = quads.as_ref().map(|v| v.to_string());
        conn.execute(
            "UPDATE annotations SET quads = ?1, color = ?2, text = ?3, anchor_x = ?4, anchor_y = ?5, parent_id = ?6, updated_ms = ?7 WHERE id = ?8",
            params![quads_str, color, text, anchor_x, anchor_y, parent_id, now, id],
        )?;
        drop(conn);
        self.annotation(id)
    }

    pub fn delete_annotation(&self, id: i64) -> Result<bool> {
        let mut conn = self.conn.lock().unwrap();
        let tx = conn.transaction()?;
        tx.execute(
            "UPDATE annotations SET parent_id = NULL WHERE parent_id = ?1",
            params![id],
        )?;
        let n = tx.execute("DELETE FROM annotations WHERE id = ?1", params![id])?;
        tx.commit()?;
        Ok(n > 0)
    }

    pub fn book_folder(&self, doc_id: i64) -> Result<Option<BookFolderMapping>> {
        let conn = self.conn.lock().unwrap();
        let folder: Option<(String, String)> = conn
            .query_row(
                "SELECT vault, folder FROM book_folders WHERE doc_id = ?1",
                params![doc_id],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()?;
        let Some((vault, folder)) = folder else {
            return Ok(None);
        };
        let mut stmt = conn.prepare(
            "SELECT first_page, last_page, filename FROM chapter_notes
             WHERE doc_id = ?1 ORDER BY first_page ASC",
        )?;
        let rows = stmt.query_map(params![doc_id], |r| {
            Ok(ChapterNote {
                first_page: r.get(0)?,
                last_page: r.get(1)?,
                filename: r.get(2)?,
            })
        })?;
        let chapters = rows.collect::<rusqlite::Result<Vec<_>>>()?;
        Ok(Some(BookFolderMapping {
            vault,
            folder,
            chapters,
        }))
    }

    pub fn put_book_folder(
        &self,
        doc_id: i64,
        mapping: &BookFolderMapping,
        updated_ms: i64,
    ) -> Result<BookFolderMapping> {
        let mut chapters = mapping.chapters.clone();
        chapters.sort_by_key(|chapter| chapter.first_page);
        let mut conn = self.conn.lock().unwrap();
        let tx = conn.transaction()?;
        tx.execute(
            "INSERT INTO book_folders (doc_id, vault, folder, updated_ms)
             VALUES (?1, ?2, ?3, ?4)
             ON CONFLICT(doc_id) DO UPDATE SET
               vault = excluded.vault,
               folder = excluded.folder,
               updated_ms = excluded.updated_ms",
            params![doc_id, mapping.vault, mapping.folder, updated_ms],
        )?;
        tx.execute(
            "DELETE FROM chapter_notes WHERE doc_id = ?1",
            params![doc_id],
        )?;
        {
            let mut stmt = tx.prepare(
                "INSERT INTO chapter_notes (doc_id, first_page, last_page, filename)
                 VALUES (?1, ?2, ?3, ?4)",
            )?;
            for chapter in &chapters {
                stmt.execute(params![
                    doc_id,
                    chapter.first_page,
                    chapter.last_page,
                    chapter.filename
                ])?;
            }
        }
        tx.commit()?;
        Ok(BookFolderMapping {
            vault: mapping.vault.clone(),
            folder: mapping.folder.clone(),
            chapters,
        })
    }

    pub fn delete_book_folder(&self, doc_id: i64) -> Result<bool> {
        let mut conn = self.conn.lock().unwrap();
        let tx = conn.transaction()?;
        tx.execute(
            "DELETE FROM chapter_notes WHERE doc_id = ?1",
            params![doc_id],
        )?;
        let deleted = tx.execute(
            "DELETE FROM book_folders WHERE doc_id = ?1",
            params![doc_id],
        )?;
        tx.commit()?;
        Ok(deleted > 0)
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

    pub fn shelf_count(&self) -> Result<i64> {
        let conn = self.conn.lock().unwrap();
        conn.query_row("SELECT COUNT(*) FROM shelf_items", [], |row| row.get(0))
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
                    rs.page AS read_page,
                    EXISTS(SELECT 1 FROM shelf_items s WHERE s.doc_id = d.id) AS shelved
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
                    shelved: r.get::<_, i64>(13)? != 0,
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
            "shelf" => items.retain(|(d, _)| d.shelved),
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

    pub fn text_index_state(&self, doc_id: i64) -> Result<Option<TextIndexState>> {
        let conn = self.conn.lock().unwrap();
        conn.query_row(
            "SELECT status, pages, chars, indexed_ms, error FROM doc_text_index WHERE doc_id = ?1",
            params![doc_id],
            |row| {
                Ok(TextIndexState {
                    status: row.get(0)?,
                    pages: row.get(1)?,
                    chars: row.get(2)?,
                    indexed_ms: row.get(3)?,
                    error: row.get(4)?,
                })
            },
        )
        .optional()
    }

    pub fn text_index_stats(&self) -> Result<TextIndexStats> {
        let conn = self.conn.lock().unwrap();
        let total: i64 = conn.query_row(
            "SELECT COUNT(*) FROM documents WHERE missing_ms IS NULL",
            [],
            |row| row.get(0),
        )?;
        let indexed: i64 = conn.query_row(
            "SELECT COUNT(*) FROM doc_text_index t JOIN documents d ON d.id = t.doc_id
             WHERE d.missing_ms IS NULL AND t.status IN ('indexed', 'empty')",
            [],
            |row| row.get(0),
        )?;
        let failed: i64 = conn.query_row(
            "SELECT COUNT(*) FROM doc_text_index t JOIN documents d ON d.id = t.doc_id
             WHERE d.missing_ms IS NULL AND t.status = 'failed'",
            [],
            |row| row.get(0),
        )?;
        let indexed = indexed.max(0) as usize;
        let failed = failed.max(0) as usize;
        let total = total.max(0) as usize;
        Ok(TextIndexStats {
            total,
            indexed,
            failed,
            pending: total.saturating_sub(indexed + failed),
            running: false,
        })
    }

    fn document_current_for_text(&self, doc_id: i64, hash: &str) -> Result<bool> {
        let conn = self.conn.lock().unwrap();
        Self::document_current_for_text_conn(&conn, doc_id, hash)
    }

    fn document_current_for_text_conn(conn: &Connection, doc_id: i64, hash: &str) -> Result<bool> {
        let row: Option<(String, Option<i64>)> = conn
            .query_row(
                "SELECT hash, missing_ms FROM documents WHERE id = ?1",
                params![doc_id],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .optional()?;
        Ok(matches!(row, Some((current_hash, None)) if current_hash == hash))
    }

    pub fn replace_text_index(
        &self,
        doc_id: i64,
        hash: &str,
        pages: &[crate::text_index::ExtractedPage],
        indexed_ms: i64,
    ) -> Result<bool> {
        let mut conn = self.conn.lock().unwrap();
        let tx = conn.transaction()?;
        if !Self::document_current_for_text_conn(&tx, doc_id, hash)? {
            return Ok(false);
        }
        tx.execute(
            "DELETE FROM doc_pages_fts WHERE doc_id = ?1",
            params![doc_id],
        )?;
        let chars: i64 = pages
            .iter()
            .map(|page| page.text.chars().count() as i64)
            .sum();
        {
            let mut insert =
                tx.prepare("INSERT INTO doc_pages_fts (doc_id, page, text) VALUES (?1, ?2, ?3)")?;
            for page in pages {
                insert.execute(params![doc_id, page.page, page.text])?;
            }
        }
        let status = if pages.is_empty() { "empty" } else { "indexed" };
        tx.execute(
            "INSERT INTO doc_text_index (doc_id, pages, chars, indexed_ms, status, error)
             VALUES (?1, ?2, ?3, ?4, ?5, NULL)
             ON CONFLICT(doc_id) DO UPDATE SET
               pages = excluded.pages,
               chars = excluded.chars,
               indexed_ms = excluded.indexed_ms,
               status = excluded.status,
               error = NULL",
            params![doc_id, pages.len() as i64, chars, indexed_ms, status],
        )?;
        tx.commit()?;
        Ok(true)
    }

    pub fn mark_text_index_failed(
        &self,
        doc_id: i64,
        hash: &str,
        error: &str,
        indexed_ms: i64,
    ) -> Result<bool> {
        if !self.document_current_for_text(doc_id, hash)? {
            return Ok(false);
        }
        let mut conn = self.conn.lock().unwrap();
        let tx = conn.transaction()?;
        if !Self::document_current_for_text_conn(&tx, doc_id, hash)? {
            return Ok(false);
        }
        tx.execute(
            "DELETE FROM doc_pages_fts WHERE doc_id = ?1",
            params![doc_id],
        )?;
        let error: String = error.chars().take(500).collect();
        tx.execute(
            "INSERT INTO doc_text_index (doc_id, pages, chars, indexed_ms, status, error)
             VALUES (?1, 0, 0, ?2, 'failed', ?3)
             ON CONFLICT(doc_id) DO UPDATE SET
               pages = 0,
               chars = 0,
               indexed_ms = excluded.indexed_ms,
               status = 'failed',
               error = excluded.error",
            params![doc_id, indexed_ms, error],
        )?;
        tx.commit()?;
        Ok(true)
    }

    /// Number of indexed documents whose text contains the token.
    pub fn text_token_doc_frequency(&self, token: &str) -> Result<i64> {
        let conn = self.conn.lock().unwrap();
        let query = format!("\"{}\"", token.replace('"', "\"\""));
        conn.query_row(
            "SELECT COUNT(DISTINCT doc_id) FROM doc_pages_fts WHERE doc_pages_fts MATCH ?1",
            params![query],
            |row| row.get(0),
        )
    }

    pub fn search_text_pages(
        &self,
        fts_query: &str,
        limit: usize,
        scan_limit: usize,
    ) -> Result<Vec<TextPageMatch>> {
        if fts_query.trim().is_empty() || limit == 0 {
            return Ok(Vec::new());
        }
        let conn = self.conn.lock().unwrap();
        let mut stmt = conn.prepare(
            "SELECT doc_pages_fts.rowid, doc_pages_fts.doc_id, doc_pages_fts.page
             FROM doc_pages_fts
             JOIN documents d ON d.id = doc_pages_fts.doc_id
             WHERE doc_pages_fts MATCH ?1 AND d.missing_ms IS NULL
             ORDER BY bm25(doc_pages_fts) ASC
             LIMIT ?2",
        )?;
        let rows = stmt
            .query_map(params![fts_query, scan_limit as i64], |row| {
                Ok((
                    row.get::<_, i64>(0)?,
                    row.get::<_, i64>(1)?,
                    row.get::<_, i64>(2)?,
                ))
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        drop(stmt);
        let mut text_stmt = conn.prepare("SELECT text FROM doc_pages_fts WHERE rowid = ?1")?;
        let mut matches = Vec::new();
        for (rowid, doc_id, page) in rows {
            if matches.len() >= limit {
                break;
            }
            let text: Option<String> = text_stmt
                .query_row(params![rowid], |row| row.get(0))
                .optional()?;
            if let Some(text) = text {
                matches.push(TextPageMatch { doc_id, page, text });
            }
        }
        Ok(matches)
    }

    pub fn set_shelved(&self, doc_id: i64, shelved: bool, added_ms: i64) -> Result<Option<bool>> {
        let conn = self.conn.lock().unwrap();
        let exists: Option<i64> = conn
            .query_row(
                "SELECT id FROM documents WHERE id = ?1",
                params![doc_id],
                |r| r.get(0),
            )
            .optional()?;
        if exists.is_none() {
            return Ok(None);
        }
        if shelved {
            conn.execute(
                "INSERT OR IGNORE INTO shelf_items (doc_id, added_ms) VALUES (?1, ?2)",
                params![doc_id, added_ms],
            )?;
        } else {
            conn.execute("DELETE FROM shelf_items WHERE doc_id = ?1", params![doc_id])?;
        }
        Ok(Some(shelved))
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
        let shelved: i64 = conn.query_row(
            "SELECT EXISTS(SELECT 1 FROM shelf_items WHERE doc_id = ?1)",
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
            shelved: shelved != 0,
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
    fn display_title_ignores_bad_metadata() {
        let path = "math/general-math/Tao - Solving Mathematical Problems (2006).pdf";
        for bad in [
            Some("0199205612.pdf".to_string()),
            Some("978-0-19-920561-2".to_string()),
            Some("Untitled".to_string()),
            Some("Operating.PDF".to_string()),
            Some("Text.djvu".to_string()),
        ] {
            assert_eq!(
                display_title(&bad, path),
                "Tao - Solving Mathematical Problems (2006)"
            );
        }
        assert_eq!(
            display_title(&Some("A Real Book: Subtitle".to_string()), path),
            "A Real Book: Subtitle"
        );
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
    fn annotation_parent_link_and_detach_keep_note() {
        let db = Db::open_memory().unwrap();
        let id = add_doc(&db, "h", "a.pdf", 1, 1);
        let quads = serde_json::json!([[1, 2, 3, 4]]);
        let highlight = db
            .insert_annotation(
                id,
                "highlight",
                2,
                Some(&quads),
                Some("yellow"),
                Some("original excerpt"),
                None,
                None,
                None,
                10,
            )
            .unwrap();
        let same_spot = db
            .insert_annotation(
                id,
                "highlight",
                2,
                Some(&quads),
                Some("green"),
                Some("second excerpt"),
                None,
                None,
                None,
                11,
            )
            .unwrap();
        assert_ne!(highlight.id, same_spot.id);
        let note = db
            .insert_annotation(
                id,
                "note",
                2,
                None,
                None,
                Some("short note"),
                Some(1.0),
                Some(4.0),
                Some(highlight.id),
                12,
            )
            .unwrap();
        assert_eq!(note.parent_id, Some(highlight.id));
        let fetched = db.annotation(note.id).unwrap().unwrap();
        assert_eq!(fetched.parent_id, Some(highlight.id));
        assert_eq!(fetched.text.as_deref(), Some("short note"));
        assert!(db.delete_annotation(highlight.id).unwrap());
        let retained = db.annotation(note.id).unwrap().unwrap();
        assert_eq!(retained.parent_id, None);
        assert_eq!(retained.text.as_deref(), Some("short note"));
        assert_eq!(retained.anchor_x, Some(1.0));
        assert_eq!(retained.anchor_y, Some(4.0));
        assert_eq!(db.annotation(highlight.id).unwrap().map(|a| a.id), None);
        assert!(db.annotation(same_spot.id).unwrap().is_some());
    }

    #[test]
    fn migration_v1_infers_unique_matching_parent_highlights() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("library.db");
        {
            let conn = Connection::open(&path).unwrap();
            conn.pragma_update(None, "foreign_keys", "ON").unwrap();
            conn.execute_batch(V1_SCHEMA_FOR_TEST).unwrap();
            conn.pragma_update(None, "user_version", 1).unwrap();
            conn.execute(
                "INSERT INTO documents (id, hash, path, size, mtime_ms, added_ms, last_seen_ms) VALUES (1, 'h', 'a.pdf', 1, 1, 1, 1)",
                [],
            )
            .unwrap();
            let insert = |id: i64,
                          kind: &str,
                          page: i64,
                          quads: Option<&str>,
                          text: &str,
                          ax: Option<f64>,
                          ay: Option<f64>| {
                conn.execute(
                    "INSERT INTO annotations (id, doc_id, kind, page, quads, color, text, anchor_x, anchor_y, created_ms, updated_ms)
                     VALUES (?1, 1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, 1, 1)",
                    params![id, kind, page, quads, (kind == "highlight").then_some("yellow"), text, ax, ay],
                )
                .unwrap();
            };
            insert(
                1,
                "highlight",
                2,
                Some("[[10,20,50,40]]"),
                "excerpt one",
                None,
                None,
            );
            insert(
                2,
                "highlight",
                2,
                Some("[[10,20,80,45]]"),
                "excerpt two",
                None,
                None,
            );
            insert(
                3,
                "highlight",
                3,
                Some("[[10,20,50,40]]"),
                "other page",
                None,
                None,
            );
            insert(
                4,
                "highlight",
                5,
                Some("[[10,20,50,40]]"),
                "ambiguous a",
                None,
                None,
            );
            insert(
                5,
                "highlight",
                5,
                Some("[[10,20,80,40]]"),
                "ambiguous b",
                None,
                None,
            );
            insert(
                10,
                "note",
                2,
                None,
                "matches first",
                Some(10.02),
                Some(39.99),
            );
            insert(
                11,
                "note",
                2,
                None,
                "matches second",
                Some(10.02),
                Some(45.01),
            );
            insert(
                12,
                "note",
                4,
                None,
                "no highlight on page",
                Some(10.0),
                Some(40.0),
            );
            insert(
                13,
                "note",
                5,
                None,
                "ambiguous note",
                Some(10.0),
                Some(40.0),
            );
            insert(14, "note", 2, None, "no anchors", None, None);
        }

        let db = Db::open(&path).unwrap();
        let all = db.annotations_for_doc(1).unwrap();
        let by_id: HashMap<i64, Annotation> = all.into_iter().map(|a| (a.id, a)).collect();
        assert_eq!(by_id[&10].parent_id, Some(1));
        assert_eq!(by_id[&11].parent_id, Some(2));
        assert_eq!(by_id[&12].parent_id, None);
        assert_eq!(by_id[&13].parent_id, None);
        assert_eq!(by_id[&14].parent_id, None);
        assert_eq!(by_id[&10].anchor_x, Some(10.02));
        assert_eq!(by_id[&10].anchor_y, Some(39.99));
        assert_eq!(by_id[&10].text.as_deref(), Some("matches first"));

        // Deleting the migrated parent detaches, not deletes, the note.
        assert!(db.delete_annotation(1).unwrap());
        let note = db.annotation(10).unwrap().unwrap();
        assert_eq!(note.parent_id, None);
        assert_eq!(note.text.as_deref(), Some("matches first"));
        assert_eq!(note.anchor_x, Some(10.02));
        drop(db);

        let conn = Connection::open(&path).unwrap();
        let version: i64 = conn
            .query_row("PRAGMA user_version", [], |r| r.get(0))
            .unwrap();
        assert_eq!(version, 6);
        drop(conn);
        let reopened = Db::open(&path).unwrap();
        assert!(reopened.annotation(10).unwrap().is_some());
    }

    #[test]
    fn migration_v1_preserves_full_reading_data_marks_and_bookmarks() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("library.db");
        {
            let conn = Connection::open(&path).unwrap();
            conn.pragma_update(None, "foreign_keys", "ON").unwrap();
            conn.execute_batch(V1_FULL_SCHEMA_FOR_TEST).unwrap();
            conn.pragma_update(None, "user_version", 1).unwrap();
            conn.execute(
                "INSERT INTO documents (id, hash, path, size, mtime_ms, pages, title, author, added_ms, last_seen_ms, missing_ms)
                 VALUES (7, 'hash-seven', 'subject/old-book.pdf', 1234, 100, 220, 'Old Title', 'Old Author', 10, 20, NULL)",
                [],
            )
            .unwrap();
            conn.execute(
                "INSERT INTO events (id, doc_id, kind, ts_ms, detail) VALUES (1, 7, 'added', 10, NULL), (2, 7, 'opened', 30, NULL), (3, 7, 'progress', 40, '{\"page\":42}')",
                [],
            )
            .unwrap();
            conn.execute(
                "INSERT INTO reading_state (doc_id, page, offset, zoom, updated_ms) VALUES (7, 42, 0.375, 1.25, 40)",
                [],
            )
            .unwrap();
            conn.execute(
                "INSERT INTO ignored_files (path, size, mtime_ms, hash) VALUES ('duplicate.pdf', 12, 34, 'duplicate-hash')",
                [],
            )
            .unwrap();
            conn.execute(
                "INSERT INTO annotations (id, doc_id, kind, page, quads, color, text, anchor_x, anchor_y, created_ms, updated_ms) VALUES
                 (10, 7, 'highlight', 42, '[[10,20,80,40]]', 'green', 'old excerpt', NULL, NULL, 50, 51),
                 (11, 7, 'note', 42, NULL, NULL, 'old note', 10.0, 40.0, 60, 61),
                 (12, 7, 'bookmark', 42, NULL, NULL, 'Marker', 0, 500, 70, 71)",
                [],
            )
            .unwrap();
        }

        let db = Db::open(&path).unwrap();
        let doc = db.document(7).unwrap().unwrap();
        assert_eq!(doc.hash, "hash-seven");
        assert_eq!(doc.path, "subject/old-book.pdf");
        assert_eq!(doc.pages, Some(220));
        assert_eq!(doc.title.as_deref(), Some("Old Title"));
        assert_eq!(doc.author.as_deref(), Some("Old Author"));
        let events = db.events_for_doc(7, 10).unwrap();
        assert_eq!(events.len(), 3);
        assert!(
            events
                .iter()
                .any(|e| e.kind == "progress" && e.detail.is_some())
        );
        let state = db.reading_state(7).unwrap().unwrap();
        assert_eq!(state.page, 42);
        assert_eq!(state.offset, 0.375);
        assert_eq!(state.zoom, Some(1.25));
        let ignored = db.ignored_files_snapshot().unwrap();
        assert_eq!(ignored.len(), 1);
        assert_eq!(ignored[0].path, "duplicate.pdf");
        assert_eq!(ignored[0].hash, "duplicate-hash");
        let annotations = db.annotations_for_doc(7).unwrap();
        assert_eq!(annotations.len(), 3);
        let highlight = annotations.iter().find(|a| a.id == 10).unwrap();
        assert_eq!(highlight.color.as_deref(), Some("green"));
        assert_eq!(highlight.text.as_deref(), Some("old excerpt"));
        assert_eq!(highlight.quads, Some(serde_json::json!([[10, 20, 80, 40]])));
        let note = annotations.iter().find(|a| a.id == 11).unwrap();
        assert_eq!(note.parent_id, Some(10));
        assert_eq!(note.text.as_deref(), Some("old note"));
        assert_eq!(note.anchor_x, Some(10.0));
        assert_eq!(note.anchor_y, Some(40.0));
        let bookmark = annotations.iter().find(|a| a.id == 12).unwrap();
        assert_eq!(bookmark.kind, "bookmark");
        assert_eq!(bookmark.anchor_x, Some(0.0));
        assert_eq!(bookmark.anchor_y, Some(500.0));
        assert_eq!(db.book_folder(7).unwrap(), None);
        assert_eq!(db.set_shelved(7, true, 99).unwrap(), Some(true));
        assert!(
            db.library(&LibraryQuery {
                sort: "recent_modified".into(),
                dir: None,
                q: None,
                filter: "shelf".into(),
                limit: 10,
                offset: 0,
            })
            .unwrap()
            .iter()
            .any(|item| item.id == 7 && item.shelved)
        );

        drop(db);
        let conn = Connection::open(&path).unwrap();
        let version: i64 = conn
            .query_row("PRAGMA user_version", [], |r| r.get(0))
            .unwrap();
        assert_eq!(version, 6);
    }

    #[test]
    fn last_indexed_timestamp_persists_in_app_meta() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("library.db");
        {
            let db = Db::open(&path).unwrap();
            assert_eq!(db.last_indexed_ms().unwrap(), None);
            db.set_last_indexed_ms(1_234).unwrap();
            assert_eq!(db.last_indexed_ms().unwrap(), Some(1_234));
            db.set_last_indexed_ms(5_678).unwrap();
            assert_eq!(db.last_indexed_ms().unwrap(), Some(5_678));
        }
        let db = Db::open(&path).unwrap();
        assert_eq!(db.last_indexed_ms().unwrap(), Some(5_678));
    }

    #[test]
    fn future_schema_version_fails_without_resetting_database() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("library.db");
        {
            let conn = Connection::open(&path).unwrap();
            conn.execute_batch(
                "CREATE TABLE documents (id INTEGER PRIMARY KEY, hash TEXT NOT NULL, path TEXT NOT NULL);
                 INSERT INTO documents (id, hash, path) VALUES (1, 'keep', 'keep.pdf');",
            )
            .unwrap();
            conn.pragma_update(None, "user_version", 7).unwrap();
        }

        assert!(Db::open(&path).is_err());

        let conn = Connection::open(&path).unwrap();
        let version: i64 = conn
            .query_row("PRAGMA user_version", [], |r| r.get(0))
            .unwrap();
        assert_eq!(version, 7);
        let kept: (String, String) = conn
            .query_row("SELECT hash, path FROM documents WHERE id = 1", [], |r| {
                Ok((r.get(0)?, r.get(1)?))
            })
            .unwrap();
        assert_eq!(kept, ("keep".into(), "keep.pdf".into()));
        let book_tables: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name IN ('book_folders', 'chapter_notes', 'shelf_items', 'doc_text_index', 'doc_pages_fts')",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(book_tables, 0);
    }

    #[test]
    fn migration_v2_adds_chapter_mapping_tables_and_preserves_state() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("library.db");
        {
            let conn = Connection::open(&path).unwrap();
            conn.pragma_update(None, "foreign_keys", "ON").unwrap();
            conn.execute_batch(V2_SCHEMA_FOR_TEST).unwrap();
            conn.pragma_update(None, "user_version", 2).unwrap();
            conn.execute(
                "INSERT INTO documents (id, hash, path, size, mtime_ms, pages, added_ms, last_seen_ms)
                 VALUES (1, 'h', 'a.pdf', 100, 10, 220, 1, 1)",
                [],
            )
            .unwrap();
            conn.execute(
                "INSERT INTO reading_state (doc_id, page, offset, zoom, updated_ms)
                 VALUES (1, 12, 0.4, 1.25, 20)",
                [],
            )
            .unwrap();
            conn.execute(
                "INSERT INTO events (doc_id, kind, ts_ms, detail) VALUES (1, 'progress', 30, NULL)",
                [],
            )
            .unwrap();
            conn.execute(
                "INSERT INTO annotations (id, doc_id, kind, page, quads, color, text, anchor_x, anchor_y, parent_id, created_ms, updated_ms)
                 VALUES (7, 1, 'note', 12, NULL, NULL, 'kept', NULL, NULL, NULL, 1, 1)",
                [],
            )
            .unwrap();
        }

        let db = Db::open(&path).unwrap();
        assert_eq!(db.reading_state(1).unwrap().unwrap().page, 12);
        assert_eq!(db.reading_state(1).unwrap().unwrap().zoom, Some(1.25));
        assert_eq!(
            db.annotation(7).unwrap().unwrap().text.as_deref(),
            Some("kept")
        );
        assert_eq!(db.events_for_doc(1, 10).unwrap().len(), 1);

        let mapping = BookFolderMapping {
            vault: "Fieldbook".into(),
            folder: "Books/Algorithm".into(),
            chapters: vec![ChapterNote {
                first_page: 97,
                last_page: 220,
                filename: "04 - Sorting.md".into(),
            }],
        };
        let saved = db.put_book_folder(1, &mapping, 50).unwrap();
        assert_eq!(saved, mapping);
        assert_eq!(db.book_folder(1).unwrap(), Some(mapping));
        drop(db);

        let conn = Connection::open(&path).unwrap();
        let version: i64 = conn
            .query_row("PRAGMA user_version", [], |r| r.get(0))
            .unwrap();
        assert_eq!(version, 6);
        drop(conn);
        let reopened = Db::open(&path).unwrap();
        assert_eq!(
            reopened.book_folder(1).unwrap().unwrap().chapters[0].filename,
            "04 - Sorting.md"
        );
        assert_eq!(reopened.reading_state(1).unwrap().unwrap().page, 12);
    }

    #[test]
    fn book_folder_crud_rollback_unlink_and_second_document() {
        let db = Db::open_memory().unwrap();
        let first = add_doc(&db, "h1", "first.pdf", 1, 1);
        let second = add_doc(&db, "h2", "second.pdf", 1, 2);
        db.upsert_reading_state(first, 7, 0.3, None, 100).unwrap();
        db.add_event(first, "opened", 101, None).unwrap();
        db.insert_annotation(
            first,
            "note",
            7,
            None,
            None,
            Some("keep me"),
            None,
            None,
            None,
            102,
        )
        .unwrap();

        let mapping = BookFolderMapping {
            vault: "Fieldbook".into(),
            folder: "Books/The Algorithm Design Manual".into(),
            chapters: vec![
                ChapterNote {
                    first_page: 125,
                    last_page: 170,
                    filename: "05 - Graph traversal.md".into(),
                },
                ChapterNote {
                    first_page: 97,
                    last_page: 124,
                    filename: "04 - Sorting and searching.md".into(),
                },
                ChapterNote {
                    first_page: 171,
                    last_page: 220,
                    filename: "06 - Weighted graphs.md".into(),
                },
            ],
        };
        let saved = db.put_book_folder(first, &mapping, 10).unwrap();
        assert_eq!(
            saved
                .chapters
                .iter()
                .map(|c| c.first_page)
                .collect::<Vec<_>>(),
            vec![97, 125, 171]
        );
        assert_eq!(db.book_folder(first).unwrap().unwrap().vault, "Fieldbook");
        assert_eq!(db.book_folder(second).unwrap(), None);

        // Identical chapter names and folder are valid on another document.
        db.put_book_folder(second, &mapping, 11).unwrap();
        assert_eq!(db.book_folder(second).unwrap().unwrap().chapters.len(), 3);

        // A bad replacement rolls back and keeps the previous mapping.
        let bad = BookFolderMapping {
            vault: "Other".into(),
            folder: "Books/Other".into(),
            chapters: vec![
                ChapterNote {
                    first_page: 10,
                    last_page: 20,
                    filename: "dup.md".into(),
                },
                ChapterNote {
                    first_page: 10,
                    last_page: 30,
                    filename: "dup2.md".into(),
                },
            ],
        };
        assert!(db.put_book_folder(first, &bad, 12).is_err());
        let kept = db.book_folder(first).unwrap().unwrap();
        assert_eq!(kept.vault, "Fieldbook");
        assert_eq!(kept.folder, "Books/The Algorithm Design Manual");
        assert_eq!(kept.chapters.len(), 3);

        assert!(db.delete_book_folder(first).unwrap());
        assert!(!db.delete_book_folder(first).unwrap());
        assert_eq!(db.book_folder(first).unwrap(), None);
        assert_eq!(db.book_folder(second).unwrap().unwrap().chapters.len(), 3);
        assert_eq!(db.reading_state(first).unwrap().unwrap().page, 7);
        assert_eq!(db.events_for_doc(first, 10).unwrap().len(), 1);
        assert_eq!(db.annotations_for_doc(first).unwrap().len(), 1);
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
                None,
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
                    parent_id: None,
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

    #[test]
    fn migrations_v3_v4_v5_upgrade_to_v6_and_preserve_data() {
        for start_version in [3_i64, 4, 5] {
            let dir = tempfile::tempdir().unwrap();
            let path = dir.path().join(format!("v{start_version}.db"));
            {
                let conn = Connection::open(&path).unwrap();
                conn.pragma_update(None, "foreign_keys", "ON").unwrap();
                conn.execute_batch(V2_SCHEMA_FOR_TEST).unwrap();
                conn.execute_batch(CHAPTER_SCHEMA).unwrap();
                if start_version >= 4 {
                    conn.execute_batch(SHELF_SCHEMA).unwrap();
                }
                if start_version >= 5 {
                    conn.execute_batch(TEXT_INDEX_SCHEMA).unwrap();
                }
                conn.pragma_update(None, "user_version", start_version)
                    .unwrap();
                conn.execute(
                    "INSERT INTO documents (id, hash, path, size, mtime_ms, pages, added_ms, last_seen_ms)
                     VALUES (1, 'h-mig', 'math/book.pdf', 100, 10, 120, 1, 1)",
                    [],
                )
                .unwrap();
                conn.execute(
                    "INSERT INTO book_folders (doc_id, vault, folder, updated_ms)
                     VALUES (1, 'Vault', 'Books/Math', 10)",
                    [],
                )
                .unwrap();
                conn.execute(
                    "INSERT INTO chapter_notes (doc_id, first_page, last_page, filename)
                     VALUES (1, 1, 50, '01 - Intro.md')",
                    [],
                )
                .unwrap();
                if start_version >= 4 {
                    conn.execute(
                        "INSERT INTO shelf_items (doc_id, added_ms) VALUES (1, 20)",
                        [],
                    )
                    .unwrap();
                }
                if start_version >= 5 {
                    conn.execute(
                        "INSERT INTO doc_text_index (doc_id, pages, chars, indexed_ms, status, error)
                         VALUES (1, 1, 18, 30, 'indexed', NULL)",
                        [],
                    )
                    .unwrap();
                    conn.execute(
                        "INSERT INTO doc_pages_fts (doc_id, page, text) VALUES (1, 1, 'eigenvalues matrix')",
                        [],
                    )
                    .unwrap();
                }
            }

            let db = Db::open(&path).unwrap();
            let folder = db.book_folder(1).unwrap().expect("book folder preserved");
            assert_eq!(folder.chapters[0].filename, "01 - Intro.md");
            if start_version >= 4 {
                assert_eq!(db.shelf_count().unwrap(), 1);
            } else {
                db.set_shelved(1, true, 40).unwrap();
                assert_eq!(db.shelf_count().unwrap(), 1);
            }
            if start_version >= 5 {
                let hits = db.search_text_pages("eigenvalues", 5, 20).unwrap();
                assert_eq!(hits.len(), 1);
            } else {
                let saved = db
                    .replace_text_index(
                        1,
                        "h-mig",
                        &[crate::text_index::ExtractedPage {
                            page: 1,
                            text: "eigenvalues matrix".into(),
                        }],
                        50,
                    )
                    .unwrap();
                assert!(saved);
                assert_eq!(db.search_text_pages("eigenvalues", 5, 20).unwrap().len(), 1);
            }
            db.set_last_indexed_ms(99_000).unwrap();
            assert_eq!(db.last_indexed_ms().unwrap(), Some(99_000));
            drop(db);

            let conn = Connection::open(&path).unwrap();
            let version: i64 = conn
                .query_row("PRAGMA user_version", [], |r| r.get(0))
                .unwrap();
            assert_eq!(version, 6);
        }
    }

    const V1_FULL_SCHEMA_FOR_TEST: &str = r#"
CREATE TABLE documents (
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
CREATE TABLE events (
  id INTEGER PRIMARY KEY,
  doc_id INTEGER NOT NULL REFERENCES documents(id),
  kind TEXT NOT NULL,
  ts_ms INTEGER NOT NULL,
  detail TEXT
);
CREATE TABLE reading_state (
  doc_id INTEGER PRIMARY KEY REFERENCES documents(id),
  page INTEGER NOT NULL,
  offset REAL NOT NULL,
  zoom REAL,
  updated_ms INTEGER NOT NULL
);
CREATE TABLE ignored_files (
  path TEXT PRIMARY KEY,
  size INTEGER NOT NULL,
  mtime_ms INTEGER NOT NULL,
  hash TEXT NOT NULL
);
CREATE TABLE annotations (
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
"#;

    const V2_SCHEMA_FOR_TEST: &str = r#"
CREATE TABLE documents (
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
CREATE TABLE events (
  id INTEGER PRIMARY KEY,
  doc_id INTEGER NOT NULL REFERENCES documents(id),
  kind TEXT NOT NULL,
  ts_ms INTEGER NOT NULL,
  detail TEXT
);
CREATE TABLE reading_state (
  doc_id INTEGER PRIMARY KEY REFERENCES documents(id),
  page INTEGER NOT NULL,
  offset REAL NOT NULL,
  zoom REAL,
  updated_ms INTEGER NOT NULL
);
CREATE TABLE annotations (
  id INTEGER PRIMARY KEY,
  doc_id INTEGER NOT NULL REFERENCES documents(id),
  kind TEXT NOT NULL,
  page INTEGER NOT NULL,
  quads TEXT,
  color TEXT,
  text TEXT,
  anchor_x REAL,
  anchor_y REAL,
  parent_id INTEGER REFERENCES annotations(id) ON DELETE SET NULL,
  created_ms INTEGER NOT NULL,
  updated_ms INTEGER NOT NULL
);
"#;

    const V1_SCHEMA_FOR_TEST: &str = r#"
CREATE TABLE documents (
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
CREATE TABLE annotations (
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
"#;
}
