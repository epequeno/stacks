use std::collections::HashSet;
use std::convert::Infallible;
use std::path::{Component, Path as StdPath, PathBuf};
use std::time::Duration;

use axum::body::Body;
use axum::extract::{OriginalUri, Path as AxPath, Query, State};
use axum::http::header::{
    ACCEPT_RANGES, CACHE_CONTROL, CONTENT_LENGTH, CONTENT_RANGE, CONTENT_TYPE, RANGE,
};
use axum::http::{HeaderMap, HeaderValue, StatusCode};
use axum::response::sse::{Event, Sse};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, patch, post, put};
use axum::{Json, Router};
use futures_util::StreamExt as _;
use serde::Deserialize;
use serde_json::{Value, json};
use tokio::io::{AsyncReadExt, AsyncSeekExt, SeekFrom};
use tokio_stream::wrappers::{BroadcastStream, IntervalStream};
use tokio_util::io::ReaderStream;

use crate::ai::{AiImageInput, decode_image};
use crate::db::display_title;
use crate::model::{
    AnnotationPatch, BookFolderMapping, DocumentDetail, LibraryQuery, ReadingState,
    validate_book_folder_mapping,
};
use crate::state::{AppState, broadcast_activity_row, now_ms, run_reconcile};

pub struct ApiError {
    status: StatusCode,
    message: String,
}

impl ApiError {
    fn new(status: StatusCode, message: impl Into<String>) -> Self {
        Self {
            status,
            message: message.into(),
        }
    }

    fn not_found(message: impl Into<String>) -> Self {
        Self::new(StatusCode::NOT_FOUND, message)
    }

    fn bad_request(message: impl Into<String>) -> Self {
        Self::new(StatusCode::BAD_REQUEST, message)
    }

    fn internal(message: impl Into<String>) -> Self {
        Self::new(StatusCode::INTERNAL_SERVER_ERROR, message)
    }
}

impl IntoResponse for ApiError {
    fn into_response(self) -> Response {
        (self.status, Json(json!({ "error": self.message }))).into_response()
    }
}

impl From<rusqlite::Error> for ApiError {
    fn from(value: rusqlite::Error) -> Self {
        ApiError::internal(value.to_string())
    }
}

pub fn build_router(state: AppState) -> Router {
    let api = Router::new()
        .route("/health", get(health))
        .route("/library", get(library))
        .route("/dirs", get(dirs))
        .route("/events", get(global_events))
        .route("/events/stream", get(events_stream))
        .route("/rescan", post(rescan))
        .route("/screenshots", get(list_screenshots).post(save_screenshot))
        .route("/screenshots/{name}", get(get_screenshot))
        .route("/docs/by-hash/{hash}", get(doc_by_hash))
        .route("/docs/{id}", get(doc_detail))
        .route("/docs/{id}/events", get(doc_events))
        .route("/docs/{id}/file", get(doc_file))
        .route("/docs/{id}/thumb", get(doc_thumb))
        .route("/docs/{id}/state", get(get_state).put(put_state))
        .route("/docs/{id}/opened", post(post_opened))
        .route(
            "/docs/{id}/annotations",
            get(list_annotations).post(create_annotation),
        )
        .route(
            "/annotations/{id}",
            patch(patch_annotation).delete(delete_annotation),
        )
        .route(
            "/docs/{id}/book-folder",
            get(get_book_folder)
                .put(put_book_folder)
                .delete(delete_book_folder),
        )
        .route("/docs/{id}/shelf", put(add_shelf).delete(remove_shelf))
        .merge(crate::ai_api::router())
        .fallback(api_not_found);

    Router::new()
        .nest("/api", api)
        .fallback(spa_handler)
        .with_state(state)
}

async fn api_not_found() -> ApiError {
    ApiError::not_found("not found")
}

async fn health(State(state): State<AppState>) -> Result<Json<Value>, ApiError> {
    let (documents, indexed, missing) = state.db.counts()?;
    let shelf = state.db.shelf_count()?;
    let last_indexed_ms = state.db.last_indexed_ms()?;
    Ok(Json(json!({
        "ok": true,
        "books_dir": state.config.books_dir.to_string_lossy(),
        "port": state.config.port,
        "counts": {
            "documents": documents,
            "indexed": indexed,
            "missing": missing,
            "shelf": shelf,
        },
        "indexing": state.indexing.load(std::sync::atomic::Ordering::SeqCst),
        "last_indexed_ms": last_indexed_ms,
    })))
}

