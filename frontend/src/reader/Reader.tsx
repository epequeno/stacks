import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { PDFDocumentProxy } from "pdfjs-dist";
import { api } from "../api";
import { errorMessage, displayTitle, formatBytes } from "../format";
import { catalogReturnHref, readCatalogReturn } from "../library/returnState";
import { Link } from "../router";
import { Icon } from "../catalog/Icon";
import type {
  Annotation,
  BookFolderMapping,
  DocumentDetail,
  PendingScreenshot,
  ReadingState,
} from "../types";
import { ChapterPanel } from "../chapters/ChapterPanel";
import { jumpTarget, sortAnnotations } from "./annotations";
import {
  citationOriginForPort,
  validateCitationPage,
  type CitationPoint,
  type CitationVisit,
} from "./citations";
import { CitationProblem } from "./CitationProblem";
import { clamp, offsetToPdfY } from "./coords";
import { parseDeepLinkPage } from "./deepLink";
import { isEditableTarget } from "./keyboard";
import {
  PdfViewer,
  type AnnotationPatch,
  type NewAnnotation,
  type PdfViewerHandle,
} from "./PdfViewer";
import { NotesPanel } from "./NotesPanel";
import {
  TIGHT_PAGES_STORAGE_KEY,
  parseTightPagesPreference,
} from "./pageSpacing";
import { ReaderAskPanel } from "./ReaderAskPanel";
import type { ReaderTextSelection } from "./readerAsk";
import { ReadingStateSaver, waitForPendingStateWrites } from "./save";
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

