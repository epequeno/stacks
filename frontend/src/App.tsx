import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "./api";
import type { DirCount, Health } from "./types";
import { Link, matchRoute, useLocation } from "./router";
import { Library } from "./library/Library";
import { Activity } from "./activity/Activity";
import { Ask } from "./ask/Ask";
import { Screenshots } from "./screenshots/Screenshots";
import { Reader } from "./reader/Reader";
import { CitationReader } from "./reader/CitationReader";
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
    {
      doc: scheduleHealthRefresh,
      indexing: (data) => {
        if (data.error) setRescanError(data.error);
        else if (!data.active) setRescanError(null);
        scheduleHealthRefresh();
      },
      shelf: (data) => {
        setHealth((current) =>
          current
            ? {
                ...current,
                counts: { ...current.counts, shelf: data.count },
              }
            : current,
        );
      },
    },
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

  if (route.name === "ask") {
    return (
      <Ask
        health={health}
        dirs={dirs}
        dirsError={dirsError}
        rescanState={rescanState}
        rescanError={rescanError}
        onRescan={onRescan}
        conversationId={route.conversationId}
      />
    );
  }

  if (route.name === "reader" || route.name === "citation") {
    return (
      <div className="app app-reader">
        <main className="reader-main">
          {route.name === "reader" ? (
            <Reader
              key={route.docId}
              docId={route.docId}
              daemonPort={health?.port ?? null}
            />
          ) : (
            <CitationReader
              key={`${route.hash}:${loc.search}`}
              hash={route.hash}
              search={loc.search}
              daemonPort={health?.port ?? null}
            />
          )}
        </main>
      </div>
    );
  }

  const query = parseLibraryQuery(new URLSearchParams(loc.search));
  const shellRoute =
    route.name === "activity"
      ? "activity"
      : route.name === "screenshots"
        ? "screenshots"
        : route.name === "notfound"
          ? "notfound"
          : "library";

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
        {route.name === "screenshots" && <Screenshots />}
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
