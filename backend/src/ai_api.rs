use std::convert::Infallible;
use std::time::{Duration, Instant};

use axum::body::Body;
use axum::extract::{Path as AxPath, State};
use axum::http::{StatusCode, header};
use axum::response::sse::{Event, KeepAlive, Sse};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Json, Router};
use futures_util::StreamExt as _;
use serde::Deserialize;
use serde_json::{Value, json};
use tokio::sync::mpsc;
use tokio_stream::wrappers::ReceiverStream;
use uuid::Uuid;

use crate::ai::{
    AiImageInput, AiSource, MAX_IMAGES, OpenRouterEvent, ReaderFocus, StoredMessage,
    build_library_context, build_openrouter_messages, build_reader_context, conversation_title,
    curated_models, decode_image, now_ms, parse_openrouter_sse_line,
};
use crate::state::AppState;

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/ai/status", get(ai_status))
        .route("/ai/conversations", get(list_conversations))
        .route(
            "/ai/conversations/{id}",
            get(get_conversation).delete(delete_conversation),
        )
        .route(
            "/ai/conversations/{id}/attachments/{file}",
            get(get_attachment),
        )
        .route("/ai/chat", post(chat))
}

struct AiApiError {
    status: StatusCode,
    message: String,
}

impl AiApiError {
    fn new(status: StatusCode, message: impl Into<String>) -> Self {
        Self {
            status,
            message: message.into(),
        }
    }

    fn bad_request(message: impl Into<String>) -> Self {
        Self::new(StatusCode::BAD_REQUEST, message)
    }

    fn not_found(message: impl Into<String>) -> Self {
        Self::new(StatusCode::NOT_FOUND, message)
    }

    fn internal(message: impl Into<String>) -> Self {
        Self::new(StatusCode::INTERNAL_SERVER_ERROR, message)
    }
}

impl IntoResponse for AiApiError {
    fn into_response(self) -> Response {
        (self.status, Json(json!({ "error": self.message }))).into_response()
    }
}

async fn ai_status(State(state): State<AppState>) -> Json<crate::ai::AiStatus> {
    let mut status = state.ai.status();
    status.text_index = state.text_index.stats();
    Json(status)
}

async fn list_conversations(
    State(state): State<AppState>,
) -> Result<Json<Vec<crate::ai::ConversationSummary>>, AiApiError> {
    state
        .ai
        .list_conversations()
        .map(Json)
        .map_err(AiApiError::internal)
}

async fn get_conversation(
    State(state): State<AppState>,
    AxPath(id): AxPath<String>,
) -> Result<Json<crate::ai::ConversationDetail>, AiApiError> {
    if let Some(detail) = state
        .ai
        .conversation_detail(&id)
        .map_err(AiApiError::internal)?
    {
        Ok(Json(detail))
    } else {
        Err(AiApiError::not_found("conversation not found"))
    }
}

async fn delete_conversation(
    State(state): State<AppState>,
    AxPath(id): AxPath<String>,
) -> Result<StatusCode, AiApiError> {
    let deleted = state.ai.delete_conversation(&id).map_err(|error| {
        if error.contains("invalid conversation id") {
            AiApiError::bad_request(error)
        } else {
            AiApiError::internal(error)
        }
    })?;
    if deleted {
        Ok(StatusCode::NO_CONTENT)
    } else {
        Err(AiApiError::not_found("conversation not found"))
    }
}

async fn get_attachment(
    State(state): State<AppState>,
    AxPath((id, file)): AxPath<(String, String)>,
) -> Result<Response, AiApiError> {
    let Some((media_type, bytes)) = state
        .ai
        .load_attachment(&id, &file)
        .map_err(AiApiError::internal)?
    else {
        return Err(AiApiError::not_found("attachment not found"));
    };
    Response::builder()
        .status(StatusCode::OK)
        .header(header::CONTENT_TYPE, media_type)
        .header(header::CONTENT_LENGTH, bytes.len())
        .header(header::CACHE_CONTROL, "private, max-age=3600")
        .body(Body::from(bytes))
        .map_err(|error| AiApiError::internal(error.to_string()))
}

#[derive(Deserialize)]
struct ChatRequest {
    conversation_id: Option<String>,
    model: String,
    #[serde(default)]
    message: Option<String>,
    #[serde(default)]
    images: Vec<AiImageInput>,
    #[serde(default)]
    retry: bool,
    #[serde(default)]
    doc_id: Option<i64>,
    #[serde(default)]
    page: Option<i64>,
    #[serde(default)]
    selected_text: Option<String>,
}