export function Reader({
  docId,
  citation = null,
  daemonPort = null,
}: {
  docId: number;
  citation?: CitationVisit | null;
  daemonPort?: number | null;
}) {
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
  const [showAi, setShowAi] = useState(false);
  const [selectedPassage, setSelectedPassage] =
    useState<ReaderTextSelection | null>(null);
  const [bookmarkOpen, setBookmarkOpen] = useState(false);
  const [bookmarkLabel, setBookmarkLabel] = useState("");
  const [bookmarkSaving, setBookmarkSaving] = useState(false);
  const [bookmarkStatus, setBookmarkStatus] = useState<"idle" | "saving" | "error">("idle");
  const [selectedAnnotationId, setSelectedAnnotationId] = useState<number | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [savedState, setSavedState] = useState<ReadingState | null>(null);
  const [shelved, setShelved] = useState(false);
  const [shelfBusy, setShelfBusy] = useState(false);
  const [captureMode, setCaptureMode] = useState(false);
  const [captureBusy, setCaptureBusy] = useState(false);
  const [pendingScreenshots, setPendingScreenshots] =
    useState<PendingScreenshot[]>([]);
  const [tightPages, setTightPages] = useState(() => {
    try {
      return parseTightPagesPreference(window.localStorage.getItem(TIGHT_PAGES_STORAGE_KEY));
    } catch {
      return true;
    }
  });
  const [temporary, setTemporary] = useState(citation != null);
  const [citationPoint, setCitationPoint] = useState<CitationPoint | null>(
    citation?.point ?? null,
  );
  const [citationPageError, setCitationPageError] = useState<string | null>(null);
  const [resumeBusy, setResumeBusy] = useState<"return" | "continue" | null>(null);
  const [resumeError, setResumeError] = useState<string | null>(null);
  const narrow = useMediaQuery("(max-width: 900px)");
  const [backHref] = useState(() => catalogReturnHref(readCatalogReturn(), docId));

  const viewerRef = useRef<PdfViewerHandle>(null);
  const showAiRef = useRef(false);
  const pageRef = useRef(1);
  const offsetRef = useRef(0);
  const zoomRef = useRef<ZoomMode>("fit-width");
  const metricsRef = useRef({ fitWidth: 1, fitPage: 1 });
  const readyRef = useRef(false);
  const temporaryRef = useRef(citation != null);
  const suppressPositionRef = useRef(false);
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
    const controller = new AbortController();
    readyRef.current = false;
    setReady(false);
    setLoadError(null);
    setResumeError(null);
    setResumeBusy(null);
    setCitationPageError(null);
    setSelectedPassage(null);
    setCaptureMode(false);
    saver.deactivate();
    const load = async () => {
      await waitForPendingStateWrites();
      if (cancelled) return;
      const opts = { signal: controller.signal };
      const [d, state, anns, folder] = await Promise.all([
        api.doc(docId, opts),
        api.getState(docId, opts),
        api.annotations(docId, opts),
        api.bookFolder(docId, opts),
      ]);
      if (cancelled) return;
      setDoc(d);
      setBookFolder(folder);
      setSavedState(state);
      setShelved(d.shelved);
      setShelfBusy(false);
      setAnnotations(sortAnnotations(anns));
      const savedZoom = state?.zoom ?? null;
      const zoomMode = fromSavedZoom(savedZoom);
      setZoom(zoomMode);
      zoomRef.current = zoomMode;
      if (citation) {
        temporaryRef.current = true;
        setTemporary(true);
        const page = citation.page;
        setCitationPoint(citation.point);
        setInitial({ page, offset: 0 });
        pageRef.current = page;
        offsetRef.current = 0;
        lastSavedPageRef.current = page;
        lastAtEndRef.current = false;
        setCurrentPage(page);
        setPageInput(String(page));
        saver.deactivate();
      } else {
        temporaryRef.current = false;
        setTemporary(false);
        setCitationPoint(null);
        const requestedPage = parseDeepLinkPage(window.location.search);
        const deepPage =
          requestedPage != null && (d.pages == null || requestedPage <= d.pages)
            ? requestedPage
            : null;
        const page = deepPage ?? state?.page ?? 1;
        const offset = deepPage != null ? 0 : (state?.offset ?? 0);
        setInitial({ page, offset });
        pageRef.current = page;
        offsetRef.current = offset;
        lastSavedPageRef.current = page;
        lastAtEndRef.current = false;
        setCurrentPage(page);
        setPageInput(String(page));
        saver.activate({ page, offset, zoom: savedZoom });
        if (requestedPage != null) {
          window.history.replaceState(null, "", `/read/${docId}`);
        }
      }
      readyRef.current = true;
      setReady(true);
    };
    void load().catch((e) => {
      if (!cancelled) setLoadError(errorMessage(e));
    });
    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [citation, docId, loadAttempt, saver]);

  useEffect(() => {
    if (!temporary || !citation || numPages <= 0) {
      setCitationPageError(null);
      return;
    }
    setCitationPageError(validateCitationPage(citation.page, numPages));
  }, [citation, numPages, temporary]);

  // opened is once per reader session; load errors and PDF retries do not repeat it.
  useEffect(() => {
    api.opened(docId).catch(() => {});
  }, [docId]);

  const toggleTightPages = useCallback(() => {
    setTightPages((current) => {
      const next = !current;
      try {
        window.localStorage.setItem(TIGHT_PAGES_STORAGE_KEY, String(next));
      } catch {
        // A blocked storage backend should not prevent the layout toggle.
      }
      return next;
    });
  }, []);

  const toggleShelf = useCallback(async () => {
    if (shelfBusy) return;
    const next = !shelved;
    setShelfBusy(true);
    try {
      await api.setShelf(docId, next);
      setShelved(next);
    } catch (e) {
      setActionError(errorMessage(e));
    } finally {
      setShelfBusy(false);
    }
  }, [docId, shelved, shelfBusy]);

  const changeZoom = useCallback(
    (mode: ZoomMode) => {
      zoomRef.current = mode;
      setZoom(mode);
      if (!temporaryRef.current) {
        saver.update({
          zoom: persistedZoom(mode, metricsRef.current.fitWidth, metricsRef.current.fitPage),
        });
        void saver.flush();
      }
    },
    [saver],
  );

  const onPosition = useCallback(
    (page: number, offset: number) => {
      if (!readyRef.current || suppressPositionRef.current) return;
      pageRef.current = page;
      offsetRef.current = offset;
      if (!temporaryRef.current) {
        saver.update({ page, offset });
      }
      const pageChanged = page !== lastSavedPageRef.current;
      if (pageChanged) {
        lastSavedPageRef.current = page;
        setCurrentPage(page);
        setPageInput(String(page));
      }
      if (!temporaryRef.current) {
        const atEnd = numPages > 0 && page >= numPages && offset >= 0.95;
        if (pageChanged || (atEnd && !lastAtEndRef.current)) {
          if (atEnd) lastAtEndRef.current = true;
          void saver.flush();
        }
        if (!atEnd) lastAtEndRef.current = false;
      }
    },
    [saver, numPages],
  );

  useEffect(() => {
    if (!ready || temporary) return;
    const timer = window.setInterval(() => {
      if (saver.hasPending()) void saver.flush();
    }, 15000);
    return () => window.clearInterval(timer);
  }, [ready, saver, temporary]);

  useEffect(() => {
    if (!ready || temporary) return;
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
  }, [ready, saver, temporary]);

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
      if (
        readyRef.current &&
        !temporaryRef.current &&
        zoomRef.current === "fit-page"
      ) {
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

  const replaceCitationUrl = useCallback(() => {
    if (window.location.pathname.startsWith("/read/by-hash/")) {
      window.history.replaceState(null, "", `/read/${docId}`);
    }
  }, [docId]);

  const returnToSaved = useCallback(async () => {
    if (resumeBusy) return;
    setResumeError(null);
    setResumeBusy("return");
    try {
      const latest = await api.getState(docId);
      const target = latest ?? savedState;
      if (!target) {
        setResumeError(
          "No saved reading position is available. Use Continue from here or Back to library.",
        );
        return;
      }
      setSavedState(target);
      const targetZoom = fromSavedZoom(target.zoom ?? null);
      replaceCitationUrl();
      suppressPositionRef.current = true;
      zoomRef.current = targetZoom;
      setZoom(targetZoom);
      pageRef.current = target.page;
      offsetRef.current = target.offset;
      lastSavedPageRef.current = target.page;
      setCurrentPage(target.page);
      setPageInput(String(target.page));
      await new Promise<void>((resolve) =>
        window.requestAnimationFrame(() =>
          window.requestAnimationFrame(() => resolve()),
        ),
      );
      viewerRef.current?.jumpToPage(target.page, target.offset);
      await new Promise<void>((resolve) =>
        window.requestAnimationFrame(() => resolve()),
      );
      pageRef.current = target.page;
      offsetRef.current = target.offset;
      lastSavedPageRef.current = target.page;
      setCurrentPage(target.page);
      setPageInput(String(target.page));
      lastAtEndRef.current = false;
      suppressPositionRef.current = false;
      temporaryRef.current = false;
      setTemporary(false);
      saver.activate({
        page: target.page,
        offset: target.offset,
        zoom: target.zoom ?? null,
      });
    } catch (error) {
      suppressPositionRef.current = false;
      setResumeError(errorMessage(error));
    } finally {
      setResumeBusy(null);
    }
  }, [docId, replaceCitationUrl, resumeBusy, savedState, saver]);

  const continueFromCitation = useCallback(async () => {
    if (resumeBusy) return;
    setResumeError(null);
    setResumeBusy("continue");
    const page = pageRef.current;
    const offset = offsetRef.current;
    const zoomValue = persistedZoom(
      zoomRef.current,
      metricsRef.current.fitWidth,
      metricsRef.current.fitPage,
    );
    try {
      const saved = await api.putState(docId, { page, offset, zoom: zoomValue });
      setSavedState(saved);
      replaceCitationUrl();
      lastSavedPageRef.current = page;
      lastAtEndRef.current = false;
      temporaryRef.current = false;
      setTemporary(false);
      saver.activate({ page, offset, zoom: zoomValue });
    } catch (error) {
      setResumeError(errorMessage(error));
    } finally {
      setResumeBusy(null);
    }
  }, [docId, replaceCitationUrl, resumeBusy, saver]);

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
      if (narrow) {
        setShowNotes(false);
        setShowAi(false);
      }
    }
  }, [narrow, showChapter]);

  const openNotesFromChapter = useCallback(() => {
    setShowNotes(true);
    setShowAi(false);
    if (narrow) setShowChapter(false);
  }, [narrow]);

  const toggleToc = useCallback(() => {
    const next = !showToc;
    setShowToc(next);
    if (next) {
      setShowChapter(false);
      if (narrow) {
        setShowNotes(false);
        setShowAi(false);
      }
    }
  }, [narrow, showToc]);

  const toggleNotes = useCallback(() => {
    const next = !showNotes;
    setShowNotes(next);
    if (next) {
      setShowAi(false);
      if (narrow) {
        setShowToc(false);
        setShowChapter(false);
      }
    }
  }, [narrow, showNotes]);

  const toggleAi = useCallback(() => {
    const next = !showAiRef.current;
    showAiRef.current = next;
    setShowAi(next);
    if (next) {
      setShowNotes(false);
      if (narrow) {
        setShowToc(false);
        setShowChapter(false);
      }
      if (selectedPassage) viewerRef.current?.clearSelection();
    } else {
      setSelectedPassage(null);
      viewerRef.current?.clearSelection();
    }
  }, [narrow, selectedPassage]);

  const closeAi = useCallback(() => {
    showAiRef.current = false;
    setShowAi(false);
    setSelectedPassage(null);
    viewerRef.current?.clearSelection();
  }, []);

  const clearPdfSelection = useCallback(() => {
    viewerRef.current?.clearSelection();
    setSelectedPassage(null);
  }, []);

  useEffect(() => {
    showAiRef.current = showAi;
  }, [showAi]);

  const toggleCapture = useCallback(() => {
    if (captureBusy) return;
    if (captureMode) {
      setCaptureMode(false);
      return;
    }
    viewerRef.current?.clearSelection();
    setSelectedPassage(null);
    setActionError(null);
    setCaptureMode(true);
  }, [captureBusy, captureMode]);

  const handleScreenshotCapture = useCallback(
    async (capture: { dataUrl: string; width: number; height: number; page: number }) => {
      setCaptureMode(false);
      const comma = capture.dataUrl.indexOf(",");
      const dataBase64 = comma >= 0 ? capture.dataUrl.slice(comma + 1) : "";
      if (!dataBase64) {
        setActionError("Could not capture that area.");
        return;
      }
      setCaptureBusy(true);
      setActionError(null);
      try {
        const saved = await api.saveScreenshot({
          doc_id: docId,
          page: capture.page,
          media_type: "image/png",
          data_base64: dataBase64,
        });
        setPendingScreenshots((current) => [
          ...current,
          {
            id: saved.filename,
            name: saved.filename,
            media_type: "image/png",
            data_base64: dataBase64,
            data_url: capture.dataUrl,
            saved_path: saved.path,
          },
        ]);
        if (!showAiRef.current) {
          showAiRef.current = true;
          setShowAi(true);
          setShowNotes(false);
          if (narrow) {
            setShowToc(false);
            setShowChapter(false);
          }
        }
      } catch (error) {
        setActionError(errorMessage(error));
      } finally {
        setCaptureBusy(false);
      }
    },
    [docId, narrow],
  );

  const onPdfSelectionChange = useCallback(
    (next: ReaderTextSelection | null) => {
      if (next) setSelectedPassage(next);
      else if (!showAiRef.current) setSelectedPassage(null);
    },
    [],
  );

  useEffect(() => {
    if (!narrow) return;
    if (showChapter) {
      if (showToc) setShowToc(false);
      if (showNotes) setShowNotes(false);
      if (showAi) setShowAi(false);
    } else if (showToc) {
      if (showNotes) setShowNotes(false);
      if (showAi) setShowAi(false);
    } else if (showNotes && showAi) {
      setShowAi(false);
    }
  }, [narrow, showToc, showNotes, showChapter, showAi]);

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
      if (captureMode) {
        if (e.key === "Escape") {
          e.preventDefault();
          setCaptureMode(false);
        }
        return;
      }
      if (e.key === "Escape") {
        if (bookmarkOpen) setBookmarkOpen(false);
        else if (showAi) closeAi();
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
        case "a":
          toggleAi();
          break;
        case "s":
          toggleCapture();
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
    toggleAi,
    closeAi,
    toggleCapture,
    captureMode,
    narrow,
    bookmarkOpen,
    showChapter,
    showToc,
    showNotes,
    showAi,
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

  if (citationPageError) {
    return (
      <CitationProblem
        title="Citation page unavailable"
        message={citationPageError}
        docId={docId}
      />
    );
  }

  const title = displayTitle(doc.title, doc.path);
  const citationOrigin =
    citationOriginForPort(daemonPort) ??
    (typeof window !== "undefined" ? window.location.origin : "");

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
                onKeyDown={(e) => {
                  if (e.key !== "Enter") return;
                  e.preventDefault();
                  const n = Number(pageInput);
                  if (Number.isFinite(n)) jumpToPage(n);
                  else setPageInput(String(currentPage));
                }}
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
              className={`btn-quiet${tightPages ? " active" : ""}`}
              aria-pressed={tightPages}
              title="Reduce space between PDF pages for continuous reading"
              onClick={toggleTightPages}
            >
              Tight pages
            </button>
            <button
              type="button"
              className={`btn-quiet shelf-toolbar-toggle${shelved ? " active" : ""}`}
              aria-pressed={shelved}
              aria-label={
                shelved ? "Remove from Reading now" : "Add to Reading now"
              }
              title={
                shelved ? "Remove from Reading now" : "Add to Reading now"
              }
              disabled={shelfBusy}
              onClick={() => void toggleShelf()}
            >
              <Icon name="star" size={17} filled={shelved} />
            </button>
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
              className={`btn-quiet reader-capture-toggle${captureMode ? " active" : ""}`}
              aria-pressed={captureMode}
              aria-keyshortcuts="s"
              disabled={captureBusy}
              title="Drag over the page to capture a screenshot"
              onClick={toggleCapture}
            >
              <Icon name="image" size={16} />
              <span>{captureBusy ? "Saving…" : "Screenshot"}</span>
            </button>
            <button
              type="button"
              className={`btn-quiet reader-ai-toggle${showAi ? " active" : ""}`}
              aria-pressed={showAi}
              aria-keyshortcuts="a"
              onClick={toggleAi}
            >
              <Icon name="ask" size={16} />
              <span>Ask AI</span>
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

      {temporary && citation && (
        <div className="citation-banner" role="status">
          <div className="citation-banner-text">
            <strong>Temporary citation visit</strong>
            <span>
              Page {citation.page}. Reading position and zoom are not being saved
              during this visit.
              {savedState
                ? ` Saved position: page ${savedState.page}.`
                : " No saved reading position yet."}
            </span>
          </div>
          <div className="citation-banner-actions">
            {savedState ? (
              <button
                type="button"
                className="btn btn-small"
                onClick={() => void returnToSaved()}
                disabled={resumeBusy !== null}
              >
                {resumeBusy === "return"
                  ? "Returning…"
                  : `Return to page ${savedState.page}`}
              </button>
            ) : (
              <Link to={backHref} className="btn btn-small">
                Back to library
              </Link>
            )}
            <button
              type="button"
              className="btn-quiet btn-small"
              onClick={() => void continueFromCitation()}
              disabled={resumeBusy !== null}
            >
              {resumeBusy === "continue" ? "Saving…" : "Continue from here"}
            </button>
          </div>
          {resumeError && (
            <p className="citation-banner-error" role="alert">
              {resumeError}
            </p>
          )}
        </div>
      )}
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
          initialPoint={citationPoint}
          zoom={zoom}
          annotations={annotations}
          selectedAnnotationId={selectedAnnotationId}
          missing={doc.missing}
          tightPages={tightPages}
          captureMode={captureMode}
          onCapture={(capture) => void handleScreenshotCapture(capture)}
          onPosition={onPosition}
          onMetrics={onMetrics}
          onPdfDoc={onPdfDoc}
          onPageCount={onPageCount}
          onEffectiveScale={onEffectiveScale}
          onNavigatePage={jumpToPage}
          onCreateAnnotation={onCreateAnnotation}
          onSelectAnnotation={selectAnnotation}
          onSelectionChange={onPdfSelectionChange}
        />
        {showNotes && (
          <NotesPanel
            annotations={annotations}
            currentPage={currentPage}
            selectedId={selectedAnnotationId}
            docTitle={title}
            docHash={doc.hash}
            citationOrigin={citationOrigin}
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
        <ReaderAskPanel
          open={showAi}
          onClose={closeAi}
          docId={docId}
          docTitle={title}
          page={currentPage}
          selection={selectedPassage}
          onClearSelection={clearPdfSelection}
          pendingImages={pendingScreenshots}
          onPendingImagesChange={setPendingScreenshots}
        />
      </div>
    </div>
  );
}
