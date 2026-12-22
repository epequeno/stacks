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
import { HIGHLIGHT_COLORS } from "./annotations";
import {
  buildCaptureLayout,
  MIN_CAPTURE_SIZE,
  rectFromPoints,
  type CaptureCanvasSource,
  type CapturePoint,
} from "./capture";
import { copyText } from "./clipboard";
import {
  clamp,
  clientRectsToPdfQuads,
  offsetToPdfY,
  pdfPointToPageFractions,
  pdfYToOffset,
  quadToCssRect,
  type PdfViewportTransformLike,
  type RectBox,
} from "./coords";
import { pageSpacing } from "./pageSpacing";
import { resolveDestPage } from "./pdf";
import { placeSelectionPalette, selectionBounds } from "./selection";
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

export interface NewAnnotation {
  kind: "highlight" | "note" | "bookmark";
  page: number;
  quads?: Quad[] | null;
  color?: string | null;
  text?: string | null;
  anchor_x?: number | null;
  anchor_y?: number | null;
  parent_id?: number | null;
}

export interface AnnotationPatch {
  quads?: Quad[] | null;
  color?: string | null;
  text?: string | null;
  anchor_x?: number | null;
  anchor_y?: number | null;
  parent_id?: number | null;
}

export interface PdfViewerHandle {
  jumpToPage(page: number, offset?: number): void;
  jumpToPdfY(page: number, yPdf: number): void;
  pdfHeight(page: number): number;
  current(): { page: number; offset: number };
  focus(): void;
  clearSelection(): void;
}

interface SelectionInfo {
  page: number;
  quads: Quad[];
  text: string;
  lines: RectBox;
}