#[derive(Deserialize)]
struct LibraryParams {
    sort: Option<String>,
    dir: Option<String>,
    q: Option<String>,
    filter: Option<String>,
    limit: Option<i64>,
    offset: Option<i64>,
}

async fn library(
    State(state): State<AppState>,
    Query(params): Query<LibraryParams>,
) -> Result<Json<Vec<crate::model::DocumentSummary>>, ApiError> {
    let sort = params.sort.unwrap_or_else(|| "recent_modified".into());
    if !matches!(
        sort.as_str(),
        "recent_modified" | "recent_read" | "title" | "added"
    ) {
        return Err(ApiError::bad_request("invalid sort"));
    }
    let filter = params.filter.unwrap_or_else(|| "all".into());
    if !matches!(filter.as_str(), "all" | "unread" | "missing" | "shelf") {
        return Err(ApiError::bad_request("invalid filter"));
    }
    let query = LibraryQuery {
        sort,
        dir: params.dir,
        q: params.q,
        filter,
        limit: params.limit.unwrap_or(60).clamp(1, 500),
        offset: params.offset.unwrap_or(0).max(0),
    };
    let mut items = state.db.library(&query)?;
    for item in &mut items {
        item.has_thumb = state.thumbs.exists(&item.hash);
    }
    Ok(Json(items))
}

async fn add_shelf(
    State(state): State<AppState>,
    AxPath(id): AxPath<i64>,
) -> Result<Json<Value>, ApiError> {
    match state.db.set_shelved(id, true, now_ms())? {
        Some(_) => {
            let count = state.db.shelf_count()?;
            state.broadcast("shelf", json!({ "count": count }));
            Ok(Json(json!({ "shelved": true, "shelf_count": count })))
        }
        None => Err(ApiError::not_found("document not found")),
    }
}

async fn remove_shelf(
    State(state): State<AppState>,
    AxPath(id): AxPath<i64>,
) -> Result<Json<Value>, ApiError> {
    match state.db.set_shelved(id, false, now_ms())? {
        Some(_) => {
            let count = state.db.shelf_count()?;
            state.broadcast("shelf", json!({ "count": count }));
            Ok(Json(json!({ "shelved": false, "shelf_count": count })))
        }
        None => Err(ApiError::not_found("document not found")),
    }
}

#[derive(Deserialize)]
struct ScreenshotRequest {
    doc_id: Option<i64>,
    page: Option<i64>,
    media_type: String,
    data_base64: String,
}

async fn list_screenshots(State(state): State<AppState>) -> Result<Json<Value>, ApiError> {
    let screenshots = crate::screenshots::list_screenshots(&state.config.screenshots_dir)
        .map_err(ApiError::internal)?;
    Ok(Json(json!({
        "directory": state.config.screenshots_dir.to_string_lossy(),
        "screenshots": screenshots,
    })))
}

async fn save_screenshot(
    State(state): State<AppState>,
    Json(request): Json<ScreenshotRequest>,
) -> Result<Json<Value>, ApiError> {
    if request.media_type != "image/png" {
        return Err(ApiError::bad_request("screenshots must be PNG"));
    }
    if request.page.is_some() && request.doc_id.is_none() {
        return Err(ApiError::bad_request(
            "doc_id is required when page is provided",
        ));
    }
    if request.page.is_some_and(|page| page < 1) {
        return Err(ApiError::bad_request("page must be positive"));
    }
    let title = match request.doc_id {
        Some(doc_id) => {
            let Some(doc) = state.db.document(doc_id)? else {
                return Err(ApiError::not_found("document not found"));
            };
            if request
                .page
                .is_some_and(|page| doc.pages.is_some_and(|pages| page > pages))
            {
                return Err(ApiError::bad_request("page is out of range"));
            }
            display_title(&doc.title, &doc.path)
        }
        None => "screenshot".into(),
    };
    let (bytes, ext) = decode_image(&AiImageInput {
        media_type: request.media_type,
        data_base64: request.data_base64,
        filename: None,
    })
    .map_err(ApiError::bad_request)?;
    if ext != "png" {
        return Err(ApiError::bad_request("screenshots must be PNG"));
    }
    let record = crate::screenshots::save_png(
        &state.config.screenshots_dir,
        &title,
        request.doc_id,
        request.page,
        &bytes,
        now_ms(),
    )
    .map_err(ApiError::internal)?;
    Ok(Json(serde_json::to_value(record).unwrap()))
}

