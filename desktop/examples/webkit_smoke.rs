use std::sync::mpsc;
use std::time::{Duration, Instant};

use serde_json::{Value, json};
use stacks_desktop::resolve_backend_url;
use tauri::{AppHandle, WebviewUrl, WebviewWindow, WebviewWindowBuilder};

const SNAPSHOT_JS: &str = r#"(() => {
  const canvases = Array.from(document.querySelectorAll('.pdf-page canvas')).filter(c => c.width > 0 && c.height > 0);
  const samples = canvases.map((canvas) => {
    try {
      const ctx = canvas.getContext('2d');
      const data = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
      let nonWhite = 0;
      for (let i = 0; i < data.length; i += 4) {
        if (data[i + 3] > 0 && (data[i] < 245 || data[i + 1] < 245 || data[i + 2] < 245)) nonWhite += 1;
      }
      return { width: canvas.width, height: canvas.height, nonWhite };
    } catch (error) {
      return { error: String(error) };
    }
  });
  const resources = performance.getEntriesByType('resource').map(r => r.name);
  const worker = resources.filter(name => /pdf\.worker/i.test(name));
  const pages = document.querySelectorAll('.pdf-page');
  const textSpans = document.querySelectorAll('.pdf-page .textLayer span').length;
  const zoom = document.querySelector('.reader-toolbar .zoom-readout')?.textContent?.trim() ?? null;
  const page = document.querySelector('.page-jump input')?.value ?? null;
  const title = document.querySelector('.reader-title')?.textContent ?? null;
  const error = document.querySelector('.reader-error, .error-state')?.textContent ?? null;
  const canvasesRendered = samples.filter(s => (s.nonWhite ?? 0) > 50).length;
  return {
    href: location.href,
    ua: navigator.userAgent,
    title,
    page,
    zoom,
    error,
    pagesMounted: pages.length,
    canvases: canvases.length,
    canvasesRendered,
    samples,
    workerResources: worker,
    textSpans,
    body: document.body.innerText.slice(0, 180),
    ready: !!document.querySelector('.reader-toolbar') && canvasesRendered > 0 && worker.length > 0 && textSpans > 0,
  };
})()"#;

fn snapshot(window: &WebviewWindow) -> Result<Value, String> {
    let (tx, rx) = mpsc::channel();
    window
        .eval_with_callback(SNAPSHOT_JS, move |raw| {
            let _ = tx.send(raw);
        })
        .map_err(|error| error.to_string())?;
    let raw = rx
        .recv_timeout(Duration::from_secs(3))
        .map_err(|error| error.to_string())?;
    Ok(serde_json::from_str(&raw).unwrap_or(Value::String(raw)))
}

fn finish(app: &AppHandle, report: &Value) {
    println!("{}", serde_json::to_string_pretty(report).unwrap());
    let ok = report["ok"].as_bool() == Some(true);
    app.exit(if ok { 0 } else { 1 });
}

fn main() {
    let raw_url = std::env::var("BOOK_READER_URL").ok();
    let raw_port = std::env::var("BOOK_READER_PORT").ok();
    let url = match resolve_backend_url(raw_url.as_deref(), raw_port.as_deref()) {
        Ok(url) => url,
        Err(error) => {
            eprintln!("smoke: {error}");
            std::process::exit(2);
        }
    };
    let app = tauri::Builder::default()
        .setup(move |app| {
            let window = WebviewWindowBuilder::new(app, "main", WebviewUrl::External(url))
                .title("Stacks WebKitGTK smoke")
                .inner_size(1280.0, 900.0)
                .build()?;
            let app_handle = app.handle().clone();
            std::thread::spawn(move || {
                let started = Instant::now();
                let mut last = json!(null);
                let mut ready = false;
                while started.elapsed() < Duration::from_secs(25) {
                    std::thread::sleep(Duration::from_millis(500));
                    match snapshot(&window) {
                        Ok(value) => {
                            last = value.clone();
                            if value["error"].as_str().is_some_and(|s| !s.is_empty()) {
                                break;
                            }
                            if value["ready"].as_bool() == Some(true) {
                                ready = true;
                                break;
                            }
                        }
                        Err(error) => last = json!({ "snapshot_error": error }),
                    }
                }

                let mut zoom_check = json!(null);
                if ready {
                    let before_zoom = last["zoom"].clone();
                    let before_samples = last["samples"].clone();
                    let _ = window.eval(
                        "document.querySelector('button[aria-label=\"Zoom in\"]')?.click();",
                    );
                    std::thread::sleep(Duration::from_millis(1200));
                    match snapshot(&window) {
                        Ok(value) => {
                            let after_zoom = value["zoom"].clone();
                            let after_samples = value["samples"].clone();
                            zoom_check = json!({
                                "beforeZoom": before_zoom,
                                "afterZoom": after_zoom,
                                "beforeSamples": before_samples,
                                "afterSamples": after_samples,
                                "ok": after_zoom != before_zoom && value["canvasesRendered"].as_u64().unwrap_or(0) > 0,
                            });
                            last = value;
                        }
                        Err(error) => zoom_check = json!({ "error": error }),
                    }
                }

                let ok = ready && zoom_check["ok"].as_bool() == Some(true);
                finish(&app_handle, &json!({ "ok": ok, "snapshot": last, "zoomCheck": zoom_check }));
            });
            Ok(())
        })
        .run(tauri::generate_context!());
    if let Err(error) = app {
        eprintln!("smoke failed to run: {error}");
        std::process::exit(1);
    }
}
