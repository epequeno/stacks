import { flattenToc, type TocEntry } from "../reader/toc";
import type { BookFolderMapping, ChapterNote } from "../types";

export interface ChapterLevelOption {
  depth: number;
  total: number;
  withPage: number;
  titles: string[];
}

export interface ChapterCandidate {
  id: string;
  title: string;
  depth: number;
  first_page: number | null;
  last_page: number | null;
  filename: string | null;
}

export interface ChapterInference {
  status: "ok" | "needs-level" | "needs-manual";
  depth: number | null;
  levels: ChapterLevelOption[];
  chapters: ChapterCandidate[];
  reason: string | null;
}

export interface ChapterTargetOverride {
  filename: string;
  contextKey: string;
}

export interface ChapterTargetContext {
  visiblePage: number;
  selectedMarkPage?: number | null;
  override?: ChapterTargetOverride | null;
}

export interface ChapterTarget {
  chapter: ChapterNote | null;
  page: number;
  source: "override" | "mark" | "page" | "unmapped";
  manual: boolean;
}

export interface PageRange {
  first_page: number;
  last_page: number;
}

export interface ReconciledChapterMapping {
  mapping: BookFolderMapping | null;
  requiresReview: boolean;
  conflicts: string[];
}

export function chapterLevels(entries: TocEntry[]): ChapterLevelOption[] {
  const flat = flattenToc(entries);
  const depths = [...new Set(flat.map((entry) => entry.depth))].sort((a, b) => a - b);
  return depths.map((depth) => {
    const atDepth = flat.filter((entry) => entry.depth === depth);
    return {
      depth,
      total: atDepth.length,
      withPage: atDepth.filter((entry) => entry.page != null).length,
      titles: atDepth.slice(0, 4).map((entry) => entry.title),
    };
  });
}

export function suggestChapterDepth(entries: TocEntry[]): number | null {
  if (entries.length === 0) return null;
  const flat = flattenToc(entries);
  const topHasPage = entries.some((entry) => entry.page != null);
  if (!topHasPage) return null;
  const deeperHasPage = flat.some((entry) => entry.depth > 0 && entry.page != null);
  // If every top-level entry is a container with valid descendants, parts and
  // chapters are both plausible levels. Require an explicit level choice.
  if (deeperHasPage && entries.every((entry) => entry.children.length > 0)) return null;
  return 0;
}

function parseHeading(title: string): { number: number | null; text: string } {
  let text = title.trim();
  let number: number | null = null;
  const chapterPrefix = text.match(
    /^(?:chapter|ch\.?)\s+0*(\d+)\b[\s.:\-–—)]*/i,
  );
  if (chapterPrefix) {
    number = Number(chapterPrefix[1]);
    text = text.slice(chapterPrefix[0].length).trim();
  } else {
    const leading = text.match(/^0*(\d+)(?:\.\d+)*\b[\s.:\-–—)]*/);
    if (leading) {
      number = Number(leading[1]);
      text = text.slice(leading[0].length).trim();
    }
  }
  if (number != null) {
    const repeated = new RegExp(`^0*${number}\\b[\\s.:\\-–—)]*`, "i");
    while (repeated.test(text)) text = text.replace(repeated, "").trim();
  }
  return { number, text };
}