async fn get_screenshot(
    State(state): State<AppState>,
    AxPath(name): AxPath<String>,
) -> Result<Response, ApiError> {
    if !crate::screenshots::valid_screenshot_filename(&name) {
        return Err(ApiError::not_found("screenshot not found"));
    }
    let path = state.config.screenshots_dir.join(&name);
    let bytes = std::fs::read(&path).map_err(|_| ApiError::not_found("screenshot not found"))?;
    let mut response = Response::new(Body::from(bytes));
    response
        .headers_mut()
        .insert(CONTENT_TYPE, HeaderValue::from_static("image/png"));
    Ok(response)
}

async fn dirs(State(state): State<AppState>) -> Result<Json<Value>, ApiError> {
    Ok(Json(serde_json::to_value(state.db.dirs()?).unwrap()))
}

async fn global_events(
    State(state): State<AppState>,
    Query(params): Query<GlobalEventsParams>,
) -> Result<Json<Value>, ApiError> {
    let limit = params.limit.unwrap_or(50).clamp(1, 500);
    let events = state
        .db
        .activity_events(limit, params.before_ms, params.before_id)?;
    Ok(Json(serde_json::to_value(events).unwrap()))
}

#[derive(Deserialize)]
struct GlobalEventsParams {
    limit: Option<i64>,
    before_ms: Option<i64>,
    before_id: Option<i64>,
}

async fn events_stream(
    State(state): State<AppState>,
) -> Sse<impl futures_util::Stream<Item = Result<Event, Infallible>>> {
    let rx = state.tx.subscribe();
    let updates = BroadcastStream::new(rx).filter_map(|msg| async move {
        match msg {
            Ok(m) => Some(Ok(Event::default().event(m.event).data(m.data))),
            Err(_) => None,
        }
    });
    let pings = IntervalStream::new(tokio::time::interval(Duration::from_secs(15)))
        .skip(1)
        .map(|_| Ok(Event::default().comment("ping")));
    let stream = futures_util::stream::select(updates, pings);
    Sse::new(stream)
}

async fn rescan(State(state): State<AppState>) -> StatusCode {
    tokio::spawn(async move {
        let _ = run_reconcile(&state, HashSet::new()).await;
    });
    StatusCode::ACCEPTED
}

async fn doc_by_hash(
    State(state): State<AppState>,
    AxPath(hash): AxPath<String>,
) -> Result<Json<DocumentDetail>, ApiError> {
    if hash.len() != 64 || !hash.bytes().all(|byte| byte.is_ascii_hexdigit()) {
        return Err(ApiError::bad_request(
            "hash must be 64 hexadecimal characters",
        ));
    }
    let normalized = hash.to_ascii_lowercase();
    let Some(doc) = state.db.document_by_hash(&normalized)? else {
        return Err(ApiError::not_found("edition not found"));
    };
    let mut detail = state
        .db
        .document_detail(doc.id)?
        .ok_or_else(|| ApiError::not_found("edition not found"))?;
    detail.has_thumb = state.thumbs.exists(&detail.hash);
    Ok(Json(detail))
}

async fn doc_detail(
    State(state): State<AppState>,
    AxPath(id): AxPath<i64>,
) -> Result<Json<DocumentDetail>, ApiError> {
    let mut detail = state
        .db
        .document_detail(id)?
        .ok_or_else(|| ApiError::not_found("document not found"))?;
    detail.has_thumb = state.thumbs.exists(&detail.hash);
    Ok(Json(detail))
}

#[derive(Deserialize)]
struct EventsParams {
    limit: Option<i64>,
}

async fn doc_events(
    State(state): State<AppState>,
    AxPath(id): AxPath<i64>,
    Query(params): Query<EventsParams>,
) -> Result<Json<Value>, ApiError> {
    if state.db.document(id)?.is_none() {
        return Err(ApiError::not_found("document not found"));
    }
    let events = state.db.events_for_doc(id, params.limit.unwrap_or(100))?;
    Ok(Json(serde_json::to_value(events).unwrap()))
}

