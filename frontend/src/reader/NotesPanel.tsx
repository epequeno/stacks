import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import type { Annotation } from "../types";
import { Icon } from "../catalog/Icon";
import {
  HIGHLIGHT_COLORS,
  annotationFilterCounts,
  attachedNoteFor,
  filterAnnotations,
  sortAnnotations,
  type AnnotationFilterCounts,
  type NotesFilter,
} from "./annotations";
import { annotationCitation, buildCitationMarkdown } from "./citations";
import { copyText } from "./clipboard";

type SaveStatus = "idle" | "dirty" | "saving" | "saved" | "error";
type ConfirmEditorAction = "delete" | "detach" | null;

function annKindLabel(kind: Annotation["kind"]): string {
  if (kind === "highlight") return "Highlight";
  if (kind === "note") return "Note";
  return "Bookmark";
}

function statusText(status: SaveStatus): string {
  switch (status) {
    case "dirty":
      return "Unsaved changes";
    case "saving":
      return "Saving…";
    case "saved":
      return "Saved";
    case "error":
      return "Save failed — draft kept";
    default:
      return "";
  }
}

const FILTERS: {
  id: NotesFilter;
  label: string;
  countKey: keyof AnnotationFilterCounts;
}[] = [
  { id: "all", label: "All", countKey: "all" },
  { id: "highlights", label: "Highlights", countKey: "highlights" },
  { id: "notes", label: "Notes", countKey: "notes" },
  { id: "bookmarks", label: "Bookmarks", countKey: "bookmarks" },
];

export interface NotesPanelProps {
  annotations: Annotation[];
  currentPage: number;
  selectedId: number | null;
  docTitle: string;
  docHash: string;
  citationOrigin: string;
  onSelect: (id: number | null) => void;
  onJump: (ann: Annotation) => void;
  onReturnToPassage: (ann: Annotation) => void;
  onCreateNote: (page: number, text: string) => Promise<void>;
  onSaveAttachedNote: (highlight: Annotation, text: string) => Promise<void>;
  onUpdateText: (id: number, text: string) => Promise<void>;
  onRecolor: (id: number, color: string) => Promise<void>;
  onDelete: (id: number) => Promise<void>;
  onClose?: () => void;
}