async fn chat(
    State(state): State<AppState>,
    Json(request): Json<ChatRequest>,
) -> Result<Response, AiApiError> {
    let started = Instant::now();
    tracing::info!(
        model = %request.model,
        conversation_id = ?request.conversation_id,
        retry = request.retry,
        message_chars = request
            .message
            .as_deref()
            .map(|text| text.chars().count())
            .unwrap_or(0),
        images = request.images.len(),
        doc_id = ?request.doc_id,
        page = ?request.page,
        selected_chars = request
            .selected_text
            .as_deref()
            .map(|text| text.chars().count())
            .unwrap_or(0),
        "AI chat request received"
    );
    let result = chat_inner(state, request, started).await;
    if let Err(error) = &result {
        tracing::warn!(
            status = error.status.as_u16(),
            error = %error.message,
            elapsed_ms = started.elapsed().as_millis(),
            "AI chat request rejected"
        );
    }
    result
}

async fn chat_inner(
    state: AppState,
    request: ChatRequest,
    started: Instant,
) -> Result<Response, AiApiError> {
    let models = curated_models();
    let Some(model_info) = models.iter().find(|model| model.id == request.model) else {
        return Err(AiApiError::bad_request("unknown model"));
    };
    let Some(_) = state.ai.api_key.clone() else {
        return Err(AiApiError::new(
            StatusCode::SERVICE_UNAVAILABLE,
            "OpenRouter API key is not configured. Set BOOK_READER_OPENROUTER_API_KEY and restart Stacks.",
        ));
    };
    let selected_text = request
        .selected_text
        .map(|text| text.trim().to_string())
        .filter(|text| !text.is_empty());
    if selected_text
        .as_ref()
        .is_some_and(|text| text.chars().count() > 12_000)
    {
        return Err(AiApiError::bad_request("selected text is too long"));
    }
    if request.page.is_some() && request.doc_id.is_none() {
        return Err(AiApiError::bad_request(
            "doc_id is required when page is provided",
        ));
    }
    if request.page.is_some_and(|page| page < 1) {
        return Err(AiApiError::bad_request("page must be positive"));
    }
    let reader_focus = match request.doc_id {
        Some(doc_id) => {
            let Some(doc) = state
                .db
                .document(doc_id)
                .map_err(|error| AiApiError::internal(error.to_string()))?
            else {
                return Err(AiApiError::not_found("document not found"));
            };
            if request
                .page
                .is_some_and(|page| doc.pages.is_some_and(|pages| page > pages))
            {
                return Err(AiApiError::bad_request("page is out of range"));
            }
            Some(ReaderFocus {
                doc_id,
                page: request.page,
                selected_text: selected_text.clone(),
            })
        }
        None => None,
    };

    let (conversation_id, title, history, current_text, current_images) = if request.retry {
        let Some(id) = request.conversation_id.clone() else {
            return Err(AiApiError::bad_request(
                "conversation_id is required for retry",
            ));
        };
        let Some(stored) = state.ai.get_stored(&id).map_err(AiApiError::internal)? else {
            return Err(AiApiError::not_found("conversation not found"));
        };
        let Some(user_index) = stored
            .messages
            .iter()
            .rposition(|message| message.role == "user")
        else {
            return Err(AiApiError::bad_request("no user message to retry"));
        };
        if !model_info.supports_images && !stored.messages[user_index].images.is_empty() {
            return Err(AiApiError::bad_request(
                "selected model does not accept images",
            ));
        }
        let current = &stored.messages[user_index];
        (
            stored.id.clone(),
            stored.title.clone(),
            stored.messages[..user_index].to_vec(),
            current.text.clone(),
            current.images.clone(),
        )
    } else {
        let text = request.message.unwrap_or_default().trim().to_string();
        if request.images.len() > MAX_IMAGES {
            return Err(AiApiError::bad_request(format!(
                "at most {MAX_IMAGES} images are allowed"
            )));
        }
        if text.is_empty() && request.images.is_empty() {
            return Err(AiApiError::bad_request("message or image is required"));
        }
        if text.chars().count() > 20_000 {
            return Err(AiApiError::bad_request("message is too long"));
        }
        if !request.images.is_empty() {
            if !model_info.supports_images {
                return Err(AiApiError::bad_request(
                    "selected model does not accept images",
                ));
            }
            for image in &request.images {
                decode_image(image).map_err(AiApiError::bad_request)?;
            }
        }
        let existing = match request.conversation_id.as_deref() {
            Some(id) => {
                let Some(stored) = state.ai.get_stored(id).map_err(AiApiError::internal)? else {
                    return Err(AiApiError::not_found("conversation not found"));
                };
                Some(stored)
            }
            None => None,
        };
        let title = existing
            .as_ref()
            .map(|conversation| conversation.title.clone())
            .unwrap_or_else(|| conversation_title(&text, !request.images.is_empty()));
        let conversation_id = if let Some(existing) = existing {
            existing.id
        } else {
            state
                .ai
                .create_conversation(&title, &request.model)
                .map_err(AiApiError::internal)?
                .id
        };
        let mut stored_images = Vec::new();
        for image in &request.images {
            stored_images.push(
                state
                    .ai
                    .save_attachment(&conversation_id, image)
                    .map_err(AiApiError::internal)?,
            );
        }
        let history = state
            .ai
            .get_stored(&conversation_id)
            .map_err(AiApiError::internal)?
            .map(|stored| stored.messages)
            .unwrap_or_default();
        let user_message = StoredMessage {
            id: Uuid::new_v4().to_string(),
            role: "user".into(),
            text: text.clone(),
            images: stored_images.clone(),
            model: None,
            sources: Vec::new(),
            status: None,
            error: None,
            created_ms: now_ms(),
            completed_ms: None,
            usage: None,
        };
        state
            .ai
            .append_message(&conversation_id, &user_message)
            .map_err(AiApiError::internal)?;
        (conversation_id, title, history, text, stored_images)
    };

    let context_started = Instant::now();
    let context = {
        let db = state.db.clone();
        let cache = state.config.cache_dir.clone();
        let books = state.config.books_dir.clone();
        let query = current_text.clone();
        tokio::task::spawn_blocking(move || match reader_focus {
            Some(focus) => build_reader_context(&db, &cache, &books, &query, 10, focus),
            None => build_library_context(&db, &cache, &books, &query, 10),
        })
        .await
        .map_err(|error| AiApiError::internal(error.to_string()))?
    };
    let context_ms = context_started.elapsed().as_millis();
    let sources: Vec<AiSource> = context
        .candidates
        .iter()
        .map(|candidate| candidate.source.clone())
        .collect();
    tracing::info!(
        conversation_id = %conversation_id,
        model = %request.model,
        sources = sources.len(),
        context_ms,
        "AI context ready"
    );
    let image_urls = state
        .ai
        .attachment_data_urls(&conversation_id, &current_images)
        .map_err(AiApiError::internal)?;
    let messages = build_openrouter_messages(&context, &history, &current_text, &image_urls);

    let assistant_id = Uuid::new_v4().to_string();
    let created_ms = now_ms();
    let (tx, rx) = mpsc::channel::<Result<Event, Infallible>>(32);
    let model = request.model.clone();
    let task_state = state.clone();
    let meta = json!({
        "type": "meta",
        "conversation_id": conversation_id,
        "title": title,
        "assistant_id": assistant_id,
        "model": model,
        "sources": sources,
    });
    tokio::spawn(async move {
        if tx.send(Ok(sse_event(meta))).await.is_err() {
            tracing::info!(
                conversation_id = %conversation_id,
                model = %model,
                "AI client disconnected before response stream started"
            );
            return;
        }
        let mut answer = String::new();
        let mut usage: Option<Value> = None;
        let mut error: Option<String> = None;
        let mut client_gone = false;
        let openrouter_started = Instant::now();
        tracing::info!(
            conversation_id = %conversation_id,
            model = %model,
            messages = messages.len(),
            image_inputs = image_urls.len(),
            "OpenRouter request starting"
        );

        match task_state.ai.openrouter_chat(&model, &messages).await {
            Err(failure) => {
                tracing::warn!(
                    conversation_id = %conversation_id,
                    model = %model,
                    error = ?failure,
                    elapsed_ms = openrouter_started.elapsed().as_millis(),
                    "OpenRouter request failed"
                );
                error = Some(failure.user_message());
            }
            Ok(response) => {
                tracing::info!(
                    conversation_id = %conversation_id,
                    model = %model,
                    elapsed_ms = openrouter_started.elapsed().as_millis(),
                    "OpenRouter stream connected"
                );
                let mut stream = response.bytes_stream();
                let mut buffer = String::new();
                let mut first_delta = false;
                'chunks: while let Some(chunk) = stream.next().await {
                    let bytes = match chunk {
                        Ok(bytes) => bytes,
                        Err(chunk_error) => {
                            tracing::warn!(
                                conversation_id = %conversation_id,
                                model = %model,
                                error = %chunk_error,
                                "OpenRouter stream read failed"
                            );
                            error = Some("Connection to OpenRouter lost".into());
                            break;
                        }
                    };
                    buffer.push_str(&String::from_utf8_lossy(&bytes));
                    while let Some(position) = buffer.find('\n') {
                        let line = buffer[..position].trim_end_matches('\r').to_string();
                        buffer.drain(..=position);
                        match parse_openrouter_sse_line(&line) {
                            OpenRouterEvent::Delta(text) => {
                                if !first_delta {
                                    first_delta = true;
                                    tracing::info!(
                                        conversation_id = %conversation_id,
                                        model = %model,
                                        elapsed_ms = openrouter_started.elapsed().as_millis(),
                                        "OpenRouter first token received"
                                    );
                                }
                                answer.push_str(&text);
                                if tx
                                    .send(Ok(sse_event(json!({"type": "delta", "text": text}))))
                                    .await
                                    .is_err()
                                {
                                    client_gone = true;
                                    break 'chunks;
                                }
                            }
                            OpenRouterEvent::Done(Some(value)) => usage = Some(value),
                            OpenRouterEvent::Done(None) => break 'chunks,
                            OpenRouterEvent::Error(message) => {
                                tracing::warn!(
                                    conversation_id = %conversation_id,
                                    model = %model,
                                    error = %message,
                                    "OpenRouter stream error event"
                                );
                                error = Some(message);
                                break 'chunks;
                            }
                            OpenRouterEvent::Ignore => {}
                        }
                    }
                }
                if !client_gone && error.is_none() && !buffer.trim().is_empty() {
                    match parse_openrouter_sse_line(buffer.trim()) {
                        OpenRouterEvent::Delta(text) => {
                            answer.push_str(&text);
                            let _ = tx
                                .send(Ok(sse_event(json!({"type": "delta", "text": text}))))
                                .await;
                        }
                        OpenRouterEvent::Done(Some(value)) => usage = Some(value),
                        OpenRouterEvent::Error(message) => error = Some(message),
                        OpenRouterEvent::Done(None) | OpenRouterEvent::Ignore => {}
                    }
                }
            }
        }

        if !client_gone && error.is_none() && answer.trim().is_empty() {
            tracing::warn!(
                conversation_id = %conversation_id,
                model = %model,
                elapsed_ms = openrouter_started.elapsed().as_millis(),
                "OpenRouter stream completed without text"
            );
            error = Some(
                "OpenRouter returned an empty response. Try again or choose another model.".into(),
            );
        }
        let status = if client_gone {
            "stopped"
        } else if error.is_some() {
            "error"
        } else {
            "complete"
        };
        let answer_chars = answer.chars().count();
        let assistant_message = StoredMessage {
            id: assistant_id,
            role: "assistant".into(),
            text: answer,
            images: Vec::new(),
            model: Some(model.clone()),
            sources,
            status: Some(status.into()),
            error: error.clone(),
            created_ms,
            completed_ms: Some(now_ms()),
            usage: usage.clone(),
        };
        if let Err(append_error) = task_state
            .ai
            .append_message(&conversation_id, &assistant_message)
        {
            tracing::error!(
                conversation_id = %conversation_id,
                error = %append_error,
                "Failed to persist assistant message"
            );
        }
        match status {
            "stopped" => tracing::info!(
                conversation_id = %conversation_id,
                model = %model,
                answer_chars,
                elapsed_ms = started.elapsed().as_millis(),
                "AI chat stopped (client disconnected)"
            ),
            "error" => tracing::warn!(
                conversation_id = %conversation_id,
                model = %model,
                answer_chars,
                error = ?error,
                elapsed_ms = started.elapsed().as_millis(),
                "AI chat finished with error"
            ),
            _ => tracing::info!(
                conversation_id = %conversation_id,
                model = %model,
                answer_chars,
                elapsed_ms = started.elapsed().as_millis(),
                usage = ?usage,
                "AI chat completed"
            ),
        }
        if !client_gone {
            if let Some(message) = error {
                let _ = tx
                    .send(Ok(sse_event(json!({"type": "error", "message": message}))))
                    .await;
            } else {
                let _ = tx
                    .send(Ok(sse_event(
                        json!({"type": "done", "status": "complete", "usage": usage}),
                    )))
                    .await;
            }
        }
    });

    Ok(Sse::new(ReceiverStream::new(rx))
        .keep_alive(KeepAlive::new().interval(Duration::from_secs(15)))
        .into_response())
}

fn sse_event(value: Value) -> Event {
    Event::default().data(value.to_string())
}
