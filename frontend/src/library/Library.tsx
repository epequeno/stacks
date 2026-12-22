import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "../api";
import {
  dirLabel,
  displayTitle,
  errorMessage,
  eventDetailText,
  formatBytes,
  formatDate,
  formatDateTime,
  kindLabel,
} from "../format";
import { Link, navigate, useSearchParams } from "../router";
import type {
  DocumentDetail,
  DocumentSummary,
  EventRow,
  Health,
  LibrarySort,
} from "../types";
import { useSse } from "../useSse";
import { Icon } from "../catalog/Icon";
import {
  libraryHref,
  parseLibraryQuery,
  type LibraryQueryPatch,
} from "./query";
import { documentAction, readingProgressPercent } from "./document";
import {
  appendPageForQuery,
  finishLoadedWindow,
  scrollOffsetForAnchor,
  windowFetchSizes,
} from "./paging";
import {
  matchesReturnLocation,
  readCatalogReturn,
  saveCatalogReturn,
} from "./returnState";

const PAGE = 60;

const SORT_LABELS: Record<LibrarySort, string> = {
  recent_modified: "Recently modified",
  recent_read: "Recently read",
  title: "Title",
  added: "Recently added",
};

type DetailsHandler = (id: number, opener: HTMLButtonElement) => void;
type OpenHandler = (id: number) => void;

interface CoverDoc {
  id: number;
  has_thumb: boolean;
  title: string | null;
  path: string;
  pages: number | null;
}

function Cover({ doc }: { doc: CoverDoc }) {
  const [failed, setFailed] = useState(false);
  const title = displayTitle(doc.title, doc.path);
  if (doc.has_thumb && !failed) {
    return (
      <img
        className="cover-img"
        src={api.thumbUrl(doc.id)}
        alt=""
        width={300}
        height={400}
        loading="lazy"
        onError={() => setFailed(true)}
      />
    );
  }
  return (
    <div className="cover-fallback" aria-hidden="true">
      <span className="cover-initials">{title.slice(0, 2)}</span>
      {doc.pages != null && <span className="cover-pages">{doc.pages} pp.</span>}
    </div>
  );
}

function docProgress(doc: DocumentSummary): number | null {
  if (!doc.read_page || !doc.pages || doc.pages <= 0) return null;
  return Math.min(100, Math.max(0, (doc.read_page / doc.pages) * 100));
}

function ShelfToggle({
  doc,
  busy,
  onToggleShelf,
  className = "",
}: {
  doc: Pick<DocumentSummary, "id" | "title" | "path" | "shelved">;
  busy: boolean;
  onToggleShelf: (id: number, next: boolean) => void;
  className?: string;
}) {
  const title = displayTitle(doc.title, doc.path);
  const label = doc.shelved
    ? `Remove ${title} from Reading now`
    : `Add ${title} to Reading now`;
  return (
    <button
      type="button"
      className={`shelf-toggle${doc.shelved ? " is-active" : ""}${className ? ` ${className}` : ""}`}
      aria-pressed={doc.shelved}
      aria-label={label}
      title={label}
      disabled={busy}
      onClick={(e) => {
        e.preventDefault();
        e.stopPropagation();
        onToggleShelf(doc.id, !doc.shelved);
      }}
    >
      <Icon name="star" size={18} filled={doc.shelved} />
    </button>
  );
}

