use std::collections::HashSet;
use std::fs;
use std::sync::Arc;
use std::sync::atomic::AtomicBool;
use std::time::Duration;

use book_reader::ai::AiService;
use book_reader::api::build_router;
use book_reader::config::Config;
use book_reader::db::Db;
use book_reader::state::{AppState, run_reconcile};
use book_reader::text_index::TextIndexer;
use book_reader::thumbs::ThumbManager;
use book_reader::watch::start_watcher;
use tokio::net::TcpListener;
use tokio::sync::broadcast;
use tracing_subscriber::EnvFilter;

#[tokio::main]
async fn main() {
    let filter = EnvFilter::try_from_default_env().unwrap_or_else(|_| EnvFilter::new("info"));
    tracing_subscriber::fmt()
        .with_env_filter(filter)
        .with_writer(std::io::stderr)
        .init();

    let config = Config::from_env();
    if let Err(e) = fs::create_dir_all(&config.data_dir) {
        eprintln!("cannot create data dir {}: {e}", config.data_dir.display());
        std::process::exit(1);
    }
    if let Err(e) = fs::create_dir_all(config.thumbs_dir()) {
        eprintln!(
            "cannot create cache dir {}: {e}",
            config.thumbs_dir().display()
        );
        std::process::exit(1);
    }
    if !config.books_dir.is_dir() {
        tracing::warn!(
            "books directory {} does not exist; library will be empty",
            config.books_dir.display()
        );
    }

    let db = Arc::new(Db::open(&config.db_path()).unwrap_or_else(|e| {
        eprintln!("cannot open database {}: {e}", config.db_path().display());
        std::process::exit(1);
    }));
    let (tx, _) = broadcast::channel(512);
    let thumbs = ThumbManager::start(db.clone(), config.thumbs_dir(), tx.clone(), 4);
    let text_index = TextIndexer::start(db.clone(), config.cache_dir.clone(), 2);
    let port = config.port;
    let books_dir = config.books_dir.clone();
    let frontend_dist = config.frontend_dist.clone();
    let ai = AiService::new(&config);
    let state = AppState {
        config: Arc::new(config),
        db,
        tx,
        indexing: Arc::new(AtomicBool::new(false)),
        thumbs,
        text_index,
        ai,
    };

    tracing::info!(
        books_dir = %books_dir.display(),
        data_dir = %state.config.data_dir.display(),
        cache_dir = %state.config.cache_dir.display(),
        screenshots_dir = %state.config.screenshots_dir.display(),
        frontend = ?frontend_dist,
        openrouter_configured = state.ai.configured(),
        openrouter_base_url = %state.ai.base_url,
        default_model = %book_reader::ai::default_model(),
        "starting book-reader on 127.0.0.1:{port}"
    );

    match start_watcher(state.clone()) {
        Ok(()) => tracing::info!("watcher active"),
        Err(e) => tracing::warn!("watcher unavailable: {e}"),
    }

    // Startup scan runs in the background; health endpoints respond immediately.
    {
        let state = state.clone();
        tokio::spawn(async move {
            let started = std::time::Instant::now();
            match run_reconcile(&state, HashSet::new()).await {
                Ok(Some(outcome)) => tracing::info!(
                    added = outcome.added,
                    modified = outcome.modified,
                    moved = outcome.moved,
                    deleted = outcome.deleted,
                    hashed = outcome.hashed,
                    elapsed_ms = started.elapsed().as_millis(),
                    "startup reconcile complete"
                ),
                Ok(None) => {}
                Err(e) => tracing::error!("startup reconcile failed: {e}"),
            }
        });
    }

    // Periodic full reconcile every 10 minutes.
    {
        let state = state.clone();
        tokio::spawn(async move {
            let mut ticker = tokio::time::interval(Duration::from_secs(600));
            ticker.tick().await;
            loop {
                ticker.tick().await;
                let _ = run_reconcile(&state, HashSet::new()).await;
            }
        });
    }

    let app = build_router(state);
    let listener = TcpListener::bind(("127.0.0.1", port))
        .await
        .unwrap_or_else(|e| {
            eprintln!("cannot bind 127.0.0.1:{port}: {e}");
            std::process::exit(1);
        });
    tracing::info!("listening on http://127.0.0.1:{port}");
    if let Err(e) = axum::serve(listener, app).await {
        tracing::error!("server error: {e}");
    }
}
