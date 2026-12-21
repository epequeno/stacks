use url::Url;

pub const DEFAULT_BACKEND_PORT: u16 = 7766;

/// Resolve the URL that the Tauri webview should load.
///
/// `BOOK_READER_URL` wins when set so a packaged desktop shell can point at a
/// daemon on any loopback port or at a specific route. Otherwise
/// `BOOK_READER_PORT` selects the daemon port on `127.0.0.1`.
pub fn resolve_backend_url(raw_url: Option<&str>, raw_port: Option<&str>) -> Result<Url, String> {
    if let Some(raw) = raw_url.map(str::trim).filter(|value| !value.is_empty()) {
        let parsed =
            Url::parse(raw).map_err(|error| format!("invalid BOOK_READER_URL '{raw}': {error}"))?;
        if !matches!(parsed.scheme(), "http" | "https") {
            return Err(format!(
                "BOOK_READER_URL must use http or https, got '{}'",
                parsed.scheme()
            ));
        }
        if parsed.host_str().is_none() {
            return Err(format!("BOOK_READER_URL must include a host: {raw}"));
        }
        return Ok(parsed);
    }

    let port = match raw_port.map(str::trim).filter(|value| !value.is_empty()) {
        Some(raw) => raw
            .parse::<u16>()
            .map_err(|error| format!("invalid BOOK_READER_PORT '{raw}': {error}"))?,
        None => DEFAULT_BACKEND_PORT,
    };
    if port == 0 {
        return Err("BOOK_READER_PORT must be between 1 and 65535".into());
    }
    Url::parse(&format!("http://127.0.0.1:{port}/"))
        .map_err(|error| format!("could not build backend URL: {error}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn defaults_to_loopback_backend_port() {
        let url = resolve_backend_url(None, None).unwrap();
        assert_eq!(url.as_str(), "http://127.0.0.1:7766/");
    }

    #[test]
    fn uses_configured_backend_port() {
        let url = resolve_backend_url(None, Some("7793")).unwrap();
        assert_eq!(url.as_str(), "http://127.0.0.1:7793/");
    }

    #[test]
    fn explicit_url_takes_precedence_and_keeps_path() {
        let url = resolve_backend_url(Some("http://127.0.0.1:7794/read/7"), Some("7793")).unwrap();
        assert_eq!(url.as_str(), "http://127.0.0.1:7794/read/7");
    }

    #[test]
    fn blank_values_fall_back_to_defaults() {
        let url = resolve_backend_url(Some("  "), Some(" ")).unwrap();
        assert_eq!(url.as_str(), "http://127.0.0.1:7766/");
    }

    #[test]
    fn rejects_non_http_urls() {
        let error = resolve_backend_url(Some("obsidian://open?vault=Test"), None).unwrap_err();
        assert!(error.contains("http"), "{error}");
        let error = resolve_backend_url(Some("file:///tmp/index.html"), None).unwrap_err();
        assert!(error.contains("http"), "{error}");
    }

    #[test]
    fn rejects_invalid_port_and_relative_url() {
        assert!(resolve_backend_url(None, Some("not-a-port")).is_err());
        assert!(resolve_backend_url(None, Some("0")).is_err());
        assert!(resolve_backend_url(Some("not a url"), None).is_err());
    }
}
