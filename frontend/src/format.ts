import type { ActivityEvent, EventRow } from "./types";

export function errorMessage(e: unknown): string {
  if (e instanceof Error) return e.message;
  if (typeof e === "string") return e;
  return "Something went wrong";
}

export function filenameStem(path: string): string {
  const name = path.split("/").pop() ?? path;
  return name.replace(/\.[^.]+$/, "");
}

const FILE_EXTENSION_TITLE = /\.(pdf|djvu|djv|epub|mobi|azw3)$/i;
const UNTITLED_TITLE = /^(untitled|untitled document|unknown|unknown title)$/i;

function isBadPdfTitle(title: string): boolean {
  if (UNTITLED_TITLE.test(title) || FILE_EXTENSION_TITLE.test(title)) return true;
  const compact = title.replace(/[\s-]/g, "");
  return /^(?:\d{9}[\dX]|\d{13})$/i.test(compact);
}

export function displayTitle(title: string | null | undefined, path: string): string {
  const t = title?.trim();
  return t && t.length > 0 && !isBadPdfTitle(t) ? t : filenameStem(path);
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const units = ["KB", "MB", "GB"];
  let value = bytes / 1024;
  let i = 0;
  while (value >= 1024 && i < units.length - 1) {
    value /= 1024;
    i++;
  }
  return `${value >= 10 ? value.toFixed(0) : value.toFixed(1)} ${units[i]}`;
}

export function formatDate(ms: number): string {
  return new Date(ms).toLocaleDateString(undefined, {
    year: "numeric",
    month: "short",
    day: "numeric",
  });
}

export function formatDateTime(ms: number): string {
  return new Date(ms).toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export function formatFullDateTime(ms: number): string {
  return new Date(ms).toLocaleString(undefined, {
    year: "numeric",
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export function formatTime(ms: number): string {
  return new Date(ms).toLocaleTimeString(undefined, {
    hour: "2-digit",
    minute: "2-digit",
  });
}

export function dayKey(ms: number): string {
  const d = new Date(ms);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

export function dayHeading(key: string): string {
  const [y, m, d] = key.split("-").map(Number);
  const date = new Date(y, m - 1, d);
  const today = new Date();
  const todayKey = dayKey(today.getTime());
  const yesterdayKey = dayKey(today.getTime() - 86400_000);
  if (key === todayKey) return "Today";
  if (key === yesterdayKey) return "Yesterday";
  return date.toLocaleDateString(undefined, {
    weekday: "long",
    year: "numeric",
    month: "long",
    day: "numeric",
  });
}

export function groupByDay<T extends { ts_ms: number }>(
  events: T[],
): { key: string; events: T[] }[] {
  const groups: { key: string; events: T[] }[] = [];
  for (const ev of events) {
    const key = dayKey(ev.ts_ms);
    const last = groups[groups.length - 1];
    if (last && last.key === key) last.events.push(ev);
    else groups.push({ key, events: [ev] });
  }
  return groups;
}

export function kindLabel(kind: string): string {
  switch (kind) {
    case "added":
      return "Added";
    case "modified":
      return "Replaced";
    case "moved":
      return "Moved";
    case "deleted":
      return "Missing";
    case "opened":
      return "Opened";
    case "progress":
      return "Read";
    case "finished":
      return "Finished";
    default:
      return kind;
  }
}

export function eventDetailText(event: EventRow | ActivityEvent): string {
  const d = event.detail;
  if (!d) return "";
  if (event.kind === "moved") {
    const from = typeof d.from === "string" ? d.from : "?";
    const to = typeof d.to === "string" ? d.to : "?";
    return `from ${from} to ${to}`;
  }
  if (event.kind === "progress" && typeof d.page === "number") {
    return `page ${d.page}`;
  }
  if (event.kind === "modified" && typeof d.size === "number") {
    return `now ${formatBytes(d.size)}`;
  }
  return "";
}

export function dirLabel(path: string): string {
  return path.replace(/\//g, " › ");
}
