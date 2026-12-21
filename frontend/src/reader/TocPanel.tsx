import { useEffect, useMemo, useRef, useState } from "react";
import { Icon } from "../catalog/Icon";
import {
  activeTocEntryId,
  tocAncestorIds,
  type TocEntry,
} from "./toc";

export type { TocEntry } from "./toc";

function initialExpanded(entries: TocEntry[]): Set<string> {
  return new Set(
    entries
      .filter((entry) => entry.depth === 0 && entry.children.length > 0)
      .map((entry) => entry.id),
  );
}

export function TocPanel({
  entries,
  currentPage,
  onJump,
  onClose,
}: {
  entries: TocEntry[];
  currentPage: number;
  onJump: (page: number) => void;
  onClose?: () => void;
}) {
  const activeId = useMemo(
    () => activeTocEntryId(entries, currentPage),
    [entries, currentPage],
  );
  const [expanded, setExpanded] = useState<Set<string>>(() => initialExpanded(entries));
  const initializedRef = useRef(entries.length > 0);
  const panelRef = useRef<HTMLElement>(null);

  useEffect(() => {
    if (initializedRef.current || entries.length === 0) return;
    initializedRef.current = true;
    setExpanded(initialExpanded(entries));
  }, [entries]);

  useEffect(() => {
    if (!activeId) return;
    const ancestors = tocAncestorIds(entries, activeId);
    if (ancestors.length === 0) return;
    setExpanded((prev) => {
      if (ancestors.every((id) => prev.has(id))) return prev;
      const next = new Set(prev);
      for (const id of ancestors) next.add(id);
      return next;
    });
  }, [activeId, entries]);

  useEffect(() => {
    if (!activeId) return;
    const active = panelRef.current?.querySelector<HTMLElement>(
      `[data-toc-id="${activeId}"]`,
    );
    active?.scrollIntoView({ block: "nearest" });
  }, [activeId]);

  const toggle = (id: string) => {
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const renderNodes = (nodes: TocEntry[]) => (
    <ol className="toc-list">
      {nodes.map((entry) => {
        const branch = entry.children.length > 0;
        const open = expanded.has(entry.id);
        const active = entry.id === activeId;
        return (
          <li key={entry.id} className="toc-node" data-depth={entry.depth}>
            <div
              className={`toc-row${active ? " is-active" : ""}`}
              data-toc-id={entry.id}
              style={{ paddingLeft: `${6 + entry.depth * 14}px` }}
            >
              {branch ? (
                <button
                  type="button"
                  className="toc-toggle"
                  aria-expanded={open}
                  aria-label={`${open ? "Collapse" : "Expand"} ${entry.title}`}
                  onClick={() => toggle(entry.id)}
                >
                  <Icon name={open ? "chevron-down" : "chevron-right"} size={14} />
                </button>
              ) : (
                <span className="toc-toggle-spacer" aria-hidden="true" />
              )}
              <button
                type="button"
                className="toc-item"
                disabled={entry.page == null}
                aria-current={active ? "location" : undefined}
                title={entry.title}
                onClick={() => entry.page != null && onJump(entry.page)}
              >
                <span className="toc-title">{entry.title}</span>
                <span className="toc-page">{entry.page ?? "—"}</span>
              </button>
            </div>
            {branch && open && <div className="toc-children">{renderNodes(entry.children)}</div>}
          </li>
        );
      })}
    </ol>
  );

  return (
    <aside
      ref={panelRef}
      className="reader-panel toc-panel"
      aria-label="Table of contents"
    >
      <div className="panel-head">
        <h2>Contents</h2>
        {onClose && (
          <button
            type="button"
            className="btn-quiet panel-close"
            aria-label="Close contents"
            onClick={onClose}
          >
            <Icon name="close" size={14} />
          </button>
        )}
      </div>
      {entries.length === 0 ? (
        <p className="muted panel-empty">This PDF has no table of contents.</p>
      ) : (
        renderNodes(entries)
      )}
    </aside>
  );
}
