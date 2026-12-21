 import { useState } from "react";
 import type { Annotation } from "../types";
 import { Icon } from "../catalog/Icon";

function annKindLabel(kind: Annotation["kind"]): string {
  if (kind === "highlight") return "Highlight";
  if (kind === "note") return "Note";
  return "Bookmark";
}

 export function NotesPanel({
   annotations,
   currentPage,
   onJump,
   onCreateNote,
   onDelete,
   onClose,
 }: {
   annotations: Annotation[];
   currentPage: number;
   onJump: (ann: Annotation) => void;
   onCreateNote: (page: number, text: string) => Promise<void>;
   onDelete: (id: number) => Promise<void>;
   onClose?: () => void;
 }) {
  const [draft, setDraft] = useState("");
  const [saving, setSaving] = useState(false);
  const sorted = [...annotations].sort(
    (a, b) => a.page - b.page || a.created_ms - b.created_ms,
  );

  const save = async () => {
    const text = draft.trim();
    if (!text) return;
    setSaving(true);
    try {
      await onCreateNote(currentPage, text);
      setDraft("");
    } finally {
      setSaving(false);
    }
  };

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
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            placeholder="Write a note for this page"
          />
        </label>
        <button
          type="button"
          className="btn btn-small"
          disabled={saving || draft.trim().length === 0}
          onClick={() => void save()}
        >
          {saving ? "Saving…" : "Save note"}
        </button>
      </div>
      {sorted.length === 0 ? (
        <p className="muted">Highlights, notes, and bookmarks appear here.</p>
      ) : (
        <ol className="annotation-list">
          {sorted.map((ann) => (
            <li key={ann.id}>
              <button type="button" className="ann-jump" onClick={() => onJump(ann)}>
                <span className="ann-meta">
                  <span className={`ann-kind kind-${ann.kind}`}>{annKindLabel(ann.kind)}</span>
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
                    (ann.kind === "highlight" ? "Highlighted passage" : "Untitled bookmark")}
                </span>
              </button>
              <button
                type="button"
                className="link-button ann-delete"
                onClick={() => void onDelete(ann.id)}
                aria-label={`Delete ${annKindLabel(ann.kind)} on page ${ann.page}`}
              >
                Delete
              </button>
            </li>
          ))}
        </ol>
      )}
    </aside>
  );
}
