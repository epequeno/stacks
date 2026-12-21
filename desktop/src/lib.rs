use std::net::{TcpStream, ToSocketAddrs};
use std::time::Duration;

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

/// Return the host and port used to preflight a configured backend URL.
pub fn backend_host_port(url: &Url) -> Result<(String, u16), String> {
    let host = url
        .host_str()
        .ok_or_else(|| format!("backend URL has no host: {url}"))?
        .to_string();
    let port = url
        .port_or_known_default()
        .ok_or_else(|| format!("backend URL has no port: {url}"))?;
    Ok((host, port))
}

/// Check whether a TCP connection can be made to the backend before opening WebKit.
pub fn backend_reachable(url: &Url, timeout: Duration) -> bool {
    let Ok((host, port)) = backend_host_port(url) else {
        return false;
    };
    let host = host.trim_start_matches('[').trim_end_matches(']');
    let Ok(addresses) = (host, port).to_socket_addrs() else {
        return false;
    };
    addresses
        .into_iter()
        .any(|address| TcpStream::connect_timeout(&address, timeout).is_ok())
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

    #[test]
    fn detects_reachable_and_unreachable_backend() {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        let url = resolve_backend_url(None, Some(&port.to_string())).unwrap();
        assert!(backend_reachable(&url, Duration::from_millis(500)));
        drop(listener);
        assert!(!backend_reachable(&url, Duration::from_millis(150)));
    }

    #[test]
    fn derives_host_and_port_for_connection_check() {
        let url = resolve_backend_url(Some("http://127.0.0.1:7795/read/1"), None).unwrap();
        assert_eq!(
            backend_host_port(&url).unwrap(),
            ("127.0.0.1".to_string(), 7795)
        );
        let default = resolve_backend_url(None, None).unwrap();
        assert_eq!(
            backend_host_port(&default).unwrap(),
            ("127.0.0.1".to_string(), 7766)
        );
        let https = Url::parse("https://books.example.test/").unwrap();
        assert_eq!(
            backend_host_port(&https).unwrap(),
            ("books.example.test".to_string(), 443)
        );
        let ipv6 = Url::parse("http://[::1]:7795/").unwrap();
        assert_eq!(
            backend_host_port(&ipv6).unwrap(),
            ("[::1]".to_string(), 7795)
        );
    }
}
