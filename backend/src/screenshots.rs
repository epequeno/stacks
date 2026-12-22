use std::fs;
use std::path::{Path, PathBuf};

use serde::Serialize;

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct ScreenshotRecord {
    pub filename: String,
    pub path: String,
    pub url: String,
    pub doc_id: Option<i64>,
    pub page: Option<i64>,
    pub bytes: usize,
    pub created_ms: i64,
}

fn slugify(title: &str) -> String {
    let mut out = String::new();
    let mut last_dash = false;
    for ch in title.chars().flat_map(char::to_lowercase) {
        if ch.is_ascii_alphanumeric() {
            out.push(ch);
            last_dash = false;
        } else if !last_dash && !out.is_empty() {
            out.push('-');
            last_dash = true;
        }
    }
    while out.ends_with('-') {
        out.pop();
    }
    if out.len() > 64 {
        out.truncate(64);
        while out.ends_with('-') {
            out.pop();
        }
    }
    if out.is_empty() {
        "screenshot".into()
    } else {
        out
    }
}

pub fn screenshot_filename(title: &str, page: Option<i64>, now_ms: i64) -> String {
    let slug = slugify(title);
    let page_part = page.map(|page| format!("-p{page:03}")).unwrap_or_default();
    format!("{slug}{page_part}-{now_ms}.png")
}

fn unique_path(dir: &Path, filename: &str) -> (String, PathBuf) {
    let mut candidate = filename.to_string();
    if !dir.join(&candidate).exists() {
        return (candidate.clone(), dir.join(candidate));
    }
    let stem = filename.strip_suffix(".png").unwrap_or(filename);
    for suffix in 2.. {
        candidate = format!("{stem}-{suffix}.png");
        let path = dir.join(&candidate);
        if !path.exists() {
            return (candidate, path);
        }
    }
    unreachable!()
}

pub fn save_png(
    dir: &Path,
    title: &str,
    doc_id: Option<i64>,
    page: Option<i64>,
    bytes: &[u8],
    now_ms: i64,
) -> Result<ScreenshotRecord, String> {
    fs::create_dir_all(dir)
        .map_err(|error| format!("could not create screenshots directory: {error}"))?;
    let base = screenshot_filename(title, page, now_ms);
    let (filename, path) = unique_path(dir, &base);
    fs::write(&path, bytes).map_err(|error| format!("could not save screenshot: {error}"))?;
    Ok(ScreenshotRecord {
        filename: filename.clone(),
        path: path.to_string_lossy().to_string(),
        url: format!("/api/screenshots/{filename}"),
        doc_id,
        page,
        bytes: bytes.len(),
        created_ms: now_ms,
    })
}

pub fn valid_screenshot_filename(name: &str) -> bool {
    !name.is_empty()
        && name.len() <= 220
        && name.ends_with(".png")
        && !name.starts_with('.')
        && !name.contains("..")
        && name
            .chars()
            .all(|ch| ch.is_ascii_alphanumeric() || matches!(ch, '.' | '-' | '_'))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sanitizes_titles_and_includes_page_and_timestamp() {
        assert_eq!(
            screenshot_filename("Sra, Nowozin, Wright — Optimization / ML!", Some(7), 1000),
            "sra-nowozin-wright-optimization-ml-p007-1000.png"
        );
        assert_eq!(screenshot_filename("   ", None, 5), "screenshot-5.png");
    }

    #[test]
    fn saves_unique_png_files_and_validates_filenames() {
        let dir = tempfile::tempdir().unwrap();
        let first = save_png(dir.path(), "Book", Some(2), None, b"one", 10).unwrap();
        let second = save_png(dir.path(), "Book", Some(2), None, b"two", 10).unwrap();
        assert_ne!(first.filename, second.filename);
        assert_eq!(second.filename, "book-10-2.png");
        assert_eq!(fs::read(dir.path().join(&first.filename)).unwrap(), b"one");
        assert_eq!(fs::read(dir.path().join(&second.filename)).unwrap(), b"two");
        assert_eq!(first.url, format!("/api/screenshots/{}", first.filename));
        assert_eq!(first.bytes, 3);
        assert!(valid_screenshot_filename(&first.filename));
        assert!(!valid_screenshot_filename("../book.png"));
        assert!(!valid_screenshot_filename("book.jpg"));
        assert!(!valid_screenshot_filename(".hidden.png"));
    }
}
