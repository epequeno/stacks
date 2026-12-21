import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api } from "../api";
import {
  dayHeading,
  errorMessage,
  eventDetailText,
  formatTime,
  groupByDay,
  kindLabel,
} from "../format";
import { Link, useSearchParams } from "../router";
import type { ActivityEvent } from "../types";
import { useSse } from "../useSse";

const KINDS = ["all", "added", "modified", "moved", "deleted", "opened", "progress", "finished"];

export function Activity() {
  const [params, setParams] = useSearchParams();
  const kind = params.get("kind") ?? "all";
  const [events, setEvents] = useState<ActivityEvent[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [hasMore, setHasMore] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const seenIds = useRef<Set<number>>(new Set());

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    api
      .events(150)
      .then((data) => {
        if (cancelled) return;
        seenIds.current = new Set(data.map((e) => e.id));
        setEvents(data);
        setHasMore(data.length === 150);
      })
      .catch((e) => {
        if (!cancelled) setError(errorMessage(e));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const onLive = useCallback((ev: ActivityEvent) => {
    if (seenIds.current.has(ev.id)) return;
    seenIds.current.add(ev.id);
    setEvents((prev) => [ev, ...prev]);
  }, []);

  useSse({ activity: onLive });

  const loadMore = async () => {
    const last = events[events.length - 1];
    if (!last) return;
    setLoadingMore(true);
    try {
      const data = await api.events(150, last.ts_ms);
      for (const e of data) seenIds.current.add(e.id);
      setEvents((prev) => [...prev, ...data]);
      setHasMore(data.length === 150);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setLoadingMore(false);
    }
  };

  const filtered = useMemo(
    () => (kind === "all" ? events : events.filter((e) => e.kind === kind)),
    [events, kind],
  );
  const groups = useMemo(() => groupByDay(filtered), [filtered]);

  return (
    <div className="activity-page">
      <section className="library-head">
        <div>
          <h1>Activity</h1>
          <p className="lede">Changes on disk and reading progress made here, newest first.</p>
        </div>
        <label className="field">
          <span>Kind</span>
          <select
            value={kind}
            onChange={(e) =>
              setParams({ kind: e.target.value === "all" ? null : e.target.value })
            }
          >
            {KINDS.map((k) => (
              <option key={k} value={k}>
                {k === "all" ? "All activity" : kindLabel(k)}
              </option>
            ))}
          </select>
        </label>
      </section>

      {error && (
        <div className="error-banner" role="alert">
          <span>{error}</span>
        </div>
      )}
      {loading && <p className="muted">Loading activity…</p>}
      {!loading && !error && filtered.length === 0 && (
        <section className="empty-state">
          <h2>No activity yet</h2>
          <p>
            {events.length === 0
              ? "Add or open a PDF and it will show up here."
              : "No events of this kind. Try all activity."}
          </p>
        </section>
      )}
      {groups.map((group) => (
        <section key={group.key} className="feed-day">
          <h2>{dayHeading(group.key)}</h2>
          <ol className="feed-list">
            {group.events.map((ev) => (
              <li key={ev.id} className={`feed-row kind-${ev.kind}`}>
                <time dateTime={new Date(ev.ts_ms).toISOString()}>{formatTime(ev.ts_ms)}</time>
                <span className="feed-kind">{kindLabel(ev.kind)}</span>
                <Link to={`/read/${ev.doc_id}`} className="feed-title">
                  {ev.doc_title}
                </Link>
                <span className="feed-detail">{eventDetailText(ev)}</span>
              </li>
            ))}
          </ol>
        </section>
      ))}
      {filtered.length > 0 && kind === "all" && (
        <div className="load-more">
          {hasMore ? (
            <button type="button" className="btn" disabled={loadingMore} onClick={loadMore}>
              {loadingMore ? "Loading…" : "Load older activity"}
            </button>
          ) : (
            <span className="muted">Beginning of activity log</span>
          )}
        </div>
      )}
    </div>
  );
}