export function NotesPanel({
  annotations,
  currentPage,
  selectedId,
  docTitle,
  docHash,
  citationOrigin,
  onSelect,
  onJump,
  onReturnToPassage,
  onCreateNote,
  onSaveAttachedNote,
  onUpdateText,
  onRecolor,
  onDelete,
  onClose,
}: NotesPanelProps) {
  const [filter, setFilter] = useState<NotesFilter>("all");
  const [noteDraft, setNoteDraft] = useState("");
  const [noteStatus, setNoteStatus] = useState<SaveStatus>("idle");
  const [editorDraft, setEditorDraft] = useState("");
  const [editorStatus, setEditorStatus] = useState<SaveStatus>("idle");
  const [confirmEditor, setConfirmEditor] = useState<ConfirmEditorAction>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<number | null>(null);
  const [copied, setCopied] = useState(false);
  const [includeNote, setIncludeNote] = useState(false);
  const [copiedMarkdown, setCopiedMarkdown] = useState(false);
  const [markdownFallback, setMarkdownFallback] = useState<string | null>(null);
  const markdownFallbackRef = useRef<HTMLTextAreaElement>(null);

  const counts = useMemo(() => annotationFilterCounts(annotations), [annotations]);
  const visible = useMemo(
    () => filterAnnotations(sortAnnotations(annotations), filter),
    [annotations, filter],
  );
  const selected = useMemo(
    () => annotations.find((annotation) => annotation.id === selectedId) ?? null,
    [annotations, selectedId],
  );
  const attachedNote = selected
    ? attachedNoteFor(selected, annotations)
    : undefined;
  const parentHighlight =
    selected?.kind === "note" && selected.parent_id != null
      ? annotations.find(
          (ann) => ann.kind === "highlight" && ann.id === selected.parent_id,
        )
      : undefined;

  const editorKey = selected?.id ?? null;
  useEffect(() => {
    if (!selected) {
      setEditorDraft("");
      setEditorStatus("idle");
      setConfirmEditor(null);
      setCopied(false);
      setIncludeNote(false);
      setCopiedMarkdown(false);
      setMarkdownFallback(null);
      return;
    }
    const seed =
      selected.kind === "highlight"
        ? attachedNoteFor(selected, annotations)?.text ?? ""
        : selected.text ?? "";
    setEditorDraft(seed);
    setEditorStatus("idle");
    setConfirmEditor(null);
    setCopied(false);
    setIncludeNote(false);
    setCopiedMarkdown(false);
    setMarkdownFallback(null);
    // Only reset drafts when a different annotation is selected; save results
    // must not overwrite a draft the user is still editing.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editorKey]);

  useEffect(() => {
    if (!markdownFallback) return;
    markdownFallbackRef.current?.focus();
    markdownFallbackRef.current?.select();
  }, [markdownFallback]);

  const saveNote = async () => {
    const text = noteDraft.trim();
    if (!text || noteStatus === "saving") return;
    setNoteStatus("saving");
    try {
      await onCreateNote(currentPage, text);
      setNoteDraft("");
      setNoteStatus("saved");
    } catch {
      setNoteStatus("error");
    }
  };

  const saveEditor = async () => {
    if (!selected || editorStatus === "saving") return;
    const text = editorDraft.trim();
    if (!text) return;
    if (selected.kind === "highlight") {
      if (text === (attachedNote?.text?.trim() ?? "")) return;
      setEditorStatus("saving");
      try {
        await onSaveAttachedNote(selected, text);
        setEditorStatus("saved");
      } catch {
        setEditorStatus("error");
      }
    } else {
      if (text === (selected.text?.trim() ?? "")) return;
      setEditorStatus("saving");
      try {
        await onUpdateText(selected.id, text);
        setEditorStatus("saved");
      } catch {
        setEditorStatus("error");
      }
    }
  };

  const cancelEditor = () => {
    if (!selected) return;
    const seed =
      selected.kind === "highlight"
        ? attachedNote?.text ?? ""
        : selected.text ?? "";
    setEditorDraft(seed);
    setEditorStatus("idle");
    setConfirmEditor(null);
    onSelect(null);
  };

  const handleEditorKey = (
    e: KeyboardEvent<HTMLTextAreaElement | HTMLInputElement>,
  ) => {
    if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
      e.preventDefault();
      void saveEditor();
      return;
    }
    if (e.key === "Escape") {
      e.preventDefault();
      cancelEditor();
    }
  };

  const recolor = async (color: string) => {
    if (!selected || selected.kind !== "highlight" || selected.color === color) {
      return;
    }
    setEditorStatus("saving");
    try {
      await onRecolor(selected.id, color);
      setEditorStatus("saved");
    } catch {
      setEditorStatus("error");
    }
  };

  const buildSelectedMarkdown = (): string | null => {
    if (!selected || selected.kind !== "highlight") return null;
    const citation = annotationCitation(selected);
    if (!citation) return null;
    return buildCitationMarkdown({
      quote: selected.text?.trim() || "Highlighted passage",
      note: attachedNote?.text ?? null,
      includeNote,
      bookTitle: docTitle,
      page: citation.page,
      hash: docHash,
      origin: citationOrigin,
      point: citation.point,
    });
  };

  const copyMarkdown = async () => {
    const markdown = buildSelectedMarkdown();
    if (!markdown) return;
    const ok = await copyText(markdown);
    if (ok) {
      setCopiedMarkdown(true);
      setMarkdownFallback(null);
    } else {
      setCopiedMarkdown(false);
      setMarkdownFallback(markdown);
    }
  };

  const copyEditorText = async () => {
    if (!selected?.text) return;
    setCopied(await copyText(selected.text));
  };

  const confirmEditorDelete = async () => {
    if (!selected) return;
    setEditorStatus("saving");
    try {
      await onDelete(selected.id);
      setConfirmEditor(null);
      onSelect(null);
    } catch {
      setEditorStatus("error");
      setConfirmEditor(null);
    }
  };

  const confirmDetachNote = async () => {
    if (!selected || !attachedNote) return;
    setEditorStatus("saving");
    try {
      await onDelete(attachedNote.id);
      setEditorDraft("");
      setEditorStatus("saved");
      setConfirmEditor(null);
    } catch {
      setEditorStatus("error");
      setConfirmEditor(null);
    }
  };

  const deleteFromList = async (id: number) => {
    setConfirmDeleteId(null);
    try {
      await onDelete(id);
    } catch {
      // Reader displays the action error; the row remains in the list.
    }
  };

  const editorSaveDisabled =
    editorStatus === "saving" ||
    editorDraft.trim().length === 0 ||
    (selected?.kind === "highlight"
      ? editorDraft.trim() === (attachedNote?.text?.trim() ?? "")
      : editorDraft.trim() === (selected?.text?.trim() ?? ""));

  return (
    <aside className="reader-panel notes-panel" aria-label="Notes and highlights">
      <div className="panel-head">
        <h2>Notes &amp; marks</h2>
        {onClose && (
          <button
            type="button"
            className="btn-quiet panel-close"
            aria-label="Close notes"
            onClick={onClose}
          >
            <Icon name="close" size={14} />
          </button>
        )}
      </div>

      <div className="note-form">
        <label>
          <span>New note on page {currentPage}</span>
          <textarea
            rows={3}
            value={noteDraft}
            onChange={(e) => {
              setNoteDraft(e.target.value);
              setNoteStatus("dirty");
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
                e.preventDefault();
                void saveNote();
              } else if (e.key === "Escape") {
                e.preventDefault();
                setNoteDraft("");
                setNoteStatus("idle");
              }
            }}
            placeholder="Short note for this page (long-form writing lives in Obsidian)"
          />
        </label>
        <div className="note-form-row">
          <button
            type="button"
            className="btn btn-small"
            disabled={noteStatus === "saving" || noteDraft.trim().length === 0}
            onClick={() => void saveNote()}
            aria-keyshortcuts="Control+Enter Meta+Enter"
          >
            {noteStatus === "saving" ? "Saving…" : "Save note"}
          </button>
          <span
            className={`save-status status-${noteStatus}`}
            role="status"
            aria-live="polite"
          >
            {statusText(noteStatus)}
          </span>
        </div>
      </div>

      <div className="notes-filters" role="group" aria-label="Filter notes and marks">
        {FILTERS.map((item) => (
          <button
            key={item.id}
            type="button"
            className={`filter-tab${filter === item.id ? " is-active" : ""}`}
            aria-pressed={filter === item.id}
            onClick={() => setFilter(item.id)}
          >
            {item.label} <span className="filter-count">{counts[item.countKey]}</span>
          </button>
        ))}
      </div>

      {selected && (
        <section
          className="mark-editor"
          aria-label={`Edit ${annKindLabel(selected.kind).toLowerCase()} on page ${selected.page}`}
        >
          <div className="mark-editor-head">
            <span className={`ann-kind kind-${selected.kind}`}>
              {annKindLabel(selected.kind)}
            </span>
            <span className="ann-page">p. {selected.page}</span>
            <button
              type="button"
              className="btn-quiet btn-small mark-return"
              onClick={() => onReturnToPassage(selected)}
            >
              Return to passage
            </button>
          </div>

          {selected.kind === "highlight" && (
            <>
              <blockquote className="mark-excerpt">
                {selected.text?.trim() || "Highlighted passage"}
              </blockquote>
              <div className="mark-editor-row">
                <div className="popover-row">
                  <span className="popover-label">Color</span>
                  {HIGHLIGHT_COLORS.map((color) => (
                    <button
                      key={color}
                      type="button"
                      className={`swatch swatch-${color}${selected.color === color ? " is-current" : ""}`}
                      aria-label={`Recolor ${color}`}
                      aria-pressed={selected.color === color}
                      title={color}
                      onClick={() => void recolor(color)}
                    />
                  ))}
                </div>
                <button
                  type="button"
                  className="btn-quiet btn-small"
                  onClick={() => void copyEditorText()}
                >
                  {copied ? "Copied" : "Copy excerpt"}
                </button>
              </div>
              <label className="mark-field">
                <span>Short note</span>
                <textarea
                  rows={3}
                  value={editorDraft}
                  onChange={(e) => {
                    setEditorDraft(e.target.value);
                    setEditorStatus("dirty");
                  }}
                  onKeyDown={handleEditorKey}
                  placeholder="Attach a short note (keep long-form writing in Obsidian)"
                />
              </label>
              <div className="mark-copy">
                <div className="mark-copy-head">
                  <h4>Copy as Markdown</h4>
                  <label className="mark-copy-check">
                    <input
                      type="checkbox"
                      checked={includeNote}
                      disabled={!attachedNote}
                      onChange={(e) => {
                        setIncludeNote(e.target.checked);
                        setCopiedMarkdown(false);
                        setMarkdownFallback(null);
                      }}
                    />
                    Include my note
                  </label>
                </div>
                <p className="chapter-hint">
                  Copies a snapshot for Obsidian. Later edits, clipboards and Obsidian
                  notes are not synchronized.
                </p>
                <button
                  type="button"
                  className="btn-quiet btn-small"
                  onClick={() => void copyMarkdown()}
                >
                  {copiedMarkdown ? "Copied" : "Copy Markdown"}
                </button>
                {markdownFallback && (
                  <label className="mark-field">
                    <span>Clipboard unavailable — select and copy the Markdown</span>
                    <textarea
                      ref={markdownFallbackRef}
                      readOnly
                      rows={7}
                      value={markdownFallback}
                      aria-label="Markdown to copy manually"
                    />
                  </label>
                )}
              </div>
            </>
          )}

          {selected.kind === "note" && (
            <>
              {parentHighlight && (
                <p className="mark-parent">
                  On highlight: “{parentHighlight.text?.slice(0, 140) || "Highlighted passage"}”
                </p>
              )}
              <label className="mark-field">
                <span>Note</span>
                <textarea
                  rows={4}
                  value={editorDraft}
                  onChange={(e) => {
                    setEditorDraft(e.target.value);
                    setEditorStatus("dirty");
                  }}
                  onKeyDown={handleEditorKey}
                  placeholder="Short note"
                />
              </label>
            </>
          )}

          {selected.kind === "bookmark" && (
            <label className="mark-field">
              <span>Bookmark label</span>
              <input
                value={editorDraft}
                onChange={(e) => {
                  setEditorDraft(e.target.value);
                  setEditorStatus("dirty");
                }}
                onKeyDown={handleEditorKey}
              />
            </label>
          )}

          <div className="mark-status-row">
            <span
              className={`save-status status-${editorStatus}`}
              role="status"
              aria-live="polite"
            >
              {statusText(editorStatus)}
            </span>
          </div>

          {confirmEditor ? (
            <div className="confirm-row" role="group" aria-label="Confirm deletion">
              <span>
                {confirmEditor === "detach"
                  ? "Remove the attached note? The highlight stays."
                  : selected.kind === "highlight"
                    ? "Delete this highlight? Its attached note will be kept."
                    : `Delete this ${annKindLabel(selected.kind).toLowerCase()}?`}
              </span>
              <button
                type="button"
                className="btn btn-small btn-danger"
                onClick={() =>
                  void (confirmEditor === "detach"
                    ? confirmDetachNote()
                    : confirmEditorDelete())
                }
              >
                Confirm
              </button>
              <button
                type="button"
                className="btn-quiet btn-small"
                onClick={() => setConfirmEditor(null)}
              >
                Cancel
              </button>
            </div>
          ) : (
            <div className="mark-actions">
              {selected.kind === "highlight" ? (
                <>
                  <button
                    type="button"
                    className="btn btn-small"
                    disabled={editorSaveDisabled}
                    onClick={() => void saveEditor()}
                    aria-keyshortcuts="Control+Enter Meta+Enter"
                  >
                    Save note
                  </button>
                  {attachedNote && (
                    <button
                      type="button"
                      className="btn-quiet btn-small"
                      onClick={() => setConfirmEditor("detach")}
                    >
                      Remove note
                    </button>
                  )}
                  <button
                    type="button"
                    className="btn-quiet btn-small btn-danger-text"
                    onClick={() => setConfirmEditor("delete")}
                  >
                    Delete highlight
                  </button>
                </>
              ) : (
                <>
                  <button
                    type="button"
                    className="btn btn-small"
                    disabled={editorSaveDisabled}
                    onClick={() => void saveEditor()}
                    aria-keyshortcuts="Control+Enter Meta+Enter"
                  >
                    Save
                  </button>
                  <button
                    type="button"
                    className="btn-quiet btn-small btn-danger-text"
                    onClick={() => setConfirmEditor("delete")}
                  >
                    Delete
                  </button>
                </>
              )}
              <button
                type="button"
                className="btn-quiet btn-small"
                onClick={cancelEditor}
                aria-keyshortcuts="Escape"
              >
                Cancel
              </button>
            </div>
          )}
        </section>
      )}

      {visible.length === 0 ? (
        <p className="muted panel-empty">
          {annotations.length === 0
            ? "Highlights, notes, and bookmarks appear here."
            : `No ${filter === "all" ? "marks" : filter} yet.`}
        </p>
      ) : (
        <ol className="annotation-list">
          {visible.map((ann) => {
            const linkedNote =
              ann.kind === "highlight" ? attachedNoteFor(ann, annotations) : undefined;
            const parent =
              ann.kind === "note" && ann.parent_id != null
                ? annotations.find(
                    (candidate) =>
                      candidate.kind === "highlight" &&
                      candidate.id === ann.parent_id,
                  )
                : undefined;
            return (
              <li
                key={ann.id}
                className={selectedId === ann.id ? "is-selected" : undefined}
              >
                <button
                  type="button"
                  className="ann-jump"
                  onClick={() => {
                    onSelect(ann.id);
                    onJump(ann);
                  }}
                >
                  <span className="ann-meta">
                    <span className={`ann-kind kind-${ann.kind}`}>
                      {annKindLabel(ann.kind)}
                    </span>
                    <span className="ann-page">p. {ann.page}</span>
                    {ann.kind === "highlight" && (
                      <span
                        className={`swatch-dot swatch-${ann.color ?? "yellow"}`}
                        aria-label={`${ann.color ?? "yellow"} highlight`}
                      />
                    )}
                  </span>
                  <span className="ann-text">
                    {ann.text?.trim() ||
                      (ann.kind === "highlight"
                        ? "Highlighted passage"
                        : "Untitled bookmark")}
                  </span>
                  {linkedNote && (
                    <span className="ann-attached">
                      Note: {linkedNote.text?.trim() || "Untitled note"}
                    </span>
                  )}
                  {parent && (
                    <span className="ann-attached">
                      On highlight: “{parent.text?.slice(0, 80) || "Highlighted passage"}”
                    </span>
                  )}
                </button>
                {confirmDeleteId === ann.id ? (
                  <span className="ann-confirm" role="group" aria-label="Confirm delete">
                    <button
                      type="button"
                      className="btn btn-small btn-danger"
                      onClick={() => void deleteFromList(ann.id)}
                    >
                      Confirm
                    </button>
                    <button
                      type="button"
                      className="btn-quiet btn-small"
                      onClick={() => setConfirmDeleteId(null)}
                    >
                      Cancel
                    </button>
                  </span>
                ) : (
                  <button
                    type="button"
                    className="link-button ann-delete"
                    onClick={() => setConfirmDeleteId(ann.id)}
                    aria-label={`Delete ${annKindLabel(ann.kind)} on page ${ann.page}`}
                  >
                    Delete
                  </button>
                )}
              </li>
            );
          })}
        </ol>
      )}
    </aside>
  );
}
