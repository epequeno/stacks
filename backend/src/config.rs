use std::env;
use std::path::{Path, PathBuf};

#[derive(Clone, Debug)]
pub struct Config {
    pub books_dir: PathBuf,
    pub port: u16,
    pub data_dir: PathBuf,
    pub cache_dir: PathBuf,
    pub screenshots_dir: PathBuf,
    pub frontend_dist: Option<PathBuf>,
    pub openrouter_api_key: Option<String>,
    pub openrouter_base_url: String,
    pub ignore_dirs: Vec<String>,
}

/// Parse `BOOK_READER_IGNORE_DIRS`: comma-separated folder paths relative to the
/// books folder. Empty entries, absolute paths and `..` segments are dropped.
pub fn parse_ignore_dirs(raw: &str) -> Vec<String> {
    raw.split(',')
        .map(str::trim)
        .filter(|entry| !entry.is_empty() && !entry.starts_with('/') && !entry.starts_with('~'))
        .map(|entry| entry.trim_start_matches("./").trim_end_matches('/'))
        .filter(|entry| {
            !entry.is_empty() && !entry.split('/').any(|seg| seg.is_empty() || seg == "..")
        })
        .map(str::to_string)
        .collect()
}

pub fn expand_home(input: &str) -> PathBuf {
    if input == "~" {
        return PathBuf::from(env::var("HOME").unwrap_or_else(|_| "/".into()));
    }
    if let Some(rest) = input.strip_prefix("~/") {
        let home = env::var("HOME").unwrap_or_else(|_| "/".into());
        return Path::new(&home).join(rest);
    }
    PathBuf::from(input)
}

fn resolve_screenshots_dir(override_dir: Option<String>, data_dir: &Path) -> PathBuf {
    override_dir
        .map(|value| expand_home(&value))
        .unwrap_or_else(|| data_dir.join("screenshots"))
}

impl Config {
    pub fn from_env() -> Self {
        let home = env::var("HOME").unwrap_or_else(|_| "/".into());
        let books_dir = env::var("BOOK_READER_BOOKS_DIR")
            .map(|v| expand_home(&v))
            .unwrap_or_else(|_| Path::new(&home).join("Books"));

        let port = env::var("BOOK_READER_PORT")
            .ok()
            .and_then(|v| v.parse().ok())
            .unwrap_or(7766);

        let data_dir = env::var("BOOK_READER_DATA_DIR")
            .map(|v| expand_home(&v))
            .unwrap_or_else(|_| {
                env::var("XDG_DATA_HOME")
                    .map(|v| expand_home(&v))
                    .unwrap_or_else(|_| Path::new(&home).join(".local/share"))
                    .join("book-reader")
            });

        let cache_dir = env::var("BOOK_READER_CACHE_DIR")
            .map(|v| expand_home(&v))
            .unwrap_or_else(|_| {
                env::var("XDG_CACHE_HOME")
                    .map(|v| expand_home(&v))
                    .unwrap_or_else(|_| Path::new(&home).join(".cache"))
                    .join("book-reader")
            });

        let screenshots_dir =
            resolve_screenshots_dir(env::var("BOOK_READER_SCREENSHOTS_DIR").ok(), &data_dir);

        let frontend_dist = match env::var("BOOK_READER_FRONTEND_DIST") {
            Ok(v) => Some(expand_home(&v)),
            Err(_) => {
                let default = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../frontend/dist");
                default.is_dir().then_some(default)
            }
        };

        let openrouter_api_key = env::var("BOOK_READER_OPENROUTER_API_KEY")
            .ok()
            .map(|value| value.trim().to_string())
            .filter(|value| !value.is_empty());
        let openrouter_base_url = env::var("BOOK_READER_OPENROUTER_BASE_URL")
            .ok()
            .map(|value| value.trim().trim_end_matches('/').to_string())
            .filter(|value| !value.is_empty())
            .unwrap_or_else(|| "https://openrouter.ai/api/v1".into());
        let ignore_dirs = env::var("BOOK_READER_IGNORE_DIRS")
            .map(|value| parse_ignore_dirs(&value))
            .unwrap_or_default();

        Self {
            books_dir,
            port,
            data_dir,
            cache_dir,
            screenshots_dir,
            frontend_dist,
            openrouter_api_key,
            openrouter_base_url,
            ignore_dirs,
        }
    }

    pub fn db_path(&self) -> PathBuf {
        self.data_dir.join("library.db")
    }

    pub fn thumbs_dir(&self) -> PathBuf {
        self.cache_dir.join("thumbs")
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn screenshots_dir_defaults_under_data_dir_and_honors_override() {
        let data_dir = Path::new("/home/user/.local/share/book-reader");
        assert_eq!(
            resolve_screenshots_dir(None, data_dir),
            data_dir.join("screenshots")
        );
        assert_eq!(
            resolve_screenshots_dir(Some("/tmp/captures".into()), data_dir),
            PathBuf::from("/tmp/captures")
        );
    }

    #[test]
    fn expand_home_resolves_tilde_and_leaves_other_paths_intact() {
        let home = PathBuf::from(env::var("HOME").unwrap_or_else(|_| "/".into()));
        assert_eq!(expand_home("~"), home);
        assert_eq!(expand_home("~/Books"), home.join("Books"));
        assert_eq!(expand_home("/tmp/books"), PathBuf::from("/tmp/books"));
        assert_eq!(
            expand_home("relative/books"),
            PathBuf::from("relative/books")
        );
        assert_eq!(expand_home("~other/books"), PathBuf::from("~other/books"));
    }

    #[test]
    fn parse_ignore_dirs_normalizes_entries_and_drops_unsafe_ones() {
        assert_eq!(
            parse_ignore_dirs(
                " electronics/rf-antenna/ARRL_Antenna_Book_Setup_25th_Edition/ , ,../etc, /abs/path, a//b, ./notes,  "
            ),
            vec![
                "electronics/rf-antenna/ARRL_Antenna_Book_Setup_25th_Edition",
                "notes"
            ]
        );
        assert!(parse_ignore_dirs("").is_empty());
    }

    #[test]
    fn db_and_thumbs_paths_derive_from_data_and_cache_dirs() {
        let config = Config {
            books_dir: PathBuf::from("/tmp/books"),
            port: 7766,
            data_dir: PathBuf::from("/tmp/data"),
            cache_dir: PathBuf::from("/tmp/cache"),
            screenshots_dir: PathBuf::from("/tmp/data/screenshots"),
            frontend_dist: None,
            openrouter_api_key: None,
            openrouter_base_url: "https://openrouter.ai/api/v1".into(),
            ignore_dirs: Vec::new(),
        };
        assert_eq!(config.db_path(), PathBuf::from("/tmp/data/library.db"));
        assert_eq!(config.thumbs_dir(), PathBuf::from("/tmp/cache/thumbs"));
    }
}
