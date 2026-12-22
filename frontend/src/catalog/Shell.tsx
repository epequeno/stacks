import { useEffect, useRef, useState, type ReactNode } from "react";
import type { DirCount, Health } from "../types";
import { formatFullDateTime } from "../format";
import { libraryHref, type LibraryQuery } from "../library/query";
import { Link } from "../router";
import { Icon } from "./Icon";
import { SubjectTree } from "./SubjectTree";

type CatalogRoute = "library" | "activity" | "screenshots" | "notfound" | "ask";

interface CatalogShellProps {
  route: CatalogRoute;
  search: string;
  query: LibraryQuery;
  health: Health | null;
  dirs: DirCount[];
  dirsError: string | null;
  rescanState: "idle" | "working";
  rescanError: string | null;
  onRescan: () => void;
  children: ReactNode;
  railContent?: ReactNode | ((closeNav: () => void) => ReactNode);
  railFooter?: ReactNode;
  topbarContent?: ReactNode;
}

export function CatalogShell({
  route,
  search,
  query,
  health,
  dirs,
  dirsError,
  rescanState,
  rescanError,
  onRescan,
  children,
  railContent,
  railFooter,
  topbarContent,
}: CatalogShellProps) {
  const [navOpen, setNavOpen] = useState(false);
  const toggleRef = useRef<HTMLButtonElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);

  const onLibrary = route === "library";
  const baseSearch = onLibrary ? search : "";
  const hrefFor = (patch: Parameters<typeof libraryHref>[2]) =>
    libraryHref("/", baseSearch, patch);

  const closeNav = (restoreFocus: boolean) => {
    setNavOpen(false);
    if (restoreFocus) {
      window.requestAnimationFrame(() => toggleRef.current?.focus());
    }
  };

  useEffect(() => {
    if (!navOpen) return;
    closeRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setNavOpen(false);
        toggleRef.current?.focus();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [navOpen]);

  useEffect(() => {
    const media = window.matchMedia("(min-width: 901px)");
    const onChange = () => {
      if (media.matches) setNavOpen(false);
    };
    media.addEventListener("change", onChange);
    return () => media.removeEventListener("change", onChange);
  }, []);

  const allActive = onLibrary && query.filter === "all" && !query.dir;
  const shelfActive = onLibrary && query.filter === "shelf";
  const unreadActive = onLibrary && query.filter === "unread";
  const missingActive = onLibrary && query.filter === "missing";
  const activityActive = route === "activity";
  const screenshotsActive = route === "screenshots";
  const askActive = route === "ask";
  const booksLabel = health
    ? health.books_dir.replace(/^\/home\/[^/]+\//, "~/")
    : "Local books";

  return (
    <div className="catalog-layout">
      <aside
        id="catalog-nav"
        className={`catalog-nav${navOpen ? " is-open" : ""}`}
        aria-label="Catalog navigation"
      >
        <div className="rail-head">
          <Link to="/" className="brand" onClick={() => closeNav(false)}>
            Stacks
          </Link>
          <span className="brand-note">local books</span>
          <button
            ref={closeRef}
            type="button"
            className="rail-close"
            aria-label="Close navigation"
            onClick={() => closeNav(true)}
          >
            <Icon name="close" size={18} />
          </button>
        </div>

        <nav className="rail-nav" aria-label="Library views">
          <Link
            to={hrefFor({ filter: "all", dir: null, selected: null })}
            className={`rail-link${allActive ? " active" : ""}`}
            aria-current={allActive ? "page" : undefined}
            onClick={() => closeNav(false)}
          >
            <Icon name="book" size={17} />
            <span className="rail-label">All books</span>
            {health && <span className="rail-count">{health.counts.indexed}</span>}
          </Link>
          <Link
            to={hrefFor({
              filter: "shelf",
              dir: null,
              q: null,
              sort: "recent_read",
              selected: null,
            })}
            className={`rail-link${shelfActive ? " active" : ""}`}
            aria-current={shelfActive ? "page" : undefined}
            onClick={() => closeNav(false)}
          >
            <Icon
              name="star"
              size={17}
              filled={health ? health.counts.shelf > 0 : false}
            />
            <span className="rail-label">Reading now</span>
            {health && <span className="rail-count">{health.counts.shelf}</span>}
          </Link>
          <Link
            to={hrefFor({ filter: "unread", selected: null })}
            className={`rail-link${unreadActive ? " active" : ""}`}
            aria-current={unreadActive ? "page" : undefined}
            onClick={() => closeNav(false)}
          >
            <Icon name="unread" size={17} />
            <span className="rail-label">Unread</span>
          </Link>
          <Link
            to={hrefFor({ filter: "missing", selected: null })}
            className={`rail-link${missingActive ? " active" : ""}`}
            aria-current={missingActive ? "page" : undefined}
            onClick={() => closeNav(false)}
          >
            <Icon name="missing" size={17} />
            <span className="rail-label">Missing</span>
            {health && <span className="rail-count">{health.counts.missing}</span>}
          </Link>
          <Link
            to="/activity"
            className={`rail-link${activityActive ? " active" : ""}`}
            aria-current={activityActive ? "page" : undefined}
            onClick={() => closeNav(false)}
          >
            <Icon name="activity" size={17} />
            <span className="rail-label">Activity</span>
          </Link>
          <Link
            to="/screenshots"
            className={`rail-link${screenshotsActive ? " active" : ""}`}
            aria-current={screenshotsActive ? "page" : undefined}
            onClick={() => closeNav(false)}
          >
            <Icon name="image" size={17} />
            <span className="rail-label">Screenshots</span>
          </Link>
          <Link
            to="/ask"
            className={`rail-link${askActive ? " active" : ""}`}
            aria-current={askActive ? "page" : undefined}
            onClick={() => closeNav(false)}
          >
            <Icon name="ask" size={17} />
            <span className="rail-label">Ask</span>
          </Link>
        </nav>

        {route === "ask" ? (
          <section className="rail-subjects ask-rail-section" aria-label="Conversations">
            {typeof railContent === "function"
              ? railContent(() => closeNav(false))
              : railContent}
          </section>
        ) : (
        <section className="rail-subjects" aria-labelledby="subjects-heading">
          <div className="rail-heading-row">
            <h2 id="subjects-heading" className="rail-heading">
              Subjects
            </h2>
            {onLibrary && query.dir && (
              <Link
                to={hrefFor({ dir: null, selected: null })}
                className="rail-clear"
                onClick={() => closeNav(false)}
              >
                Clear
              </Link>
            )}
          </div>
          {dirsError ? (
            <p className="rail-empty" role="status">
              {dirsError}
            </p>
          ) : (
            <SubjectTree
              dirs={dirs}
              activePath={onLibrary ? query.dir : ""}
              baseSearch={baseSearch}
              onNavigate={() => closeNav(false)}
            />
          )}
        </section>
        )}

        <div className={`rail-foot${route === "ask" ? " ask-rail-foot" : ""}`}>
          {route === "ask" ? (
            railFooter
          ) : (
            <>
              <div className="rail-index" title="Last completed library scan">
                <span className="rail-index-label">Last indexed</span>
                <time
                  className="rail-index-time"
                  dateTime={
                    health?.last_indexed_ms != null
                      ? new Date(health.last_indexed_ms).toISOString()
                      : undefined
                  }
                >
                  {!health
                    ? "…"
                    : health.last_indexed_ms != null
                      ? formatFullDateTime(health.last_indexed_ms)
                      : "Not yet"}
                </time>
              </div>
              <button
                type="button"
                className="btn-quiet rail-rescan"
                onClick={onRescan}
                disabled={rescanState === "working"}
              >
                <Icon name="refresh" size={16} />
                <span>{rescanState === "working" ? "Rescanning…" : "Rescan"}</span>
              </button>
              {rescanError && (
                <p className="rail-error" role="alert">
                  {rescanError}
                </p>
              )}
            </>
          )}
        </div>
      </aside>

      {navOpen && (
        <button
          type="button"
          className="rail-scrim"
          aria-label="Close navigation"
          onClick={() => closeNav(true)}
        />
      )}

      <div className="catalog-main">
        <header className={`catalog-topbar${route === "ask" ? " ask-topbar" : ""}`}>
          <button
            ref={toggleRef}
            type="button"
            className="nav-toggle"
            aria-label="Browse library"
            aria-controls="catalog-nav"
            aria-expanded={navOpen}
            onClick={() => setNavOpen(true)}
          >
            <Icon name="menu" size={18} />
            <span>Browse</span>
          </button>
          <span className="catalog-mobile-brand">Stacks</span>
          {route === "ask" && topbarContent ? (
            topbarContent
          ) : (
            <>
              <span className="catalog-context" title={health?.books_dir}>
                {booksLabel}
              </span>
              {health && (
                <span className="status" title={health.books_dir}>
                  {health.indexing
                    ? `Indexing… ${health.counts.indexed} of ${health.counts.documents}`
                    : `${health.counts.indexed} books${health.counts.missing ? ` · ${health.counts.missing} missing` : ""}`}
                </span>
              )}
            </>
          )}
        </header>
        <main className={`page-main${route === "ask" ? " ask-page-main" : ""}`}>
          {children}
        </main>
      </div>
    </div>
  );
}
