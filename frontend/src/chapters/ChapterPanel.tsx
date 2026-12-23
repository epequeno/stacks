import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { Icon } from "../catalog/Icon";
import { errorMessage } from "../format";
import { jumpTarget, sortAnnotations } from "../reader/annotations";
import { copyText } from "../reader/clipboard";
import type { TocEntry } from "../reader/toc";
import type { Annotation, BookFolderMapping } from "../types";
import {
  chapterForPage,
  chooseChapterTarget,
  handoffContextKey,
  inferChapters,
  reconcileChapterMapping,
  unmappedPageRanges,
  validateBookFolderMapping,
  type ChapterInference,
  type ChapterTargetOverride,
} from "./chapters";
import {
  chaptersFromInference,
  defaultManualRow,
  draftToMapping,
  mappingToDraft,
  rowDraftToChapter,
  rowsFromInference,
  type ChapterRowDraft,
} from "./draft";
import {
  buildObsidianNewUri,
  buildObsidianOpenUri,
  obsidianDestinationPath,
} from "./obsidian";

interface ChapterPanelProps {
  mapping: BookFolderMapping | null;
  toc: TocEntry[];
  tocReady: boolean;
  pageCount: number;
  currentPage: number;
  selectedAnnotation: Annotation | null;
  annotations: Annotation[];
  onSaveMapping: (mapping: BookFolderMapping) => Promise<BookFolderMapping>;
  onUnlink: () => Promise<void>;
  onJumpToAnnotation: (ann: Annotation) => void;
  onShowNotes: () => void;
  onClose: () => void;
}

function kindLabel(kind: Annotation["kind"]): string {
  if (kind === "highlight") return "Highlight";
  if (kind === "note") return "Note";
  return "Bookmark";
}

function rowCoversPage(row: ChapterRowDraft, page: number): boolean {
  if (!/^\d+$/.test(row.first_page.trim()) || !/^\d+$/.test(row.last_page.trim())) {
    return false;
  }
  const first = Number(row.first_page);
  const last = Number(row.last_page);
  return first <= page && page <= last;
}

function sourceLabel(source: "override" | "mark" | "page" | "unmapped", page: number): string {
  if (source === "override") return "Manual choice for this view";
  if (source === "mark") return `Selected mark — page ${page}`;
  if (source === "page") return `Visible page ${page}`;
  return `Page ${page} is not mapped`;
}

function errorList(errors: string[], className = "chapter-errors") {
  if (errors.length === 0) return null;
  return (
    <ul className={className} role="alert">
      {errors.map((error, index) => (
        <li key={`${index}-${error}`}>{error}</li>
      ))}
    </ul>
  );
}