export interface PdfViewerProps {
  docId: number;
  initialPage: number;
  initialOffset: number;
  initialPoint?: { x: number; y: number } | null;
  zoom: ZoomMode;
  annotations: Annotation[];
  selectedAnnotationId: number | null;
  missing?: boolean;
  tightPages: boolean;
  captureMode?: boolean;
  onCapture?: (capture: {
    dataUrl: string;
    width: number;
    height: number;
    page: number;
  }) => void;
  onPosition(page: number, offset: number): void;
  onMetrics(fitWidth: number, fitPage: number): void;
  onPdfDoc(doc: PDFDocumentProxy): void;
  onPageCount(count: number): void;
  onEffectiveScale(scale: number): void;
  onNavigatePage(page: number): void;
  onCreateAnnotation(body: NewAnnotation): Promise<void>;
  onSelectAnnotation(annotation: Annotation): void;
  onSelectionChange?(selection: { page: number; text: string } | null): void;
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
  selectedAnnotationId: number | null;
  onDims(num: number, quote: Dims): void;
  onSelection(info: SelectionInfo): void;
  onSelectAnnotation(ann: Annotation): void;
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

function PageView({
  num,
  pdfDoc,
  scale,
  width,
  height,
  rootRef,
  annotations,
  selectedAnnotationId,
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
    const boxes: RectBox[] = rects.map((r) => ({
      left: r.left,
      top: r.top,
      right: r.right,
      bottom: r.bottom,
    }));
    const quads = clientRectsToPdfQuads(
      boxes,
      { left: pageRect.left, top: pageRect.top },
      viewport,
    );
    const text = sel.toString().trim();
    const lines = selectionBounds(boxes);
    if (!text || !lines) return;
    onSelection({ page: num, quads, text, lines });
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
                      className={`hl hl-${a.color ?? "yellow"}${selectedAnnotationId === a.id ? " is-selected" : ""}`}
                      style={{
                        left: `${r.left}px`,
                        top: `${r.top}px`,
                        width: `${r.width}px`,
                        height: `${r.height}px`,
                      }}
                      title={a.text ?? "Highlight"}
                      aria-label={`Highlight: ${a.text ?? "highlight"}`}
                      aria-pressed={selectedAnnotationId === a.id}
                      onClick={(e) => {
                        e.stopPropagation();
                        onSelectAnnotation(a);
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
    initialPoint = null,
    zoom,
    annotations,
    selectedAnnotationId,
    missing = false,
    tightPages,
    captureMode = false,
    onCapture,
    onPosition,
    onMetrics,
    onPdfDoc,
    onPageCount,
    onEffectiveScale,
    onNavigatePage,
    onCreateAnnotation,
    onSelectAnnotation,
    onSelectionChange,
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
  const [palettePos, setPalettePos] = useState<{ left: number; top: number } | null>(null);
  const [copied, setCopied] = useState(false);
  const [loadAttempt, setLoadAttempt] = useState(0);

  const currentRef = useRef({ page: initialPage, offset: initialOffset });
  const lastReportedRef = useRef({ page: 0, offset: -1 });
  const rafRef = useRef<number | null>(null);
  const captureLayerRef = useRef<HTMLDivElement | null>(null);
  const [captureDrag, setCaptureDrag] = useState<{
    start: CapturePoint;
    current: CapturePoint;
  } | null>(null);
  const lastScaleRef = useRef<number | null>(null);
  const lastTightRef = useRef<boolean | null>(null);
  const spacing = pageSpacing(tightPages);
  const pageViewportsRef = useRef<Record<number, PdfViewportTransformLike>>({});
  const paletteRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    setCopied(false);
  }, [selection]);

  useEffect(() => {
    onSelectionChange?.(
      selection ? { page: selection.page, text: selection.text } : null,
    );
  }, [selection, onSelectionChange]);

  useEffect(() => {
    if (!captureMode) setCaptureDrag(null);
  }, [captureMode]);

  const captureLocalPoint = (
    event: React.PointerEvent<HTMLDivElement>,
  ): CapturePoint => {
    const layer = captureLayerRef.current;
    if (!layer) return { x: 0, y: 0 };
    const rect = layer.getBoundingClientRect();
    return {
      x: clamp(event.clientX - rect.left, 0, rect.width),
      y: clamp(event.clientY - rect.top, 0, rect.height),
    };
  };

  const onCaptureDown = (event: React.PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    event.preventDefault();
    const point = captureLocalPoint(event);
    event.currentTarget.setPointerCapture(event.pointerId);
    setCaptureDrag({ start: point, current: point });
  };

  const onCaptureMove = (event: React.PointerEvent<HTMLDivElement>) => {
    if (!captureDrag) return;
    event.preventDefault();
    setCaptureDrag({ ...captureDrag, current: captureLocalPoint(event) });
  };

  const onCaptureUp = (event: React.PointerEvent<HTMLDivElement>) => {
    if (!captureDrag) return;
    event.preventDefault();
    const selection = rectFromPoints(captureDrag.start, captureLocalPoint(event));
    setCaptureDrag(null);
    const layer = captureLayerRef.current;
    const scroller = scrollRef.current;
    if (!layer || !scroller) return;
    if (selection.width < MIN_CAPTURE_SIZE || selection.height < MIN_CAPTURE_SIZE) {
      return;
    }
    const layerRect = layer.getBoundingClientRect();
    const selectionClient = {
      left: layerRect.left + selection.left,
      top: layerRect.top + selection.top,
      width: selection.width,
      height: selection.height,
    };
    const canvases = new Map<number, HTMLCanvasElement>();
    const sources: CaptureCanvasSource[] = [];
    scroller
      .querySelectorAll<HTMLCanvasElement>(".pdf-page canvas.page-canvas")
      .forEach((canvas) => {
        const pageEl = canvas.closest<HTMLElement>(".pdf-page");
        const page = Number(pageEl?.dataset.page);
        if (!pageEl || !Number.isFinite(page)) return;
        const rect = canvas.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0) return;
        const right = rect.left + rect.width;
        const bottom = rect.top + rect.height;
        if (
          right <= selectionClient.left ||
          rect.left >= selectionClient.left + selectionClient.width ||
          bottom <= selectionClient.top ||
          rect.top >= selectionClient.top + selectionClient.height
        ) {
          return;
        }
        canvases.set(page, canvas);
        sources.push({
          page,
          rect: {
            left: rect.left,
            top: rect.top,
            width: rect.width,
            height: rect.height,
          },
          width: canvas.width,
          height: canvas.height,
        });
      });
    const layout = buildCaptureLayout(
      selectionClient,
      sources,
      window.devicePixelRatio || 1,
    );
    if (!layout) return;
    const output = document.createElement("canvas");
    output.width = layout.width;
    output.height = layout.height;
    const context = output.getContext("2d");
    if (!context) return;
    context.fillStyle = "#ffffff";
    context.fillRect(0, 0, layout.width, layout.height);
    for (const draw of layout.draws) {
      const canvas = canvases.get(draw.page);
      if (!canvas) continue;
      context.drawImage(
        canvas,
        draw.sx,
        draw.sy,
        draw.sw,
        draw.sh,
        draw.dx,
        draw.dy,
        draw.dw,
        draw.dh,
      );
    }
    onCapture?.({
      dataUrl: output.toDataURL("image/png"),
      width: layout.width,
      height: layout.height,
      page: layout.page,
    });
  };

  useLayoutEffect(() => {
    if (!selection) {
      setPalettePos(null);
      return;
    }
    const palette = paletteRef.current;
    const scroller = scrollRef.current;
    if (!palette || !scroller) return;
    const area = scroller.getBoundingClientRect();
    const paletteRect = palette.getBoundingClientRect();
    setPalettePos(
      placeSelectionPalette(
        selection.lines,
        { left: area.left, top: area.top, right: area.right, bottom: area.bottom },
        { width: paletteRect.width, height: paletteRect.height },
      ),
    );
  }, [selection, copied]);

  useEffect(() => {
    const clear = () => setSelection(null);
    window.addEventListener("resize", clear);
    return () => window.removeEventListener("resize", clear);
  }, []);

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
    pageViewportsRef.current = {};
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
        const allViewports: Record<number, PdfViewportTransformLike> = {};
        let firstDims: Dims | null = null;
        for (let n = 1; n <= doc.numPages; n++) {
          const page = await doc.getPage(n);
          if (cancelled) return;
          const vp = page.getViewport({ scale: 1 });
          const pageDims = { width: vp.width, height: vp.height };
          allDims[n] = pageDims;
          allViewports[n] = {
            width: vp.width,
            height: vp.height,
            transform: [...vp.transform],
          };
          if (n === 1) firstDims = pageDims;
        }
        if (cancelled || !firstDims) return;
        pageViewportsRef.current = allViewports;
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
    return clamp((viewSize.width - spacing.fitInsetX) / defaultDims.width, 0.5, 4);
  }, [defaultDims, viewSize.width, spacing]);

  const fitPageScale = useMemo(() => {
    if (!defaultDims || viewSize.width <= 0 || viewSize.height <= 0) return 1;
    return clamp(
      Math.min(
        (viewSize.width - spacing.fitInsetX) / defaultDims.width,
        (viewSize.height - spacing.fitInsetY) / defaultDims.height,
      ),
      0.5,
      4,
    );
  }, [defaultDims, viewSize.width, viewSize.height, spacing]);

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
    () => layoutPages(pageSizes, effectiveScale, spacing.gap, spacing.paddingTop),
    [pageSizes, effectiveScale, spacing],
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
      focus() {
        scrollRef.current?.focus();
      },
      clearSelection() {
        setSelection(null);
        window.getSelection()?.removeAllRanges();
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
        if (initialPoint) {
          const viewport = pageViewportsRef.current[initialPage];
          const fractions = viewport
            ? pdfPointToPageFractions(viewport, initialPoint.x, initialPoint.y)
            : null;
          jumpToPage(initialPage, fractions ? fractions.offsetY : initialOffset);
        } else {
          jumpToPage(initialPage, initialOffset);
        }
        setRestored(true);
      });
    });
    return () => {
      cancelAnimationFrame(outer);
      cancelAnimationFrame(inner);
    };
  }, [pdfDoc, defaultDims, restored, initialPage, initialOffset, initialPoint, jumpToPage]);

  // Keep the reading position anchored when zoom, panel width or page spacing changes.
  useLayoutEffect(() => {
    if (!restored) {
      lastScaleRef.current = effectiveScale;
      lastTightRef.current = tightPages;
      return;
    }
    if (lastScaleRef.current == null || lastTightRef.current == null) {
      lastScaleRef.current = effectiveScale;
      lastTightRef.current = tightPages;
      return;
    }
    const scaleChanged = Math.abs(lastScaleRef.current - effectiveScale) > 1e-6;
    const spacingChanged = lastTightRef.current !== tightPages;
    lastScaleRef.current = effectiveScale;
    lastTightRef.current = tightPages;
    if (scaleChanged || spacingChanged) {
      const anchor = currentRef.current;
      jumpToPage(anchor.page, anchor.offset);
    }
  }, [effectiveScale, tightPages, restored, jumpToPage]);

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
      setSelection((current) => (current ? null : current));
      computePosition();
    });
  }, [computePosition]);

  useEffect(
    () => () => {
      if (rafRef.current != null) cancelAnimationFrame(rafRef.current);
    },
    [],
  );

  // Dismiss the selection palette on outside pointer press or Escape.
  useEffect(() => {
    const onDown = (e: PointerEvent) => {
      const target = e.target as Element | null;
      if (target?.closest(".annotation-popover, .reader-ai-panel, .reader-ai-toggle")) {
        return;
      }
      setSelection(null);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setSelection(null);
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

  const createHighlight = async (color: string) => {
    if (!selection) return;
    const sel = selection;
    try {
      await onCreateAnnotation({
        kind: "highlight",
        page: sel.page,
        quads: sel.quads,
        color,
        text: sel.text,
      });
      setSelection(null);
      setPalettePos(null);
      window.getSelection()?.removeAllRanges();
    } catch {
      // Reader shows the save error; keep the selection palette open to retry.
    }
  };

  const copySelectionText = async () => {
    if (!selection) return;
    setCopied(await copyText(selection.text));
  };

  const pageNumbers = useMemo(
    () => Array.from({ length: numPages }, (_, i) => i + 1),
    [numPages],
  );

  const captureRect = captureDrag
    ? rectFromPoints(captureDrag.start, captureDrag.current)
    : null;

  return (
    <div className="pdf-viewport">
      <div
        ref={scrollRef}
        className={`pdf-scroll${tightPages ? " is-tight" : ""}`}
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
          className={`pdf-pages${tightPages ? " is-tight" : ""}`}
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
                selectedAnnotationId={selectedAnnotationId}
                onDims={onDims}
                onSelection={setSelection}
                onSelectAnnotation={onSelectAnnotation}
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
          ref={paletteRef}
          className="annotation-popover selection-popover"
          style={{
            left: `${palettePos?.left ?? 0}px`,
            top: `${palettePos?.top ?? 0}px`,
            visibility: palettePos ? "visible" : "hidden",
          }}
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
          <p className="popover-excerpt">{selection.text.slice(0, 160)}</p>
          <div className="popover-actions">
            <button
              type="button"
              className="btn-quiet btn-small"
              onClick={() => void copySelectionText()}
            >
              {copied ? "Copied" : "Copy text"}
            </button>
          </div>
        </div>
      )}
      </div>
      {captureMode && (
        <div
          ref={captureLayerRef}
          className="pdf-capture-layer"
          onPointerDown={onCaptureDown}
          onPointerMove={onCaptureMove}
          onPointerUp={onCaptureUp}
          onPointerCancel={() => setCaptureDrag(null)}
        >
          {captureRect &&
            captureRect.width > 0 &&
            captureRect.height > 0 && (
              <div
                className="pdf-capture-box"
                style={{
                  left: `${captureRect.left}px`,
                  top: `${captureRect.top}px`,
                  width: `${captureRect.width}px`,
                  height: `${captureRect.height}px`,
                }}
              />
            )}
          <div className="pdf-capture-hint">Drag to capture a screenshot · Esc to cancel</div>
        </div>
      )}
    </div>
  );
});
