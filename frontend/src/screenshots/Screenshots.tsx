import { useCallback, useEffect, useState } from "react";
import { api } from "../api";
import { Icon } from "../catalog/Icon";
import { errorMessage, formatBytes, formatDateTime } from "../format";
import { Link } from "../router";
import type { ScreenshotList } from "../types";

export function Screenshots() {
  const [data, setData] = useState<ScreenshotList | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      setData(await api.screenshots());
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const count = data?.screenshots.length ?? 0;

  return (
    <div className="screenshots-page">
      <section className="library-head">
        <div>
          <h1>Screenshots</h1>
          <p className="lede">
            {loading
              ? "Loading saved screenshots…"
              : data
                ? `${count} saved ${count === 1 ? "screenshot" : "screenshots"} in ${data.directory}`
                : "Saved reader screenshots"}
          </p>
        </div>
        <button
          type="button"
          className="btn-quiet"
          onClick={() => void load()}
          disabled={loading}
        >
          <Icon name="refresh" size={16} />
          <span>Refresh</span>
        </button>
      </section>

      {error && (
        <div className="error-banner" role="alert">
          <span>Could not load screenshots: {error}</span>
          <button type="button" className="btn" onClick={() => void load()}>
            Retry
          </button>
        </div>
      )}

      {loading && !data && (
        <div className="screenshot-grid" aria-label="Loading screenshots">
          {Array.from({ length: 3 }, (_, index) => (
            <div className="screenshot-card screenshot-skeleton" key={index}>
              <div className="screenshot-frame" />
              <div className="screenshot-meta">
                <span className="skeleton-line" />
                <span className="skeleton-line short" />
              </div>
            </div>
          ))}
        </div>
      )}

      {!loading && data && count === 0 && (
        <div className="empty-state">
          <h2>No screenshots yet</h2>
          <p>
            Open a book, choose <strong>Screenshot</strong> in the reader toolbar, and drag over
            the page to capture an area. Captures are saved here automatically.
          </p>
          <Link to="/" className="btn">
            Browse library
          </Link>
        </div>
      )}

      {data && count > 0 && (
        <div className="screenshot-grid">
          {data.screenshots.map((shot) => (
            <article className="screenshot-card" key={shot.filename}>
              <a
                href={shot.url}
                target="_blank"
                rel="noreferrer"
                className="screenshot-frame"
                aria-label={`Open ${shot.filename}`}
              >
                <img src={shot.url} alt={shot.filename} loading="lazy" />
              </a>
              <div className="screenshot-meta">
                <span className="screenshot-name" title={shot.path}>
                  {shot.filename}
                </span>
                <span className="screenshot-sub">
                  {formatBytes(shot.bytes)} · {formatDateTime(shot.created_ms)}
                </span>
              </div>
            </article>
          ))}
        </div>
      )}
    </div>
  );
}