export function ChapterPanel({
  mapping,
  toc,
  tocReady,
  pageCount,
  currentPage,
  selectedAnnotation,
  annotations,
  onSaveMapping,
  onUnlink,
  onJumpToAnnotation,
  onShowNotes,
  onClose,
}: ChapterPanelProps) {
  const [editing, setEditing] = useState(false);
  const [vaultDraft, setVaultDraft] = useState("");
  const [folderDraft, setFolderDraft] = useState("");
  const [rows, setRows] = useState<ChapterRowDraft[]>([]);
  const [selectedDepth, setSelectedDepth] = useState<number | undefined>(undefined);
  const [inferenceNotice, setInferenceNotice] = useState<string | null>(null);
  const [formErrors, setFormErrors] = useState<string[]>([]);
  const [saveState, setSaveState] = useState<"idle" | "saving" | "saved" | "error">("idle");
  const [savedMessage, setSavedMessage] = useState<string | null>(null);
  const [unlinkConfirm, setUnlinkConfirm] = useState(false);
  const [override, setOverride] = useState<ChapterTargetOverride | null>(null);
  const [createConfirm, setCreateConfirm] = useState(false);
  const [copiedDestination, setCopiedDestination] = useState(false);
  const [manualDraft, setManualDraft] = useState<ChapterRowDraft>(() => defaultManualRow(currentPage));
  const [manualErrors, setManualErrors] = useState<string[]>([]);
  const [manualSaving, setManualSaving] = useState(false);
  const rowsInitializedRef = useRef(false);

  const selectedMarkPage = selectedAnnotation
    ? jumpTarget(selectedAnnotation, annotations).page
    : null;
  const contextKey = handoffContextKey(currentPage, selectedMarkPage);

  useEffect(() => {
    setOverride((current) =>
      current && current.contextKey !== contextKey ? null : current,
    );
    setCreateConfirm(false);
    setCopiedDestination(false);
  }, [contextKey]);

  useEffect(() => {
    setManualDraft(defaultManualRow(currentPage));
    setManualErrors([]);
  }, [currentPage]);

  const inference = useMemo<ChapterInference>(() => {
    if (!tocReady || pageCount <= 0) {
      return {
        status: "needs-manual",
        depth: null,
        levels: [],
        chapters: [],
        reason: "Waiting for the PDF outline.",
      };
    }
    return inferChapters(toc, pageCount, selectedDepth);
  }, [toc, tocReady, pageCount, selectedDepth]);

  useEffect(() => {
    if (
      !editing ||
      mapping ||
      rowsInitializedRef.current ||
      !tocReady ||
      pageCount <= 0
    ) {
      return;
    }
    setRows(rowsFromInference(inference));
    setInferenceNotice(inference.status === "ok" ? null : inference.reason);
    rowsInitializedRef.current = true;
  }, [editing, mapping, tocReady, pageCount, inference]);

  const target = mapping
    ? chooseChapterTarget(mapping.chapters, {
        visiblePage: currentPage,
        selectedMarkPage,
        override,
      })
    : null;
  const destinationPath =
    mapping && target?.chapter
      ? obsidianDestinationPath(mapping.vault, mapping.folder, target.chapter.filename)
      : null;
  const openUri =
    mapping && target?.chapter
      ? buildObsidianOpenUri(mapping.vault, mapping.folder, target.chapter.filename)
      : null;
  const newUri =
    mapping && target?.chapter
      ? buildObsidianNewUri(mapping.vault, mapping.folder, target.chapter.filename)
      : null;

  useEffect(() => {
    setCreateConfirm(false);
    setCopiedDestination(false);
  }, [destinationPath]);

  const existingConflict = useMemo(() => {
    if (!mapping || !tocReady || pageCount <= 0 || inference.status !== "ok") {
      return null;
    }
    const inferredMapping: BookFolderMapping = {
      vault: mapping.vault,
      folder: mapping.folder,
      chapters: chaptersFromInference(inference),
    };
    return reconcileChapterMapping(mapping, inferredMapping);
  }, [mapping, tocReady, pageCount, inference]);

  const needsManualPage =
    mapping != null && pageCount > 0 && chapterForPage(mapping.chapters, currentPage) == null;

  const localMarks = useMemo(() => sortAnnotations(annotations), [annotations]);
  const visibleLocalMarks = localMarks.slice(0, 8);

  const openSetup = () => {
    setFormErrors([]);
    setSaveState("idle");
    setUnlinkConfirm(false);
    setSavedMessage(null);
    setInferenceNotice(null);
    setSelectedDepth(undefined);
    setEditing(true);
    if (mapping) {
      const draft = mappingToDraft(mapping);
      setVaultDraft(draft.vault);
      setFolderDraft(draft.folder);
      setRows(draft.rows);
      rowsInitializedRef.current = true;
    } else {
      setVaultDraft("");
      setFolderDraft("");
      setRows([]);
      rowsInitializedRef.current = false;
    }
  };

  const cancelEdit = () => {
    setEditing(false);
    setFormErrors([]);
    setSaveState("idle");
    setInferenceNotice(null);
    setUnlinkConfirm(false);
  };

  const handleLevelChange = (value: string) => {
    if (!value) return;
    const depth = Number(value);
    setSelectedDepth(depth);
    const next = inferChapters(toc, pageCount, depth);
    setRows(rowsFromInference(next));
    setInferenceNotice(next.status === "ok" ? null : next.reason);
    rowsInitializedRef.current = true;
    setFormErrors([]);
  };

  const updateRow = (index: number, field: keyof ChapterRowDraft, value: string) => {
    setRows((current) =>
      current.map((row, rowIndex) =>
        rowIndex === index ? { ...row, [field]: value } : row,
      ),
    );
    setFormErrors([]);
  };

  const removeRow = (index: number) => {
    setRows((current) => current.filter((_, rowIndex) => rowIndex !== index));
    setFormErrors([]);
  };

  const addPreviewRow = () => {
    setRows((current) => [...current, defaultManualRow(currentPage)]);
    rowsInitializedRef.current = true;
    setFormErrors([]);
  };

  const previewChapters = rows
    .map((row) => rowDraftToChapter(row, null).chapter)
    .filter((chapter): chapter is NonNullable<typeof chapter> => chapter != null);
  const gaps = pageCount > 0 ? unmappedPageRanges(previewChapters, pageCount) : [];
  const currentCoveredInDraft = rows.some((row) => rowCoversPage(row, currentPage));
  const targetPage = selectedMarkPage ?? currentPage;

  const addManualToPreview = () => {
    const parsed = rowDraftToChapter(
      manualDraft,
      pageCount > 0 ? pageCount : null,
    );
    if (parsed.errors.length > 0 || !parsed.chapter) {
      setManualErrors(parsed.errors);
      return;
    }
    const candidate = {
      vault: "vault",
      folder: "folder",
      chapters: [...previewChapters, parsed.chapter],
    };
    const validation = validateBookFolderMapping(
      candidate,
      pageCount > 0 ? pageCount : null,
    );
    if (validation.length > 0) {
      setManualErrors(validation);
      return;
    }
    const newChapter = parsed.chapter;
    setRows((current) => [
      ...current,
      {
        first_page: String(newChapter.first_page),
        last_page: String(newChapter.last_page),
        filename: newChapter.filename,
      },
    ]);
    setManualErrors([]);
    setFormErrors([]);
    rowsInitializedRef.current = true;
  };

  const handleSave = async (event: FormEvent) => {
    event.preventDefault();
    if (saveState === "saving") return;
    const result = draftToMapping(
      vaultDraft,
      folderDraft,
      rows,
      pageCount > 0 ? pageCount : null,
    );
    if (result.errors.length > 0 || !result.mapping) {
      setFormErrors(result.errors);
      setSaveState("idle");
      return;
    }
    setSaveState("saving");
    setFormErrors([]);
    try {
      const saved = await onSaveMapping(result.mapping);
      const draft = mappingToDraft(saved);
      setVaultDraft(draft.vault);
      setFolderDraft(draft.folder);
      setRows(draft.rows);
      setEditing(false);
      setSaveState("saved");
      setSavedMessage("Folder link saved in Stacks. No files were created.");
      setOverride(null);
      setCreateConfirm(false);
    } catch (error) {
      setSaveState("error");
      setFormErrors([errorMessage(error)]);
    }
  };

  const handleUnlink = async () => {
    if (saveState === "saving") return;
    setSaveState("saving");
    setFormErrors([]);
    try {
      await onUnlink();
      setUnlinkConfirm(false);
      setEditing(false);
      setVaultDraft("");
      setFolderDraft("");
      setRows([]);
      setSaveState("idle");
      setSavedMessage(null);
      setOverride(null);
    } catch (error) {
      setSaveState("error");
      setUnlinkConfirm(false);
      setFormErrors([errorMessage(error)]);
    }
  };

  const saveManualChapter = async (event: FormEvent) => {
    event.preventDefault();
    if (!mapping || manualSaving) return;
    const parsed = rowDraftToChapter(
      manualDraft,
      pageCount > 0 ? pageCount : null,
    );
    if (parsed.errors.length > 0 || !parsed.chapter) {
      setManualErrors(parsed.errors);
      return;
    }
    const nextMapping: BookFolderMapping = {
      ...mapping,
      chapters: [...mapping.chapters, parsed.chapter],
    };
    const validation = validateBookFolderMapping(
      nextMapping,
      pageCount > 0 ? pageCount : null,
    );
    if (validation.length > 0) {
      setManualErrors(validation);
      return;
    }
    setManualSaving(true);
    setManualErrors([]);
    try {
      await onSaveMapping(nextMapping);
      setManualDraft(defaultManualRow(currentPage));
      setSavedMessage("Chapter mapping saved in Stacks. No files were created.");
    } catch (error) {
      setManualErrors([errorMessage(error)]);
    } finally {
      setManualSaving(false);
    }
  };

  const copyDestination = async () => {
    if (!destinationPath) return;
    setCopiedDestination(await copyText(destinationPath));
  };

  return (
    <aside className="reader-panel chapter-panel" aria-label="Chapter notes and folder">
      <div className="panel-head">
        <h2>Chapter</h2>
        <button
          type="button"
          className="btn-quiet panel-close"
          aria-label="Close chapter panel"
          onClick={onClose}
        >
          <Icon name="close" size={14} />
        </button>
      </div>

      {editing ? (
        <form className="chapter-setup" onSubmit={handleSave}>
          <h3>{mapping ? "Manage folder" : "Set up a book folder"}</h3>
          <p className="chapter-hint">
            Saving stores only this folder link in Stacks. It does not create or rename
            files.
          </p>
          <label className="chapter-field">
            Obsidian vault name or ID
            <input
              value={vaultDraft}
              onChange={(event) => {
                setVaultDraft(event.target.value);
                setFormErrors([]);
              }}
              onKeyDown={(event) => {
                if (event.key === "Escape") {
                  event.preventDefault();
                  cancelEdit();
                }
              }}
              placeholder="Fieldbook"
              autoFocus
            />
          </label>
          <label className="chapter-field">
            Book folder relative to the vault
            <input
              value={folderDraft}
              onChange={(event) => {
                setFolderDraft(event.target.value);
                setFormErrors([]);
              }}
              onKeyDown={(event) => {
                if (event.key === "Escape") {
                  event.preventDefault();
                  cancelEdit();
                }
              }}
              placeholder="Books/The Algorithm Design Manual"
            />
          </label>

          {!mapping && inference.status === "needs-level" && inference.levels.length > 0 && (
            <label className="chapter-field">
              Choose chapter level
              <select
                value={selectedDepth ?? ""}
                onChange={(event) => handleLevelChange(event.target.value)}
              >
                <option value="" disabled>
                  Choose chapter level…
                </option>
                {inference.levels
                  .filter((level) => level.withPage > 0)
                  .map((level) => (
                    <option key={level.depth} value={level.depth}>
                      {`Level ${level.depth + 1}: ${level.titles.join(" · ")} (${level.withPage})`}
                    </option>
                  ))}
              </select>
            </label>
          )}

          {!mapping && !tocReady && (
            <p className="chapter-hint" role="status">
              Loading the PDF outline for the chapter preview…
            </p>
          )}
          {inferenceNotice && (
            <p className="chapter-warning" role="status">
              {inferenceNotice}
            </p>
          )}
          {existingConflict?.requiresReview && (
            <div className="chapter-conflict-note">
              <p>
                Saved chapter mapping differs from the current outline suggestion and has
                been kept until you review it.
              </p>
              {inference.status === "ok" && (
                <button
                  type="button"
                  className="btn-quiet btn-small"
                  onClick={() => {
                    setRows(rowsFromInference(inference));
                    setFormErrors([]);
                  }}
                >
                  Use outline preview
                </button>
              )}
            </div>
          )}

          <div className="chapter-preview-head">
            <h4>Chapter preview</h4>
            <span className="chapter-current-label">
              Current: page {targetPage}
            </span>
          </div>
          {rows.length === 0 ? (
            <p className="muted chapter-hint">
              No chapters in the preview yet. Add one for the current page or reset
              from the outline above.
            </p>
          ) : (
            <ul className="chapter-edit-list">
              {rows.map((row, index) => (
                <li
                  key={index}
                  className={`chapter-edit-row${rowCoversPage(row, targetPage) ? " is-current" : ""}`}
                >
                  <div className="chapter-edit-fields">
                    <label>
                      First page
                      <input
                        type="number"
                        min={1}
                        max={pageCount || undefined}
                        value={row.first_page}
                        onChange={(event) =>
                          updateRow(index, "first_page", event.target.value)
                        }
                      />
                    </label>
                    <label>
                      Last page
                      <input
                        type="number"
                        min={1}
                        max={pageCount || undefined}
                        value={row.last_page}
                        onChange={(event) =>
                          updateRow(index, "last_page", event.target.value)
                        }
                      />
                    </label>
                    <label className="chapter-filename-field">
                      Filename
                      <input
                        value={row.filename}
                        onChange={(event) =>
                          updateRow(index, "filename", event.target.value)
                        }
                      />
                    </label>
                  </div>
                  <button
                    type="button"
                    className="btn-quiet btn-small chapter-remove"
                    aria-label={`Remove chapter starting on page ${row.first_page || "unknown"}`}
                    onClick={() => removeRow(index)}
                  >
                    Remove
                  </button>
                </li>
              ))}
            </ul>
          )}

          <p className="chapter-gaps">
            {gaps.length > 0
              ? `Unmapped PDF pages: ${gaps
                  .map((range) =>
                    range.first_page === range.last_page
                      ? String(range.first_page)
                      : `${range.first_page}–${range.last_page}`,
                  )
                  .join(", ")}`
              : rows.length > 0
                ? "All PDF pages are covered."
                : ""}
          </p>

          {pageCount > 0 && !currentCoveredInDraft && (
            <div className="chapter-manual-card">
              <h4>Add chapter for page {currentPage}</h4>
              <p className="chapter-hint">
                Page {currentPage} is not mapped. Use one-based PDF page numbers;
                printed page labels can differ.
              </p>
              <div className="chapter-manual-fields">
                <label>
                  First page
                  <input
                    type="number"
                    min={1}
                    max={pageCount}
                    value={manualDraft.first_page}
                    onChange={(event) => {
                      setManualDraft((current) => ({
                        ...current,
                        first_page: event.target.value,
                      }));
                      setManualErrors([]);
                    }}
                  />
                </label>
                <label>
                  Last page
                  <input
                    type="number"
                    min={1}
                    max={pageCount}
                    value={manualDraft.last_page}
                    onChange={(event) => {
                      setManualDraft((current) => ({
                        ...current,
                        last_page: event.target.value,
                      }));
                      setManualErrors([]);
                    }}
                  />
                </label>
                <label className="chapter-filename-field">
                  Filename
                  <input
                    value={manualDraft.filename}
                    onChange={(event) => {
                      setManualDraft((current) => ({
                        ...current,
                        filename: event.target.value,
                      }));
                      setManualErrors([]);
                    }}
                  />
                </label>
              </div>
              <button
                type="button"
                className="btn btn-small"
                onClick={addManualToPreview}
              >
                Add to preview
              </button>
              {errorList(manualErrors)}
            </div>
          )}

          <div className="chapter-row-actions">
            <button
              type="button"
              className="btn-quiet btn-small"
              onClick={addPreviewRow}
            >
              Add chapter row
            </button>
          </div>

          {errorList(formErrors)}

          <div className="chapter-actions">
            <button
              type="submit"
              className="btn btn-small"
              disabled={saveState === "saving"}
            >
              {saveState === "saving" ? "Saving…" : "Save folder link"}
            </button>
            <button
              type="button"
              className="btn-quiet btn-small"
              onClick={cancelEdit}
            >
              Cancel
            </button>
            {mapping && (
              <button
                type="button"
                className="btn-quiet btn-small btn-danger-text"
                onClick={() => setUnlinkConfirm(true)}
              >
                Unlink folder
              </button>
            )}
          </div>
          {saveState === "error" && (
            <p className="save-status status-error" role="status">
              Save failed — draft kept
            </p>
          )}
          {unlinkConfirm && mapping && (
            <div className="chapter-confirm" role="group" aria-label="Confirm unlink folder">
              <p>
                Unlink {mapping.vault} / {mapping.folder}? Reading state, local marks
                and files on disk stay untouched.
              </p>
              <div className="chapter-actions">
                <button
                  type="button"
                  className="btn btn-small btn-danger"
                  onClick={() => void handleUnlink()}
                  disabled={saveState === "saving"}
                >
                  Confirm unlink
                </button>
                <button
                  type="button"
                  className="btn-quiet btn-small"
                  onClick={() => setUnlinkConfirm(false)}
                >
                  Cancel
                </button>
              </div>
            </div>
          )}
        </form>
      ) : mapping ? (
        <section className="chapter-handoff" aria-label="Open current chapter">
          {savedMessage && (
            <p className="chapter-saved" role="status">
              {savedMessage}
            </p>
          )}
          <div className="chapter-handoff-head">
            <h3>Open in Obsidian</h3>
            <button
              type="button"
              className="btn-quiet btn-small"
              onClick={openSetup}
            >
              Manage folder
            </button>
          </div>

          {target?.chapter ? (
            <>
              <dl className="chapter-destination">
                <div>
                  <dt>Folder</dt>
                  <dd>
                    {mapping.vault} / {mapping.folder}
                  </dd>
                </div>
                <div>
                  <dt>File</dt>
                  <dd>{target.chapter.filename}</dd>
                </div>
                <div>
                  <dt>Pages</dt>
                  <dd>
                    {target.chapter.first_page}–{target.chapter.last_page}
                  </dd>
                </div>
                <div>
                  <dt>Chosen from</dt>
                  <dd>{sourceLabel(target.source, target.page)}</dd>
                </div>
              </dl>
              <div className="chapter-destination-copy">
                <code>{destinationPath}</code>
                <button
                  type="button"
                  className="btn-quiet btn-small"
                  onClick={() => void copyDestination()}
                >
                  {copiedDestination ? "Copied" : "Copy destination"}
                </button>
              </div>
              <label className="chapter-field chapter-manual-select">
                Destination chapter
                <select
                  value={target.chapter.filename}
                  onChange={(event) => {
                    if (!event.target.value) return;
                    setOverride({
                      filename: event.target.value,
                      contextKey,
                    });
                    setCreateConfirm(false);
                  }}
                >
                  {mapping.chapters.map((chapter) => (
                    <option key={chapter.filename} value={chapter.filename}>
                      {`${chapter.first_page}–${chapter.last_page} · ${chapter.filename}`}
                    </option>
                  ))}
                </select>
              </label>
              <div className="chapter-actions">
                <a
                  className="btn btn-small"
                  href={openUri ?? undefined}
                  aria-label="Open current chapter in Obsidian"
                >
                  Open in Obsidian
                </a>
                <button
                  type="button"
                  className="btn btn-small"
                  onClick={() => setCreateConfirm(true)}
                >
                  Create chapter note…
                </button>
              </div>
              <p className="chapter-hint">
                Stacks cannot confirm whether Obsidian opened or created the file.
                Reading and local marks stay available without Obsidian.
              </p>
              {createConfirm && (
                <div
                  className="chapter-create-confirm"
                  role="group"
                  aria-label="Confirm chapter note creation"
                >
                  <p className="chapter-confirm-destination">
                    Create in <strong>{mapping.vault}</strong> /{" "}
                    {mapping.folder}/{target.chapter.filename}
                  </p>
                  <p className="chapter-warning">
                    The file may already exist. This asks Obsidian to create it;
                    Stacks will not overwrite, append, or send selected text.
                  </p>
                  <div className="chapter-actions">
                    <a
                      className="btn btn-small"
                      href={newUri ?? undefined}
                      onClick={() => setCreateConfirm(false)}
                    >
                      Create in Obsidian
                    </a>
                    <button
                      type="button"
                      className="btn-quiet btn-small"
                      onClick={() => setCreateConfirm(false)}
                    >
                      Cancel
                    </button>
                  </div>
                </div>
              )}
            </>
          ) : (
            <>
              <p className="chapter-warning">
                {sourceLabel(target?.source ?? "unmapped", target?.page ?? currentPage)}.
                Choose a chapter manually or add the current page below.
              </p>
              <label className="chapter-field chapter-manual-select">
                Destination chapter
                <select
                  value=""
                  onChange={(event) => {
                    if (!event.target.value) return;
                    setOverride({
                      filename: event.target.value,
                      contextKey,
                    });
                  }}
                >
                  <option value="">Choose a chapter…</option>
                  {mapping.chapters.map((chapter) => (
                    <option key={chapter.filename} value={chapter.filename}>
                      {`${chapter.first_page}–${chapter.last_page} · ${chapter.filename}`}
                    </option>
                  ))}
                </select>
              </label>
            </>
          )}

          {needsManualPage && (
            <form className="chapter-manual-card" onSubmit={saveManualChapter}>
              <h4>Page {currentPage} is not mapped</h4>
              <p className="chapter-hint">
                Corrections are saved only in Stacks. Use one-based PDF page numbers;
                printed page labels can differ.
              </p>
              <div className="chapter-manual-fields">
                <label>
                  First page
                  <input
                    type="number"
                    min={1}
                    max={pageCount || undefined}
                    value={manualDraft.first_page}
                    onChange={(event) => {
                      setManualDraft((current) => ({
                        ...current,
                        first_page: event.target.value,
                      }));
                      setManualErrors([]);
                    }}
                  />
                </label>
                <label>
                  Last page
                  <input
                    type="number"
                    min={1}
                    max={pageCount || undefined}
                    value={manualDraft.last_page}
                    onChange={(event) => {
                      setManualDraft((current) => ({
                        ...current,
                        last_page: event.target.value,
                      }));
                      setManualErrors([]);
                    }}
                  />
                </label>
                <label className="chapter-filename-field">
                  Filename
                  <input
                    value={manualDraft.filename}
                    onChange={(event) => {
                      setManualDraft((current) => ({
                        ...current,
                        filename: event.target.value,
                      }));
                      setManualErrors([]);
                    }}
                  />
                </label>
              </div>
              <button
                type="submit"
                className="btn btn-small"
                disabled={manualSaving}
              >
                {manualSaving ? "Saving…" : "Save chapter"}
              </button>
              {errorList(manualErrors)}
            </form>
          )}
        </section>
      ) : (
        <section className="chapter-context">
          {savedMessage && (
            <p className="chapter-saved" role="status">
              {savedMessage}
            </p>
          )}
          <p>No Obsidian folder is linked to this book.</p>
          <p className="chapter-hint">
            Link a vault folder to preview chapter filenames and page ranges. Saving
            stores only the link in Stacks and creates no files.
          </p>
          <button type="button" className="btn btn-small" onClick={openSetup}>
            Set up book folder
          </button>
        </section>
      )}

      <section className="in-stacks" aria-label="In Stacks">
        <h3>In Stacks</h3>
        <p className="chapter-hint">
          Reading progress and local marks stay in Stacks. They do not sync to
          Obsidian.
        </p>
        <p className="in-stacks-counts">
          {annotations.length} local marks
          {annotations.length > 0
            ? ` · ${annotations.filter((a) => a.kind === "highlight").length} highlights · ${
                annotations.filter((a) => a.kind === "note").length
              } notes · ${annotations.filter((a) => a.kind === "bookmark").length} bookmarks`
            : ""}
        </p>
        {visibleLocalMarks.length > 0 ? (
          <ul className="in-stacks-list">
            {visibleLocalMarks.map((annotation) => (
              <li key={annotation.id}>
                <button
                  type="button"
                  className="in-stacks-item"
                  onClick={() => onJumpToAnnotation(annotation)}
                >
                  <span className="in-stacks-meta">
                    {kindLabel(annotation.kind)} · p. {annotation.page}
                  </span>
                  <span className="in-stacks-text">
                    {annotation.text?.trim() || "No text"}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        ) : (
          <p className="muted chapter-hint">No local marks yet.</p>
        )}
        {annotations.length > visibleLocalMarks.length && (
          <p className="muted chapter-hint">
            Showing {visibleLocalMarks.length} of {annotations.length} local marks.
          </p>
        )}
        <button
          type="button"
          className="btn-quiet btn-small"
          onClick={onShowNotes}
        >
          Open notes panel
        </button>
      </section>
    </aside>
  );
}
