import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "./api";
import type { DirCount, Health } from "./types";
import { Link, matchRoute, useLocation } from "./router";
import { Library } from "./library/Library";
import { Activity } from "./activity/Activity";
import { Reader } from "./reader/Reader";
import { useSse } from "./useSse";
import { errorMessage } from "./format";
import { parseLibraryQuery } from "./library/query";
import { CatalogShell } from "./catalog/Shell";

export default function App() {
  const loc = useLocation();
  const route = matchRoute(loc.pathname);
  const [health, setHealth] = useState<Health | null>(null);
  const [dirs, setDirs] = useState<DirCount[]>([]);
  const [dirsError, setDirsError] = useState<string | null>(null);
  const [rescanState, setRescanState] = useState<"idle" | "working">("idle");
  const [rescanError, setRescanError] = useState<string | null>(null);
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
  useSse(
    { doc: scheduleHealthRefresh, indexing: scheduleHealthRefresh },
    { onReconnect: scheduleHealthRefresh },
  );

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

  useEffect(() => {
    let cancelled = false;
    api
      .dirs()
      .then((data) => {
        if (cancelled) return;
        setDirs(data);
        setDirsError(null);
      })
      .catch((e) => {
        if (!cancelled) setDirsError(errorMessage(e));
      });
    return () => {
      cancelled = true;
    };
  }, [scannedAt]);

  const onRescan = useCallback(async () => {
    if (rescanState === "working") return;
    setRescanState("working");
    setRescanError(null);
    try {
      await api.rescan();
      setScannedAt((n) => n + 1);
    } catch (e) {
      setRescanError(errorMessage(e));
    } finally {
      setRescanState("idle");
    }
  }, [rescanState]);

  const healthStatus = health
    ? health.indexing
      ? `Indexing… ${health.counts.indexed} of ${health.counts.documents}`
      : `${health.counts.indexed} books${health.counts.missing ? ` · ${health.counts.missing} missing` : ""}`
    : null;

  if (route.name === "reader" && route.docId != null) {
    return (
      <div className="app app-reader">
        <header className="topbar">
          <div className="topbar-left">
            <Link to="/" className="brand">
              Stacks
            </Link>
            <span className="brand-note">local books</span>
          </div>
          <div className="topbar-right">
            {health && (
              <span className="status" title={health.books_dir}>
                {healthStatus}
              </span>
            )}
            <button
              type="button"
              className="btn-quiet"
              onClick={onRescan}
              disabled={rescanState === "working"}
            >
              {rescanState === "working" ? "Rescanning…" : "Rescan"}
            </button>
          </div>
        </header>
        <main className="reader-main">
          <Reader key={route.docId} docId={route.docId} />
        </main>
      </div>
    );
  }

  const query = parseLibraryQuery(new URLSearchParams(loc.search));
  const shellRoute =
    route.name === "activity" ? "activity" : route.name === "notfound" ? "notfound" : "library";

  return (
    <div className="app app-catalog">
      <CatalogShell
        route={shellRoute}
        search={loc.search}
        query={query}
        health={health}
        dirs={dirs}
        dirsError={dirsError}
        rescanState={rescanState}
        rescanError={rescanError}
        onRescan={onRescan}
      >
        {route.name === "library" && <Library health={health} />}
        {route.name === "activity" && <Activity />}
        {route.name === "notfound" && (
          <section className="empty-state">
            <h1>Page not found</h1>
            <p>The link does not point to anything in this library.</p>
            <Link to="/" className="btn">
              Back to library
            </Link>
          </section>
        )}
      </CatalogShell>
    </div>
  );
}