function BookCard({
  doc,
  selected,
  shelfBusy,
  onDetails,
  onOpen,
  onToggleShelf,
}: {
  doc: DocumentSummary;
  selected: boolean;
  shelfBusy: boolean;
  onDetails: DetailsHandler;
  onOpen: OpenHandler;
  onToggleShelf: (id: number, next: boolean) => void;
}) {
  const title = displayTitle(doc.title, doc.path);
  const progress = docProgress(doc);
  return (
    <article
      className={`book-card${doc.missing ? " is-missing" : ""}${selected ? " is-selected" : ""}`}
      aria-current={selected ? "true" : undefined}
      data-doc-id={doc.id}
    >
      <ShelfToggle
        doc={doc}
        busy={shelfBusy}
        onToggleShelf={onToggleShelf}
        className="card-shelf-toggle"
      />
      <Link
        to={`/read/${doc.id}`}
        className="cover-link"
        aria-label={`Read ${title}`}
        onClick={() => onOpen(doc.id)}
      >
        <div className="cover">
          <Cover doc={doc} />
          {progress != null && (
            <div className="cover-progress" aria-hidden="true">
              <span style={{ width: `${progress}%` }} />
            </div>
          )}
        </div>
      </Link>
      <div className="book-meta">
        <Link
          to={`/read/${doc.id}`}
          className="book-title"
          title={title}
          onClick={() => onOpen(doc.id)}
        >
          {title}
        </Link>
        <div className="book-author">{doc.author ?? dirLabel(doc.path.split("/").slice(0, -1).join("/"))}</div>
        <div className="book-meta-row">
          <span>
            {doc.pages != null ? `${doc.pages} pp` : "PDF"} · {formatBytes(doc.size)}
          </span>
          {doc.read_page != null && <span className="read-page">p. {doc.read_page}</span>}
        </div>
        <div className="book-tags">
          {doc.missing && <span className="tag tag-missing">Missing</span>}
          {!doc.missing && progress == null && <span className="tag tag-quiet">Unread</span>}
          {progress != null && progress < 100 && (
            <span className="tag">Reading · {Math.round(progress)}%</span>
          )}
          {progress === 100 && <span className="tag">Finished</span>}
        </div>
        <button
          type="button"
          className="link-button"
          onClick={(e) => onDetails(doc.id, e.currentTarget)}
          aria-label={`Details for ${title}`}
          aria-expanded={selected}
          aria-controls="book-details"
        >
          Details &amp; timeline
        </button>
      </div>
    </article>
  );
}

function BookRow({
  doc,
  selected,
  shelfBusy,
  onDetails,
  onOpen,
  onToggleShelf,
}: {
  doc: DocumentSummary;
  selected: boolean;
  shelfBusy: boolean;
  onDetails: DetailsHandler;
  onOpen: OpenHandler;
  onToggleShelf: (id: number, next: boolean) => void;
}) {
  const title = displayTitle(doc.title, doc.path);
  return (
    <div
      className={`book-row${doc.missing ? " is-missing" : ""}${selected ? " is-selected" : ""}`}
      aria-current={selected ? "true" : undefined}
      data-doc-id={doc.id}
    >
      <div className="row-cover">
        <Cover doc={doc} />
      </div>
      <div className="row-main">
        <Link
          to={`/read/${doc.id}`}
          className="book-title"
          onClick={() => onOpen(doc.id)}
        >
          {title}
        </Link>
        <div className="row-sub">
          {doc.author ?? "Unknown author"} · {doc.path}
        </div>
      </div>
      <div className="row-cell">{doc.pages != null ? `${doc.pages} pp` : "—"}</div>
      <div className="row-cell">{formatBytes(doc.size)}</div>
      <div className="row-cell">{formatDate(doc.mtime_ms)}</div>
      <div className="row-cell">
        {doc.read_page != null ? `p. ${doc.read_page}` : doc.missing ? "Missing" : "—"}
      </div>
      <div className="row-actions">
        <ShelfToggle
          doc={doc}
          busy={shelfBusy}
          onToggleShelf={onToggleShelf}
        />
        <button
          type="button"
          className="link-button"
          onClick={(e) => onDetails(doc.id, e.currentTarget)}
          aria-expanded={selected}
          aria-controls="book-details"
        >
          Details
        </button>
      </div>
    </div>
  );
}

interface ListAnchor {
  id: number;
  top: number;
}

function captureListAnchor(): ListAnchor | null {
  const topbarBottom =
    document.querySelector(".catalog-topbar")?.getBoundingClientRect().bottom ?? 0;
  const nodes = Array.from(document.querySelectorAll<HTMLElement>("[data-doc-id]"));
  for (const node of nodes) {
    const rect = node.getBoundingClientRect();
    if (rect.bottom > topbarBottom && rect.top < window.innerHeight) {
      return { id: Number(node.dataset.docId), top: rect.top };
    }
  }
  return null;
}

