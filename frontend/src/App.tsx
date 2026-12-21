import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "./api";
import type { Health } from "./types";
import { Link, matchRoute, useLocation } from "./router";
import { Library } from "./library/Library";
import { Activity } from "./activity/Activity";
import { Reader } from "./reader/Reader";
import { useSse } from "./useSse";

export default function App() {
  const loc = useLocation();
  const route = matchRoute(loc.pathname);
  const [health, setHealth] = useState<Health | null>(null);
  const [scannedAt, setScannedAt] = useState(0);
  const refreshTimer = useRef<number | undefined>(undefined);
  const scheduleHealthRefresh = useCallback(() => {
    clearTimeout(refreshTimer.current);
    refreshTimer.current = window.setTimeout(() => setScannedAt((n) => n + 1), 400);
  }, []);
  useEffect(
    () => () => {
      clearTimeout(refreshTimer.current);
    },
    [],
  );
  useSse({ doc: scheduleHealthRefresh, indexing: scheduleHealthRefresh });

  useEffect(() => {
    let timer: number | undefined;
    let cancelled = false;
    const load = async () => {
      try {
        const h = await api.health();
        if (cancelled) return;
        setHealth(h);
        if (h.indexing) timer = window.setTimeout(load, 1500);
      } catch {
        // header status is best effort
      }
    };
    load();
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [loc.pathname, scannedAt]);

  const onRescan = async () => {
    try {
      await api.rescan();
      setScannedAt((n) => n + 1);
    } catch {
      // ignore
    }
  };

  return (
    <div className={`app ${route.name === "reader" ? "app-reader" : ""}`}>
      <header className="topbar">
        <div className="topbar-left">
          <Link to="/" className="brand">
            Stacks
          </Link>
          <span className="brand-note">local books</span>
        </div>
        <nav className="topbar-nav" aria-label="Main">
          <Link
            to="/"
            className={route.name === "library" || route.name === "reader" ? "active" : ""}
          >
            Library
          </Link>
          <Link to="/activity" className={route.name === "activity" ? "active" : ""}>
            Activity
          </Link>
        </nav>
        <div className="topbar-right">
          {health && (
            <span className="status" title={health.books_dir}>
              {health.indexing
                ? `Indexing… ${health.counts.indexed} of ${health.counts.documents}`
                : `${health.counts.indexed} books${health.counts.missing ? ` · ${health.counts.missing} missing` : ""}`}
            </span>
          )}
          <button type="button" className="btn-quiet" onClick={onRescan}>
            Rescan
          </button>
        </div>
      </header>
      <main className={route.name === "reader" ? "reader-main" : "page-main"}>
        {route.name === "library" && <Library />}
        {route.name === "activity" && <Activity />}
        {route.name === "reader" && route.docId != null && (
          <Reader key={route.docId} docId={route.docId} />
        )}
        {route.name === "notfound" && (
          <section className="empty-state">
            <h1>Page not found</h1>
            <p>The link does not point to anything in this library.</p>
            <Link to="/" className="btn">
              Back to library
            </Link>
          </section>
        )}
      </main>
    </div>
  );
}
