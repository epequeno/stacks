import type { DirCount } from "../types";

export interface SubjectNode {
  path: string;
  name: string;
  count: number | null;
  children: SubjectNode[];
}

function compareNodes(a: SubjectNode, b: SubjectNode): number {
  const byName = a.name.toLowerCase().localeCompare(b.name.toLowerCase());
  if (byName !== 0) return byName;
  return a.path < b.path ? -1 : a.path > b.path ? 1 : 0;
}

function sortTree(nodes: SubjectNode[]) {
  nodes.sort(compareNodes);
  for (const node of nodes) sortTree(node.children);
}

export function buildSubjectTree(dirs: DirCount[]): SubjectNode[] {
  const roots: SubjectNode[] = [];
  const byPath = new Map<string, SubjectNode>();

  const ensure = (parts: string[]): SubjectNode | null => {
    let siblings = roots;
    let current: SubjectNode | null = null;
    for (let i = 0; i < parts.length; i++) {
      const path = parts.slice(0, i + 1).join("/");
      let node = byPath.get(path);
      if (!node) {
        node = { path, name: parts[i], count: null, children: [] };
        byPath.set(path, node);
        siblings.push(node);
      }
      current = node;
      siblings = node.children;
    }
    return current;
  };

  for (const dir of dirs) {
    const parts = dir.path.split("/").filter(Boolean);
    const node = ensure(parts);
    if (node) node.count = dir.count;
  }

  sortTree(roots);
  return roots;
}

export function subjectAncestors(path: string): string[] {
  const parts = path.split("/").filter(Boolean);
  const out: string[] = [];
  for (let i = 1; i < parts.length; i++) out.push(parts.slice(0, i).join("/"));
  return out;
}