fn safe_join(root: &StdPath, rel: &str) -> Option<PathBuf> {
    let rel_path = StdPath::new(rel);
    if rel_path.is_absolute() {
        return None;
    }
    for comp in rel_path.components() {
        match comp {
            Component::Normal(_) => {}
            _ => return None,
        }
    }
    Some(root.join(rel_path))
}

#[derive(Debug, PartialEq, Eq)]
pub enum RangeOutcome {
    Full,
    Partial { start: u64, end: u64 },
    Unsatisfiable,
}

pub fn parse_range_header(value: &str, len: u64) -> RangeOutcome {
    let Some(spec) = value.trim().strip_prefix("bytes=") else {
        return RangeOutcome::Full;
    };
    if spec.contains(',') {
        return RangeOutcome::Unsatisfiable;
    }
    let Some((start_s, end_s)) = spec.split_once('-') else {
        return RangeOutcome::Unsatisfiable;
    };
    if len == 0 {
        return RangeOutcome::Unsatisfiable;
    }
    if start_s.is_empty() {
        // suffix-byte-range-spec: -N
        let Ok(suffix) = end_s.parse::<u64>() else {
            return RangeOutcome::Unsatisfiable;
        };
        if suffix == 0 {
            return RangeOutcome::Unsatisfiable;
        }
        let start = len.saturating_sub(suffix);
        return RangeOutcome::Partial {
            start,
            end: len - 1,
        };
    }
    let Ok(start) = start_s.parse::<u64>() else {
        return RangeOutcome::Unsatisfiable;
    };
    if start >= len {
        return RangeOutcome::Unsatisfiable;
    }
    let end = if end_s.is_empty() {
        len - 1
    } else {
        match end_s.parse::<u64>() {
            Ok(e) if e >= start => e.min(len - 1),
            _ => return RangeOutcome::Unsatisfiable,
        }
    };
    RangeOutcome::Partial { start, end }
}

async fn doc_file(
    State(state): State<AppState>,
    AxPath(id): AxPath<i64>,
    headers: HeaderMap,
) -> Result<Response, ApiError> {
    let doc = state
        .db
        .document(id)?
        .ok_or_else(|| ApiError::not_found("document not found"))?;
    if doc.missing_ms.is_some() {
        return Err(ApiError::not_found("file is missing"));
    }
    let abs = safe_join(&state.config.books_dir, &doc.path)
        .ok_or_else(|| ApiError::not_found("invalid path"))?;
    let meta = tokio::fs::metadata(&abs)
        .await
        .map_err(|_| ApiError::not_found("file not found"))?;
    let len = meta.len();
    let range_header = headers
        .get(RANGE)
        .and_then(|v| v.to_str().ok())
        .map(str::to_string);

    let outcome = match range_header {
        Some(h) if !h.trim().is_empty() => parse_range_header(&h, len),
        _ => RangeOutcome::Full,
    };

    match outcome {
        RangeOutcome::Unsatisfiable => {
            let mut res = Response::builder()
                .status(StatusCode::RANGE_NOT_SATISFIABLE)
                .header(CONTENT_RANGE, format!("bytes */{len}"))
                .header(ACCEPT_RANGES, "bytes")
                .body(Body::empty())
                .map_err(|e| ApiError::internal(e.to_string()))?;
            res.headers_mut()
                .insert(CONTENT_LENGTH, "0".parse().unwrap());
            Ok(res)
        }
        RangeOutcome::Partial { start, end } => {
            let mut file = tokio::fs::File::open(&abs)
                .await
                .map_err(|_| ApiError::not_found("file not found"))?;
            file.seek(SeekFrom::Start(start))
                .await
                .map_err(|e| ApiError::internal(e.to_string()))?;
            let count = end - start + 1;
            let stream = ReaderStream::new(file.take(count));
            Response::builder()
                .status(StatusCode::PARTIAL_CONTENT)
                .header(CONTENT_TYPE, "application/pdf")
                .header(ACCEPT_RANGES, "bytes")
                .header(CONTENT_RANGE, format!("bytes {start}-{end}/{len}"))
                .header(CONTENT_LENGTH, count.to_string())
                .body(Body::from_stream(stream))
                .map_err(|e| ApiError::internal(e.to_string()))
        }
        RangeOutcome::Full => {
            let file = tokio::fs::File::open(&abs)
                .await
                .map_err(|_| ApiError::not_found("file not found"))?;
            let stream = ReaderStream::new(file);
            Response::builder()
                .status(StatusCode::OK)
                .header(CONTENT_TYPE, "application/pdf")
                .header(ACCEPT_RANGES, "bytes")
                .header(CONTENT_LENGTH, len.to_string())
                .body(Body::from_stream(stream))
                .map_err(|e| ApiError::internal(e.to_string()))
        }
    }
}

