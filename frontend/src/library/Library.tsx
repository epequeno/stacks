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
import { Link, useSearchParams } from "../router";
import type {
  ActivityEvent,
  DirCount,
  DocumentDetail,
  DocumentSummary,
  EventRow,
  Health,
  LibraryFilter,
  LibrarySort,
} from "../types";
import { useSse } from "../useSse";

const PAGE = 60;

const SORT_LABELS: Record<LibrarySort, string> = {
  recent_modified: "Recently modified",
  recent_read: "Recently read",
  title: "Title",
  added: "Recently added",
};

const FILTER_LABELS: Record<LibraryFilter, string> = {
  all: "All books",
  unread: "Unread",
  missing: "Missing",
};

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

function BookCard({ doc, onDetails }: { doc: DocumentSummary; onDetails: (id: number) => void }) {
  const title = displayTitle(doc.title, doc.path);
  const progress = docProgress(doc);
  return (
    <article className={`book-card${doc.missing ? " is-missing" : ""}`}>
      <Link to={`/read/${doc.id}`} className="cover-link" aria-label={`Read ${title}`}>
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
        <Link to={`/read/${doc.id}`} className="book-title" title={title}>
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
          onClick={() => onDetails(doc.id)}
          aria-label={`Details for ${title}`}
        >
          Details &amp; timeline
        </button>
      </div>
    </article>
  );
}

function BookRow({ doc, onDetails }: { doc: DocumentSummary; onDetails: (id: number) => void }) {
  const title = displayTitle(doc.title, doc.path);
  return (
    <div className={`book-row${doc.missing ? " is-missing" : ""}`}>
      <div className="row-cover">
        <Cover doc={doc} />
      </div>
      <div className="row-main">
        <Link to={`/read/${doc.id}`} className="book-title">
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
      <button type="button" className="link-button" onClick={() => onDetails(doc.id)}>
        Details
      </button>
    </div>
  );
}

