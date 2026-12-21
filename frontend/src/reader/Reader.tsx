import { useCallback, useEffect, useRef, useState } from "react";
import type { PDFDocumentProxy } from "pdfjs-dist";
import { api } from "../api";
import { errorMessage, displayTitle, formatBytes } from "../format";
import { Link } from "../router";
import type { Annotation, DocumentDetail } from "../types";
import { clamp, offsetToPdfY } from "./coords";
import { resolveDestPage } from "./pdf";
import {
  PdfViewer,
  type AnnotationPatch,
  type NewAnnotation,
  type PdfViewerHandle,
} from "./PdfViewer";
import { NotesPanel } from "./NotesPanel";
import { TocPanel, type TocEntry } from "./TocPanel";

interface OutlineNode {
  title: string;
  dest: string | unknown[] | null;
  items?: OutlineNode[];
}

function sortAnnotations(list: Annotation[]): Annotation[] {
  return [...list].sort((a, b) => a.page - b.page || a.created_ms - b.created_ms || a.id - b.id);
}

export function Reader({ docId }: { docId: number }) {
  const [doc, setDoc] = useState<DocumentDetail | null>(null);
  const [ready, setReady] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [initial, setInitial] = useState({ page: 1, offset: 0 });
  const [zoom, setZoom] = useState<number | null>(null);
  const [effectiveScale, setEffectiveScale] = useState(1);
  const [metrics, setMetrics] = useState({ fitWidth: 1, fitPage: 1 });
  const [numPages, setNumPages] = useState(0);
  const [currentPage, setCurrentPage] = useState(1);
  const [pageInput, setPageInput] = useState("1");
  const [annotations, setAnnotations] = useState<Annotation[]>([]);
  const [toc, setToc] = useState<TocEntry[]>([]);
  const [pdfDoc, setPdfDoc] = useState<PDFDocumentProxy | null>(null);
  const [showToc, setShowToc] = useState(false);
  const [showNotes, setShowNotes] = useState(false);
  const [bookmarkOpen, setBookmarkOpen] = useState(false);
  const [bookmarkLabel, setBookmarkLabel] = useState("");
  const [actionError, setActionError] = useState<string | null>(null);

  const viewerRef = useRef<PdfViewerHandle>(null);
  const pageRef = useRef(1);
  const offsetRef = useRef(0);
  const zoomRef = useRef<number | null>(null);
  const effectiveScaleRef = useRef(1);
  const metricsRef = useRef({ fitWidth: 1, fitPage: 1 });
  const readyRef = useRef(false);
  const dirtyRef = useRef(false);
  const lastSavedPageRef = useRef(1);

  // Load document, saved reading state, and annotations.
  useEffect(() => {
    let cancelled = false;
    Promise.all([api.doc(docId), api.getState(docId), api.annotations(docId)])
      .then(([d, state, anns]) => {
        if (cancelled) return;
        setDoc(d);
        const page = state?.page ?? 1;
        const offset = state?.offset ?? 0;
        const savedZoom = state?.zoom ?? null;
        setInitial({ page, offset });
        setZoom(savedZoom);
        zoomRef.current = savedZoom;
        pageRef.current = page;
        offsetRef.current = offset;
        lastSavedPageRef.current = page;
        setCurrentPage(page);
        setPageInput(String(page));
        setAnnotations(sortAnnotations(anns));
        readyRef.current = true;
        setReady(true);
      })
      .catch((e) => {
        if (!cancelled) setLoadError(errorMessage(e));
      });
    api.opened(docId).catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [docId]);

  const saveState = useCallback(async () => {
    if (!readyRef.current) return;
    try {
      await api.putState(docId, {
        page: pageRef.current,
        offset: offsetRef.current,
        zoom: zoomRef.current,
      });
      dirtyRef.current = false;
    } catch {
      // keep dirty so the next tick retries
    }
  }, [docId]);

  const changeZoom = useCallback(
    (value: number | null) => {
      zoomRef.current = value;
      setZoom(value);
      dirtyRef.current = true;
      void saveState();
    },
    [saveState],
  );

  const onPosition = useCallback(
    (page: number, offset: number) => {
      if (!readyRef.current) return;
      pageRef.current = page;
      offsetRef.current = offset;
      dirtyRef.current = true;
      if (page !== lastSavedPageRef.current) {
        lastSavedPageRef.current = page;
        setCurrentPage(page);
        setPageInput(String(page));
        void saveState();
      }
    },
    [saveState],
  );

  useEffect(() => {
    if (!ready) return;
    const timer = window.setInterval(() => {
      if (dirtyRef.current) void saveState();
    }, 15000);
    return () => window.clearInterval(timer);
  }, [ready, saveState]);

  useEffect(() => {
    if (!ready) return;
    const onVis = () => {
      if (document.visibilityState === "hidden") void saveState();
    };
    const onPageHide = () => void saveState();
    document.addEventListener("visibilitychange", onVis);
    window.addEventListener("pagehide", onPageHide);
    return () => {
      document.removeEventListener("visibilitychange", onVis);
      window.removeEventListener("pagehide", onPageHide);
      void saveState();
    };
  }, [ready, saveState]);

  useEffect(() => {
    if (!pdfDoc) return;
    let cancelled = false;
    const run = async () => {
      const outline = (await pdfDoc.getOutline()) as OutlineNode[] | null;
      if (!outline || cancelled) {
        if (!cancelled) setToc([]);
        return;
      }
      const flat: TocEntry[] = [];
      const walk = async (items: OutlineNode[], depth: number) => {
        for (const item of items) {
          if (cancelled) return;
          let page: number | null = null;
          if (item.dest != null) page = await resolveDestPage(pdfDoc, item.dest);
          flat.push({ title: item.title || "Untitled", page, depth });
          if (item.items && item.items.length > 0) await walk(item.items, depth + 1);
        }
      };
      await walk(outline, 0);
      if (!cancelled) setToc(flat);
    };
    run().catch(() => {
      if (!cancelled) setToc([]);
    });
    return () => {
      cancelled = true;
    };
  }, [pdfDoc]);

  const onMetrics = useCallback((fitWidth: number, fitPage: number) => {
    metricsRef.current = { fitWidth, fitPage };
    setMetrics({ fitWidth, fitPage });
  }, []);

  const onEffectiveScale = useCallback((scale: number) => {
    effectiveScaleRef.current = scale;
    setEffectiveScale(scale);
  }, []);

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

  const jumpToAnnotation = useCallback((ann: Annotation) => {
    const viewer = viewerRef.current;
    if (!viewer) return;
    if (ann.quads && ann.quads.length > 0) {
      viewer.jumpToPdfY(ann.page, ann.quads[0][3]);
    } else if (ann.anchor_y != null) {
      viewer.jumpToPdfY(ann.page, ann.anchor_y);
    } else {
      viewer.jumpToPage(ann.page, 0);
    }
    setCurrentPage(ann.page);
    setPageInput(String(ann.page));
  }, []);

  const runAction = useCallback(async (fn: () => Promise<void>) => {
    setActionError(null);
    try {
      await fn();
    } catch (e) {
      setActionError(errorMessage(e));
    }
  }, []);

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
        setAnnotations((prev) => prev.filter((a) => a.id !== id));
      });
    },
    [runAction],
  );

  const onCreateNote = useCallback(
    async (page: number, text: string) => {
      await onCreateAnnotation({ kind: "note", page, text });
    },
    [onCreateAnnotation],
  );

  const saveBookmark = async () => {
    const label = bookmarkLabel.trim() || `Page ${currentPage}`;
    const height = viewerRef.current?.pdfHeight(currentPage) ?? 792;
    const y = offsetToPdfY(offsetRef.current, height);
    await onCreateAnnotation({
      kind: "bookmark",
      page: currentPage,
      text: label,
      anchor_x: 0,
      anchor_y: y,
    });
    setBookmarkOpen(false);
    setBookmarkLabel("");
  };

  const zoomIn = useCallback(() => {
    changeZoom(clamp(effectiveScaleRef.current * 1.15, 0.5, 4));
  }, [changeZoom]);

  const zoomOut = useCallback(() => {
    changeZoom(clamp(effectiveScaleRef.current / 1.15, 0.5, 4));
  }, [changeZoom]);

  // Keyboard navigation.
  useEffect(() => {
    if (!ready) return;
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.tagName === "SELECT" ||
          target.isContentEditable)
      ) {
        return;
      }
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const step = (delta: number) => {
        const targetPage = clamp(pageRef.current + delta, 1, Math.max(1, numPages));
        viewerRef.current?.jumpToPage(targetPage, 0);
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
          viewerRef.current?.jumpToPage(1, 0);
          break;
        case "End":
          viewerRef.current?.jumpToPage(numPages, 0);
          break;
        case "+":
        case "=":
          zoomIn();
          break;
        case "-":
          zoomOut();
          break;
        case "t":
          setShowToc((v) => !v);
          break;
        default:
          return;
      }
      e.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [ready, numPages, zoomIn, zoomOut]);

  if (loadError) {
    return (
      <section className="empty-state">
        <h1>Could not open this book</h1>
        <p>{loadError}</p>
        <Link to="/" className="btn">
          Back to library
        </Link>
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
          <Link to="/" className="back-link" aria-label="Back to library">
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
              className={`btn-quiet${zoom === null ? " active" : ""}`}
              aria-pressed={zoom === null}
              onClick={() => changeZoom(null)}
            >
              Fit width
            </button>
            <button
              type="button"
              className="btn-quiet"
              onClick={() => changeZoom(clamp(metrics.fitPage, 0.5, 4))}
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
              className={`btn-quiet${showToc ? " active" : ""}`}
              aria-pressed={showToc}
              onClick={() => setShowToc((v) => !v)}
            >
              Contents
            </button>
            <button
              type="button"
              className={`btn-quiet${showNotes ? " active" : ""}`}
              aria-pressed={showNotes}
              onClick={() => setShowNotes((v) => !v)}
            >
              Notes
            </button>
            <button
              type="button"
              className={`btn-quiet${bookmarkOpen ? " active" : ""}`}
              aria-pressed={bookmarkOpen}
              onClick={() => {
                setBookmarkLabel(`Page ${currentPage}`);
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
              void runAction(saveBookmark);
            }}
          >
            <label>
              <span>Bookmark label</span>
              <input
                value={bookmarkLabel}
                onChange={(e) => setBookmarkLabel(e.target.value)}
                autoFocus
              />
            </label>
            <button type="submit" className="btn btn-small">
              Save
            </button>
            <button
              type="button"
              className="btn-quiet"
              onClick={() => setBookmarkOpen(false)}
            >
              Cancel
            </button>
          </form>
        )}
      </div>

      {doc.missing && (
        <div className="error-banner reader-banner" role="alert">
          This file is missing from disk. Reading state and annotations are preserved.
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
        {showToc && (
          <TocPanel entries={toc} currentPage={currentPage} onJump={jumpToPage} />
        )}
        <PdfViewer
          ref={viewerRef}
          docId={docId}
          initialPage={initial.page}
          initialOffset={initial.offset}
          zoom={zoom}
          annotations={annotations}
          onPosition={onPosition}
          onMetrics={onMetrics}
          onPdfDoc={onPdfDoc}
          onPageCount={onPageCount}
          onEffectiveScale={onEffectiveScale}
          onCreateAnnotation={onCreateAnnotation}
          onUpdateAnnotation={onUpdateAnnotation}
          onDeleteAnnotation={onDeleteAnnotation}
        />
        {showNotes && (
          <NotesPanel
            annotations={annotations}
            currentPage={currentPage}
            onJump={jumpToAnnotation}
            onCreateNote={onCreateNote}
            onDelete={onDeleteAnnotation}
          />
        )}
      </div>
    </div>
  );
}
