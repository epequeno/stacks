import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type KeyboardEvent,
} from "react";
import { api } from "../api";
import { ChatMarkdown } from "../ask/ChatMarkdown";
import { formatModelLabel, sourceHref, visibleSources } from "../ask/askModel";
import { streamChat } from "../ask/stream";
import { Icon } from "../catalog/Icon";
import { errorMessage } from "../format";
import { Link } from "../router";
import type { AiMessage, AiStatus, PendingScreenshot } from "../types";
import { copyText } from "./clipboard";
import {
  readerContextLabel,
  readerFocus,
  type ReaderTextSelection,
} from "./readerAsk";

interface ReaderAskPanelProps {
  open: boolean;
  onClose: () => void;
  docId: number;
  docTitle: string;
  page: number;
  selection: ReaderTextSelection | null;
  onClearSelection: () => void;
  pendingImages: PendingScreenshot[];
  onPendingImagesChange: (images: PendingScreenshot[]) => void;
}

function shortExcerpt(text: string, max = 180): string {
  const normalized = text.split(/\s+/).filter(Boolean).join(" ");
  return normalized.length > max
    ? `${normalized.slice(0, max - 1).trimEnd()}…`
    : normalized;
}

function formatTime(ms: number): string {
  return new Date(ms).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
}

export function ReaderAskPanel({
  open,
  onClose,
  docId,
  docTitle,
  page,
  selection,
  onClearSelection,
  pendingImages,
  onPendingImagesChange,
}: ReaderAskPanelProps) {
  const [status, setStatus] = useState<AiStatus | null>(null);
  const [statusLoading, setStatusLoading] = useState(true);
  const [statusError, setStatusError] = useState<string | null>(null);
  const [modelId, setModelId] = useState("");
  const [messages, setMessages] = useState<AiMessage[]>([]);
  const [conversationId, setConversationId] = useState<string | null>(null);
  const [loadingConversation, setLoadingConversation] = useState(false);
  const [draft, setDraft] = useState("");
  const [streaming, setStreaming] = useState(false);
  const [composerError, setComposerError] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const assistantIdRef = useRef<string | null>(null);
  const threadRef = useRef<HTMLDivElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const loadTokenRef = useRef(0);
  const storageKey = `book-reader.reader-ai.${docId}`;

  const persistConversation = useCallback(
    (id: string | null) => {
      try {
        if (id) window.localStorage.setItem(storageKey, id);
        else window.localStorage.removeItem(storageKey);
      } catch {
        // Blocked storage should not prevent using the panel.
      }
    },
    [storageKey],
  );

  const refreshStatus = useCallback(async () => {
    setStatusError(null);
    try {
      const next = await api.aiStatus();
      setStatus(next);
      setModelId((current) =>
        current && next.models.some((model) => model.id === current)
          ? current
          : next.default_model,
      );
    } catch (error) {
      setStatusError(errorMessage(error));
    } finally {
      setStatusLoading(false);
    }
  }, []);

  useEffect(() => {
    setStatusLoading(true);
    void refreshStatus();
  }, [refreshStatus]);

  useEffect(() => {
    const token = ++loadTokenRef.current;
    abortRef.current?.abort();
    setConversationId(null);
    setMessages([]);
    setDraft("");
    setComposerError(null);
    setStreaming(false);
    setCopiedId(null);
    let saved: string | null = null;
    try {
      saved = window.localStorage.getItem(storageKey);
    } catch {
      saved = null;
    }
    if (!saved) return;
    setLoadingConversation(true);
    api
      .aiConversation(saved)
      .then((detail) => {
        if (token !== loadTokenRef.current) return;
        setConversationId(detail.id);
        setMessages(
          detail.messages.map((message) => ({
            ...message,
            status: message.status === "streaming" ? "stopped" : message.status,
          })),
        );
      })
      .catch(() => {
        if (token !== loadTokenRef.current) return;
        persistConversation(null);
      })
      .finally(() => {
        if (token === loadTokenRef.current) setLoadingConversation(false);
      });
    return () => {
      loadTokenRef.current += 1;
      abortRef.current?.abort();
    };
  }, [docId, persistConversation, storageKey]);

  useEffect(() => {
    if (!open) return;
    const thread = threadRef.current;
    if (thread) thread.scrollTop = thread.scrollHeight;
  }, [messages, open, streaming]);

  useEffect(() => {
    if (!open || !status?.configured) return;
    const timer = window.setTimeout(() => textareaRef.current?.focus(), 0);
    return () => window.clearTimeout(timer);
  }, [open, status?.configured]);

  const configured = status?.configured ?? false;
  const models = status?.models ?? [];
  const focus = readerFocus(selection, page);
  const contextLabel = readerContextLabel(selection, page);

  const stopStreaming = () => {
    abortRef.current?.abort();
  };

  const newChat = () => {
    if (streaming) return;
    loadTokenRef.current += 1;
    setConversationId(null);
    setMessages([]);
    setDraft("");
    setComposerError(null);
    setCopiedId(null);
    persistConversation(null);
    onPendingImagesChange([]);
    window.setTimeout(() => textareaRef.current?.focus(), 0);
  };

  const removePendingImage = (id: string) => {
    onPendingImagesChange(pendingImages.filter((image) => image.id !== id));
  };

  const copyMessage = async (message: AiMessage) => {
    const copied = await copyText(message.text);
    if (copied) {
      setCopiedId(message.id);
      window.setTimeout(
        () => setCopiedId((current) => (current === message.id ? null : current)),
        1800,
      );
    }
  };

  const send = async (retry = false) => {
    if (streaming || !configured || !modelId) return;
    const text = draft.trim();
    const pendingSnapshot = pendingImages;
    if (!retry && !text && pendingSnapshot.length === 0) return;
    if (retry && !conversationId) return;
    const payload = {
      conversation_id: conversationId,
      model: modelId,
      ...(retry
        ? { retry: true }
        : {
            message: text,
            images: pendingSnapshot.map((image) => ({
              media_type: image.media_type,
              data_base64: image.data_base64,
              filename: image.name,
            })),
          }),
      doc_id: docId,
      page: focus.page,
      ...(focus.selected_text ? { selected_text: focus.selected_text } : {}),
    };
    const previousMessages = messages;
    const previousDraft = draft;
    const previousImages = pendingImages;
    const now = Date.now();
    const tempUserId = `temp-user-${now}`;
    const tempAssistantId = `temp-assistant-${now}`;
    assistantIdRef.current = tempAssistantId;
    let gotMeta = false;
    let settled = false;
    setComposerError(null);
    if (!retry) {
      setDraft("");
      onPendingImagesChange([]);
    }
    setMessages((previous) => {
      let base = previous;
      if (
        retry &&
        base.length > 0 &&
        base[base.length - 1].role === "assistant" &&
        (base[base.length - 1].status === "error" ||
          base[base.length - 1].status === "stopped")
      ) {
        base = base.slice(0, -1);
      }
      return [
        ...base,
        ...(retry
          ? []
          : [
              {
                id: tempUserId,
                role: "user" as const,
                text,
                images: pendingSnapshot.map((image) => ({
                  id: image.id,
                  name: image.name,
                  media_type: image.media_type,
                  url: image.data_url,
                })),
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
      ];
    });
    const controller = new AbortController();
    abortRef.current = controller;
    setStreaming(true);
    try {
      await streamChat(payload, {
        signal: controller.signal,
        onEvent: (event) => {
          if (event.type === "meta") {
            gotMeta = true;
            const previousId = assistantIdRef.current;
            assistantIdRef.current = event.assistant_id;
            setConversationId(event.conversation_id);
            persistConversation(event.conversation_id);
            setMessages((previous) =>
              previous.map((message) =>
                message.id === previousId
                  ? {
                      ...message,
                      id: event.assistant_id,
                      model: event.model,
                      sources: event.sources,
                    }
                  : message,
              ),
            );
          } else if (event.type === "delta") {
            const target = assistantIdRef.current;
            setMessages((previous) =>
              previous.map((message) =>
                message.id === target
                  ? { ...message, text: message.text + event.text }
                  : message,
              ),
            );
          } else if (event.type === "error") {
            settled = true;
            const target = assistantIdRef.current;
            setMessages((previous) =>
              previous.map((message) =>
                message.id === target
                  ? { ...message, status: "error", error: event.message }
                  : message,
              ),
            );
          } else if (event.type === "done") {
            settled = true;
            const target = assistantIdRef.current;
            setMessages((previous) =>
              previous.map((message) =>
                message.id === target
                  ? {
                      ...message,
                      status: event.status === "stopped" ? "stopped" : "complete",
                    }
                  : message,
              ),
            );
          }
        },
      });
      if (!settled && !controller.signal.aborted) {
        const target = assistantIdRef.current;
        setMessages((previous) =>
          previous.map((message) =>
            message.id === target
              ? {
                  ...message,
                  status: "error",
                  error: "The response stream ended before completion.",
                }
              : message,
          ),
        );
      }
    } catch (error) {
      if (controller.signal.aborted) {
        const target = assistantIdRef.current;
        setMessages((previous) =>
          previous.map((message) =>
            message.id === target ? { ...message, status: "stopped" } : message,
          ),
        );
      } else if (!gotMeta) {
        setMessages(previousMessages);
        if (!retry) setDraft(previousDraft);
        if (!retry) onPendingImagesChange(previousImages);
        setComposerError(errorMessage(error));
      } else {
        const target = assistantIdRef.current;
        setMessages((previous) =>
          previous.map((message) =>
            message.id === target
              ? { ...message, status: "error", error: errorMessage(error) }
              : message,
          ),
        );
      }
    } finally {
      if (abortRef.current === controller) abortRef.current = null;
      setStreaming(false);
    }
  };

  const onComposerKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault();
      void send(false);
    }
  };

  const canSend =
    configured &&
    !streaming &&
    !!modelId &&
    (draft.trim().length > 0 || pendingImages.length > 0);
  const lastAssistantIndex = (() => {
    for (let index = messages.length - 1; index >= 0; index -= 1) {
      if (messages[index].role === "assistant") return index;
    }
    return -1;
  })();

  return (
    <aside
      className="reader-panel reader-ai-panel"
      aria-label="Ask AI about this book"
      hidden={!open}
    >
      <div className="reader-ai-head">
        <div className="reader-ai-head-title">
          <h2>
            <Icon name="ask" size={17} />
            <span>Ask AI</span>
          </h2>
          <span className="reader-ai-book" title={docTitle}>
            {docTitle}
          </span>
        </div>
        <div className="reader-ai-head-actions">
          {conversationId && (
            <button
              type="button"
              className="btn-quiet"
              onClick={newChat}
              disabled={streaming}
            >
              New chat
            </button>
          )}
          <button type="button" className="btn-quiet" onClick={onClose}>
            Close
          </button>
        </div>
      </div>

      {statusLoading && <p className="reader-ai-status-note">Checking OpenRouter…</p>}
      {!statusLoading && statusError && (
        <div className="reader-ai-setup" role="alert">
          <p>Could not load Ask AI: {statusError}</p>
          <button
            type="button"
            className="btn"
            onClick={() => {
              setStatusLoading(true);
              void refreshStatus();
            }}
          >
            Retry
          </button>
        </div>
      )}
      {!statusLoading && !statusError && status && !configured && (
        <div className="reader-ai-setup">
          <p>
            Ask AI uses your OpenRouter key. Set the environment variable and
            restart Stacks.
          </p>
          <code>BOOK_READER_OPENROUTER_API_KEY</code>
        </div>
      )}

      {!statusLoading && !statusError && status && configured && (
        <>
          <div className="reader-ai-context">
            <div className="reader-ai-context-row">
              <span className="reader-ai-context-label">{contextLabel}</span>
              {selection && (
                <button
                  type="button"
                  className="reader-ai-use-page"
                  onClick={onClearSelection}
                >
                  Use page {page}
                </button>
              )}
            </div>
            {selection && (
              <blockquote className="reader-ai-selection">
                “{shortExcerpt(selection.text)}”
              </blockquote>
            )}
          </div>

          <div className="reader-ai-thread" ref={threadRef}>
            {loadingConversation && (
              <p className="reader-ai-status-note">Loading saved chat…</p>
            )}
            {!loadingConversation && messages.length === 0 && (
              <div className="reader-ai-empty">
                <p>
                  Ask about {selection ? "the selected passage" : `page ${page}`},
                  or this book.
                </p>
                <div className="reader-ai-hints">
                  {[
                    selection ? "Explain this passage" : `Summarize page ${page}`,
                    "Find related chapters",
                  ].map((hint) => (
                    <button
                      key={hint}
                      type="button"
                      className="reader-ai-hint"
                      onClick={() => {
                        setDraft(hint);
                        textareaRef.current?.focus();
                      }}
                    >
                      <Icon name="ask" size={15} />
                      <span>{hint}</span>
                    </button>
                  ))}
                </div>
              </div>
            )}
            {messages.map((message, index) => {
              if (message.role === "user") {
                return (
                  <div className="reader-ai-user" key={message.id}>
                    <span className="reader-ai-role">You</span>
                    {message.images && message.images.length > 0 && (
                      <div className="reader-ai-user-images">
                        {message.images.map((image) => (
                          <img key={image.id} src={image.url} alt={image.name} />
                        ))}
                      </div>
                    )}
                    {message.text && <p>{message.text}</p>}
                  </div>
                );
              }
              const isLast = index === lastAssistantIndex;
              const sources =
                message.status === "streaming"
                  ? []
                  : visibleSources(message.text, message.sources ?? []);
              const citationPrefix = `reader-ai-source-${message.id}-`;
              return (
                <div className="reader-ai-assistant" key={message.id}>
                  <div className="reader-ai-byline">
                    <span className="reader-ai-model">
                      {formatModelLabel(models, message.model ?? modelId)}
                    </span>
                    {message.created_ms && (
                      <span className="reader-ai-time">
                        {formatTime(message.created_ms)}
                      </span>
                    )}
                  </div>
                  {message.text ? (
                    <ChatMarkdown
                      text={message.text}
                      sources={message.sources ?? []}
                      citationPrefix={citationPrefix}
                    />
                  ) : message.status === "streaming" ? (
                    <p className="reader-ai-thinking">Asking OpenRouter…</p>
                  ) : null}
                  {message.status === "error" && (
                    <div className="reader-ai-error" role="alert">
                      <span>{message.error || "The answer was interrupted."}</span>
                      {isLast && conversationId && !streaming && (
                        <button
                          type="button"
                          className="reader-ai-inline-action"
                          onClick={() => void send(true)}
                        >
                          Retry
                        </button>
                      )}
                    </div>
                  )}
                  {message.status === "stopped" && (
                    <div className="reader-ai-stopped">
                      <span>Reply stopped.</span>
                      {isLast && conversationId && !streaming && (
                        <button
                          type="button"
                          className="reader-ai-inline-action"
                          onClick={() => void send(true)}
                        >
                          Retry
                        </button>
                      )}
                    </div>
                  )}
                  {message.status !== "streaming" && message.text && (
                    <div className="reader-ai-actions">
                      <button
                        type="button"
                        onClick={() => void copyMessage(message)}
                      >
                        <Icon name="copy" size={14} />
                        <span>{copiedId === message.id ? "Copied" : "Copy"}</span>
                      </button>
                    </div>
                  )}
                  {sources.length > 0 && (
                    <div className="reader-ai-sources">
                      {sources.map((source) => (
                        <Link
                          key={source.n}
                          id={`${citationPrefix}${source.n}`}
                          to={sourceHref(source)}
                          className="reader-ai-source-link"
                          title={[
                            source.chapter_title,
                            source.excerpt,
                          ]
                            .filter(Boolean)
                            .join(" — ")}
                        >
                          <span className="reader-ai-source-number">
                            [{source.n}]
                          </span>
                          <span className="reader-ai-source-title">
                            {source.title}
                          </span>
                          {source.page != null && (
                            <span className="reader-ai-source-page">
                              p. {source.page}
                            </span>
                          )}
                        </Link>
                      ))}
                    </div>
                  )}
                </div>
              );
            })}
          </div>

          {composerError && (
            <div className="reader-ai-composer-error" role="alert">
              {composerError}
            </div>
          )}

          <div className="reader-ai-composer">
            {pendingImages.length > 0 && (
              <div className="reader-ai-pending">
                {pendingImages.map((image) => (
                  <figure className="reader-ai-pending-item" key={image.id}>
                    <img src={image.data_url} alt={image.name} />
                    <figcaption>
                      <span className="reader-ai-pending-name">{image.name}</span>
                      {image.saved_path && (
                        <span className="reader-ai-saved-path">
                          Saved to {image.saved_path}
                        </span>
                      )}
                    </figcaption>
                    <button
                      type="button"
                      className="reader-ai-remove-image"
                      aria-label={`Remove ${image.name}`}
                      onClick={() => removePendingImage(image.id)}
                    >
                      <Icon name="close" size={14} />
                    </button>
                  </figure>
                ))}
              </div>
            )}
            <textarea
              ref={textareaRef}
              rows={2}
              value={draft}
              onChange={(event) => {
                setDraft(event.target.value);
                setComposerError(null);
              }}
              onKeyDown={onComposerKeyDown}
              placeholder={
                pendingImages.length > 0
                  ? "Ask about this screenshot…"
                  : selection
                    ? "Ask about this passage…"
                    : `Ask about page ${page}…`
              }
              aria-label="Ask AI about this book"
              disabled={!configured}
            />
            <div className="reader-ai-composer-row">
              <select
                className="reader-ai-model-select"
                value={modelId}
                onChange={(event) => setModelId(event.target.value)}
                disabled={streaming || models.length === 0}
                aria-label="Model"
              >
                {models.map((model) => (
                  <option key={model.id} value={model.id}>
                    {model.name}
                  </option>
                ))}
              </select>
              {streaming ? (
                <button
                  type="button"
                  className="reader-ai-send is-stop"
                  onClick={stopStreaming}
                >
                  Stop
                </button>
              ) : (
                <button
                  type="button"
                  className="reader-ai-send"
                  onClick={() => void send(false)}
                  disabled={!canSend}
                >
                  Send
                  <Icon name="send" size={15} />
                </button>
              )}
            </div>
          </div>
        </>
      )}
    </aside>
  );
}
