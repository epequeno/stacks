use serde::{Deserialize, Serialize};
use serde_json::Value;

#[derive(Clone, Debug)]
pub struct IgnoredFile {
    pub path: String,
    pub size: i64,
    pub mtime_ms: i64,
    pub hash: String,
}

#[derive(Clone, Debug)]
pub struct DocRecord {
    pub id: i64,
    pub hash: String,
    pub path: String,
    pub size: i64,
    pub mtime_ms: i64,
    pub pages: Option<i64>,
    pub title: Option<String>,
    pub author: Option<String>,
    pub added_ms: i64,
    pub last_seen_ms: i64,
    pub missing_ms: Option<i64>,
}

#[derive(Clone, Debug, Serialize)]
pub struct DocumentSummary {
    pub id: i64,
    pub hash: String,
    pub path: String,
    pub title: Option<String>,
    pub author: Option<String>,
    pub pages: Option<i64>,
    pub size: i64,
    pub mtime_ms: i64,
    pub added_ms: i64,
    pub missing: bool,
    pub last_opened_ms: Option<i64>,
    pub read_page: Option<i64>,
    pub has_thumb: bool,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct ReadingState {
    pub page: i64,
    pub offset: f64,
    pub zoom: Option<f64>,
    pub updated_ms: i64,
}

#[derive(Clone, Debug, Serialize)]
pub struct AnnotationCounts {
    pub highlight: i64,
    pub note: i64,
    pub bookmark: i64,
}

#[derive(Clone, Debug, Serialize)]
pub struct DocumentDetail {
    pub id: i64,
    pub hash: String,
    pub path: String,
    pub title: Option<String>,
    pub author: Option<String>,
    pub pages: Option<i64>,
    pub size: i64,
    pub mtime_ms: i64,
    pub added_ms: i64,
    pub last_seen_ms: i64,
    pub missing: bool,
    pub missing_ms: Option<i64>,
    pub read_state: Option<ReadingState>,
    pub annotation_counts: AnnotationCounts,
    pub last_opened_ms: Option<i64>,
    pub has_thumb: bool,
}

#[derive(Clone, Debug, Serialize)]
pub struct EventRow {
    pub id: i64,
    pub doc_id: i64,
    pub kind: String,
    pub ts_ms: i64,
    pub detail: Option<Value>,
}

#[derive(Clone, Debug, Serialize)]
pub struct ActivityEvent {
    pub id: i64,
    pub doc_id: i64,
    pub doc_title: String,
    pub kind: String,
    pub ts_ms: i64,
    pub detail: Option<Value>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Annotation {
    pub id: i64,
    pub doc_id: i64,
    pub kind: String,
    pub page: i64,
    pub quads: Option<Value>,
    pub color: Option<String>,
    pub text: Option<String>,
    pub anchor_x: Option<f64>,
    pub anchor_y: Option<f64>,
    pub parent_id: Option<i64>,
    pub created_ms: i64,
    pub updated_ms: i64,
}

fn deserialize_double_option<'de, D>(deserializer: D) -> Result<Option<Option<i64>>, D::Error>
where
    D: serde::Deserializer<'de>,
{
    serde::Deserialize::deserialize(deserializer).map(Some)
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct AnnotationPatch {
    pub quads: Option<Value>,
    pub color: Option<String>,
    pub text: Option<String>,
    pub anchor_x: Option<f64>,
    pub anchor_y: Option<f64>,
    #[serde(default, deserialize_with = "deserialize_double_option")]
    pub parent_id: Option<Option<i64>>,
}

#[derive(Clone, Debug, Serialize)]
pub struct DirCount {
    pub path: String,
    pub count: i64,
}

#[derive(Clone, Debug, Serialize)]
pub struct LibraryQuery {
    pub sort: String,
    pub dir: Option<String>,
    pub q: Option<String>,
    pub filter: String,
    pub limit: i64,
    pub offset: i64,
}
