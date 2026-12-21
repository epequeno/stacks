import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import * as pdfjsLib from "pdfjs-dist";
import type {
  PDFDocumentProxy,
  PDFPageProxy,
  PageViewport,
  RenderTask,
} from "pdfjs-dist";
import workerUrl from "pdfjs-dist/build/pdf.worker.min.mjs?url";
import { api } from "../api";
import type { Annotation, Quad } from "../types";
import {
  clamp,
  clientRectToPdfQuad,
  offsetToPdfY,
  pdfYToOffset,
  quadToCssRect,
} from "./coords";
import { resolveDestPage } from "./pdf";
import {
  ANCHOR_INSET,
  layoutPages,
  positionForScroll,
  scrollTopForPosition,
  type PageSize,
  type ScrollMetrics,
} from "./position";
import { effectiveScale as resolveZoomScale, type ZoomMode } from "./zoom";

pdfjsLib.GlobalWorkerOptions.workerSrc = workerUrl;

export const HIGHLIGHT_COLORS = ["yellow", "green", "blue", "pink", "orange"] as const;

export interface NewAnnotation {
  kind: "highlight" | "note" | "bookmark";
  page: number;
  quads?: Quad[] | null;
  color?: string | null;
  text?: string | null;
  anchor_x?: number | null;
  anchor_y?: number | null;
}

export interface AnnotationPatch {
  quads?: Quad[] | null;
  color?: string | null;
  text?: string | null;
  anchor_x?: number | null;
  anchor_y?: number | null;
}

export interface PdfViewerHandle {
  jumpToPage(page: number, offset?: number): void;
  jumpToPdfY(page: number, yPdf: number): void;
  pdfHeight(page: number): number;
  current(): { page: number; offset: number };
}

interface SelectionInfo {
  page: number;
  quads: Quad[];
  text: string;
  x: number;
  y: number;
}

interface SelectedAnnotationInfo {
  ann: Annotation;
  x: number;
  y: number;
}

export interface PdfViewerProps {
  docId: number;
  initialPage: number;
  initialOffset: number;
  zoom: ZoomMode;
  annotations: Annotation[];
  missing?: boolean;
  onPosition(page: number, offset: number): void;
  onMetrics(fitWidth: number, fitPage: number): void;
  onPdfDoc(doc: PDFDocumentProxy): void;
  onPageCount(count: number): void;
  onEffectiveScale(scale: number): void;
  onNavigatePage(page: number): void;
  onCreateAnnotation(body: NewAnnotation): Promise<void>;
  onUpdateAnnotation(id: number, patch: AnnotationPatch): Promise<void>;
  onDeleteAnnotation(id: number): Promise<void>;
}

interface Dims {
  width: number;
  height: number;
}

interface PageViewProps {
  num: number;
  pdfDoc: PDFDocumentProxy;
  scale: number;
  width: number;
  height: number;
  rootRef: React.RefObject<HTMLDivElement | null>;
  annotations: Annotation[];
  onDims(num: number, quote: Dims): void;
  onSelection(info: SelectionInfo): void;
  onSelectAnnotation(ann: Annotation, x: number, y: number): void;
  onNavigatePage(page: number): void;
  elRef(el: HTMLDivElement | null): void;
}

interface PageLink {
  left: number;
  top: number;
  width: number;
  height: number;
  page: number;
}

const MAX_CANVAS_PIXELS = 16_000_000;
const PDF_PADDING_TOP = 24;
const PDF_PAGE_GAP = 20;