async fn doc_thumb(
    State(state): State<AppState>,
    AxPath(id): AxPath<i64>,
) -> Result<Response, ApiError> {
    let doc = state
        .db
        .document(id)?
        .ok_or_else(|| ApiError::not_found("document not found"))?;
    if state.thumbs.exists(&doc.hash) {
        let bytes = tokio::fs::read(state.thumbs.thumb_path(&doc.hash))
            .await
            .map_err(|_| ApiError::not_found("thumbnail unavailable"))?;
        return Response::builder()
            .status(StatusCode::OK)
            .header(CONTENT_TYPE, "image/png")
            .header(CACHE_CONTROL, "public, max-age=31536000, immutable")
            .body(Body::from(bytes))
            .map_err(|e| ApiError::internal(e.to_string()));
    }
    if state.thumbs.is_queued(&doc.hash) {
        return Ok((StatusCode::ACCEPTED, Json(json!({ "status": "queued" }))).into_response());
    }
    Err(ApiError::not_found("thumbnail not available"))
}

async fn get_book_folder(
    State(state): State<AppState>,
    AxPath(id): AxPath<i64>,
) -> Result<Json<Option<BookFolderMapping>>, ApiError> {
    if state.db.document(id)?.is_none() {
        return Err(ApiError::not_found("document not found"));
    }
    Ok(Json(state.db.book_folder(id)?))
}

async fn put_book_folder(
    State(state): State<AppState>,
    AxPath(id): AxPath<i64>,
    Json(body): Json<BookFolderMapping>,
) -> Result<Json<BookFolderMapping>, ApiError> {
    let Some(doc) = state.db.document(id)? else {
        return Err(ApiError::not_found("document not found"));
    };
    validate_book_folder_mapping(&body, doc.pages).map_err(ApiError::bad_request)?;
    let saved = state.db.put_book_folder(id, &body, now_ms())?;
    Ok(Json(saved))
}

async fn delete_book_folder(
    State(state): State<AppState>,
    AxPath(id): AxPath<i64>,
) -> Result<StatusCode, ApiError> {
    if state.db.document(id)?.is_none() {
        return Err(ApiError::not_found("document not found"));
    }
    state.db.delete_book_folder(id)?;
    Ok(StatusCode::NO_CONTENT)
}

async fn get_state(
    State(state): State<AppState>,
    AxPath(id): AxPath<i64>,
) -> Result<Json<Option<ReadingState>>, ApiError> {
    if state.db.document(id)?.is_none() {
        return Err(ApiError::not_found("document not found"));
    }
    Ok(Json(state.db.reading_state(id)?))
}

#[derive(Deserialize)]
struct PutStateBody {
    page: i64,
    offset: f64,
    zoom: Option<f64>,
}

async fn put_state(
    State(state): State<AppState>,
    AxPath(id): AxPath<i64>,
    Json(body): Json<PutStateBody>,
) -> Result<Json<ReadingState>, ApiError> {
    let Some(doc) = state.db.document(id)? else {
        return Err(ApiError::not_found("document not found"));
    };
    if body.page < 1 || !body.offset.is_finite() {
        return Err(ApiError::bad_request("invalid page or offset"));
    }
    let prev = state.db.reading_state(id)?;
    let now = now_ms();
    let saved = state
        .db
        .upsert_reading_state(id, body.page, body.offset, body.zoom, now)?;
    if prev.map(|p| p.page) != Some(body.page) {
        let detail = json!({ "page": body.page });
        let event_id = state.db.add_event(id, "progress", now, Some(&detail))?;
        broadcast_activity_row(&state, id, event_id, "progress", now, Some(&detail));
    }
    if let Some(pages) = doc.pages
        && body.page >= pages
        && body.offset >= 0.95
        && !state.db.finished_since_last_open(id)?
    {
        let event_id = state.db.add_event(id, "finished", now, None)?;
        broadcast_activity_row(&state, id, event_id, "finished", now, None);
    }
    Ok(Json(saved))
}

