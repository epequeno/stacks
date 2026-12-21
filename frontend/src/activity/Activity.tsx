import { useCallback, useEffect, useMemo, useState } from "react";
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
import { filterEventsByKind, mergeEvents, nextEventCursor } from "./feed";

const KINDS = ["all", "added", "modified", "moved", "deleted", "opened", "progress", "finished"];
const PAGE = 150;

export function Activity() {
  const [params, setParams] = useSearchParams();
  const kindParam = params.get("kind") ?? "all";
  const kind = KINDS.includes(kindParam) ? kindParam : "all";
  const [events, setEvents] = useState<ActivityEvent[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [hasMore, setHasMore] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [reloadTick, setReloadTick] = useState(0);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    api
      .events(PAGE)
      .then((data) => {
        if (cancelled) return;
        setEvents((prev) => mergeEvents(prev, data));
        setHasMore(data.length === PAGE);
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
  }, [reloadTick]);

  const onLive = useCallback((ev: ActivityEvent) => {
    setEvents((prev) => mergeEvents(prev, [ev]));
  }, []);

  const refreshLatest = useCallback(async () => {
    try {
      const data = await api.events(PAGE);
      setEvents((prev) => mergeEvents(prev, data));
    } catch {
      // A reconnect refresh is best effort; live events continue.
    }
  }, []);

  useSse({ activity: onLive }, { onReconnect: refreshLatest });

  const loadMore = async () => {
    const cursor = nextEventCursor(events);
    if (!cursor) return;
    setLoadingMore(true);
    try {
      const data = await api.events(PAGE, cursor);
      setEvents((prev) => mergeEvents(prev, data));
      setHasMore(data.length === PAGE);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setLoadingMore(false);
    }
  };

  const filtered = useMemo(() => filterEventsByKind(events, kind), [events, kind]);
  const groups = useMemo(() => groupByDay(filtered), [filtered]);
  const kindName = kind === "all" ? "activity" : kindLabel(kind).toLowerCase();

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
          <button
            type="button"
            className="btn-quiet"
            onClick={() => setReloadTick((n) => n + 1)}
          >
            Retry
          </button>
        </div>
      )}
      {loading && events.length === 0 && <p className="muted">Loading activity…</p>}
      {!loading && !error && filtered.length === 0 && (
        <section className="empty-state">
          <h2>{events.length === 0 ? "No activity yet" : `No ${kindName} events yet`}</h2>
          <p>
            {events.length === 0
              ? "Add or open a PDF and it will show up here."
              : hasMore
                ? `No ${kindName} events in the loaded activity. Load older activity to keep looking.`
                : "No events of this kind. Try all activity."}
          </p>
          {events.length > 0 && hasMore && (
            <button type="button" className="btn" disabled={loadingMore} onClick={loadMore}>
              {loadingMore ? "Loading…" : "Load older activity"}
            </button>
          )}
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
      {filtered.length > 0 && (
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