function PageView({
  num,
  pdfDoc,
  scale,
  width,
  height,
  rootRef,
  annotations,
  onDims,
  onSelection,
  onSelectAnnotation,
  onNavigatePage,
  elRef,
}: PageViewProps) {
  const divRef = useRef<HTMLDivElement | null>(null);
  const renderRef = useRef<HTMLDivElement | null>(null);
  const [visible, setVisible] = useState(false);
  const [viewport, setViewport] = useState<PageViewport | null>(null);
  const [links, setLinks] = useState<PageLink[]>([]);

  useEffect(() => {
    const el = divRef.current;
    const root = rootRef.current;
    if (!el || !root) return;
    const io = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) setVisible(entry.isIntersecting);
      },
      { root, rootMargin: "100% 0px 100% 0px", threshold: 0 },
    );
    io.observe(el);
    return () => io.disconnect();
  }, [rootRef]);

  useEffect(() => {
    const el = renderRef.current;
    if (!el || !visible) return;
    let cancelled = false;
    let task: RenderTask | null = null;
    let textLayer: pdfjsLib.TextLayer | null = null;

    const run = async () => {
      const page: PDFPageProxy = await pdfDoc.getPage(num);
      if (cancelled) return;
      const vp = page.getViewport({ scale });
      const unscaled = page.getViewport({ scale: 1 });
      onDims(num, { width: unscaled.width, height: unscaled.height });
      setViewport(vp);

      el.replaceChildren();
      const canvas = document.createElement("canvas");
      canvas.className = "page-canvas";
      const outputScale = Math.max(
        0.5,
        Math.min(
          window.devicePixelRatio || 1,
          Math.sqrt(MAX_CANVAS_PIXELS / Math.max(1, vp.width * vp.height)),
        ),
      );
      canvas.width = Math.floor(vp.width * outputScale);
      canvas.height = Math.floor(vp.height * outputScale);
      canvas.style.width = `${vp.width}px`;
      canvas.style.height = `${vp.height}px`;
      el.appendChild(canvas);

      const textDiv = document.createElement("div");
      textDiv.className = "textLayer";
      el.appendChild(textDiv);
      el.style.setProperty("--scale-factor", String(scale));
      el.style.setProperty("--total-scale-factor", String(scale));

      task = page.render({
        canvas,
        viewport: vp,
        transform:
          outputScale !== 1 ? [outputScale, 0, 0, outputScale, 0, 0] : undefined,
        background: "#ffffff",
      });
      try {
        await task.promise;
      } catch (e) {
        if (e && typeof e === "object" && "name" in e && e.name === "RenderingCancelledException") {
          return;
        }
        if (!cancelled) console.warn("PDF render error", e);
        return;
      }
      if (cancelled) return;
      try {
        textLayer = new pdfjsLib.TextLayer({
          textContentSource: page.streamTextContent(),
          container: textDiv,
          viewport: vp,
        });
        await textLayer.render();
      } catch (e) {
        if (!cancelled) console.warn("text layer error", e);
      }
      if (cancelled) return;

      // Internal link overlays.
      try {
        const raw = await page.getAnnotations();
        const out: PageLink[] = [];
        for (const a of raw) {
          if (a.subtype !== "Link" || !a.rect) continue;
          const dest = a.dest;
          if (dest == null) continue;
          const targetPage = await resolveDestPage(pdfDoc, dest);
          if (!targetPage) continue;
          const r = vp.convertToViewportRectangle(a.rect as number[]);
          const left = Math.min(r[0], r[2]);
          const top = Math.min(r[1], r[3]);
          out.push({
            left,
            top,
            width: Math.abs(r[2] - r[0]),
            height: Math.abs(r[3] - r[1]),
            page: targetPage,
          });
        }
        if (!cancelled) setLinks(out);
      } catch {
        if (!cancelled) setLinks([]);
      }
    };
    run().catch((e) => {
      if (!cancelled) console.warn("page load error", e);
    });

    return () => {
      cancelled = true;
      task?.cancel();
      textLayer?.cancel();
      el.replaceChildren();
    };
  }, [pdfDoc, num, scale, visible, onDims]);

  const onMouseUp = () => {
    if (!viewport) return;
    const sel = window.getSelection();
    if (!sel || sel.isCollapsed || sel.rangeCount === 0) return;
    const range = sel.getRangeAt(0);
    const textDiv = divRef.current?.querySelector(".textLayer");
    if (!textDiv || !textDiv.contains(range.commonAncestorContainer)) return;
    const rects = Array.from(range.getClientRects()).filter(
      (r) => r.width > 1 && r.height > 1,
    );
    if (rects.length === 0) return;
    const pageRect = divRef.current!.getBoundingClientRect();
    const quads = rects.map((r) =>
      clientRectToPdfQuad(
        { left: r.left, top: r.top, right: r.right, bottom: r.bottom },
        { left: pageRect.left, top: pageRect.top },
        viewport,
      ),
    );
    const text = sel.toString().trim();
    if (!text) return;
    const last = rects[rects.length - 1];
    onSelection({
      page: num,
      quads,
      text,
      x: Math.min(window.innerWidth - 300, last.right),
      y: Math.min(window.innerHeight - 80, last.bottom + 8),
    });
  };

  return (
    <div
      ref={(el) => {
        divRef.current = el;
        elRef(el);
      }}
      className="pdf-page"
      data-page={num}
      style={{ width: `${width}px`, height: `${height}px` }}
      onMouseUp={onMouseUp}
    >
      <div ref={renderRef} className="page-render" />
      {viewport && (
        <>
          <div className="highlight-layer">
            {annotations
              .filter((a) => a.kind === "highlight")
              .flatMap((a) =>
                (a.quads ?? []).map((q, idx) => {
                  const r = quadToCssRect(q, viewport);
                  return (
                    <button
                      key={`${a.id}-${idx}`}
                      type="button"
                      className={`hl hl-${a.color ?? "yellow"}`}
                      style={{
                        left: `${r.left}px`,
                        top: `${r.top}px`,
                        width: `${r.width}px`,
                        height: `${r.height}px`,
                      }}
                      title={a.text ?? "Highlight"}
                      aria-label={`Highlight: ${a.text ?? "highlight"}`}
                      onClick={(e) => {
                        e.stopPropagation();
                        onSelectAnnotation(a, e.clientX, e.clientY);
                      }}
                    />
                  );
                }),
              )}
          </div>
          {links.map((l, i) => (
            <button
              key={i}
              type="button"
              className="pdf-link"
              style={{
                left: `${l.left}px`,
                top: `${l.top}px`,
                width: `${l.width}px`,
                height: `${l.height}px`,
              }}
              aria-label={`Go to page ${l.page}`}
              title={`Go to page ${l.page}`}
              onClick={() => onNavigatePage(l.page)}
            />
          ))}
        </>
      )}
    </div>
  );
}

