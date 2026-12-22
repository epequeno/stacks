export interface ReaderTextSelection {
  page: number;
  text: string;
}

export function readerFocus(
  selection: ReaderTextSelection | null,
  page: number,
): { page: number; selected_text?: string } {
  const selected = selection?.text.trim();
  if (selection && selected) {
    return { page: selection.page, selected_text: selected };
  }
  return { page };
}

export function readerContextLabel(
  selection: ReaderTextSelection | null,
  page: number,
): string {
  const selected = selection?.text.trim();
  if (selection && selected) {
    return `Selected passage · page ${selection.page}`;
  }
  return `Page ${page}`;
}
