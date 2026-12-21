export interface TocEntry {
  title: string;
  page: number | null;
  depth: number;
}

export function TocPanel({
  entries,
  currentPage,
  onJump,
}: {
  entries: TocEntry[];
  currentPage: number;
  onJump: (page: number) => void;
}) {
  return (
    <aside className="reader-panel toc-panel" aria-label="Table of contents">
      <h2>Contents</h2>
      {entries.length === 0 ? (
        <p className="muted">This PDF has no table of contents.</p>
      ) : (
        <ol className="toc-list">
          {entries.map((entry, i) => (
            <li key={i}>
              <button
                type="button"
                className={`toc-item${entry.page === currentPage ? " is-current" : ""}`}
                style={{ paddingLeft: `${12 + entry.depth * 14}px` }}
                disabled={entry.page == null}
                onClick={() => entry.page != null && onJump(entry.page)}
                title={entry.title}
              >
                {entry.title}
              </button>
            </li>
          ))}
        </ol>
      )}
    </aside>
  );
}
