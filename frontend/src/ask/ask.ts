import type { AiModel, AiSource, AiTextIndexStatus } from "../types";

export const MAX_ASK_IMAGES = 4;
export const MAX_ASK_IMAGE_BYTES = 10 * 1024 * 1024;
const ACCEPTED_IMAGE_TYPES = ["image/png", "image/jpeg", "image/webp", "image/gif"];

export function extractCitationNumbers(text: string): number[] {
  const seen = new Set<number>();
  const numbers: number[] = [];
  for (const match of text.matchAll(/\[(\d+)\]/g)) {
    const value = Number(match[1]);
    if (!Number.isInteger(value) || value < 1 || seen.has(value)) continue;
    seen.add(value);
    numbers.push(value);
  }
  return numbers;
}

export function sourceHref(source: AiSource): string {
  return source.page != null && source.page > 0
    ? `/read/${source.doc_id}?page=${source.page}`
    : `/read/${source.doc_id}`;
}

export function visibleSources(text: string, sources: AiSource[]): AiSource[] {
  const cited = new Set(extractCitationNumbers(text));
  if (cited.size === 0) return sources.slice(0, 3);
  return sources.filter((source) => cited.has(source.n));
}

export function sourceMatchSummary(sources: AiSource[]): string {
  return sources.some((source) => (source.excerpt ?? "").trim().length > 0)
    ? "Matches combine PDF excerpts with catalog metadata and chapter outlines."
    : "Matches come from catalog metadata and chapter titles.";
}

export function textIndexProgress(status: AiTextIndexStatus | null | undefined): string | null {
  if (!status || status.total === 0) return null;
  if (status.pending > 0 || status.running) {
    return `Indexing PDF text: ${status.indexed} of ${status.total} books ready.`;
  }
  if (status.failed > 0) {
    return `${status.indexed} of ${status.total} books indexed; ${status.failed} failed.`;
  }
  return null;
}

export function formatModelLabel(models: AiModel[], modelId: string): string {
  return models.find((model) => model.id === modelId)?.name ?? modelId;
}

export function validateImageFile(
  file: { media_type: string; size: number },
  currentCount: number,
): string | null {
  if (currentCount >= MAX_ASK_IMAGES) {
    return `You can attach at most ${MAX_ASK_IMAGES} images.`;
  }
  if (!ACCEPTED_IMAGE_TYPES.includes(file.media_type)) {
    return "Use a PNG, JPEG, WebP or GIF image.";
  }
  if (file.size <= 0) return "That image is empty.";
  if (file.size > MAX_ASK_IMAGE_BYTES) return "Images must be 10 MB or smaller.";
  return null;
}
