import type { BookFolderMapping, ChapterNote } from "../types";
import {
  validateBookFolderMapping,
  type ChapterInference,
} from "./chapters";

export interface ChapterRowDraft {
  first_page: string;
  last_page: string;
  filename: string;
}

export interface MappingDraft {
  vault: string;
  folder: string;
  rows: ChapterRowDraft[];
}

export function mappingToDraft(mapping: BookFolderMapping): MappingDraft {
  return {
    vault: mapping.vault,
    folder: mapping.folder,
    rows: mapping.chapters.map((chapter) => ({
      first_page: String(chapter.first_page),
      last_page: String(chapter.last_page),
      filename: chapter.filename,
    })),
  };
}

function parsePageInput(
  value: string,
  label: string,
  errors: string[],
): number | null {
  const trimmed = value.trim();
  if (!/^\d+$/.test(trimmed)) {
    errors.push(`${label} must be a positive whole number`);
    return null;
  }
  const number = Number(trimmed);
  if (!Number.isSafeInteger(number) || number < 1) {
    errors.push(`${label} must be a positive whole number`);
    return null;
  }
  return number;
}

export function rowDraftToChapter(
  row: ChapterRowDraft,
  pageCount?: number | null,
): { chapter: ChapterNote | null; errors: string[] } {
  const errors: string[] = [];
  const first = parsePageInput(row.first_page, "chapter first_page", errors);
  const last = parsePageInput(row.last_page, "chapter last_page", errors);
  if (first == null || last == null) {
    return { chapter: null, errors };
  }
  const chapter: ChapterNote = {
    first_page: first,
    last_page: last,
    filename: row.filename,
  };
  const validation = validateBookFolderMapping(
    { vault: "vault", folder: "folder", chapters: [chapter] },
    pageCount,
  );
  if (validation.length > 0) {
    return { chapter: null, errors: validation };
  }
  return { chapter, errors: [] };
}

export function draftToMapping(
  vault: string,
  folder: string,
  rows: ChapterRowDraft[],
  pageCount?: number | null,
): { mapping: BookFolderMapping | null; errors: string[] } {
  const errors: string[] = [];
  const chapters: ChapterNote[] = [];
  rows.forEach((row, index) => {
    const parsed = rowDraftToChapter(row, null);
    if (parsed.errors.length > 0 || !parsed.chapter) {
      for (const error of parsed.errors) {
        errors.push(`Chapter ${index + 1}: ${error}`);
      }
    } else {
      chapters.push(parsed.chapter);
    }
  });
  if (errors.length > 0) {
    return { mapping: null, errors };
  }
  const mapping: BookFolderMapping = { vault, folder, chapters };
  const validation = validateBookFolderMapping(mapping, pageCount);
  if (validation.length > 0) {
    return { mapping: null, errors: validation };
  }
  return { mapping, errors: [] };
}

export function chaptersFromInference(inference: ChapterInference): ChapterNote[] {
  const out: ChapterNote[] = [];
  for (const chapter of inference.chapters) {
    if (
      chapter.first_page != null &&
      chapter.last_page != null &&
      chapter.filename != null
    ) {
      out.push({
        first_page: chapter.first_page,
        last_page: chapter.last_page,
        filename: chapter.filename,
      });
    }
  }
  return out;
}

export function rowsFromInference(inference: ChapterInference): ChapterRowDraft[] {
  return chaptersFromInference(inference).map((chapter) => ({
    first_page: String(chapter.first_page),
    last_page: String(chapter.last_page),
    filename: chapter.filename,
  }));
}

export function defaultManualRow(page: number): ChapterRowDraft {
  const normalized = Number.isFinite(page) ? Math.max(1, Math.round(page)) : 1;
  return {
    first_page: String(normalized),
    last_page: String(normalized),
    filename: `Page ${normalized}.md`,
  };
}
