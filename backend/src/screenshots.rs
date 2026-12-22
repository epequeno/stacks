use std::fs;
use std::path::{Path, PathBuf};
use std::time::UNIX_EPOCH;

use serde::Serialize;

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct ScreenshotListItem {
    pub filename: String,
    pub path: String,
    pub url: String,
    pub bytes: usize,
    pub created_ms: i64,
}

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

pub fn list_screenshots(dir: &Path) -> Result<Vec<ScreenshotListItem>, String> {
    let entries = match fs::read_dir(dir) {
        Ok(entries) => entries,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(error) => return Err(format!("could not read screenshots directory: {error}")),
    };
    let mut items = Vec::new();
    for entry in entries.flatten() {
        let filename = entry.file_name().to_string_lossy().to_string();
        if !valid_screenshot_filename(&filename) {
            continue;
        }
        let Ok(metadata) = entry.metadata() else {
            continue;
        };
        if !metadata.is_file() {
            continue;
        }
        let created_ms = metadata
            .modified()
            .ok()
            .and_then(|time| time.duration_since(UNIX_EPOCH).ok())
            .map(|duration| duration.as_millis() as i64)
            .unwrap_or(0);
        items.push(ScreenshotListItem {
            path: dir.join(&filename).to_string_lossy().to_string(),
            url: format!("/api/screenshots/{filename}"),
            bytes: metadata.len() as usize,
            created_ms,
            filename,
        });
    }
    items.sort_by(|a, b| {
        b.created_ms
            .cmp(&a.created_ms)
            .then_with(|| b.filename.cmp(&a.filename))
    });
    Ok(items)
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
    fn lists_existing_screenshots_newest_first_and_ignores_other_files() {
        let dir = tempfile::tempdir().unwrap();
        let old = save_png(dir.path(), "Old Book", Some(1), None, b"old", 1000).unwrap();
        let new = save_png(dir.path(), "New Book", Some(2), None, b"newer", 2000).unwrap();
        fs::write(dir.path().join("notes.txt"), b"ignore").unwrap();
        fs::write(dir.path().join(".hidden.png"), b"ignore").unwrap();
        let old_path = dir.path().join(&old.filename);
        let new_path = dir.path().join(&new.filename);
        fs::File::options()
            .write(true)
            .open(&old_path)
            .unwrap()
            .set_modified(
                std::time::SystemTime::UNIX_EPOCH + std::time::Duration::from_millis(1_000),
            )
            .unwrap();
        fs::File::options()
            .write(true)
            .open(&new_path)
            .unwrap()
            .set_modified(
                std::time::SystemTime::UNIX_EPOCH + std::time::Duration::from_millis(2_000),
            )
            .unwrap();
        let listed = list_screenshots(dir.path()).unwrap();
        assert_eq!(listed.len(), 2);
        assert_eq!(listed[0].filename, new.filename);
        assert_eq!(listed[0].created_ms, 2_000);
        assert_eq!(listed[0].bytes, 5);
        assert_eq!(listed[0].url, new.url);
        assert_eq!(listed[1].filename, old.filename);
        assert!(
            list_screenshots(&dir.path().join("missing"))
                .unwrap()
                .is_empty()
        );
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
