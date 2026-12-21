import type { Annotation } from "../types";

export const HIGHLIGHT_COLORS = [
  "yellow",
  "green",
  "blue",
  "pink",
  "orange",
] as const;

export type NotesFilter = "all" | "highlights" | "notes" | "bookmarks";

export interface AnnotationFilterCounts {
  all: number;
  highlights: number;
  notes: number;
  bookmarks: number;
}

export function annotationFilterCounts(
  annotations: Annotation[],
): AnnotationFilterCounts {
  const counts: AnnotationFilterCounts = {
    all: annotations.length,
    highlights: 0,
    notes: 0,
    bookmarks: 0,
  };
  for (const annotation of annotations) {
    if (annotation.kind === "highlight") counts.highlights++;
    else if (annotation.kind === "note") counts.notes++;
    else if (annotation.kind === "bookmark") counts.bookmarks++;
  }
  return counts;
}

export function filterAnnotations(
  annotations: Annotation[],
  filter: NotesFilter,
): Annotation[] {
  if (filter === "all") return annotations;
  const kind =
    filter === "highlights"
      ? "highlight"
      : filter === "notes"
        ? "note"
        : "bookmark";
  return annotations.filter((annotation) => annotation.kind === kind);
}

export function sortAnnotations(annotations: Annotation[]): Annotation[] {
  return [...annotations].sort(
    (a, b) =>
      a.page - b.page || a.created_ms - b.created_ms || a.id - b.id,
  );
}

export function attachedNoteFor(
  highlight: Annotation,
  annotations: Annotation[],
): Annotation | undefined {
  if (highlight.kind !== "highlight") return undefined;
  return annotations.find(
    (annotation) =>
      annotation.kind === "note" && annotation.parent_id === highlight.id,
  );
}

export function jumpTarget(
  annotation: Annotation,
  annotations: Annotation[],
): Annotation {
  if (annotation.kind === "note" && annotation.parent_id != null) {
    const parent = annotations.find(
      (candidate) =>
        candidate.kind === "highlight" &&
        candidate.id === annotation.parent_id,
    );
    if (parent) return parent;
  }
  return annotation;
}
