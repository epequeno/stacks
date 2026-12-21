import type { DocumentDetail } from "../types";

export interface DocumentAction {
  kind: "open" | "continue" | "missing";
  label: string;
}

export function documentAction(
  doc: Pick<DocumentDetail, "missing" | "read_state">,
): DocumentAction {
  if (doc.missing) return { kind: "missing", label: "File missing" };
  if (doc.read_state) {
    return { kind: "continue", label: `Continue on page ${doc.read_state.page}` };
  }
  return { kind: "open", label: "Open" };
}

export function readingProgressPercent(
  doc: Pick<DocumentDetail, "pages" | "read_state">,
): number | null {
  const page = doc.read_state?.page;
  if (!page || !doc.pages || doc.pages <= 0) return null;
  return Math.min(100, Math.max(0, (page / doc.pages) * 100));
}
