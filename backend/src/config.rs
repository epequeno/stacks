use std::env;
use std::path::{Path, PathBuf};

#[derive(Clone, Debug)]
pub struct Config {
    pub books_dir: PathBuf,
    pub port: u16,
    pub data_dir: PathBuf,
    pub cache_dir: PathBuf,
    pub frontend_dist: Option<PathBuf>,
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

        let frontend_dist = match env::var("BOOK_READER_FRONTEND_DIST") {
            Ok(v) => Some(expand_home(&v)),
            Err(_) => {
                let default = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../frontend/dist");
                default.is_dir().then_some(default)
            }
        };

        Self {
            books_dir,
            port,
            data_dir,
            cache_dir,
            frontend_dist,
        }
    }

    pub fn db_path(&self) -> PathBuf {
        self.data_dir.join("library.db")
    }

    pub fn thumbs_dir(&self) -> PathBuf {
        self.cache_dir.join("thumbs")
    }
}
