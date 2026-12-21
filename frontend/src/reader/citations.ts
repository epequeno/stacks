import type { Annotation, Quad } from "../types";
import { normalizeQuad } from "./coords";

export interface CitationPoint {
  x: number;
  y: number;
}

export interface CitationVisit {
  page: number;
  point: CitationPoint | null;
}

export interface ParsedCitationSearch {
  page: number | null;
  point: CitationPoint | null;
  error: string | null;
}

export function isValidCitationHash(hash: string): boolean {
  return /^[0-9a-f]{64}$/i.test(hash);
}

export function parseCitationSearch(search: string): ParsedCitationSearch {
  const params = new URLSearchParams(search.startsWith("?") ? search.slice(1) : search);
  const rawPage = params.get("page");
  const error = "This citation link has an invalid PDF page.";
  if (rawPage == null || !/^\d+$/.test(rawPage.trim())) {
    return { page: null, point: null, error };
  }
  const page = Number(rawPage);
  if (!Number.isSafeInteger(page) || page < 1) {
    return { page: null, point: null, error };
  }
  const rawX = params.get("x");
  const rawY = params.get("y");
  let point: CitationPoint | null = null;
  if (rawX != null && rawY != null && rawX.trim() !== "" && rawY.trim() !== "") {
    const x = Number(rawX);
    const y = Number(rawY);
    if (Number.isFinite(x) && Number.isFinite(y)) {
      point = { x, y };
    }
  }
  return { page, point, error: null };
}

export function validateCitationPage(
  page: number,
  pageCount: number | null,
): string | null {
  if (!Number.isInteger(page) || page < 1) {
    return "This citation link has an invalid PDF page.";
  }
  if (pageCount != null && page > pageCount) {
    return `Page ${page} is outside this edition (${pageCount} pages).`;
  }
  return null;
}

function finitePoint(x: number | null, y: number | null): CitationPoint | null {
  if (x == null || y == null || !Number.isFinite(x) || !Number.isFinite(y)) {
    return null;
  }
  return { x, y };
}

export function annotationCitation(
  annotation: Annotation,
): { page: number; point: CitationPoint | null } | null {
  if (!Number.isInteger(annotation.page) || annotation.page < 1) return null;
  let point: CitationPoint | null = null;
  if (annotation.quads && annotation.quads.length > 0) {
    const quad: Quad = annotation.quads[0];
    if (quad.length >= 4 && quad.slice(0, 4).every(Number.isFinite)) {
      const normalized = normalizeQuad(quad[0], quad[1], quad[2], quad[3]);
      point = finitePoint(normalized[0], normalized[3]);
    }
  }
  if (!point) {
    point = finitePoint(annotation.anchor_x, annotation.anchor_y);
  }
  return { page: annotation.page, point };
}

export function citationOriginForPort(
  port: number | null | undefined,
): string | null {
  if (port == null || !Number.isInteger(port) || port <= 0) return null;
  return `http://127.0.0.1:${port}`;
}

export function buildCitationPath(
  hash: string,
  page: number,
  point: CitationPoint | null,
): string {
  let path = `/read/by-hash/${hash}?page=${page}`;
  if (point && Number.isFinite(point.x) && Number.isFinite(point.y)) {
    path += `&x=${point.x}&y=${point.y}`;
  }
  return path;
}

export function buildCitationUrl(
  origin: string,
  hash: string,
  page: number,
  point: CitationPoint | null,
): string {
  return `${origin.replace(/\/+$/, "")}${buildCitationPath(hash, page, point)}`;
}

export function escapeMarkdownText(text: string): string {
  return text.replace(/[\\`*_{}\[\]()#+\-.!|>~<]/g, "\\$&");
}

export interface CitationMarkdownInput {
  quote: string;
  note?: string | null;
  includeNote: boolean;
  bookTitle: string;
  page: number;
  hash: string;
  origin: string;
  point: CitationPoint | null;
}

export function buildCitationMarkdown(input: CitationMarkdownInput): string {
  const quote = input.quote.replace(/\r\n?/g, "\n") || "Highlighted passage";
  const quoted = quote
    .split("\n")
    .map((line) => {
      if (line.length === 0) return ">";
      const escaped = escapeMarkdownText(line);
      return `> ${escaped}`;
    })
    .join("\n");
  const parts = [quoted];
  const note = input.note?.trim();
  if (input.includeNote && note) {
    parts.push(note);
  }
  const title = escapeMarkdownText(input.bookTitle.replace(/\r?\n/g, " "));
  const url = buildCitationUrl(input.origin, input.hash, input.page, input.point);
  parts.push(`[${title}, p. ${input.page}](${url})`);
  return parts.join("\n\n");
}