function cleanFilenameTitle(text: string): string {
  return text
    .replace(/(?:\.md)+$/i, "")
    .replace(/[\u0000-\u001f\u007f-\u009f]/g, " ")
    .replace(/[\\/:*?"<>|]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/[. ]+$/g, "");
}

export function suggestChapterFilename(
  title: string,
  fallbackNumber?: number | null,
): string | null {
  if (!title.trim()) return null;
  const parsed = parseHeading(title);
  const number = parsed.number ?? fallbackNumber ?? null;
  if (number == null || !Number.isInteger(number) || number < 1) return null;
  const cleaned = cleanFilenameTitle(parsed.text);
  if (!cleaned) return null;
  return `${String(number).padStart(2, "0")} - ${cleaned}.md`;
}

export function inferChapters(
  entries: TocEntry[],
  pageCount: number,
  depth?: number,
): ChapterInference {
  const levels = chapterLevels(entries);
  if (entries.length === 0) {
    return {
      status: "needs-manual",
      depth: null,
      levels,
      chapters: [],
      reason: "No outline entries; enter chapter ranges manually.",
    };
  }
  let chosen = depth ?? null;
  if (chosen == null) {
    chosen = suggestChapterDepth(entries);
    if (chosen == null) {
      const hasAnyPage = levels.some((level) => level.withPage > 0);
      return {
        status: hasAnyPage ? "needs-level" : "needs-manual",
        depth: null,
        levels,
        chapters: [],
        reason: hasAnyPage
          ? "Outline has multiple possible chapter levels; choose a level or enter ranges."
          : "Outline has no page destinations; enter chapter ranges manually.",
      };
    }
  }
  const flat = flattenToc(entries);
  const levelEntries = flat.filter((entry) => entry.depth === chosen);
  if (levelEntries.length === 0) {
    return {
      status: "needs-manual",
      depth: chosen,
      levels,
      chapters: [],
      reason: `No outline entries at depth ${chosen}.`,
    };
  }

  const issues: string[] = [];
  const chapters: ChapterCandidate[] = levelEntries.map((entry, index) => {
    const page = entry.page;
    let first: number | null = null;
    if (page == null) {
      issues.push(`Unresolved outline page for "${entry.title}".`);
    } else if (!Number.isInteger(page) || page < 1 || page > pageCount) {
      issues.push(`Invalid outline page ${page} for "${entry.title}".`);
    } else {
      first = page;
    }

    let last: number | null = null;
    if (first != null) {
      const next = levelEntries[index + 1];
      if (!next) {
        last = pageCount;
      } else if (next.page == null) {
        issues.push(`Missing boundary after "${entry.title}"; pages are left unmapped.`);
      } else if (!Number.isInteger(next.page) || next.page < 1 || next.page > pageCount) {
        issues.push(`Invalid outline page ${next.page} for "${next.title}".`);
      } else if (next.page === first) {
        issues.push(`Duplicate outline destination on page ${first}.`);
      } else if (next.page < first) {
        issues.push(
          `Outline page order is contradictory at "${next.title}" (${next.page} after ${first}).`,
        );
      } else {
        last = next.page - 1;
      }
    }

    const filename = suggestChapterFilename(entry.title, index + 1);
    if (!filename) {
      issues.push(`Empty chapter filename for "${entry.title || "untitled"}".`);
    }
    return {
      id: entry.id,
      title: entry.title,
      depth: chosen,
      first_page: first,
      last_page: last,
      filename,
    };
  });

  const byStart = new Map<number, number>();
  for (const chapter of chapters) {
    if (chapter.first_page == null) continue;
    byStart.set(chapter.first_page, (byStart.get(chapter.first_page) ?? 0) + 1);
  }
  for (const [page, count] of byStart) {
    if (count > 1 && !issues.some((issue) => issue.includes(`destination on page ${page}`))) {
      issues.push(`Duplicate outline destination on page ${page}.`);
    }
  }

  const byFilename = new Map<string, number>();
  for (const chapter of chapters) {
    if (!chapter.filename) continue;
    byFilename.set(chapter.filename, (byFilename.get(chapter.filename) ?? 0) + 1);
  }
  for (const [filename, count] of byFilename) {
    if (count > 1) {
      issues.push(`Duplicate suggested filename "${filename}".`);
    }
  }

  if (issues.length > 0) {
    return {
      status: "needs-manual",
      depth: chosen,
      levels,
      chapters,
      reason: issues.join(" "),
    };
  }
  return {
    status: "ok",
    depth: chosen,
    levels,
    chapters,
    reason: null,
  };
}

export function chapterForPage(
  chapters: ChapterNote[],
  page: number,
): ChapterNote | null {
  return (
    chapters.find(
      (chapter) => page >= chapter.first_page && page <= chapter.last_page,
    ) ?? null
  );
}

export function handoffContextKey(
  visiblePage: number,
  selectedMarkPage?: number | null,
): string {
  return `${visiblePage}:${selectedMarkPage ?? "none"}`;
}

export function chooseChapterTarget(
  chapters: ChapterNote[],
  context: ChapterTargetContext,
): ChapterTarget {
  const selectedMarkPage = context.selectedMarkPage ?? null;
  const page = selectedMarkPage ?? context.visiblePage;
  const key = handoffContextKey(context.visiblePage, selectedMarkPage);
  const override = context.override;
  if (override && override.contextKey === key) {
    const overrideChapter = chapters.find(
      (chapter) => chapter.filename === override.filename,
    );
    if (overrideChapter) {
      return { chapter: overrideChapter, page, source: "override", manual: false };
    }
  }
  const chapter = chapterForPage(chapters, page);
  if (!chapter) {
    return { chapter: null, page, source: "unmapped", manual: true };
  }
  return {
    chapter,
    page,
    source: selectedMarkPage != null ? "mark" : "page",
    manual: false,
  };
}

export function unmappedPageRanges(
  chapters: ChapterNote[],
  pageCount: number,
): PageRange[] {
  const sorted = [...chapters].sort((a, b) => a.first_page - b.first_page);
  const ranges: PageRange[] = [];
  let cursor = 1;
  for (const chapter of sorted) {
    if (chapter.first_page > cursor) {
      ranges.push({
        first_page: cursor,
        last_page: Math.min(pageCount, chapter.first_page - 1),
      });
    }
    cursor = Math.max(cursor, chapter.last_page + 1);
    if (cursor > pageCount) break;
  }
  if (cursor <= pageCount) {
    ranges.push({ first_page: cursor, last_page: pageCount });
  }
  return ranges.filter((range) => range.first_page <= range.last_page);
}

export function proposedChapterPath(
  vault: string,
  folder: string,
  filename: string,
): string {
  return `${vault}/${folder}/${filename}`;
}

function hasControlChars(value: string): boolean {
  return /[\u0000-\u001f\u007f-\u009f]/.test(value);
}

function validateVault(vault: string): string | null {
  if (!vault.trim()) return "vault must be nonempty";
  if (vault === "." || vault === "..") return "vault must not be a dot segment";
  if (
    vault.includes("/") ||
    vault.includes("\\") ||
    hasControlChars(vault)
  ) {
    return "vault must not contain path separators or control characters";
  }
  return null;
}

function validateFolder(folder: string): string | null {
  if (!folder.trim()) return "folder must be nonempty";
  if (folder.includes("\\") || hasControlChars(folder)) {
    return "folder must not contain backslashes or control characters";
  }
  const segments = folder.split("/");
  if (segments.some((segment) => !segment.trim())) {
    return "folder must not contain empty segments";
  }
  if (segments.some((segment) => segment === "." || segment === "..")) {
    return "folder must not contain dot or parent segments";
  }
  return null;
}

function validateChapterFilename(filename: string): string | null {
  if (!filename.trim()) return "chapter filename must be nonempty";
  if (
    filename.includes("/") ||
    filename.includes("\\") ||
    hasControlChars(filename)
  ) {
    return `chapter filename must not contain path separators or control characters: ${filename}`;
  }
  if (!filename.endsWith(".md")) {
    return `chapter filename must end with .md: ${filename}`;
  }
  const stem = filename.slice(0, -3);
  if (!stem.trim() || stem === "." || stem === "..") {
    return `chapter filename must have a name before .md: ${filename}`;
  }
  return null;
}

export function validateBookFolderMapping(
  mapping: BookFolderMapping,
  pageCount?: number | null,
): string[] {
  const errors: string[] = [];
  const vaultError = validateVault(mapping.vault);
  if (vaultError) errors.push(vaultError);
  const folderError = validateFolder(mapping.folder);
  if (folderError) errors.push(folderError);

  const sorted = [...mapping.chapters].sort(
    (a, b) => a.first_page - b.first_page,
  );
  const filenames = new Set<string>();
  let previous: ChapterNote | null = null;

  for (const chapter of sorted) {
    const filenameError = validateChapterFilename(chapter.filename);
    if (filenameError) errors.push(filenameError);
    if (filenames.has(chapter.filename)) {
      errors.push(`duplicate chapter filename: ${chapter.filename}`);
    }
    filenames.add(chapter.filename);

    if (!Number.isInteger(chapter.first_page) || chapter.first_page < 1) {
      errors.push(
        `chapter first_page must be a positive integer: ${chapter.first_page}`,
      );
      previous = null;
      continue;
    }
    if (!Number.isInteger(chapter.last_page) || chapter.last_page < chapter.first_page) {
      errors.push(
        `chapter last_page must not precede first_page: ${chapter.last_page}`,
      );
      previous = null;
      continue;
    }
    if (
      pageCount != null &&
      Number.isFinite(pageCount) &&
      chapter.last_page > pageCount
    ) {
      errors.push(
        `chapter range ${chapter.first_page}–${chapter.last_page} exceeds PDF page count ${pageCount}`,
      );
    }
    if (previous) {
      if (chapter.first_page === previous.first_page) {
        errors.push(`duplicate chapter start page: ${chapter.first_page}`);
        previous = chapter;
        continue;
      }
      if (chapter.first_page <= previous.last_page) {
        errors.push(
          `chapter ranges overlap: ${previous.first_page}–${previous.last_page} and ${chapter.first_page}–${chapter.last_page}`,
        );
      }
    }
    previous = chapter;
  }
  return errors;
}

function normalizedMapping(mapping: BookFolderMapping): string {
  return JSON.stringify({
    vault: mapping.vault,
    folder: mapping.folder,
    chapters: [...mapping.chapters]
      .sort((a, b) => a.first_page - b.first_page)
      .map((chapter) => [
        chapter.first_page,
        chapter.last_page,
        chapter.filename,
      ]),
  });
}

export function reconcileChapterMapping(
  saved: BookFolderMapping | null,
  inferred: BookFolderMapping | null,
): ReconciledChapterMapping {
  if (!saved) {
    return { mapping: inferred, requiresReview: false, conflicts: [] };
  }
  if (!inferred) {
    return { mapping: saved, requiresReview: false, conflicts: [] };
  }
  if (normalizedMapping(saved) === normalizedMapping(inferred)) {
    return { mapping: saved, requiresReview: false, conflicts: [] };
  }
  return {
    mapping: saved,
    requiresReview: true,
    conflicts: [
      "The current outline inference differs from the saved chapter mapping.",
    ],
  };
}
