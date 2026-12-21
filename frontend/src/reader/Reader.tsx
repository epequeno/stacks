import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { PDFDocumentProxy } from "pdfjs-dist";
import { api } from "../api";
import { errorMessage, displayTitle, formatBytes } from "../format";
import { catalogReturnHref, readCatalogReturn } from "../library/returnState";
import { Link } from "../router";
import type { Annotation, BookFolderMapping, DocumentDetail } from "../types";
import { ChapterPanel } from "../chapters/ChapterPanel";
import { jumpTarget, sortAnnotations } from "./annotations";
import { clamp, offsetToPdfY } from "./coords";
import { isEditableTarget } from "./keyboard";
import {
  PdfViewer,
  type AnnotationPatch,
  type NewAnnotation,
  type PdfViewerHandle,
} from "./PdfViewer";
import { NotesPanel } from "./NotesPanel";
import { ReadingStateSaver } from "./save";
import { resolveOutline, type RawOutlineNode, type TocEntry } from "./toc";
import { TocPanel } from "./TocPanel";
import {
  fromSavedZoom,
  persistedZoom,
  steppedZoom,
  type ZoomMode,
} from "./zoom";

function useMediaQuery(query: string): boolean {
  const [matches, setMatches] = useState(() =>
    typeof window !== "undefined" ? window.matchMedia(query).matches : false,
  );
  useEffect(() => {
    const media = window.matchMedia(query);
    const update = () => setMatches(media.matches);
    update();
    media.addEventListener("change", update);
    return () => media.removeEventListener("change", update);
  }, [query]);
  return matches;
}