async fn post_opened(
    State(state): State<AppState>,
    AxPath(id): AxPath<i64>,
) -> Result<StatusCode, ApiError> {
    if state.db.document(id)?.is_none() {
        return Err(ApiError::not_found("document not found"));
    }
    let now = now_ms();
    let event_id = state.db.add_event(id, "opened", now, None)?;
    broadcast_activity_row(&state, id, event_id, "opened", now, None);
    Ok(StatusCode::NO_CONTENT)
}

async fn list_annotations(
    State(state): State<AppState>,
    AxPath(id): AxPath<i64>,
) -> Result<Json<Value>, ApiError> {
    if state.db.document(id)?.is_none() {
        return Err(ApiError::not_found("document not found"));
    }
    Ok(Json(
        serde_json::to_value(state.db.annotations_for_doc(id)?).unwrap(),
    ))
}

#[derive(Deserialize)]
struct CreateAnnotationBody {
    kind: String,
    page: i64,
    quads: Option<Value>,
    color: Option<String>,
    text: Option<String>,
    anchor_x: Option<f64>,
    anchor_y: Option<f64>,
    parent_id: Option<i64>,
}

fn validate_parent_highlight(
    state: &AppState,
    doc_id: i64,
    kind: &str,
    parent_id: Option<i64>,
) -> Result<(), ApiError> {
    let Some(parent_id) = parent_id else {
        return Ok(());
    };
    if kind != "note" {
        return Err(ApiError::bad_request(
            "only notes can have a parent highlight",
        ));
    }
    let Some(parent) = state.db.annotation(parent_id)? else {
        return Err(ApiError::bad_request("parent highlight not found"));
    };
    if parent.doc_id != doc_id {
        return Err(ApiError::bad_request(
            "parent highlight must belong to the same document",
        ));
    }
    if parent.kind != "highlight" {
        return Err(ApiError::bad_request("parent must be a highlight"));
    }
    Ok(())
}

async fn create_annotation(
    State(state): State<AppState>,
    AxPath(id): AxPath<i64>,
    Json(body): Json<CreateAnnotationBody>,
) -> Result<(StatusCode, Json<Value>), ApiError> {
    if state.db.document(id)?.is_none() {
        return Err(ApiError::not_found("document not found"));
    }
    if !matches!(body.kind.as_str(), "highlight" | "note" | "bookmark") {
        return Err(ApiError::bad_request("invalid annotation kind"));
    }
    if body.page < 1 {
        return Err(ApiError::bad_request("page must be >= 1"));
    }
    validate_parent_highlight(&state, id, &body.kind, body.parent_id)?;
    let ann = state.db.insert_annotation(
        id,
        &body.kind,
        body.page,
        body.quads.as_ref(),
        body.color.as_deref(),
        body.text.as_deref(),
        body.anchor_x,
        body.anchor_y,
        body.parent_id,
        now_ms(),
    )?;
    Ok((
        StatusCode::CREATED,
        Json(serde_json::to_value(ann).unwrap()),
    ))
}

async fn patch_annotation(
    State(state): State<AppState>,
    AxPath(id): AxPath<i64>,
    Json(patch): Json<AnnotationPatch>,
) -> Result<Json<Value>, ApiError> {
    let Some(existing) = state.db.annotation(id)? else {
        return Err(ApiError::not_found("annotation not found"));
    };
    if let Some(parent_id) = patch.parent_id {
        validate_parent_highlight(&state, existing.doc_id, &existing.kind, parent_id)?;
    }
    let updated = state
        .db
        .update_annotation(id, &patch, now_ms())?
        .ok_or_else(|| ApiError::not_found("annotation not found"))?;
    Ok(Json(serde_json::to_value(updated).unwrap()))
}

async fn delete_annotation(
    State(state): State<AppState>,
    AxPath(id): AxPath<i64>,
) -> Result<StatusCode, ApiError> {
    if state.db.delete_annotation(id)? {
        Ok(StatusCode::NO_CONTENT)
    } else {
        Err(ApiError::not_found("annotation not found"))
    }
}

