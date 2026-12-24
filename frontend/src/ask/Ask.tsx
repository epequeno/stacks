import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ClipboardEvent,
  type DragEvent,
  type KeyboardEvent,
} from "react";
import { api } from "../api";
import { Icon } from "../catalog/Icon";
import { CatalogShell } from "../catalog/Shell";
import { errorMessage } from "../format";
import { parseLibraryQuery } from "../library/query";
import { copyText } from "../reader/clipboard";
import { Link, navigate } from "../router";
import type {
  AiConversation,
  AiConversationSummary,
  AiMessage,
  AiSource,
  AiStatus,
  AiTextIndexStatus,
  DirCount,
  Health,
} from "../types";
import {
  formatModelLabel,
  sourceHref,
  sourceMatchSummary,
  textIndexProgress,
  validateImageFile,
  visibleSources,
} from "./askModel";
import { ChatMarkdown } from "./ChatMarkdown";
import { streamChat } from "./stream";

interface AskProps {
  health: Health | null;
  dirs: DirCount[];
  dirsError: string | null;
  rescanState: "idle" | "working";
  rescanError: string | null;
  onRescan: () => void;
  conversationId?: string;
}

interface PendingImage {
  id: string;
  name: string;
  media_type: string;
  size: number;
  data_base64: string;
  data_url: string;
}

const SUGGESTIONS = [
  "Which book should I start with for optimization in machine learning?",
  "Where can I find a chapter on graph traversal?",
  "What should I read before tackling Fourier series?",
];

function formatTime(ms: number): string {
  return new Date(ms).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
}

function readPendingImage(file: File): Promise<PendingImage> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error("Could not read that image."));
    reader.onload = () => {
      const dataUrl = String(reader.result ?? "");
      const comma = dataUrl.indexOf(",");
      resolve({
        id: `img-${Date.now()}-${Math.random().toString(36).slice(2)}`,
        name: file.name || "screenshot.png",
        media_type: file.type,
        size: file.size,
        data_base64: comma >= 0 ? dataUrl.slice(comma + 1) : "",
        data_url: dataUrl,
      });
    };
    reader.readAsDataURL(file);
  });
}

function SourceCover({ docId, title }: { docId: number; title: string }) {
  const [failed, setFailed] = useState(false);
  if (failed) {
    return (
      <span className="ask-source-cover ask-source-cover-fallback" aria-hidden="true">
        {title.slice(0, 2).toUpperCase()}
      </span>
    );
  }
  return (
    <img
      className="ask-source-cover"
      src={`/api/docs/${docId}/thumb`}
      alt=""
      onError={() => setFailed(true)}
    />
  );
}

function SourcesPanel({
  sources,
  inline = false,
  textIndex,
}: {
  sources: AiSource[];
  inline?: boolean;
  textIndex?: AiTextIndexStatus;
}) {
  if (inline) {
    return (
      <div className="ask-sources-inline">
        {sources.map((source) => (
          <Link
            key={source.n}
            to={sourceHref(source)}
            className="ask-inline-source"
          >
            <Icon name="book" size={18} />
            <span className="ask-inline-source-title">
              {source.title}
              {source.chapter_title ? ` · ${source.chapter_title}` : ""}
            </span>
            {source.page != null && (
              <span className="ask-inline-source-page">p. {source.page}</span>
            )}
            <Icon name="chevron-right" size={17} />
          </Link>
        ))}
      </div>
    );
  }
  const progress = textIndexProgress(textIndex);
  return (
    <aside className="ask-sources-panel" aria-label="Books in this answer">
      <div className="ask-sources-head">
        <h2>In your library</h2>
        <p>{sourceMatchSummary(sources)}</p>
        {progress && (
          <p className="ask-index-note" role="status">
            {progress}
          </p>
        )}
      </div>
      <div className="ask-source-list">
        {sources.map((source) => (
          <article
            key={source.n}
            id={`ask-source-${source.n}`}
            className="ask-source-card"
          >
            <div className="ask-source-main">
              <SourceCover docId={source.doc_id} title={source.title} />
              <div className="ask-source-meta">
                <span className="ask-source-number">[{source.n}]</span>
                <Link to={sourceHref(source)} className="ask-source-title">
                  {source.title}
                </Link>
                {source.author && <span className="ask-source-author">{source.author}</span>}
              </div>
            </div>
            {source.chapter_title && (
              <div className="ask-source-chapter">{source.chapter_title}</div>
            )}
            {source.excerpt && (
              <blockquote className="ask-source-excerpt">{source.excerpt}</blockquote>
            )}
            <Link to={sourceHref(source)} className="ask-source-open">
              {source.page != null ? `Open PDF at page ${source.page}` : "Open PDF"}
              <Icon name="chevron-right" size={17} />
            </Link>
          </article>
        ))}
      </div>
    </aside>
  );
}