export const PdfViewer = forwardRef<PdfViewerHandle, PdfViewerProps>(function PdfViewer(
  {
    docId,
    initialPage,
    initialOffset,
    zoom,
    annotations,
    missing = false,
    onPosition,
    onMetrics,
    onPdfDoc,
    onPageCount,
    onEffectiveScale,
    onNavigatePage,
    onCreateAnnotation,
    onUpdateAnnotation,
    onDeleteAnnotation,
  },
  ref,
) {
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const pageRefs = useRef<Map<number, HTMLDivElement>>(new Map());
  const [pdfDoc, setPdfDoc] = useState<PDFDocumentProxy | null>(null);
  const [numPages, setNumPages] = useState(0);
  const [defaultDims, setDefaultDims] = useState<Dims | null>(null);
  const [dims, setDims] = useState<Record<number, Dims>>({});
  const [viewSize, setViewSize] = useState({ width: 0, height: 0 });
  const [error, setError] = useState<string | null>(null);
  const [restored, setRestored] = useState(false);
  const [selection, setSelection] = useState<SelectionInfo | null>(null);
  const [selectedAnn, setSelectedAnn] = useState<SelectedAnnotationInfo | null>(null);
  const [noteDraft, setNoteDraft] = useState("");
  const [loadAttempt, setLoadAttempt] = useState(0);

  const currentRef = useRef({ page: initialPage, offset: initialOffset });
  const lastReportedRef = useRef({ page: 0, offset: -1 });
  const rafRef = useRef<number | null>(null);
  const lastScaleRef = useRef<number | null>(null);

  // Load the PDF document and its page sizes up front so mixed-size layouts
  // and restored positions are exact before pages become visible.
  useEffect(() => {
    let cancelled = false;
    let loadedDoc: PDFDocumentProxy | null = null;
    setError(null);
    setRestored(false);
    setPdfDoc(null);
    setNumPages(0);
    setDims({});
    setDefaultDims(null);
    const task = pdfjsLib.getDocument({
      url: api.fileUrl(docId),
      cMapUrl: "/pdfjs/cmaps/",
      cMapPacked: true,
      standardFontDataUrl: "/pdfjs/standard_fonts/",
    });
    task.promise
      .then(async (doc) => {
        if (cancelled) {
          void doc.destroy();
          return;
        }
        loadedDoc = doc;
        const allDims: Record<number, Dims> = {};
        let firstDims: Dims | null = null;
        for (let n = 1; n <= doc.numPages; n++) {
          const page = await doc.getPage(n);
          if (cancelled) return;
          const vp = page.getViewport({ scale: 1 });
          const pageDims = { width: vp.width, height: vp.height };
          allDims[n] = pageDims;
          if (n === 1) firstDims = pageDims;
        }
        if (cancelled || !firstDims) return;
        setDims(allDims);
        setDefaultDims(firstDims);
        setNumPages(doc.numPages);
        setPdfDoc(doc);
        onPdfDoc(doc);
        onPageCount(doc.numPages);
      })
      .catch((e) => {
        if (!cancelled) setError((e as Error).message || "Could not load PDF");
      });
    return () => {
      cancelled = true;
      if (loadedDoc) void loadedDoc.destroy();
      void task.destroy();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [docId, loadAttempt]);

  // Track container size for fit-width / fit-page.
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const update = () => setViewSize({ width: el.clientWidth, height: el.clientHeight });
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const fitWidthScale = useMemo(() => {
    if (!defaultDims || viewSize.width <= 0) return 1;
    return clamp((viewSize.width - 56) / defaultDims.width, 0.5, 4);
  }, [defaultDims, viewSize.width]);

  const fitPageScale = useMemo(() => {
    if (!defaultDims || viewSize.width <= 0 || viewSize.height <= 0) return 1;
    return clamp(
      Math.min(
        (viewSize.width - 56) / defaultDims.width,
        (viewSize.height - 56) / defaultDims.height,
      ),
      0.5,
      4,
    );
  }, [defaultDims, viewSize.width, viewSize.height]);

  const effectiveScale = resolveZoomScale(zoom, fitWidthScale, fitPageScale);

  useEffect(() => {
    onMetrics(fitWidthScale, fitPageScale);
  }, [fitWidthScale, fitPageScale, onMetrics]);

  useEffect(() => {
    onEffectiveScale(effectiveScale);
  }, [effectiveScale, onEffectiveScale]);

  const onDims = useCallback((pageNum: number, next: Dims) => {
    setDims((prev) => {
      const cur = prev[pageNum];
      if (
        cur &&
        Math.abs(cur.width - next.width) < 0.05 &&
        Math.abs(cur.height - next.height) < 0.05
      ) {
        return prev;
      }
      return { ...prev, [pageNum]: next };
    });
  }, []);

  const dimsFor = useCallback(
    (pageNum: number): Dims => dims[pageNum] ?? defaultDims ?? { width: 612, height: 792 },
    [dims, defaultDims],
  );

  const pageSizes = useMemo<PageSize[]>(
    () =>
      Array.from({ length: numPages }, (_, index) => {
        const page = index + 1;
        const d = dimsFor(page);
        return { page, width: d.width, height: d.height };
      }),
    [numPages, dimsFor],
  );

  const pageBoxes = useMemo(
    () => layoutPages(pageSizes, effectiveScale, PDF_PAGE_GAP, PDF_PADDING_TOP),
    [pageSizes, effectiveScale],
  );

  const measureMetrics = useCallback(
    (container: HTMLDivElement): ScrollMetrics => ({
      scrollTop: container.scrollTop,
      clientHeight: container.clientHeight,
      scrollHeight: Math.max(container.clientHeight, container.scrollHeight),
    }),
    [],
  );

  const jumpToPage = useCallback(
    (page: number, offset = 0) => {
      const container = scrollRef.current;
      if (!container || numPages === 0) return;
      const target = clamp(Math.round(page), 1, numPages);
      const metrics = measureMetrics(container);
      const scrollTop = scrollTopForPosition(
        pageBoxes,
        { page: target, offset: clamp(offset, 0, 1) },
        metrics,
        ANCHOR_INSET,
      );
      container.scrollTop = scrollTop;
      currentRef.current = positionForScroll(
        pageBoxes,
        { ...metrics, scrollTop: container.scrollTop },
        ANCHOR_INSET,
      );
    },
    [numPages, pageBoxes, measureMetrics],
  );

  useImperativeHandle(
    ref,
    () => ({
      jumpToPage,
      jumpToPdfY(page: number, yPdf: number) {
        const h = dimsFor(page).height;
        jumpToPage(page, pdfYToOffset(yPdf, h));
      },
      pdfHeight(page: number) {
        return dimsFor(page).height;
      },
      current() {
        return currentRef.current;
      },
    }),
    [jumpToPage, dimsFor],
  );

  // Restore the saved reading position before revealing the pages.
  useEffect(() => {
    if (!pdfDoc || !defaultDims || restored) return;
    let inner = 0;
    const outer = requestAnimationFrame(() => {
      inner = requestAnimationFrame(() => {
        jumpToPage(initialPage, initialOffset);
        setRestored(true);
      });
    });
    return () => {
      cancelAnimationFrame(outer);
      cancelAnimationFrame(inner);
    };
  }, [pdfDoc, defaultDims, restored, initialPage, initialOffset, jumpToPage]);

  // Keep the reading position anchored when zoom or panel width changes the scale.
  useLayoutEffect(() => {
    if (!restored) {
      lastScaleRef.current = effectiveScale;
      return;
    }
    if (lastScaleRef.current == null) {
      lastScaleRef.current = effectiveScale;
      return;
    }
    if (Math.abs(lastScaleRef.current - effectiveScale) > 1e-6) {
      lastScaleRef.current = effectiveScale;
      const anchor = currentRef.current;
      jumpToPage(anchor.page, anchor.offset);
    }
  }, [effectiveScale, restored, jumpToPage]);

  const computePosition = useCallback(() => {
    const container = scrollRef.current;
    if (!container || numPages === 0) return;
    const pos = positionForScroll(
      pageBoxes,
      measureMetrics(container),
      ANCHOR_INSET,
    );
    currentRef.current = pos;
    const prev = lastReportedRef.current;
    if (prev.page !== pos.page || Math.abs(prev.offset - pos.offset) > 0.001) {
      lastReportedRef.current = { page: pos.page, offset: pos.offset };
      onPosition(pos.page, pos.offset);
    }
  }, [numPages, pageBoxes, measureMetrics, onPosition]);

  const onScroll = useCallback(() => {
    if (rafRef.current != null) return;
    rafRef.current = requestAnimationFrame(() => {
      rafRef.current = null;
      computePosition();
    });
  }, [computePosition]);

  useEffect(
    () => () => {
      if (rafRef.current != null) cancelAnimationFrame(rafRef.current);
    },
    [],
  );

  // Dismiss popovers on outside pointer press or Escape.
  useEffect(() => {
    const onDown = (e: PointerEvent) => {
      const target = e.target as Element | null;
      if (target?.closest(".annotation-popover")) return;
      setSelection(null);
      setSelectedAnn(null);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setSelection(null);
        setSelectedAnn(null);
      }
    };
    document.addEventListener("pointerdown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, []);

  const annotationsByPage = useMemo(() => {
    const map = new Map<number, Annotation[]>();
    for (const a of annotations) {
      const list = map.get(a.page);
      if (list) list.push(a);
      else map.set(a.page, [a]);
    }
    return map;
  }, [annotations]);

  const handleSelectAnnotation = useCallback(
    (ann: Annotation, x: number, y: number) => {
      setSelection(null);
      setSelectedAnn({ ann, x, y });
      const anchor = ann.quads?.[0];
      const note =
        anchor != null
          ? annotations.find(
              (n) =>
                n.kind === "note" &&
                n.page === ann.page &&
                n.anchor_x != null &&
                n.anchor_y != null &&
                Math.abs(n.anchor_x - anchor[0]) < 0.05 &&
                Math.abs(n.anchor_y - anchor[3]) < 0.05,
            )
          : undefined;
      setNoteDraft(note?.text ?? "");
    },
    [annotations],
  );

  const selectedNote = useMemo(() => {
    if (!selectedAnn) return undefined;
    const anchor = selectedAnn.ann.quads?.[0];
    if (!anchor) return undefined;
    return annotations.find(
      (n) =>
        n.kind === "note" &&
        n.page === selectedAnn.ann.page &&
        n.anchor_x != null &&
        n.anchor_y != null &&
        Math.abs(n.anchor_x - anchor[0]) < 0.05 &&
        Math.abs(n.anchor_y - anchor[3]) < 0.05,
    );
  }, [selectedAnn, annotations]);

  const createHighlight = async (color: string) => {
    if (!selection) return;
    const sel = selection;
    setSelection(null);
    window.getSelection()?.removeAllRanges();
    await onCreateAnnotation({
      kind: "highlight",
      page: sel.page,
      quads: sel.quads,
      color,
      text: sel.text,
    });
  };

  const saveSelectedNote = async () => {
    if (!selectedAnn) return;
    const anchor = selectedAnn.ann.quads?.[0];
    if (!anchor) return;
    const text = noteDraft.trim();
    if (!text) return;
    if (selectedNote) {
      await onUpdateAnnotation(selectedNote.id, { text });
    } else {
      await onCreateAnnotation({
        kind: "note",
        page: selectedAnn.ann.page,
        text,
        anchor_x: anchor[0],
        anchor_y: anchor[3],
      });
    }
    setSelectedAnn(null);
  };

  const pageNumbers = useMemo(
    () => Array.from({ length: numPages }, (_, i) => i + 1),
    [numPages],
  );

  return (
    <div
      ref={scrollRef}
      className="pdf-scroll"
      onScroll={onScroll}
      tabIndex={0}
      aria-label="PDF pages"
    >
      {error && (
        <div className="pdf-error-state" role="alert">
          <h2>{missing ? "This PDF file is missing" : "Could not display this PDF"}</h2>
          <p>
            {missing
              ? "The indexed file is no longer on disk. Restore it and retry, or return to the library."
              : error}
          </p>
          <div className="pdf-error-actions">
            <button
              type="button"
              className="btn"
              onClick={() => {
                setError(null);
                setLoadAttempt((n) => n + 1);
              }}
            >
              Retry
            </button>
          </div>
        </div>
      )}
      {!error && !pdfDoc && <p className="muted pdf-loading">Loading PDF…</p>}
      {pdfDoc && defaultDims && (
        <div
          className="pdf-pages"
          style={{ visibility: restored ? "visible" : "hidden" }}
        >
          {pageNumbers.map((n) => {
            const d = dimsFor(n);
            return (
              <PageView
                key={n}
                num={n}
                pdfDoc={pdfDoc}
                scale={effectiveScale}
                width={d.width * effectiveScale}
                height={d.height * effectiveScale}
                rootRef={scrollRef}
                annotations={annotationsByPage.get(n) ?? []}
                onDims={onDims}
                onSelection={setSelection}
                onSelectAnnotation={handleSelectAnnotation}
                onNavigatePage={onNavigatePage}
                elRef={(el) => {
                  if (el) pageRefs.current.set(n, el);
                }}
              />
            );
          })}
        </div>
      )}

      {selection && (
        <div
          className="annotation-popover selection-popover"
          style={{ left: `${selection.x}px`, top: `${selection.y}px` }}
          role="dialog"
          aria-label="New highlight"
        >
          <div className="popover-row">
            <span className="popover-label">Highlight</span>
            {HIGHLIGHT_COLORS.map((c) => (
              <button
                key={c}
                type="button"
                className={`swatch swatch-${c}`}
                aria-label={`Highlight in ${c}`}
                title={c}
                onClick={() => void createHighlight(c)}
              />
            ))}
          </div>
          <p className="popover-excerpt">{selection.text.slice(0, 120)}</p>
        </div>
      )}

      {selectedAnn && (
        <div
          className="annotation-popover"
          style={{
            left: `${Math.min(selectedAnn.x, window.innerWidth - 300)}px`,
            top: `${Math.min(selectedAnn.y + 8, window.innerHeight - 230)}px`,
          }}
          role="dialog"
          aria-label="Edit highlight"
        >
          <div className="popover-row">
            <span className="popover-label">Color</span>
            {HIGHLIGHT_COLORS.map((c) => (
              <button
                key={c}
                type="button"
                className={`swatch swatch-${c}${selectedAnn.ann.color === c ? " is-current" : ""}`}
                aria-label={`Recolor ${c}`}
                title={c}
                onClick={() =>
                  void onUpdateAnnotation(selectedAnn.ann.id, { color: c })
                }
              />
            ))}
          </div>
          {selectedAnn.ann.text && (
            <p className="popover-excerpt">{selectedAnn.ann.text.slice(0, 160)}</p>
          )}
          <label className="popover-note">
            <span>Note</span>
            <textarea
              rows={3}
              value={noteDraft}
              onChange={(e) => setNoteDraft(e.target.value)}
              placeholder="Attach a note to this highlight"
            />
          </label>
          <div className="popover-actions">
            <button type="button" className="btn btn-small" onClick={() => void saveSelectedNote()}>
              Save note
            </button>
            <button
              type="button"
              className="btn btn-small btn-danger"
              onClick={() => {
                const id = selectedAnn.ann.id;
                setSelectedAnn(null);
                void onDeleteAnnotation(id);
              }}
            >
              Delete
            </button>
          </div>
        </div>
      )}
    </div>
  );
});