fn content_type_for(path: &StdPath) -> &'static str {
    match path
        .extension()
        .and_then(|e| e.to_str())
        .map(|e| e.to_ascii_lowercase())
        .as_deref()
    {
        Some("html") => "text/html; charset=utf-8",
        Some("js") | Some("mjs") => "text/javascript; charset=utf-8",
        Some("css") => "text/css; charset=utf-8",
        Some("json") => "application/json",
        Some("svg") => "image/svg+xml",
        Some("png") => "image/png",
        Some("jpg") | Some("jpeg") => "image/jpeg",
        Some("webp") => "image/webp",
        Some("ico") => "image/x-icon",
        Some("woff") => "font/woff",
        Some("woff2") => "font/woff2",
        Some("ttf") => "font/ttf",
        Some("otf") => "font/otf",
        Some("wasm") => "application/wasm",
        Some("map") => "application/json",
        Some("txt") => "text/plain; charset=utf-8",
        _ => "application/octet-stream",
    }
}

async fn serve_file(path: &StdPath) -> Option<Response> {
    let bytes = tokio::fs::read(path).await.ok()?;
    Response::builder()
        .status(StatusCode::OK)
        .header(CONTENT_TYPE, content_type_for(path))
        .body(Body::from(bytes))
        .ok()
}

async fn spa_handler(State(state): State<AppState>, OriginalUri(uri): OriginalUri) -> Response {
    let path = uri.path();
    if path.starts_with("/api") {
        return ApiError::not_found("not found").into_response();
    }
    let Some(dist) = state.config.frontend_dist.clone() else {
        return (
            StatusCode::NOT_FOUND,
            "frontend not built (set BOOK_READER_FRONTEND_DIST or run `just frontend-build`)",
        )
            .into_response();
    };
    let rel = path.trim_start_matches('/');
    if !rel.is_empty() {
        if let Some(candidate) = safe_join(&dist, rel)
            && candidate.is_file()
            && let Some(res) = serve_file(&candidate).await
        {
            return res;
        }
        if StdPath::new(rel)
            .file_name()
            .and_then(|n| n.to_str())
            .is_some_and(|n| n.contains('.'))
        {
            return ApiError::not_found("not found").into_response();
        }
    }
    let index = dist.join("index.html");
    match serve_file(&index).await {
        Some(res) => res,
        None => (StatusCode::NOT_FOUND, "index.html not found").into_response(),
    }
}

#[cfg(test)]
mod tests {
    use super::{RangeOutcome, parse_range_header};

    #[test]
    fn parses_valid_ranges() {
        assert_eq!(
            parse_range_header("bytes=0-99", 1000),
            RangeOutcome::Partial { start: 0, end: 99 }
        );
        assert_eq!(
            parse_range_header("bytes=100-", 1000),
            RangeOutcome::Partial {
                start: 100,
                end: 999
            }
        );
        assert_eq!(
            parse_range_header("bytes=-100", 1000),
            RangeOutcome::Partial {
                start: 900,
                end: 999
            }
        );
        assert_eq!(
            parse_range_header("bytes=990-5000", 1000),
            RangeOutcome::Partial {
                start: 990,
                end: 999
            }
        );
        assert_eq!(
            parse_range_header("bytes=-5000", 1000),
            RangeOutcome::Partial { start: 0, end: 999 }
        );
    }

    #[test]
    fn rejects_unsatisfiable_ranges() {
        assert_eq!(
            parse_range_header("bytes=1000-", 1000),
            RangeOutcome::Unsatisfiable
        );
        assert_eq!(
            parse_range_header("bytes=0-0", 0),
            RangeOutcome::Unsatisfiable
        );
        assert_eq!(
            parse_range_header("bytes=50-10", 1000),
            RangeOutcome::Unsatisfiable
        );
        assert_eq!(
            parse_range_header("bytes=-0", 1000),
            RangeOutcome::Unsatisfiable
        );
        assert_eq!(
            parse_range_header("bytes=abc", 1000),
            RangeOutcome::Unsatisfiable
        );
        assert_eq!(
            parse_range_header("bytes=0-1,5-6", 1000),
            RangeOutcome::Unsatisfiable
        );
    }

    #[test]
    fn ignores_unknown_units() {
        assert_eq!(parse_range_header("items=0-1", 10), RangeOutcome::Full);
    }
}