function MissingKeyCard({
  compact = false,
  copied,
  onCopy,
}: {
  compact?: boolean;
  copied: boolean;
  onCopy: () => void;
}) {
  return (
    <div className={`ask-setup-card${compact ? " is-compact" : ""}`}>
      <h2>Connect to OpenRouter</h2>
      <p>
        Set this environment variable to your API key, then restart the Stacks daemon.
      </p>
      <div className="ask-env-row">
        <code>BOOK_READER_OPENROUTER_API_KEY</code>
        <button type="button" className="ask-copy-name" onClick={onCopy}>
          <Icon name="copy" size={16} />
          <span>{copied ? "Copied" : "Copy name"}</span>
        </button>
      </div>
      <p className="ask-muted">
        You can still read saved chats and use the rest of your library.
      </p>
    </div>
  );
}

export function Ask({
  health,
  dirs,
  dirsError,
  rescanState,
  rescanError,
  onRescan,
  conversationId,
}: AskProps) {
  const query = useMemo(() => parseLibraryQuery(new URLSearchParams()), []);
  const [status, setStatus] = useState<AiStatus | null>(null);
  const [statusLoading, setStatusLoading] = useState(true);
  const [statusError, setStatusError] = useState<string | null>(null);
  const [conversations, setConversations] = useState<AiConversationSummary[]>([]);
  const [activeId, setActiveId] = useState<string | null>(conversationId ?? null);
  const [conversation, setConversation] = useState<AiConversation | null>(null);
  const [pageError, setPageError] = useState<string | null>(null);
  const [modelId, setModelId] = useState("");
  const [draft, setDraft] = useState("");
  const [pendingImages, setPendingImages] = useState<PendingImage[]>([]);
  const [attachmentError, setAttachmentError] = useState<string | null>(null);
  const [composerError, setComposerError] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);
  const [streaming, setStreaming] = useState(false);
  const [modelMenuOpen, setModelMenuOpen] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [chatMenuId, setChatMenuId] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<{ id: string; title: string } | null>(null);
  const [deleteBusy, setDeleteBusy] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [copiedEnv, setCopiedEnv] = useState(false);
  const activeIdRef = useRef<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const streamAssistantIdRef = useRef<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const composerRef = useRef<HTMLTextAreaElement>(null);
  const modelMenuRef = useRef<HTMLDivElement>(null);

  const refreshConversations = useCallback(async () => {
    try {
      setConversations(await api.aiConversations());
    } catch {
      // Conversation history is best effort after an action.
    }
  }, []);

  const refreshPageData = useCallback(async () => {
    setStatusError(null);
    try {
      const [nextStatus, nextConversations] = await Promise.all([
        api.aiStatus(),
        api.aiConversations(),
      ]);
      setStatus(nextStatus);
      setConversations(nextConversations);
      setModelId((current) =>
        current && nextStatus.models.some((model) => model.id === current)
          ? current
          : nextStatus.default_model,
      );
    } catch (error) {
      setStatusError(errorMessage(error));
    }
  }, []);

  useEffect(() => {
    setStatusLoading(true);
    void refreshPageData().finally(() => setStatusLoading(false));
  }, [refreshPageData]);

  useEffect(() => {
    if (!status?.configured || !status.text_index) return;
    if (status.text_index.pending === 0 && !status.text_index.running) return;
    const timer = window.setInterval(() => {
      api
        .aiStatus()
        .then((next) => setStatus(next))
        .catch(() => {});
    }, 1500);
    return () => window.clearInterval(timer);
  }, [
    status?.configured,
    status?.text_index?.pending,
    status?.text_index?.running,
  ]);

  useEffect(() => {
    const wanted = conversationId ?? null;
    if (wanted === activeIdRef.current) return;
    activeIdRef.current = wanted;
    setActiveId(wanted);
    setMenuOpen(false);
    setChatMenuId(null);
    setDeleteTarget(null);
    setDeleteError(null);
    setPageError(null);
    if (!wanted) {
      setConversation(null);
      setComposerError(null);
      return;
    }
    let cancelled = false;
    const controller = new AbortController();
    setConversation(null);
    api
      .aiConversation(wanted, { signal: controller.signal })
      .then((detail) => {
        if (cancelled) return;
        setConversation(detail);
        setModelId((current) => current || detail.model);
      })
      .catch((error) => {
        if (cancelled || controller.signal.aborted) return;
        setPageError(errorMessage(error));
        setConversation(null);
      });
    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [conversationId]);

  useEffect(() => {
    if (status && !status.models.some((model) => model.id === modelId)) {
      setModelId(status.default_model);
    }
  }, [status, modelId]);

  const loadedModelConversationRef = useRef<string | null>(null);
  useEffect(() => {
    if (!conversation || !status) return;
    if (loadedModelConversationRef.current === conversation.id) return;
    loadedModelConversationRef.current = conversation.id;
    if (status.models.some((model) => model.id === conversation.model)) {
      setModelId(conversation.model);
    }
  }, [conversation, status]);

  useEffect(() => {
    if (!modelMenuOpen) return;
    const onDown = (event: MouseEvent) => {
      if (modelMenuRef.current && !modelMenuRef.current.contains(event.target as Node)) {
        setModelMenuOpen(false);
      }
    };
    const onKey = (event: globalThis.KeyboardEvent) => {
      if (event.key === "Escape") setModelMenuOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [modelMenuOpen]);

  useEffect(() => {
    if (!deleteTarget) return;
    const onKey = (event: globalThis.KeyboardEvent) => {
      if (event.key === "Escape" && !deleteBusy) setDeleteTarget(null);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [deleteTarget, deleteBusy]);

  useEffect(() => {
    if (!chatMenuId) return;
    const onDown = (event: MouseEvent) => {
      const target = event.target as Element | null;
      if (!target?.closest?.(".ask-chat-menu-wrap")) setChatMenuId(null);
    };
    const onKey = (event: globalThis.KeyboardEvent) => {
      if (event.key === "Escape") setChatMenuId(null);
    };
    document.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [chatMenuId]);

  const closeOverlays = () => {
    setMenuOpen(false);
    setChatMenuId(null);
    setModelMenuOpen(false);
  };

  const goNewChat = (closeNav?: () => void) => {
    abortRef.current?.abort();
    closeNav?.();
    activeIdRef.current = null;
    setActiveId(null);
    setConversation(null);
    setDraft("");
    setPendingImages([]);
    setAttachmentError(null);
    setComposerError(null);
    setPageError(null);
    closeOverlays();
    setDeleteTarget(null);
    navigate("/ask");
    window.setTimeout(() => composerRef.current?.focus(), 0);
  };

  const openConversation = (id: string, closeNav?: () => void) => {
    closeNav?.();
    setChatMenuId(null);
    if (id === activeIdRef.current) return;
    abortRef.current?.abort();
    closeOverlays();
    navigate(`/ask/${id}`);
  };

  const addFiles = async (files: File[]) => {
    if (files.length === 0) return;
    setAttachmentError(null);
    let next = [...pendingImages];
    for (const file of files) {
      const problem = validateImageFile(
        { media_type: file.type, size: file.size },
        next.length,
      );
      if (problem) {
        setAttachmentError(problem);
        continue;
      }
      try {
        const image = await readPendingImage(file);
        next = [...next, image];
      } catch (error) {
        setAttachmentError(errorMessage(error));
      }
    }
    setPendingImages(next);
  };

  const removePendingImage = (id: string) => {
    setPendingImages((current) => current.filter((image) => image.id !== id));
    setAttachmentError(null);
  };

  const stopStreaming = () => {
    abortRef.current?.abort();
  };

  const send = async (retry = false) => {
    if (streaming || !status?.configured || !modelId) return;
    const text = draft.trim();
    const pendingSnapshot = pendingImages;
    if (!retry && !text && pendingSnapshot.length === 0) return;
    if (retry && !activeIdRef.current) return;
    const payload = retry
      ? {
          conversation_id: activeIdRef.current,
          model: modelId,
          retry: true,
        }
      : {
          conversation_id: activeIdRef.current,
          model: modelId,
          message: text,
          images: pendingSnapshot.map((image) => ({
            media_type: image.media_type,
            data_base64: image.data_base64,
            filename: image.name,
          })),
        };
    const previousConversation = conversation;
    const startedId = activeIdRef.current;
    const tempUserId = `temp-user-${Date.now()}`;
    const tempAssistantId = `temp-assistant-${Date.now()}`;
    const now = Date.now();
    const optimisticImages = pendingSnapshot.map((image) => ({
      id: image.id,
      name: image.name,
      media_type: image.media_type,
      url: image.data_url,
    }));
    let gotMeta = false;
    let settled = false;
    setComposerError(null);
    setAttachmentError(null);
    setModelMenuOpen(false);
    setConversation((previous) => {
      if (!previous && !retry) {
        return {
          id: "",
          title: "New chat",
          model: modelId,
          created_ms: now,
          updated_ms: now,
          messages: [
            {
              id: tempUserId,
              role: "user",
              text,
              images: optimisticImages,
              created_ms: now,
            },
            {
              id: tempAssistantId,
              role: "assistant",
              text: "",
              model: modelId,
              sources: [],
              status: "streaming",
              created_ms: now,
            },
          ],
        };
      }
      if (!previous) return previous;
      let messages = previous.messages;
      if (
        retry &&
        messages.length > 0 &&
        messages[messages.length - 1].role === "assistant" &&
        (messages[messages.length - 1].status === "error" ||
          messages[messages.length - 1].status === "stopped")
      ) {
        messages = messages.slice(0, -1);
      }
      return {
        ...previous,
        messages: [
          ...messages,
          ...(retry
            ? []
            : [
                {
                  id: tempUserId,
                  role: "user" as const,
                  text,
                  images: optimisticImages,
                  created_ms: now,
                },
              ]),
          {
            id: tempAssistantId,
            role: "assistant" as const,
            text: "",
            model: modelId,
            sources: [],
            status: "streaming" as const,
            created_ms: now,
          },
        ],
      };
    });
    if (!retry) {
      setDraft("");
      setPendingImages([]);
    }
    const controller = new AbortController();
    abortRef.current = controller;
    streamAssistantIdRef.current = tempAssistantId;
    setStreaming(true);
    try {
      await streamChat(payload, {
        signal: controller.signal,
        onEvent: (event) => {
          if (event.type === "meta") {
            gotMeta = true;
            const previousAssistantId = streamAssistantIdRef.current;
            streamAssistantIdRef.current = event.assistant_id;
            activeIdRef.current = event.conversation_id;
            setActiveId(event.conversation_id);
            setConversation((previous) => {
              if (!previous) return previous;
              return {
                ...previous,
                id: event.conversation_id,
                title: event.title,
                model: event.model,
                messages: previous.messages.map((message) =>
                  message.id === previousAssistantId
                    ? {
                        ...message,
                        id: event.assistant_id,
                        model: event.model,
                        sources: event.sources,
                      }
                    : message,
                ),
              };
            });
            if (!startedId) {
              navigate(`/ask/${event.conversation_id}`, { replace: true });
            }
          } else if (event.type === "delta") {
            const target = streamAssistantIdRef.current;
            setConversation((previous) =>
              previous
                ? {
                    ...previous,
                    messages: previous.messages.map((message) =>
                      message.id === target
                        ? { ...message, text: message.text + event.text }
                        : message,
                    ),
                  }
                : previous,
            );
          } else if (event.type === "sources") {
            const target = streamAssistantIdRef.current;
            setConversation((previous) =>
              previous
                ? {
                    ...previous,
                    messages: previous.messages.map((message) =>
                      message.id === target ? { ...message, sources: event.sources } : message,
                    ),
                  }
                : previous,
            );
          } else if (event.type === "error") {
            settled = true;
            const target = streamAssistantIdRef.current;
            setConversation((previous) =>
              previous
                ? {
                    ...previous,
                    messages: previous.messages.map((message) =>
                      message.id === target
                        ? { ...message, status: "error", error: event.message }
                        : message,
                    ),
                  }
                : previous,
            );
          } else if (event.type === "done") {
            settled = true;
            const target = streamAssistantIdRef.current;
            setConversation((previous) =>
              previous
                ? {
                    ...previous,
                    messages: previous.messages.map((message) =>
                      message.id === target
                        ? {
                            ...message,
                            status: event.status === "stopped" ? "stopped" : "complete",
                          }
                        : message,
                    ),
                  }
                : previous,
            );
          }
        },
      });
      if (!settled && !controller.signal.aborted) {
        const target = streamAssistantIdRef.current;
        setConversation((previous) =>
          previous
            ? {
                ...previous,
                messages: previous.messages.map((message) =>
                  message.id === target
                    ? {
                        ...message,
                        status: "error",
                        error: "The response stream ended before completion.",
                      }
                    : message,
                ),
              }
            : previous,
        );
      }
    } catch (error) {
      if (controller.signal.aborted) {
        const target = streamAssistantIdRef.current;
        setConversation((previous) =>
          previous
            ? {
                ...previous,
                messages: previous.messages.map((message) =>
                  message.id === target ? { ...message, status: "stopped" } : message,
                ),
              }
            : previous,
        );
      } else if (!gotMeta && !retry) {
        setConversation(previousConversation);
        setDraft(text);
        setPendingImages(pendingSnapshot);
        setComposerError(errorMessage(error));
      } else {
        const target = streamAssistantIdRef.current;
        setConversation((previous) =>
          previous
            ? {
                ...previous,
                messages: previous.messages.map((message) =>
                  message.id === target
                    ? { ...message, status: "error", error: errorMessage(error) }
                    : message,
                ),
              }
            : previous,
        );
      }
    } finally {
      setStreaming(false);
      abortRef.current = null;
      streamAssistantIdRef.current = null;
      void refreshConversations();
    }
  };

  const copyMessage = async (id: string, text: string) => {
    if (await copyText(text)) {
      setCopiedId(id);
      window.setTimeout(() => setCopiedId((current) => (current === id ? null : current)), 1500);
    }
  };

  const copyEnvName = async () => {
    if (await copyText("BOOK_READER_OPENROUTER_API_KEY")) {
      setCopiedEnv(true);
      window.setTimeout(() => setCopiedEnv(false), 1500);
    }
  };

  const requestDelete = (id: string, title: string) => {
    setMenuOpen(false);
    setChatMenuId(null);
    setDeleteError(null);
    setDeleteTarget({ id, title });
  };

  const confirmDelete = async () => {
    if (!deleteTarget || deleteBusy) return;
    const targetId = deleteTarget.id;
    setDeleteBusy(true);
    setDeleteError(null);
    try {
      await api.aiDeleteConversation(targetId);
      setDeleteTarget(null);
      if (targetId === activeIdRef.current) {
        abortRef.current?.abort();
        activeIdRef.current = null;
        setActiveId(null);
        setConversation(null);
        navigate("/ask");
      }
      setDeleteBusy(false);
      void refreshConversations();
    } catch (error) {
      setDeleteBusy(false);
      setDeleteError(errorMessage(error));
    }
  };

  const onComposerKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault();
      void send(false);
    }
  };

  const onComposerPaste = (event: ClipboardEvent<HTMLTextAreaElement>) => {
    const files = Array.from(event.clipboardData.items)
      .filter((item) => item.kind === "file")
      .map((item) => item.getAsFile())
      .filter((file): file is File => Boolean(file?.type.startsWith("image/")));
    if (files.length > 0) {
      event.preventDefault();
      void addFiles(files);
    }
  };

  const onComposerDrop = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    setDragging(false);
    const files = Array.from(event.dataTransfer.files).filter((file) =>
      file.type.startsWith("image/"),
    );
    if (files.length > 0) void addFiles(files);
  };

  const models = status?.models ?? [];
  const currentModel = models.find((model) => model.id === modelId);
  const allVision = models.length > 0 && models.every((model) => model.supports_images);
  const configured = status?.configured ?? false;
  const canSend =
    configured &&
    !streaming &&
    !!modelId &&
    (draft.trim().length > 0 || pendingImages.length > 0);

  const composer = (placeholder: string) => (
    <div
      className={`ask-composer${dragging ? " is-dragging" : ""}`}
      onDragOver={(event) => {
        event.preventDefault();
        if (event.dataTransfer.types.includes("Files")) setDragging(true);
      }}
      onDragLeave={() => setDragging(false)}
      onDrop={onComposerDrop}
    >
      <div className="ask-composer-box">
        {pendingImages.length > 0 && (
          <div className="ask-attachment-list">
            {pendingImages.map((image) => (
              <div className="ask-attachment" key={image.id}>
                <div className="ask-attachment-head">
                  <Icon name="image" size={16} />
                  <span className="ask-attachment-name">{image.name}</span>
                  <span className="ask-attachment-kind">Screenshot</span>
                  <button
                    type="button"
                    className="ask-icon-button"
                    aria-label={`Remove ${image.name}`}
                    onClick={() => removePendingImage(image.id)}
                    disabled={streaming}
                  >
                    <Icon name="close" size={17} />
                  </button>
                </div>
                <img src={image.data_url} alt={image.name} />
              </div>
            ))}
          </div>
        )}
        <textarea
          ref={composerRef}
          className="ask-textarea"
          rows={1}
          placeholder={placeholder}
          value={draft}
          onChange={(event) => {
            setDraft(event.target.value);
            setComposerError(null);
          }}
          onKeyDown={onComposerKeyDown}
          onPaste={onComposerPaste}
          disabled={!configured}
          aria-label="Message Stacks"
        />
        {attachmentError && (
          <div className="ask-composer-error" role="alert">
            {attachmentError}
          </div>
        )}
        <div className="ask-composer-controls">
          <button
            type="button"
            className="ask-attach-button"
            onClick={() => fileInputRef.current?.click()}
            disabled={streaming || !configured}
          >
            <Icon name="image" size={19} />
            <span>Add image</span>
          </button>
          <span className="ask-control-sep" aria-hidden="true" />
          <div className="ask-model-wrap" ref={modelMenuRef}>
            <button
              type="button"
              className={`ask-model-button${modelMenuOpen ? " is-open" : ""}`}
              aria-haspopup="listbox"
              aria-expanded={modelMenuOpen}
              onClick={() => setModelMenuOpen((open) => !open)}
              disabled={streaming || models.length === 0}
            >
              <span>{currentModel?.name ?? (modelId || "Model")}</span>
              <Icon name="chevron-down" size={15} />
            </button>
            {modelMenuOpen && (
              <div className="ask-model-menu" role="listbox" aria-label="Choose model">
                <div className="ask-model-menu-head">
                  {allVision ? "All models accept images and text" : "Choose a model"}
                </div>
                {models.map((model) => (
                  <button
                    key={model.id}
                    type="button"
                    role="option"
                    aria-selected={model.id === modelId}
                    className={`ask-model-option${model.id === modelId ? " is-selected" : ""}`}
                    onClick={() => {
                      setModelId(model.id);
                      setModelMenuOpen(false);
                    }}
                  >
                    <span className="ask-model-check">
                      {model.id === modelId && <Icon name="check" size={17} />}
                    </span>
                    <span className="ask-model-name">{model.name}</span>
                    <span className="ask-model-provider">{model.provider}</span>
                  </button>
                ))}
              </div>
            )}
          </div>
          {streaming ? (
            <button type="button" className="ask-send-button is-stop" onClick={stopStreaming}>
              <span>Stop</span>
              <Icon name="stop" size={17} />
            </button>
          ) : (
            <button
              type="button"
              className="ask-send-button"
              onClick={() => void send(false)}
              disabled={!canSend}
            >
              <span>Send</span>
              <Icon name="send" size={17} />
            </button>
          )}
        </div>
        <input
          ref={fileInputRef}
          className="ask-file-input"
          type="file"
          accept="image/png,image/jpeg,image/webp,image/gif"
          multiple
          aria-label="Attach images"
          onChange={(event) => {
            const files = Array.from(event.target.files ?? []);
            event.target.value = "";
            void addFiles(files);
          }}
        />
      </div>
      {composerError && (
        <div className="ask-composer-error" role="alert">
          {composerError}
        </div>
      )}
    </div>
  );

  const showSources = (() => {
    if (!conversation) return false;
    for (let index = conversation.messages.length - 1; index >= 0; index -= 1) {
      const message = conversation.messages[index];
      if (message.role === "assistant" && (message.sources?.length ?? 0) > 0) {
        return true;
      }
    }
    return false;
  })();

  const sidebarSourceMessage = conversation
    ? [...conversation.messages]
        .reverse()
        .find(
          (message) =>
            message.role === "assistant" && (message.sources?.length ?? 0) > 0,
        )
    : undefined;
  const sidebarSources = sidebarSourceMessage
    ? visibleSources(sidebarSourceMessage.text, sidebarSourceMessage.sources ?? [])
    : [];

  const todayStart = new Date();
  todayStart.setHours(0, 0, 0, 0);
  const todayConversations = conversations.filter(
    (item) => item.updated_ms >= todayStart.getTime(),
  );
  const earlierConversations = conversations.filter(
    (item) => item.updated_ms < todayStart.getTime(),
  );

  const renderChatItems = (
    items: AiConversationSummary[],
    closeNav?: () => void,
  ) => (
    <div className="ask-chat-group">
      {items.map((item) => (
        <div
          key={item.id}
          className={`ask-chat-row${activeId === item.id ? " is-active" : ""}`}
        >
          <button
            type="button"
            className={`ask-chat-item${activeId === item.id ? " is-active" : ""}`}
            title={item.title}
            onClick={() => openConversation(item.id, closeNav)}
          >
            <span className="ask-chat-item-title">{item.title}</span>
          </button>
          <div className="ask-chat-menu-wrap">
            <button
              type="button"
              className="ask-chat-more"
              aria-label={`Chat actions for ${item.title}`}
              aria-haspopup="menu"
              aria-expanded={chatMenuId === item.id}
              onClick={() =>
                setChatMenuId((current) => (current === item.id ? null : item.id))
              }
            >
              <Icon name="dots" size={16} />
            </button>
            {chatMenuId === item.id && (
              <div className="ask-header-menu ask-chat-menu" role="menu">
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => requestDelete(item.id, item.title)}
                >
                  Delete chat
                </button>
              </div>
            )}
          </div>
        </div>
      ))}
    </div>
  );

  const railContent = (closeNav: () => void) => (
    <div className="ask-rail-inner">
      <button
        type="button"
        className="ask-new-chat"
        onClick={() => goNewChat(closeNav)}
      >
        <Icon name="plus" size={18} />
        <span>New chat</span>
      </button>
      {todayConversations.length > 0 && (
        <div className="ask-chat-section">
          <h2>Today</h2>
          {renderChatItems(todayConversations, closeNav)}
        </div>
      )}
      {earlierConversations.length > 0 && (
        <div className="ask-chat-section">
          <h2>Earlier</h2>
          {renderChatItems(earlierConversations, closeNav)}
        </div>
      )}
    </div>
  );

  const topbarContent = (
    <div className="ask-topbar-inner">
      <span className="ask-topbar-prefix">
        Ask <span className="ask-topbar-slash">/</span>
      </span>
      <span className="ask-topbar-title">
        {conversation?.title ?? (conversationId ? "Loading…" : "New chat")}
      </span>
      {conversation && (
        <div className="ask-header-menu-wrap">
          <button
            type="button"
            className="ask-icon-button ask-menu-button"
            aria-label="Chat menu"
            aria-haspopup="menu"
            aria-expanded={menuOpen}
            onClick={() => setMenuOpen((open) => !open)}
          >
            <Icon name="dots" size={21} />
          </button>
          {menuOpen && (
            <div className="ask-header-menu" role="menu">
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  if (conversation) requestDelete(conversation.id, conversation.title);
                }}
              >
                Delete chat
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );

  const lastAssistantId = (() => {
    if (!conversation) return null;
    for (let index = conversation.messages.length - 1; index >= 0; index -= 1) {
      if (conversation.messages[index].role === "assistant") {
        return conversation.messages[index].id;
      }
    }
    return null;
  })();

  return (
    <div className="app app-catalog">
      <CatalogShell
        route="ask"
        search=""
        query={query}
        health={health}
        dirs={dirs}
        dirsError={dirsError}
        rescanState={rescanState}
        rescanError={rescanError}
        onRescan={onRescan}
        railContent={railContent}
        railFooter={
          <span className="ask-rail-foot-label">
            <Icon name="chat" size={16} />
            <span>Chats saved locally</span>
          </span>
        }
        topbarContent={topbarContent}
      >
        <div className="ask-page">
          {statusLoading && <div className="ask-loading">Loading…</div>}
          {!statusLoading && statusError && (
            <div className="ask-error-card" role="alert">
              <div>
                <strong>Could not load Ask.</strong>
                <span>{statusError}</span>
              </div>
              <button
                type="button"
                className="btn"
                onClick={() => {
                  setStatusLoading(true);
                  void refreshPageData().finally(() => setStatusLoading(false));
                }}
              >
                Retry
              </button>
            </div>
          )}
          {!statusLoading && !statusError && status && (
            <>
              {pageError && (
                <div className="ask-error-card" role="alert">
                  <div>
                    <strong>Could not load that chat.</strong>
                    <span>{pageError}</span>
                  </div>
                  <button type="button" className="btn" onClick={() => goNewChat()}>
                    New chat
                  </button>
                </div>
              )}
              {!conversation ? (
                <div className="ask-empty">
                  <div className="ask-empty-inner">
                    <h1>Ask your library</h1>
                    <p className="ask-lede">
                      Find a book, compare chapters or paste a screenshot to ask about a figure.
                    </p>
                    {configured ? (
                      <>
                        {(() => {
                          const progress = textIndexProgress(status.text_index);
                          return progress ? (
                            <p className="ask-index-note" role="status">
                              {progress}
                            </p>
                          ) : null;
                        })()}
                        {composer("Ask a question…")}
                        <div className="ask-suggestions" aria-label="Suggested questions">
                          {SUGGESTIONS.map((question) => (
                            <button
                              key={question}
                              type="button"
                              className="ask-suggestion"
                              onClick={() => {
                                setDraft(question);
                                window.setTimeout(() => composerRef.current?.focus(), 0);
                              }}
                            >
                              <Icon name="ask" size={18} />
                              <span>{question}</span>
                              <Icon name="chevron-right" size={18} />
                            </button>
                          ))}
                        </div>
                        {conversations.length > 0 && (
                          <div className="ask-recent-mobile">
                            <h2>Recent chats</h2>
                            {conversations.slice(0, 3).map((item) => (
                              <button
                                key={item.id}
                                type="button"
                                className="ask-recent-row"
                                onClick={() => openConversation(item.id)}
                              >
                                <Icon name="chat" size={17} />
                                <span>{item.title}</span>
                                <Icon name="chevron-right" size={17} />
                              </button>
                            ))}
                          </div>
                        )}
                      </>
                    ) : (
                      <MissingKeyCard copied={copiedEnv} onCopy={() => void copyEnvName()} />
                    )}
                  </div>
                </div>
              ) : (
                <div className={`ask-workspace${showSources ? " has-sources" : ""}`}>
                  <section className="ask-thread" aria-label="Conversation">
                    <div className="ask-thread-inner">
                      {conversation.messages.map((message: AiMessage) => {
                        if (message.role === "user") {
                          return (
                            <div className="ask-user-message" key={message.id}>
                              {message.images && message.images.length > 0 && (
                                <div className="ask-message-images">
                                  {message.images.map((image) => (
                                    <img key={image.id} src={image.url} alt={image.name} />
                                  ))}
                                </div>
                              )}
                              {message.text && (
                                <>
                                  <div className="ask-user-label">You</div>
                                  <h2 className="ask-question">{message.text}</h2>
                                </>
                              )}
                            </div>
                          );
                        }
                        const inlineSources = visibleSources(
                          message.text,
                          message.sources ?? [],
                        );
                        const isLastAssistant = message.id === lastAssistantId;
                        return (
                          <article className="ask-assistant-message" key={message.id}>
                            <div className="ask-byline">
                              <span className="ask-response-model">
                                {formatModelLabel(models, message.model ?? modelId)}
                              </span>
                              <span className="ask-time">{formatTime(message.created_ms)}</span>
                            </div>
                            {message.text ? (
                              <ChatMarkdown
                                text={message.text}
                                sources={message.sources ?? []}
                              />
                            ) : message.status === "streaming" ? (
                              <p className="ask-thinking">Asking OpenRouter…</p>
                            ) : null}
                            {message.status === "error" && (
                              <div className="ask-stream-error" role="alert">
                                <div>
                                  <div className="ask-stream-error-title">
                                    {message.error || "The answer was interrupted."}
                                  </div>
                                  <div className="ask-stream-error-note">
                                    The partial reply is saved. Retry to get a new answer.
                                  </div>
                                </div>
                                <button
                                  type="button"
                                  className="ask-secondary-button"
                                  onClick={() => void send(true)}
                                  disabled={streaming}
                                >
                                  <Icon name="retry" size={17} />
                                  <span>Retry</span>
                                </button>
                              </div>
                            )}
                            {message.status === "stopped" && (
                              <div className="ask-stopped-note">Reply stopped.</div>
                            )}
                            {message.status !== "streaming" && message.text && (
                              <div className="ask-message-actions">
                                <button
                                  type="button"
                                  onClick={() => void copyMessage(message.id, message.text)}
                                >
                                  <Icon name="copy" size={17} />
                                  <span>{copiedId === message.id ? "Copied" : "Copy"}</span>
                                </button>
                                {isLastAssistant &&
                                  message.status !== "error" &&
                                  message.status !== "stopped" && (
                                    <button
                                      type="button"
                                      onClick={() => void send(true)}
                                      disabled={streaming}
                                    >
                                      <Icon name="retry" size={17} />
                                      <span>Retry</span>
                                    </button>
                                  )}
                              </div>
                            )}
                            {inlineSources.length > 0 && (
                              <SourcesPanel sources={inlineSources} inline />
                            )}
                          </article>
                        );
                      })}
                    </div>
                    {configured ? (
                      composer("Ask a follow-up…")
                    ) : (
                      <MissingKeyCard
                        compact
                        copied={copiedEnv}
                        onCopy={() => void copyEnvName()}
                      />
                    )}
                  </section>
                  {showSources && (
                    <SourcesPanel
                      sources={sidebarSources}
                      textIndex={configured ? status.text_index : undefined}
                    />
                  )}
                </div>
              )}
            </>
          )}
          {deleteTarget && (
            <div
              className="ask-modal-backdrop"
              role="presentation"
              onClick={(event) => {
                if (event.target === event.currentTarget && !deleteBusy) {
                  setDeleteTarget(null);
                }
              }}
            >
              <div
                className="ask-confirm"
                role="dialog"
                aria-modal="true"
                aria-labelledby="ask-delete-title"
              >
                <h2 id="ask-delete-title">Delete “{deleteTarget.title}”?</h2>
                <p>This permanently deletes the chat and its screenshot. Your PDFs and notes won’t change.</p>
                {deleteError && (
                  <p className="ask-composer-error" role="alert">
                    {deleteError}
                  </p>
                )}
                <div className="ask-confirm-actions">
                  <button
                    type="button"
                    className="ask-secondary-button"
                    onClick={() => setDeleteTarget(null)}
                    disabled={deleteBusy}
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    className="ask-danger-button"
                    onClick={() => void confirmDelete()}
                    disabled={deleteBusy}
                  >
                    {deleteBusy ? "Deleting…" : "Delete chat"}
                  </button>
                </div>
              </div>
            </div>
          )}
        </div>
      </CatalogShell>
    </div>
  );
}
