import { useEffect, useMemo, useState, type CSSProperties } from "react";
import type { DirCount } from "../types";
import { libraryHref } from "../library/query";
import { Link } from "../router";
import { Icon } from "./Icon";
import { buildSubjectTree, subjectAncestors, type SubjectNode } from "./subjects";

interface SubjectTreeProps {
  dirs: DirCount[];
  activePath: string;
  baseSearch: string;
  onNavigate: () => void;
}

function SubjectItem({
  node,
  depth,
  activePath,
  expanded,
  onToggle,
  hrefFor,
  onNavigate,
}: {
  node: SubjectNode;
  depth: number;
  activePath: string;
  expanded: Set<string>;
  onToggle: (path: string) => void;
  hrefFor: (path: string) => string;
  onNavigate: () => void;
}) {
  const hasChildren = node.children.length > 0;
  const isOpen = expanded.has(node.path);
  const active = activePath === node.path;
  return (
    <li>
      <div className="subject-row" style={{ "--depth": depth } as CSSProperties}>
        {hasChildren ? (
          <button
            type="button"
            className="tree-toggle"
            aria-label={`${isOpen ? "Collapse" : "Expand"} ${node.name}`}
            aria-expanded={isOpen}
            onClick={() => onToggle(node.path)}
          >
            <Icon name={isOpen ? "chevron-down" : "chevron-right"} size={14} />
          </button>
        ) : (
          <span className="tree-spacer" aria-hidden="true" />
        )}
        <Link
          to={hrefFor(node.path)}
          className={`rail-link subject-link${active ? " active" : ""}`}
          aria-current={active ? "page" : undefined}
          onClick={onNavigate}
        >
          <span className="rail-label">{node.name}</span>
          {node.count != null && <span className="rail-count">{node.count}</span>}
        </Link>
      </div>
      {hasChildren && isOpen && (
        <ul className="subject-children">
          {node.children.map((child) => (
            <SubjectItem
              key={child.path}
              node={child}
              depth={depth + 1}
              activePath={activePath}
              expanded={expanded}
              onToggle={onToggle}
              hrefFor={hrefFor}
              onNavigate={onNavigate}
            />
          ))}
        </ul>
      )}
    </li>
  );
}

export function SubjectTree({ dirs, activePath, baseSearch, onNavigate }: SubjectTreeProps) {
  const tree = useMemo(() => buildSubjectTree(dirs), [dirs]);
  const [expanded, setExpanded] = useState<Set<string>>(
    () => new Set(subjectAncestors(activePath)),
  );

  useEffect(() => {
    if (!activePath) return;
    const ancestors = subjectAncestors(activePath);
    setExpanded((prev) => {
      if (ancestors.every((path) => prev.has(path))) return prev;
      const next = new Set(prev);
      for (const path of ancestors) next.add(path);
      return next;
    });
  }, [activePath]);

  const toggle = (path: string) => {
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });
  };

  const hrefFor = (path: string) =>
    libraryHref("/", baseSearch, { dir: path, selected: null });

  if (tree.length === 0) return <p className="rail-empty">No subjects yet</p>;

  return (
    <ul className="subject-tree">
      {tree.map((node) => (
        <SubjectItem
          key={node.path}
          node={node}
          depth={0}
          activePath={activePath}
          expanded={expanded}
          onToggle={toggle}
          hrefFor={hrefFor}
          onNavigate={onNavigate}
        />
      ))}
    </ul>
  );
}