function DetailDrawer({ id, onClose }: { id: number; onClose: () => void }) {
  const [doc, setDoc] = useState<DocumentDetail | null>(null);
  const [events, setEvents] = useState<EventRow[]>([]);
  const [error, setError] = useState<string | null>(null);
  const closeRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    let cancelled = false;
    setDoc(null);
    setError(null);
    Promise.all([api.doc(id), api.docEvents(id, 100)])
      .then(([d, ev]) => {
        if (cancelled) return;
        setDoc(d);
        setEvents(ev);
      })
      .catch((e) => {
        if (!cancelled) setError(errorMessage(e));
      });
    return () => {
      cancelled = true;
    };
  }, [id]);

  useEffect(() => {
    closeRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const title = doc ? displayTitle(doc.title, doc.path) : "Book details";
  return (
    <aside className="drawer" aria-label="Book details">
      <div className="drawer-head">
        <h2>{title}</h2>
        <button ref={closeRef} type="button" className="btn-quiet" onClick={onClose}>
          Close
        </button>
      </div>
      {error && <p className="error-text">{error}</p>}
      {!doc && !error && <p className="muted">Loading…</p>}
      {doc && (
        <div className="drawer-body">
          <div className="drawer-top">
            <div className="drawer-cover">
              <Cover doc={doc} />
            </div>
            <div>
              <p className="drawer-author">{doc.author ?? "Unknown author"}</p>
              <p className="drawer-path">{doc.path}</p>
              <Link to={`/read/${doc.id}`} className="btn">
                Read
              </Link>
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

export function Library() {
  const [params, setParams] = useSearchParams();
  const sortParam = params.get("sort");
  const sort: LibrarySort =
    sortParam === "recent_read" || sortParam === "title" || sortParam === "added"
      ? sortParam
      : "recent_modified";
  const filterParam = params.get("filter");
  const filter: LibraryFilter =
    filterParam === "unread" || filterParam === "missing" ? filterParam : "all";
  const dir = params.get("dir") ?? "";
  const q = params.get("q") ?? "";
  const view = params.get("view") === "list" ? "list" : "grid";

  const [qInput, setQInput] = useState(q);
  const [items, setItems] = useState<DocumentSummary[]>([]);
  const [dirs, setDirs] = useState<DirCount[]>([]);
  const [health, setHealth] = useState<Health | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [hasMore, setHasMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [indexing, setIndexing] = useState(false);
  const [syncTick, setSyncTick] = useState(0);
  const [detailsId, setDetailsId] = useState<number | null>(null);

  const itemsRef = useRef<DocumentSummary[]>([]);
  itemsRef.current = items;
  const queryKey = `${sort}|${filter}|${dir}|${q}`;
  const lastQueryKey = useRef(queryKey);
  const refreshTimer = useRef<number | undefined>(undefined);

  useEffect(() => {
    setQInput(q);
  }, [q]);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      const paramsNow = new URLSearchParams(window.location.search);
      if ((paramsNow.get("q") ?? "") !== qInput) {
        setParams({ q: qInput.trim() || null });
      }
    }, 250);
    return () => window.clearTimeout(timer);
  }, [qInput, setParams]);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    const isSameQuery = lastQueryKey.current === queryKey;
    lastQueryKey.current = queryKey;
    const limit = isSameQuery ? Math.min(500, Math.max(PAGE, itemsRef.current.length)) : PAGE;
    api
      .library({
        sort,
        filter,
        dir: dir || undefined,
        q: q || undefined,
        limit,
        offset: 0,
      })
      .then((data) => {
        if (cancelled) return;
        setItems(data);
        setHasMore(data.length === limit && limit % PAGE === 0);
        if (!isSameQuery) window.scrollTo({ top: 0 });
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
  }, [sort, filter, dir, q, syncTick]);

  useEffect(() => {
    api
      .dirs()
      .then(setDirs)
      .catch(() => {});
  }, [syncTick]);

  const loadHealth = useCallback(() => {
    api
      .health()
      .then((h) => {
        setHealth(h);
        setIndexing(h.indexing);
      })
      .catch(() => {});
  }, []);

  useEffect(() => {
    loadHealth();
  }, [loadHealth, syncTick]);

  const scheduleSync = useCallback(() => {
    window.clearTimeout(refreshTimer.current);
    refreshTimer.current = window.setTimeout(() => setSyncTick((n) => n + 1), 350);
  }, []);

  useSse({
    doc: () => scheduleSync(),
    thumb: (data: { doc_id: number }) => {
      setItems((prev) =>
        prev.map((d) => (d.id === data.doc_id ? { ...d, has_thumb: true } : d)),
      );
      scheduleSync();
    },
    indexing: (data: { active: boolean }) => {
      setIndexing(data.active);
      if (!data.active) {
        setSyncTick((n) => n + 1);
        loadHealth();
      }
    },
  });

  useEffect(
    () => () => {
      window.clearTimeout(refreshTimer.current);
    },
    [],
  );

  const loadMore = async () => {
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
      setItems((prev) => [...prev, ...data]);
      setHasMore(data.length === PAGE);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setLoadingMore(false);
    }
  };

  const updateParam = (patch: Record<string, string | null>) => {
    setParams(patch);
  };

  const setSort = (value: LibrarySort) =>
    updateParam({ sort: value === "recent_modified" ? null : value });
  const setFilter = (value: LibraryFilter) =>
    updateParam({ filter: value === "all" ? null : value });
  const booksLabel = health
    ? health.books_dir.replace(/^\/home\/[^/]+\//, "~/")
    : "books";

  return (
    <div className="library-page">
      <section className="library-head">
        <div>
          <h1>Library</h1>
          <p className="lede">
            {health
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
          <input
            type="search"
            value={qInput}
            onChange={(e) => setQInput(e.target.value)}
            placeholder="Title, author, or path"
          />
        </label>
        <label className="field">
          <span>Sort</span>
          <select value={sort} onChange={(e) => setSort(e.target.value as LibrarySort)}>
            {(Object.keys(SORT_LABELS) as LibrarySort[]).map((key) => (
              <option key={key} value={key}>
                {SORT_LABELS[key]}
              </option>
            ))}
          </select>
        </label>
        <label className="field">
          <span>Filter</span>
          <select
            value={filter}
            onChange={(e) => setFilter(e.target.value as LibraryFilter)}
          >
            {(Object.keys(FILTER_LABELS) as LibraryFilter[]).map((key) => (
              <option key={key} value={key}>
                {FILTER_LABELS[key]}
              </option>
            ))}
          </select>
        </label>
        <label className="field field-dir">
          <span>Subject</span>
          <select value={dir} onChange={(e) => updateParam({ dir: e.target.value || null })}>
            <option value="">All subjects</option>
            {dirs.map((d) => {
              const depth = d.path.split("/").length - 1;
              return (
                <option key={d.path} value={d.path}>
                  {"\u00a0\u00a0".repeat(depth)}
                  {dirLabel(d.path)} ({d.count})
                </option>
              );
            })}
          </select>
        </label>
        <div className="segmented" role="group" aria-label="View">
          <button
            type="button"
            className={view === "grid" ? "active" : ""}
            aria-pressed={view === "grid"}
            onClick={() => updateParam({ view: null })}
          >
            Grid
          </button>
          <button
            type="button"
            className={view === "list" ? "active" : ""}
            aria-pressed={view === "list"}
            onClick={() => updateParam({ view: "list" })}
          >
            List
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
          <h2>{indexing ? "Indexing your books" : "No books here yet"}</h2>
          <p>
            {indexing
              ? "Walking the books folder and reading PDFs. This list updates when indexing finishes."
              : filter !== "all"
                ? "No books match this filter. Try switching back to all books."
                : q || dir
                  ? "Nothing matches that search or subject. Clear the filters to see everything."
                  : "Drop PDFs into the books folder or point BOOK_READER_BOOKS_DIR at a library, then rescan."}
          </p>
          {(q || dir || filter !== "all") && (
            <button
              type="button"
              className="btn"
              onClick={() => setParams({ q: null, dir: null, filter: null })}
            >
              Clear filters
            </button>
          )}
        </section>
      )}

      {items.length > 0 && view === "grid" && (
        <div className="shelf">
          {items.map((doc) => (
            <BookCard key={doc.id} doc={doc} onDetails={setDetailsId} />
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
            <BookRow key={doc.id} doc={doc} onDetails={setDetailsId} />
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

      {detailsId != null && (
        <DetailDrawer id={detailsId} onClose={() => setDetailsId(null)} />
      )}
    </div>
  );
}