function restoreListAnchor(anchor: ListAnchor | null) {
  if (!anchor) return;
  window.requestAnimationFrame(() => {
    const node = document.querySelector<HTMLElement>(`[data-doc-id="${anchor.id}"]`);
    if (!node) return;
    const top = Math.max(
      0,
      scrollOffsetForAnchor(anchor.top, node.getBoundingClientRect().top, window.scrollY),
    );
    window.scrollTo({ top });
  });
}

function DetailDrawer({
  id,
  refreshTick,
  shelfBusy,
  onToggleShelf,
  onClose,
}: {
  id: number;
  refreshTick: number;
  shelfBusy: boolean;
  onToggleShelf: (id: number, next: boolean) => void;
  onClose: () => void;
}) {
  const [doc, setDoc] = useState<DocumentDetail | null>(null);
  const [events, setEvents] = useState<EventRow[]>([]);
  const [error, setError] = useState<string | null>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const lastIdRef = useRef<number | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    let cancelled = false;
    const idChanged = lastIdRef.current !== id;
    lastIdRef.current = id;
    if (idChanged) {
      setDoc(null);
      setEvents([]);
      setError(null);
    }
    Promise.all([
      api.doc(id, { signal: controller.signal }),
      api.docEvents(id, 100, { signal: controller.signal }),
    ])
      .then(([d, ev]) => {
        if (cancelled) return;
        setDoc(d);
        setEvents(ev);
        setError(null);
      })
      .catch((e) => {
        if (cancelled || (e as { name?: string }).name === "AbortError") return;
        setError(errorMessage(e));
      });
    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [id, refreshTick]);

  useEffect(() => {
    closeRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const title = doc ? displayTitle(doc.title, doc.path) : "Book details";
  const action = doc ? documentAction(doc) : null;
  const progress = doc ? readingProgressPercent(doc) : null;
  return (
    <aside id="book-details" className="drawer" aria-label="Book details">
      <div className="drawer-head">
        <h2>{title}</h2>
        <button ref={closeRef} type="button" className="btn-quiet" onClick={onClose}>
          Close
        </button>
      </div>
      {error && <p className="error-text">{error}</p>}
      {!doc && !error && <p className="muted">Loading…</p>}
      {doc && action && (
        <div className="drawer-body">
          <div className="drawer-top">
            <div className="drawer-cover">
              <Cover doc={doc} />
            </div>
            <div>
              <p className="drawer-author">{doc.author ?? "Unknown author"}</p>
              <p className="drawer-path">{doc.path}</p>
              <div className="drawer-actions">
                {action.kind === "missing" ? (
                  <button type="button" className="btn" disabled>
                    {action.label}
                  </button>
                ) : (
                  <Link to={`/read/${doc.id}`} className="btn">
                    {action.label}
                  </Link>
                )}
                <ShelfToggle
                  doc={doc}
                  busy={shelfBusy}
                  onToggleShelf={(docId, next) => {
                    setDoc((current) =>
                      current && current.id === docId
                        ? { ...current, shelved: next }
                        : current,
                    );
                    onToggleShelf(docId, next);
                  }}
                  className="drawer-shelf-toggle"
                />
              </div>
              {doc.missing && (
                <p className="drawer-missing">
                  File is missing from disk. History and annotations are still available.
                </p>
              )}
            </div>
          </div>
          <dl className="detail-grid">
            <div>
              <dt>Pages</dt>
              <dd>{doc.pages ?? "Unknown"}</dd>
            </div>
            <div>
              <dt>Size</dt>
              <dd>{formatBytes(doc.size)}</dd>
            </div>
            <div>
              <dt>Modified</dt>
              <dd>{formatDateTime(doc.mtime_ms)}</dd>
            </div>
            <div>
              <dt>Added</dt>
              <dd>{formatDateTime(doc.added_ms)}</dd>
            </div>
            <div>
              <dt>Reading position</dt>
              <dd>
                {doc.read_state
                  ? `Page ${doc.read_state.page}${doc.pages ? ` of ${doc.pages}` : ""}`
                  : "Not started"}
              </dd>
            </div>
            <div>
              <dt>Progress</dt>
              <dd>{progress != null ? `${Math.round(progress)}%` : "Not started"}</dd>
            </div>
            <div>
              <dt>Annotations</dt>
              <dd>
                {doc.annotation_counts.highlight} highlights · {doc.annotation_counts.note} notes ·{" "}
                {doc.annotation_counts.bookmark} bookmarks
              </dd>
            </div>
            {doc.missing && (
              <div>
                <dt>Status</dt>
                <dd>File is missing from disk</dd>
              </div>
            )}
            <div>
              <dt>Hash</dt>
              <dd className="mono hash">{doc.hash.slice(0, 16)}…</dd>
            </div>
          </dl>
          <h3>Timeline</h3>
          <ol className="timeline">
            {events.map((ev) => (
              <li key={ev.id}>
                <span className="timeline-kind">{kindLabel(ev.kind)}</span>
                <span className="timeline-detail">{eventDetailText(ev)}</span>
                <time dateTime={new Date(ev.ts_ms).toISOString()}>{formatDateTime(ev.ts_ms)}</time>
              </li>
            ))}
            {events.length === 0 && <li className="muted">No activity recorded yet.</li>}
          </ol>
        </div>
      )}
    </aside>
  );
}

export function Library({ health }: { health: Health | null }) {
  const [params] = useSearchParams();
  const query = parseLibraryQuery(params);
  const { q, dir, filter, sort, view, selected } = query;

  const [qInput, setQInput] = useState(q);
  const [items, setItems] = useState<DocumentSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [hasMore, setHasMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [syncTick, setSyncTick] = useState(0);
  const [inspectorTick, setInspectorTick] = useState(0);
  const [shelfPending, setShelfPending] = useState<Set<number>>(() => new Set());

  const headingRef = useRef<HTMLHeadingElement>(null);
  const openerRef = useRef<HTMLButtonElement | null>(null);
  const itemsRef = useRef<DocumentSummary[]>([]);
  itemsRef.current = items;
  const queryKey = `${sort}|${filter}|${dir}|${q}`;
  const queryKeyRef = useRef(queryKey);
  queryKeyRef.current = queryKey;
  const lastQueryKey = useRef<string | null>(null);
  const firstLoadRef = useRef(true);
  const restoreScrollRef = useRef(false);
  const refreshTimer = useRef<number | undefined>(undefined);
  const inspectorTimer = useRef<number | undefined>(undefined);
  const indexing = health?.indexing ?? false;

  const updateParam = useCallback(
    (patch: LibraryQueryPatch, opts: { replace?: boolean } = {}) => {
      navigate(libraryHref(window.location.pathname, window.location.search, patch), {
        replace: opts.replace ?? false,
      });
    },
    [],
  );

  useEffect(() => {
    setQInput(q);
  }, [q]);

  useEffect(() => {
    const nextQ = qInput.trim();
    if (nextQ === q) return;
    const timer = window.setTimeout(() => {
      updateParam({ q: nextQ || null, selected: null }, { replace: true });
    }, 250);
    return () => window.clearTimeout(timer);
  }, [qInput, q, updateParam]);

  useEffect(() => {
    const requestKey = queryKey;
    const isSameQuery = lastQueryKey.current === requestKey;
    lastQueryKey.current = requestKey;
    let cancelled = false;
    const baseParams = {
      sort,
      filter,
      dir: dir || undefined,
      q: q || undefined,
    };
    if (!isSameQuery) {
      setLoading(true);
      setError(null);
      setItems([]);
      setHasMore(false);
      window.scrollTo({ top: 0 });
    } else {
      setError(null);
    }
    const run = async () => {
      try {
        if (!isSameQuery) {
          const saved = firstLoadRef.current ? readCatalogReturn() : null;
          firstLoadRef.current = false;
          const returning = matchesReturnLocation(
            saved,
            window.location.pathname,
            window.location.search,
          )
            ? saved
            : null;
          const targetCount = returning ? Math.max(PAGE, returning.loadedCount) : PAGE;
          if (targetCount <= PAGE) {
            const data = await api.library({ ...baseParams, limit: PAGE, offset: 0 });
            if (cancelled || queryKeyRef.current !== requestKey) return;
            setItems(data);
            setHasMore(data.length === PAGE);
          } else {
            const rows: DocumentSummary[] = [];
            for (const size of windowFetchSizes(targetCount)) {
              const page = await api.library({
                ...baseParams,
                limit: size,
                offset: rows.length,
              });
              if (cancelled || queryKeyRef.current !== requestKey) return;
              rows.push(...page);
              if (page.length < size) break;
            }
            const result = finishLoadedWindow(rows, targetCount);
            setItems(result.items);
            setHasMore(result.hasMore);
          }
        } else {
          // Reload every already-loaded row in API-sized chunks plus one sentinel.
          const targetCount = Math.max(PAGE, itemsRef.current.length);
          const rows: DocumentSummary[] = [];
          for (const size of windowFetchSizes(targetCount)) {
            const page = await api.library({
              ...baseParams,
              limit: size,
              offset: rows.length,
            });
            if (cancelled || queryKeyRef.current !== requestKey) return;
            rows.push(...page);
            if (page.length < size) break;
          }
          const result = finishLoadedWindow(rows, targetCount);
          const anchor = captureListAnchor();
          setItems(result.items);
          setHasMore(result.hasMore);
          restoreListAnchor(anchor);
        }
      } catch (e) {
        if (cancelled || queryKeyRef.current !== requestKey) return;
        setError(errorMessage(e));
      } finally {
        if (!cancelled && queryKeyRef.current === requestKey) setLoading(false);
      }
    };
    void run();
    return () => {
      cancelled = true;
    };
  }, [sort, filter, dir, q, syncTick]);

  const scheduleSync = useCallback(() => {
    window.clearTimeout(refreshTimer.current);
    refreshTimer.current = window.setTimeout(() => setSyncTick((n) => n + 1), 350);
  }, []);

  const scheduleInspectorRefresh = useCallback(
    (docId: number) => {
      if (selected !== docId) return;
      window.clearTimeout(inspectorTimer.current);
      inspectorTimer.current = window.setTimeout(() => setInspectorTick((n) => n + 1), 120);
    },
    [selected],
  );

  useSse(
    {
      doc: (summary) => {
        scheduleSync();
        scheduleInspectorRefresh(summary.id);
      },
      thumb: (data: { doc_id: number }) => {
        setItems((prev) =>
          prev.map((d) => (d.id === data.doc_id ? { ...d, has_thumb: true } : d)),
        );
        scheduleSync();
        scheduleInspectorRefresh(data.doc_id);
      },
      activity: (ev) => {
        scheduleSync();
        scheduleInspectorRefresh(ev.doc_id);
      },
      indexing: (data: { active: boolean; error?: string }) => {
        if (!data.active) setSyncTick((n) => n + 1);
      },
    },
    {
      onReconnect: () => {
        scheduleSync();
        setInspectorTick((n) => n + 1);
      },
    },
  );

  useEffect(
    () => () => {
      window.clearTimeout(refreshTimer.current);
      window.clearTimeout(inspectorTimer.current);
    },
    [],
  );

  useEffect(() => {
    if (restoreScrollRef.current || loading) return;
    restoreScrollRef.current = true;
    const saved = readCatalogReturn();
    if (
      saved &&
      saved.scrollY > 0 &&
      items.length > 0 &&
      matchesReturnLocation(saved, window.location.pathname, window.location.search)
    ) {
      window.requestAnimationFrame(() => window.scrollTo({ top: saved.scrollY }));
    }
  }, [loading, items.length]);

  const openDocument = useCallback((docId: number) => {
    saveCatalogReturn({
      docId,
      pathname: window.location.pathname,
      search: window.location.search,
      scrollY: window.scrollY,
      loadedCount: itemsRef.current.length,
    });
  }, []);

  const loadMore = async () => {
    const requestedKey = queryKey;
    setLoadingMore(true);
    try {
      const data = await api.library({
        sort,
        filter,
        dir: dir || undefined,
        q: q || undefined,
        limit: PAGE,
        offset: items.length,
      });
      if (queryKeyRef.current !== requestedKey) return;
      setItems((prev) =>
        appendPageForQuery(queryKeyRef.current, requestedKey, prev, data),
      );
      setHasMore(data.length === PAGE);
    } catch (e) {
      if (queryKeyRef.current === requestedKey) setError(errorMessage(e));
    } finally {
      setLoadingMore(false);
    }
  };

  const toggleShelf = useCallback(
    async (docId: number, next: boolean) => {
      setShelfPending((prev) => new Set(prev).add(docId));
      setItems((prev) =>
        prev
          .map((doc) => (doc.id === docId ? { ...doc, shelved: next } : doc))
          .filter((doc) => filter !== "shelf" || doc.shelved),
      );
      try {
        await api.setShelf(docId, next);
        setInspectorTick((n) => n + 1);
      } catch (e) {
        setError(errorMessage(e));
        setSyncTick((n) => n + 1);
        setInspectorTick((n) => n + 1);
      } finally {
        setShelfPending((prev) => {
          const nextPending = new Set(prev);
          nextPending.delete(docId);
          return nextPending;
        });
      }
    },
    [filter],
  );
  const toggleShelfHandler = useCallback(
    (docId: number, next: boolean) => {
      void toggleShelf(docId, next);
    },
    [toggleShelf],
  );
  const openDetails: DetailsHandler = useCallback(
    (id, opener) => {
      openerRef.current = opener;
      updateParam({ selected: id });
    },
    [updateParam],
  );

  const closeDetails = useCallback(() => {
    updateParam({ selected: null }, { replace: true });
    const opener = openerRef.current;
    openerRef.current = null;
    window.requestAnimationFrame(() => {
      if (opener?.isConnected) opener.focus();
      else headingRef.current?.focus();
    });
  }, [updateParam]);

  useEffect(() => {
    if (selected == null) openerRef.current = null;
  }, [selected]);

  const setSort = (value: LibrarySort) => updateParam({ sort: value });
  const booksLabel = health
    ? health.books_dir.replace(/^\/home\/[^/]+\//, "~/")
    : "books";
  const hasFilters = Boolean(q || dir || filter !== "all");

  return (
    <div className={`library-page${selected != null ? " has-inspector" : ""}`}>
      <div className="library-results">
        <section className="library-head">
        <div>
          <h1 ref={headingRef} tabIndex={-1}>
            {filter === "shelf" ? "Reading now" : "Library"}
          </h1>
          <p className="lede">
            {filter === "shelf"
              ? "Books you've starred for quick access. Open a cover or title to continue reading."
              : health
                ? `${health.counts.indexed} indexed PDFs${health.counts.missing ? `, ${health.counts.missing} missing` : ""} in ${booksLabel}`
                : "Loading catalogue…"}
          </p>
        </div>
        {indexing && (
          <div className="indexing-banner" role="status">
            <span className="working">Indexing PDFs…</span>
            {health && <span>{health.counts.indexed} indexed so far</span>}
          </div>
        )}
      </section>

      <section className="toolbar" aria-label="Library filters">
        <label className="field field-search">
          <span>Search</span>
          <div className="search-wrap">
            <Icon name="search" size={16} />
            <input
              type="search"
              value={qInput}
              onChange={(e) => setQInput(e.target.value)}
              placeholder="Title, author, or path"
            />
          </div>
        </label>
        <label className="field field-sort">
          <span>Sort</span>
          <select value={sort} onChange={(e) => setSort(e.target.value as LibrarySort)}>
            {(Object.keys(SORT_LABELS) as LibrarySort[]).map((key) => (
              <option key={key} value={key}>
                {SORT_LABELS[key]}
              </option>
            ))}
          </select>
        </label>
        <div className="segmented" role="group" aria-label="View">
          <button
            type="button"
            className={view === "list" ? "active" : ""}
            aria-pressed={view === "list"}
            onClick={() => updateParam({ view: "list" })}
          >
            <Icon name="list" size={15} />
            <span>List</span>
          </button>
          <button
            type="button"
            className={view === "grid" ? "active" : ""}
            aria-pressed={view === "grid"}
            onClick={() => updateParam({ view: "grid" })}
          >
            <Icon name="grid" size={15} />
            <span>Grid</span>
          </button>
        </div>
      </section>

      {error && (
        <div className="error-banner" role="alert">
          <span>{error}</span>
          <button type="button" className="btn-quiet" onClick={() => setSyncTick((n) => n + 1)}>
            Retry
          </button>
        </div>
      )}

      {!error && loading && items.length === 0 && (
        <div className="shelf" aria-label="Loading books">
          {Array.from({ length: 10 }).map((_, i) => (
            <div key={i} className="book-card skeleton-card" aria-hidden="true">
              <div className="cover skeleton" />
              <div className="skeleton-line" />
              <div className="skeleton-line short" />
            </div>
          ))}
        </div>
      )}

      {!error && !loading && items.length === 0 && (
        <section className="empty-state">
          <h2>
            {indexing
              ? "Indexing your books"
              : filter === "shelf"
                ? "Your Reading now shelf is empty"
                : hasFilters
                  ? "No matching books"
                  : "No books here yet"}
          </h2>
          <p>
            {indexing
              ? "Walking the books folder and reading PDFs. This list updates when indexing finishes."
              : filter === "shelf"
                ? "Click the star on any book to add it here for quick access."
                : filter !== "all"
                  ? "No books match this filter. Try switching back to all books."
                  : q || dir
                    ? "Nothing matches that search or subject. Clear the filters to see everything."
                    : "Drop PDFs into the books folder or point BOOK_READER_BOOKS_DIR at a library, then rescan."}
          </p>
          {hasFilters && (
            <button
              type="button"
              className="btn"
              onClick={() =>
                updateParam({ q: null, dir: null, filter: "all", selected: null })
              }
            >
              {filter === "shelf" ? "Browse all books" : "Clear filters"}
            </button>
          )}
        </section>
      )}

      {items.length > 0 && view === "grid" && (
        <div className="shelf">
          {items.map((doc) => (
            <BookCard
              key={doc.id}
              doc={doc}
              selected={selected === doc.id}
              shelfBusy={shelfPending.has(doc.id)}
              onDetails={openDetails}
              onOpen={openDocument}
              onToggleShelf={toggleShelfHandler}
            />
          ))}
        </div>
      )}

      {items.length > 0 && view === "list" && (
        <div className="book-list">
          <div className="book-row book-row-head" aria-hidden="true">
            <span />
            <span>Title</span>
            <span>Pages</span>
            <span>Size</span>
            <span>Modified</span>
            <span>Read</span>
            <span />
          </div>
          {items.map((doc) => (
            <BookRow
              key={doc.id}
              doc={doc}
              selected={selected === doc.id}
              shelfBusy={shelfPending.has(doc.id)}
              onDetails={openDetails}
              onOpen={openDocument}
              onToggleShelf={toggleShelfHandler}
            />
          ))}
        </div>
      )}

      {items.length > 0 && (
        <div className="load-more">
          {hasMore ? (
            <button type="button" className="btn" disabled={loadingMore} onClick={loadMore}>
              {loadingMore ? "Loading…" : "Load more"}
            </button>
          ) : (
            <span className="muted">
              {items.length} {items.length === 1 ? "book" : "books"} shown
            </span>
          )}
        </div>
      )}

      </div>
      {selected != null && (
        <DetailDrawer
          id={selected}
          refreshTick={inspectorTick}
          shelfBusy={shelfPending.has(selected)}
          onToggleShelf={toggleShelfHandler}
          onClose={closeDetails}
        />
      )}
    </div>
  );
}