export function Reader({ docId }: { docId: number }) {
  const [doc, setDoc] = useState<DocumentDetail | null>(null);
  const [ready, setReady] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [loadAttempt, setLoadAttempt] = useState(0);
  const [initial, setInitial] = useState({ page: 1, offset: 0 });
  const [zoom, setZoom] = useState<ZoomMode>("fit-width");
  const [effectiveScale, setEffectiveScale] = useState(1);
  const [numPages, setNumPages] = useState(0);
  const [currentPage, setCurrentPage] = useState(1);
  const [pageInput, setPageInput] = useState("1");
  const [annotations, setAnnotations] = useState<Annotation[]>([]);
  const [toc, setToc] = useState<TocEntry[]>([]);
  const [tocReady, setTocReady] = useState(false);
  const [pdfDoc, setPdfDoc] = useState<PDFDocumentProxy | null>(null);
  const [bookFolder, setBookFolder] = useState<BookFolderMapping | null>(null);
  const [showChapter, setShowChapter] = useState(false);
  const [showToc, setShowToc] = useState(false);
  const [showNotes, setShowNotes] = useState(false);
  const [bookmarkOpen, setBookmarkOpen] = useState(false);
  const [bookmarkLabel, setBookmarkLabel] = useState("");
  const [bookmarkSaving, setBookmarkSaving] = useState(false);
  const [bookmarkStatus, setBookmarkStatus] = useState<"idle" | "saving" | "error">("idle");
  const [selectedAnnotationId, setSelectedAnnotationId] = useState<number | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const narrow = useMediaQuery("(max-width: 900px)");
  const [backHref] = useState(() => catalogReturnHref(readCatalogReturn(), docId));

  const viewerRef = useRef<PdfViewerHandle>(null);
  const pageRef = useRef(1);
  const offsetRef = useRef(0);
  const zoomRef = useRef<ZoomMode>("fit-width");
  const metricsRef = useRef({ fitWidth: 1, fitPage: 1 });
  const readyRef = useRef(false);
  const lastSavedPageRef = useRef(1);
  const lastAtEndRef = useRef(false);
  const saver = useMemo(
    () =>
      new ReadingStateSaver(async (state) => {
        await api.putState(docId, state);
      }),
    [docId],
  );

  // Load document, saved reading state, and annotations. Saving stays inactive
  // until this succeeds so loading defaults are never persisted.
  useEffect(() => {
    let cancelled = false;
    readyRef.current = false;
    setReady(false);
    setLoadError(null);
    saver.deactivate();
    Promise.all([
      api.doc(docId),
      api.getState(docId),
      api.annotations(docId),
      api.bookFolder(docId),
    ])
      .then(([d, state, anns, folder]) => {
        if (cancelled) return;
        setDoc(d);
        setBookFolder(folder);
        const page = state?.page ?? 1;
        const offset = state?.offset ?? 0;
        const savedZoom = state?.zoom ?? null;
        const zoomMode = fromSavedZoom(savedZoom);
        setInitial({ page, offset });
        setZoom(zoomMode);
        zoomRef.current = zoomMode;
        pageRef.current = page;
        offsetRef.current = offset;
        lastSavedPageRef.current = page;
        setCurrentPage(page);
        setPageInput(String(page));
        setAnnotations(sortAnnotations(anns));
        saver.activate({ page, offset, zoom: savedZoom });
        readyRef.current = true;
        setReady(true);
      })
      .catch((e) => {
        if (!cancelled) setLoadError(errorMessage(e));
      });
    return () => {
      cancelled = true;
    };
  }, [docId, loadAttempt, saver]);

  // opened is once per reader session; load errors and PDF retries do not repeat it.
  useEffect(() => {
    api.opened(docId).catch(() => {});
  }, [docId]);

  const changeZoom = useCallback(
    (mode: ZoomMode) => {
      zoomRef.current = mode;
      setZoom(mode);
      saver.update({
        zoom: persistedZoom(mode, metricsRef.current.fitWidth, metricsRef.current.fitPage),
      });
      void saver.flush();
    },
    [saver],
  );

  const onPosition = useCallback(
    (page: number, offset: number) => {
      if (!readyRef.current) return;
      pageRef.current = page;
      offsetRef.current = offset;
      saver.update({ page, offset });
      const pageChanged = page !== lastSavedPageRef.current;
      if (pageChanged) {
        lastSavedPageRef.current = page;
        setCurrentPage(page);
        setPageInput(String(page));
      }
      const atEnd = numPages > 0 && page >= numPages && offset >= 0.95;
      if (pageChanged || (atEnd && !lastAtEndRef.current)) {
        if (atEnd) lastAtEndRef.current = true;
        void saver.flush();
      }
      if (!atEnd) lastAtEndRef.current = false;
    },
    [saver, numPages],
  );

  useEffect(() => {
    if (!ready) return;
    const timer = window.setInterval(() => {
      if (saver.hasPending()) void saver.flush();
    }, 15000);
    return () => window.clearInterval(timer);
  }, [ready, saver]);

  useEffect(() => {
    if (!ready) return;
    const flush = () => {
      if (saver.hasPending()) void saver.flush();
    };
    const onVis = () => {
      if (document.visibilityState === "hidden") flush();
    };
    const onPageHide = () => flush();
    document.addEventListener("visibilitychange", onVis);
    window.addEventListener("pagehide", onPageHide);
    return () => {
      document.removeEventListener("visibilitychange", onVis);
      window.removeEventListener("pagehide", onPageHide);
      flush();
    };
  }, [ready, saver]);

  useEffect(() => {
    setTocReady(false);
    if (!pdfDoc) {
      setToc([]);
      return;
    }
    let cancelled = false;
    const run = async () => {
      const outline = (await pdfDoc.getOutline()) as RawOutlineNode[] | null;
      if (cancelled) return;
      if (!outline) {
        setToc([]);
        setTocReady(true);
        return;
      }
      const entries = await resolveOutline(pdfDoc, outline);
      if (!cancelled) {
        setToc(entries);
        setTocReady(true);
      }
    };
    run().catch(() => {
      if (!cancelled) {
        setToc([]);
        setTocReady(true);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [pdfDoc]);

  const onMetrics = useCallback((fitWidth: number, fitPage: number) => {
    metricsRef.current = { fitWidth, fitPage };
  }, []);

  const onEffectiveScale = useCallback(
    (scale: number) => {
      setEffectiveScale(scale);
      if (readyRef.current && zoomRef.current === "fit-page") {
        saver.update({ zoom: scale });
      }
    },
    [saver],
  );

  const onPdfDoc = useCallback((d: PDFDocumentProxy) => setPdfDoc(d), []);
  const onPageCount = useCallback((count: number) => setNumPages(count), []);

  const jumpToPage = useCallback(
    (page: number) => {
      const target = clamp(Math.round(page), 1, Math.max(1, numPages));
      viewerRef.current?.jumpToPage(target, 0);
      setCurrentPage(target);
      setPageInput(String(target));
    },
    [numPages],
  );

  const jumpToAnnotation = useCallback(
    (ann: Annotation) => {
      const viewer = viewerRef.current;
      if (!viewer) return;
      const target = jumpTarget(ann, annotations);
      if (target.quads && target.quads.length > 0) {
        viewer.jumpToPdfY(target.page, target.quads[0][3]);
      } else if (target.anchor_y != null) {
        viewer.jumpToPdfY(target.page, target.anchor_y);
      } else {
        viewer.jumpToPage(target.page, 0);
      }
      setCurrentPage(target.page);
      setPageInput(String(target.page));
      if (narrow) {
        setShowNotes(false);
        setShowChapter(false);
        window.requestAnimationFrame(() => viewerRef.current?.focus());
      }
    },
    [annotations, narrow],
  );

  const returnToPassage = useCallback(
    (ann: Annotation) => {
      jumpToAnnotation(ann);
      window.requestAnimationFrame(() => viewerRef.current?.focus());
    },
    [jumpToAnnotation],
  );

  const runAction = useCallback(async <T,>(fn: () => Promise<T>): Promise<T> => {
    setActionError(null);
    try {
      return await fn();
    } catch (e) {
      setActionError(errorMessage(e));
      throw e;
    }
  }, []);

  const saveBookFolder = useCallback(
    async (mapping: BookFolderMapping) =>
      runAction(async () => {
        const saved = await api.putBookFolder(docId, mapping);
        setBookFolder(saved);
        return saved;
      }),
    [docId, runAction],
  );

  const unlinkBookFolder = useCallback(async () => {
    await runAction(async () => {
      await api.deleteBookFolder(docId);
      setBookFolder(null);
    });
  }, [docId, runAction]);

  const onCreateAnnotation = useCallback(
    async (body: NewAnnotation) => {
      await runAction(async () => {
        const ann = await api.createAnnotation(docId, body);
        setAnnotations((prev) => sortAnnotations([...prev, ann]));
      });
    },
    [docId, runAction],
  );

  const onUpdateAnnotation = useCallback(
    async (id: number, patch: AnnotationPatch) => {
      await runAction(async () => {
        const ann = await api.patchAnnotation(id, patch);
        setAnnotations((prev) => prev.map((a) => (a.id === id ? ann : a)));
      });
    },
    [runAction],
  );

  const onDeleteAnnotation = useCallback(
    async (id: number) => {
      await runAction(async () => {
        await api.deleteAnnotation(id);
        setAnnotations((prev) =>
          sortAnnotations(
            prev
              .filter((a) => a.id !== id)
              .map((a) => (a.parent_id === id ? { ...a, parent_id: null } : a)),
          ),
        );
        setSelectedAnnotationId((current) => (current === id ? null : current));
      });
    },
    [runAction],
  );

  const createStandaloneNote = useCallback(
    async (page: number, text: string) => {
      await onCreateAnnotation({ kind: "note", page, text });
    },
    [onCreateAnnotation],
  );

  const saveAttachedNote = useCallback(
    async (highlight: Annotation, text: string) => {
      const existing = annotations.find(
        (ann) => ann.kind === "note" && ann.parent_id === highlight.id,
      );
      if (existing) {
        await onUpdateAnnotation(existing.id, { text });
        return;
      }
      const anchor = highlight.quads?.[0];
      await onCreateAnnotation({
        kind: "note",
        page: highlight.page,
        text,
        parent_id: highlight.id,
        anchor_x: anchor?.[0] ?? null,
        anchor_y: anchor?.[3] ?? null,
      });
    },
    [annotations, onCreateAnnotation, onUpdateAnnotation],
  );

  const updateAnnotationText = useCallback(
    async (id: number, text: string) => {
      await onUpdateAnnotation(id, { text });
    },
    [onUpdateAnnotation],
  );

  const recolorHighlight = useCallback(
    async (id: number, color: string) => {
      await onUpdateAnnotation(id, { color });
    },
    [onUpdateAnnotation],
  );

  const selectAnnotation = useCallback(
    (ann: Annotation) => {
      setSelectedAnnotationId(ann.id);
      setShowNotes(true);
      if (narrow) {
        setShowToc(false);
        setShowChapter(false);
      }
    },
    [narrow],
  );

  const saveBookmark = async () => {
    if (bookmarkSaving) return;
    const page = pageRef.current;
    const label = bookmarkLabel.trim() || `Page ${page}`;
    const height = viewerRef.current?.pdfHeight(page) ?? 792;
    const y = offsetToPdfY(offsetRef.current, height);
    setBookmarkSaving(true);
    setBookmarkStatus("saving");
    try {
      await onCreateAnnotation({
        kind: "bookmark",
        page,
        text: label,
        anchor_x: 0,
        anchor_y: y,
      });
      setBookmarkOpen(false);
      setBookmarkLabel("");
      setBookmarkStatus("idle");
    } catch {
      setBookmarkStatus("error");
    } finally {
      setBookmarkSaving(false);
    }
  };

  const zoomIn = useCallback(() => {
    changeZoom(
      steppedZoom(
        zoomRef.current,
        1.15,
        metricsRef.current.fitWidth,
        metricsRef.current.fitPage,
      ),
    );
  }, [changeZoom]);

  const zoomOut = useCallback(() => {
    changeZoom(
      steppedZoom(
        zoomRef.current,
        1 / 1.15,
        metricsRef.current.fitWidth,
        metricsRef.current.fitPage,
      ),
    );
  }, [changeZoom]);

  const toggleChapter = useCallback(() => {
    const next = !showChapter;
    setShowChapter(next);
    if (next) {
      setShowToc(false);
      if (narrow) setShowNotes(false);
    }
  }, [narrow, showChapter]);

  const openNotesFromChapter = useCallback(() => {
    setShowNotes(true);
    if (narrow) setShowChapter(false);
  }, [narrow]);

  const toggleToc = useCallback(() => {
    const next = !showToc;
    setShowToc(next);
    if (next) {
      setShowChapter(false);
      if (narrow) setShowNotes(false);
    }
  }, [narrow, showToc]);

  const toggleNotes = useCallback(() => {
    const next = !showNotes;
    setShowNotes(next);
    if (next && narrow) {
      setShowToc(false);
      setShowChapter(false);
    }
  }, [narrow, showNotes]);

  useEffect(() => {
    if (!narrow) return;
    if (showChapter) {
      if (showToc) setShowToc(false);
      if (showNotes) setShowNotes(false);
    } else if (showToc && showNotes) {
      setShowNotes(false);
    }
  }, [narrow, showToc, showNotes, showChapter]);

  const selectedAnnotation = useMemo(
    () =>
      selectedAnnotationId == null
        ? null
        : annotations.find((ann) => ann.id === selectedAnnotationId) ?? null,
    [annotations, selectedAnnotationId],
  );

  // Keyboard navigation.
  useEffect(() => {
    if (!ready) return;
    const onKey = (e: KeyboardEvent) => {
      if (isEditableTarget(e.target)) return;
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.key === "Escape") {
        if (bookmarkOpen) setBookmarkOpen(false);
        else if (showChapter) setShowChapter(false);
        else if (narrow && showToc) setShowToc(false);
        else if (narrow && showNotes) setShowNotes(false);
        else return;
        e.preventDefault();
        return;
      }
      const step = (delta: number) => {
        const targetPage = clamp(pageRef.current + delta, 1, Math.max(1, numPages));
        jumpToPage(targetPage);
      };
      switch (e.key) {
        case "ArrowRight":
        case "PageDown":
          step(1);
          break;
        case "ArrowLeft":
        case "PageUp":
          step(-1);
          break;
        case "Home":
          jumpToPage(1);
          break;
        case "End":
          jumpToPage(numPages);
          break;
        case "+":
        case "=":
          zoomIn();
          break;
        case "-":
          zoomOut();
          break;
        case "t":
          toggleToc();
          break;
        case "n":
          toggleNotes();
          break;
        default:
          return;
      }
      e.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [
    ready,
    numPages,
    zoomIn,
    zoomOut,
    jumpToPage,
    toggleToc,
    toggleNotes,
    narrow,
    bookmarkOpen,
    showChapter,
    showToc,
    showNotes,
  ]);

  if (loadError) {
    return (
      <section className="empty-state reader-error-state">
        <h1>Could not open this book</h1>
        <p>{loadError}</p>
        <div className="reader-recovery-actions">
          <button
            type="button"
            className="btn"
            onClick={() => setLoadAttempt((n) => n + 1)}
          >
            Try again
          </button>
          <Link to={backHref} className="btn-quiet">
            Back to library
          </Link>
        </div>
      </section>
    );
  }

  if (!doc || !ready) {
    return <p className="muted reader-loading">Opening book…</p>;
  }

  const title = displayTitle(doc.title, doc.path);

  return (
    <div className="reader">
      <div className="reader-toolbar">
        <div className="reader-title-group">
          <Link to={backHref} className="back-link" aria-label="Back to library">
            ← Library
          </Link>
          <div>
            <h1 className="reader-title" title={title}>
              {title}
            </h1>
            <p className="reader-sub">
              {doc.author ?? "Unknown author"}
              {doc.pages ? ` · ${doc.pages} pp` : ""} · {formatBytes(doc.size)}
            </p>
          </div>
        </div>

        <div className="reader-controls">
          <form
            className="page-jump"
            onSubmit={(e) => {
              e.preventDefault();
              const n = Number(pageInput);
              if (Number.isFinite(n)) jumpToPage(n);
              else setPageInput(String(currentPage));
            }}
          >
            <label>
              <span className="sr-only">Page</span>
              <input
                type="number"
                min={1}
                max={numPages || undefined}
                value={pageInput}
                onChange={(e) => setPageInput(e.target.value)}
                onBlur={() => {
                  const n = Number(pageInput);
                  if (Number.isFinite(n) && n >= 1) jumpToPage(n);
                  else setPageInput(String(currentPage));
                }}
              />
            </label>
            <span className="page-total">/ {numPages || "…"}</span>
          </form>

          <div className="zoom-group" role="group" aria-label="Zoom">
            <button
              type="button"
              className={`btn-quiet${zoom === "fit-width" ? " active" : ""}`}
              aria-pressed={zoom === "fit-width"}
              onClick={() => changeZoom("fit-width")}
            >
              Fit width
            </button>
            <button
              type="button"
              className={`btn-quiet${zoom === "fit-page" ? " active" : ""}`}
              aria-pressed={zoom === "fit-page"}
              onClick={() => changeZoom("fit-page")}
            >
              Fit page
            </button>
            <button type="button" className="btn-quiet" onClick={zoomOut} aria-label="Zoom out">
              −
            </button>
            <span className="zoom-readout" aria-live="polite">
              {Math.round(effectiveScale * 100)}%
            </span>
            <button type="button" className="btn-quiet" onClick={zoomIn} aria-label="Zoom in">
              +
            </button>
          </div>

          <div className="panel-toggles">
            <button
              type="button"
              className={`btn-quiet${showChapter ? " active" : ""}`}
              aria-pressed={showChapter}
              onClick={toggleChapter}
            >
              Chapter
            </button>
            <button
              type="button"
              className={`btn-quiet${showToc ? " active" : ""}`}
              aria-pressed={showToc}
              onClick={toggleToc}
            >
              Contents
            </button>
            <button
              type="button"
              className={`btn-quiet${showNotes ? " active" : ""}`}
              aria-pressed={showNotes}
              onClick={toggleNotes}
            >
              Notes
            </button>
            <button
              type="button"
              className={`btn-quiet${bookmarkOpen ? " active" : ""}`}
              aria-pressed={bookmarkOpen}
              onClick={() => {
                setBookmarkLabel(`Page ${pageRef.current}`);
                setBookmarkStatus("idle");
                setBookmarkOpen((v) => !v);
              }}
            >
              Bookmark
            </button>
          </div>
        </div>

        {bookmarkOpen && (
          <form
            className="bookmark-form"
            onSubmit={(e) => {
              e.preventDefault();
              void saveBookmark();
            }}
          >
            <label>
              <span>Bookmark label</span>
              <input
                value={bookmarkLabel}
                onChange={(e) => {
                  setBookmarkLabel(e.target.value);
                  setBookmarkStatus("idle");
                }}
                onKeyDown={(e) => {
                  if (e.key === "Escape") {
                    e.preventDefault();
                    setBookmarkOpen(false);
                    setBookmarkStatus("idle");
                  }
                }}
                autoFocus
              />
            </label>
            <button
              type="submit"
              className="btn btn-small"
              disabled={bookmarkSaving || bookmarkLabel.trim().length === 0}
            >
              {bookmarkSaving ? "Saving…" : "Save"}
            </button>
            <button
              type="button"
              className="btn-quiet"
              onClick={() => {
                setBookmarkOpen(false);
                setBookmarkStatus("idle");
              }}
              aria-keyshortcuts="Escape"
            >
              Cancel
            </button>
            <span
              className={`save-status status-${bookmarkStatus}`}
              role="status"
              aria-live="polite"
            >
              {bookmarkStatus === "saving"
                ? "Saving…"
                : bookmarkStatus === "error"
                  ? "Save failed — draft kept"
                  : ""}
            </span>
          </form>
        )}
      </div>

      {doc.missing && (
        <div className="error-banner reader-banner" role="alert">
          <span>This file is missing from disk. Reading state and annotations are preserved.</span>
          <Link to={backHref} className="btn-quiet">
            Back to library
          </Link>
        </div>
      )}
      {actionError && (
        <div className="error-banner reader-banner" role="alert">
          <span>{actionError}</span>
          <button type="button" className="btn-quiet" onClick={() => setActionError(null)}>
            Dismiss
          </button>
        </div>
      )}

      <div className="reader-body">
        {showChapter && (
          <ChapterPanel
            mapping={bookFolder}
            toc={toc}
            tocReady={tocReady}
            pageCount={numPages || doc.pages || 0}
            currentPage={currentPage}
            selectedAnnotation={selectedAnnotation}
            annotations={annotations}
            onSaveMapping={saveBookFolder}
            onUnlink={unlinkBookFolder}
            onJumpToAnnotation={jumpToAnnotation}
            onShowNotes={openNotesFromChapter}
            onClose={() => setShowChapter(false)}
          />
        )}
        {showToc && (
          <TocPanel
            entries={toc}
            currentPage={currentPage}
            onJump={jumpToPage}
            onClose={() => setShowToc(false)}
          />
        )}
        <PdfViewer
          ref={viewerRef}
          docId={docId}
          initialPage={initial.page}
          initialOffset={initial.offset}
          zoom={zoom}
          annotations={annotations}
          selectedAnnotationId={selectedAnnotationId}
          missing={doc.missing}
          onPosition={onPosition}
          onMetrics={onMetrics}
          onPdfDoc={onPdfDoc}
          onPageCount={onPageCount}
          onEffectiveScale={onEffectiveScale}
          onNavigatePage={jumpToPage}
          onCreateAnnotation={onCreateAnnotation}
          onSelectAnnotation={selectAnnotation}
        />
        {showNotes && (
          <NotesPanel
            annotations={annotations}
            currentPage={currentPage}
            selectedId={selectedAnnotationId}
            onSelect={setSelectedAnnotationId}
            onJump={jumpToAnnotation}
            onReturnToPassage={returnToPassage}
            onCreateNote={createStandaloneNote}
            onSaveAttachedNote={saveAttachedNote}
            onUpdateText={updateAnnotationText}
            onRecolor={recolorHighlight}
            onDelete={onDeleteAnnotation}
            onClose={() => setShowNotes(false)}
          />
        )}
      </div>
    </div>
  );
}
