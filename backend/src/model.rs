use std::collections::HashSet;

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
    pub shelved: bool,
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
    pub shelved: bool,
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

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct ChapterNote {
    pub first_page: i64,
    pub last_page: i64,
    pub filename: String,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct BookFolderMapping {
    pub vault: String,
    pub folder: String,
    pub chapters: Vec<ChapterNote>,
}

fn validate_folder(folder: &str) -> Result<(), String> {
    if folder.trim().is_empty() {
        return Err("folder must be nonempty".into());
    }
    if folder.contains('\\') || folder.chars().any(char::is_control) {
        return Err("folder must not contain backslashes or control characters".into());
    }
    let segments: Vec<&str> = folder.split('/').collect();
    if segments.iter().any(|segment| segment.trim().is_empty()) {
        return Err("folder must not contain empty segments".into());
    }
    if segments
        .iter()
        .any(|segment| *segment == "." || *segment == "..")
    {
        return Err("folder must not contain dot or parent segments".into());
    }
    Ok(())
}

fn validate_chapter_filename(filename: &str) -> Result<(), String> {
    if filename.trim().is_empty() {
        return Err("chapter filename must be nonempty".into());
    }
    if filename.contains('/') || filename.contains('\\') || filename.chars().any(char::is_control) {
        return Err(format!(
            "chapter filename must not contain path separators or control characters: {filename}"
        ));
    }
    if !filename.ends_with(".md") {
        return Err(format!("chapter filename must end with .md: {filename}"));
    }
    let stem = &filename[..filename.len() - 3];
    if stem.trim().is_empty() || stem == "." || stem == ".." {
        return Err(format!(
            "chapter filename must have a name before .md: {filename}"
        ));
    }
    Ok(())
}

pub fn validate_book_folder_mapping(
    mapping: &BookFolderMapping,
    page_count: Option<i64>,
) -> Result<(), String> {
    if mapping.vault.trim().is_empty() {
        return Err("vault must be nonempty".into());
    }
    if mapping.vault == "." || mapping.vault == ".." {
        return Err("vault must not be a dot segment".into());
    }
    if mapping.vault.contains('/')
        || mapping.vault.contains('\\')
        || mapping.vault.chars().any(char::is_control)
    {
        return Err("vault must not contain path separators or control characters".into());
    }
    validate_folder(&mapping.folder)?;

    let mut sorted: Vec<&ChapterNote> = mapping.chapters.iter().collect();
    sorted.sort_by_key(|chapter| chapter.first_page);
    let mut filenames = HashSet::new();
    let mut previous: Option<&ChapterNote> = None;

    for chapter in sorted {
        validate_chapter_filename(&chapter.filename)?;
        if !filenames.insert(chapter.filename.as_str()) {
            return Err(format!("duplicate chapter filename: {}", chapter.filename));
        }
        if chapter.first_page < 1 {
            return Err(format!(
                "chapter first_page must be a positive integer: {}",
                chapter.first_page
            ));
        }
        if chapter.last_page < chapter.first_page {
            return Err(format!(
                "chapter last_page must not precede first_page: {}",
                chapter.last_page
            ));
        }
        if let Some(max_pages) = page_count
            && chapter.last_page > max_pages
        {
            return Err(format!(
                "chapter range {}–{} exceeds PDF page count {}",
                chapter.first_page, chapter.last_page, max_pages
            ));
        }
        if let Some(prev) = previous {
            if chapter.first_page == prev.first_page {
                return Err(format!(
                    "duplicate chapter start page: {}",
                    chapter.first_page
                ));
            }
            if chapter.first_page <= prev.last_page {
                return Err(format!(
                    "chapter ranges overlap: {}–{} and {}–{}",
                    prev.first_page, prev.last_page, chapter.first_page, chapter.last_page
                ));
            }
        }
        previous = Some(chapter);
    }
    Ok(())
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct TextIndexState {
    pub status: String,
    pub pages: i64,
    pub chars: i64,
    pub indexed_ms: i64,
    pub error: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct TextPageMatch {
    pub doc_id: i64,
    pub page: i64,
    pub text: String,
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
