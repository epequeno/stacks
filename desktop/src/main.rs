use std::time::Duration;

use stacks_desktop::{backend_reachable, resolve_backend_url};
use tauri::{WebviewUrl, WebviewWindowBuilder};

fn main() {
    let raw_url = std::env::var("BOOK_READER_URL").ok();
    let raw_port = std::env::var("BOOK_READER_PORT").ok();
    let backend_url = match resolve_backend_url(raw_url.as_deref(), raw_port.as_deref()) {
        Ok(url) => url,
        Err(error) => {
            eprintln!("Stacks desktop: {error}");
            std::process::exit(2);
        }
    };
    if !backend_reachable(&backend_url, Duration::from_millis(750)) {
        eprintln!("Stacks desktop: could not connect to the backend at {backend_url}");
        eprintln!(
            "Start the daemon first (for example `just backend-run`), or use `just desktop-run` so the recipe starts it when needed."
        );
        std::process::exit(1);
    }

    let window_url = WebviewUrl::External(backend_url);
    let app = tauri::Builder::default()
        .setup(move |app| {
            WebviewWindowBuilder::new(app, "main", window_url)
                .title("Stacks")
                .inner_size(1440.0, 900.0)
                .min_inner_size(760.0, 520.0)
                .maximized(true)
                .build()?;
            Ok(())
        })
        .run(tauri::generate_context!());
    if let Err(error) = app {
        eprintln!("Stacks desktop failed: {error}");
        std::process::exit(1);
    }
}
