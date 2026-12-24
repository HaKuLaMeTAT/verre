use std::{
    collections::HashMap,
    future::Future,
    io,
    net::{Ipv4Addr, SocketAddr},
    path::{Component, Path, PathBuf},
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc,
    },
    time::{Duration, Instant},
};

use axum::{
    body::Body,
    extract::{
        ws::{Message, WebSocket, WebSocketUpgrade},
        Path as UrlPath, Query, Request, State,
    },
    http::{header, uri::Authority, HeaderMap, HeaderValue, Method, StatusCode, Uri},
    middleware::{self, Next},
    response::{IntoResponse, Response},
    routing::{get, post},
    Json, Router,
};
use futures_util::{stream, SinkExt, StreamExt};
use serde::Deserialize;
use serde_json::json;
use tokio::{
    io::AsyncReadExt,
    net::TcpListener,
    sync::{broadcast, mpsc, watch, Semaphore},
};
use verre_agent_api::Result;
use verre_proto::rpc::{ErrorCode, HelloParams, RpcRequest, RpcResponse};

use crate::{attachments, internal, Core};

mod auth;
mod rpc;

include!(concat!(env!("OUT_DIR"), "/assets.rs"));

const PLACEHOLDER: &str = "<!doctype html><html lang=\"en\"><meta charset=\"utf-8\">\
    <title>Vedex</title><h1>Vedex</h1><p>The web UI has not been built yet.</p></html>";
const DEFAULT_PORT: u16 = 47600;
const HEARTBEAT_TIMEOUT_CLOSE_CODE: u16 = 4000;
const WS_SEND_TIMEOUT_BASE_SECS: u64 = 15;
const WS_SEND_TIMEOUT_MAX_SECS: u64 = 90;
const WS_SEND_BYTES_PER_EXTRA_SEC: usize = 64 * 1024;
const WS_PRIORITY_QUEUE: usize = 64;
const WS_NORMAL_QUEUE: usize = 256;
const WS_NORMAL_EVENT_RESERVE: usize = 64;
const WS_RESYNC_FRAME: &str = r#"{"event":"app.resync","data":{}}"#;
const MAX_CONCURRENT_PDF_STREAMS: usize = 4;
const PDF_STREAM_CHUNK: usize = 64 * 1024;
const MAX_WS_MESSAGE: usize = 32 * 1024 * 1024;
const MAX_CONCURRENT_UPLOADS: usize = 4;
const UPLOAD_TIMEOUT: Duration = Duration::from_secs(10 * 60);

pub struct Server {
    listener: TcpListener,
    state: Arc<HttpState>,
    stop: watch::Sender<bool>,
}

struct HttpState {
    core: Arc<Core>,
    address: SocketAddr,
    web_dir: Option<PathBuf>,
    stopping: watch::Receiver<bool>,
    starts: rpc::StartReceipts,
    sending: Arc<rpc::Sending>,
    uploads: Semaphore,
    pdf_streams: Arc<Semaphore>,
}

impl Server {
    pub async fn bind(core: Arc<Core>, port: Option<u16>) -> Result<Self> {
        let configured = port.or_else(|| {
            let port = core.home.settings().port;
            (port != 0).then_some(port)
        });
        let listener = bind_loopback(configured).await.map_err(internal)?;
        let address = listener.local_addr().map_err(internal)?;
        let (stop, stopping) = watch::channel(false);
        let state = Arc::new(HttpState {
            core,
            address,
            web_dir: if cfg!(debug_assertions) {
                std::env::var_os("VERRE_WEB_DIR").map(PathBuf::from)
            } else {
                None
            },
            stopping,
            starts: rpc::StartReceipts::default(),
            sending: Arc::default(),
            uploads: Semaphore::new(MAX_CONCURRENT_UPLOADS),
            pdf_streams: Arc::new(Semaphore::new(MAX_CONCURRENT_PDF_STREAMS)),
        });
        Ok(Self {
            listener,
            state,
            stop,
        })
    }

    pub fn address(&self) -> SocketAddr {
        self.state.address
    }

    pub fn local_url(&self) -> String {
        format!(
            "http://{}/#token={}",
            self.address(),
            self.state.core.home.local_token()
        )
    }

    pub async fn serve(
        self,
        shutdown: impl Future<Output = ()> + Send + 'static,
    ) -> io::Result<()> {
        let core = self.state.core.clone();
        let app = Router::new()
            .route("/api/health", get(health))
            .route("/api/auth/local", post(auth::local))
            .route("/api/auth/session", get(auth::session))
            .route("/api/workspace/file", get(workspace_file))
            .route("/api/attachments", post(add_attachment))
            .route(
                "/api/attachments/{id}",
                get(attachment).delete(remove_attachment),
            )
            .route("/api/ws", get(upgrade))
            .fallback(static_ui)
            .layer(middleware::from_fn(check_origin))
            .with_state(self.state);
        let schedules = tokio::spawn(core.clone().schedule_worker());
        let history = tokio::spawn(core.clone().history_worker());
        let sessions = tokio::spawn(core.clone().session_worker());
        let rate_limits = tokio::spawn(core.clone().rate_limits_worker());
        let result = axum::serve(
            self.listener,
            app.into_make_service_with_connect_info::<SocketAddr>(),
        )
        .with_graceful_shutdown(async move {
            shutdown.await;
            self.stop.send_replace(true);
        })
        .await;
        schedules.abort();
        let _ = schedules.await;
        history.abort();
        sessions.abort();
        rate_limits.abort();
        let _ = history.await;
        let _ = sessions.await;
        let _ = rate_limits.await;
        if tokio::time::timeout(Duration::from_secs(5), core.shutdown())
            .await
            .is_err()
        {
            core.home.log("Timed out shutting down agents");
        }
        result
    }
}

async fn bind_loopback(port: Option<u16>) -> io::Result<TcpListener> {
    if let Some(port) = port {
        return TcpListener::bind((Ipv4Addr::LOCALHOST, port)).await;
    }
    for port in DEFAULT_PORT..=u16::MAX {
        match TcpListener::bind((Ipv4Addr::LOCALHOST, port)).await {
            Err(error)
                if matches!(
                    error.kind(),
                    io::ErrorKind::AddrInUse | io::ErrorKind::PermissionDenied
                ) =>
            {
                continue
            }
            result => return result,
        }
    }
    Err(io::Error::new(
        io::ErrorKind::AddrInUse,
        "No free Vedex port",
    ))
}

async fn health() -> Json<serde_json::Value> {
    Json(json!({"ok": true, "version": env!("CARGO_PKG_VERSION")}))
}

async fn check_origin(
    request: Request,
    next: Next,
) -> Response {
    let headers = request.headers();
    let Some(host) = authority(headers) else {
        return StatusCode::FORBIDDEN.into_response();
    };
    if !matches!(host.host().to_ascii_lowercase().as_str(), "localhost" | "127.0.0.1" | "[::1]")
        || ["forwarded", "x-forwarded-for", "x-forwarded-host"].iter().any(|key| headers.contains_key(*key))
    {
        return StatusCode::FORBIDDEN.into_response();
    }
    if let Some(origin) = headers.get(header::ORIGIN) {
        let same_origin = origin
            .to_str()
            .ok()
            .and_then(|value| value.parse::<Uri>().ok())
            .is_some_and(|origin| {
                matches!(origin.scheme_str(), Some("http" | "https")) && origin
                    .path_and_query()
                    .is_none_or(|path| path.as_str() == "/")
                    && origin
                        .authority()
                        .is_some_and(|origin| origin.as_str().eq_ignore_ascii_case(host.as_str()))
            });
        if !same_origin || headers.get_all(header::ORIGIN).iter().count() != 1 {
            return StatusCode::FORBIDDEN.into_response();
        }
    }
    next.run(request).await
}

fn authority(headers: &HeaderMap) -> Option<Authority> {
    if headers.get_all(header::HOST).iter().count() != 1 {
        return None;
    }
    let host: Authority = headers.get(header::HOST)?.to_str().ok()?.parse().ok()?;
    (!host.as_str().contains('@')).then_some(host)
}

async fn upgrade(
    State(state): State<Arc<HttpState>>,
    upgrade: WebSocketUpgrade,
) -> Response {
    upgrade
        .max_message_size(MAX_WS_MESSAGE)
        .max_frame_size(MAX_WS_MESSAGE)
        .on_upgrade(move |socket| websocket(socket, state))
}

async fn handshake(
    socket: &mut WebSocket,
    state: &HttpState,
    connection: &mut rpc::Connection,
) -> Option<(auth::Client, Option<u64>)> {
    loop {
        let request = match socket.recv().await?.ok()? {
            Message::Text(text) => serde_json::from_str::<RpcRequest>(&text).ok()?,
            Message::Close(_) => return None,
            _ => continue,
        };
        let recovery = request.params.get("reconnectMs").and_then(|v| v.as_u64());
        let client = (request.method == "app.hello")
            .then(|| serde_json::from_value::<HelloParams>(request.params.clone()).ok())
            .flatten()
            .and_then(|params| auth::Client::authenticate(state, params.session.as_deref()?));
        let response = if let Some(client) = &client {
            rpc::dispatch(state, client, connection, request).await
        } else {
            RpcResponse {
                id: request.id,
                error: Some(
                    verre_agent_api::AgentError::new(
                        ErrorCode::Unauthorized,
                        "Call app.hello with a valid session",
                    )
                    .into(),
                ),
                result: None,
            }
        };
        socket
            .send(Message::Text(serde_json::to_string(&response).ok()?.into()))
            .await
            .ok()?;
        if connection.hello {
            return client.map(|client| (client, recovery));
        }
    }
}

enum Outgoing {
    Frame(String),
    Resync,
}

fn is_recoverable_by_resync(event: &verre_proto::rpc::ServerEvent) -> bool {
    use verre_proto::rpc::ServerEvent;
    matches!(
        event,
        ServerEvent::AppResync {}
            | ServerEvent::Thread { .. }
            | ServerEvent::ThreadCompleted { .. }
            | ServerEvent::ThreadsUpserted { .. }
            | ServerEvent::ThreadsRemoved { .. }
            | ServerEvent::AgentsUpdated { .. }
            | ServerEvent::AgentChanged { .. }
            | ServerEvent::AgentOptionsChanged { .. }
            | ServerEvent::ProjectsUpdated { .. }
            | ServerEvent::IndexProgress { .. }
    )
}

fn is_priority_method(method: &str) -> bool {
    matches!(
        method,
        "app.ping"
            | "threads.respond"
            | "app.presence"
            | "threads.close"
            | "prefs.get"
            | "prefs.set"
            | "projects.list"
            | "threads.list"
            | "threads.active"
            | "agents.list"
            | "settings.get"
    )
}

fn ws_send_timeout(payload_bytes: usize) -> Duration {
    let extra = (payload_bytes / WS_SEND_BYTES_PER_EXTRA_SEC) as u64;
    Duration::from_secs(
        WS_SEND_TIMEOUT_BASE_SECS
            .saturating_add(extra)
            .min(WS_SEND_TIMEOUT_MAX_SECS),
    )
}

struct WriterContext {
    resync_queued: Arc<AtomicBool>,
    transport: &'static str,
    core: Arc<Core>,
}

async fn ws_writer(
    mut sink: futures_util::stream::SplitSink<WebSocket, Message>,
    mut priority_rx: mpsc::Receiver<Outgoing>,
    mut normal_rx: mpsc::Receiver<Outgoing>,
    mut cancel: watch::Receiver<bool>,
    ctx: WriterContext,
) {
    let mut priority_open = true;
    let mut normal_open = true;
    while priority_open || normal_open {
        let item = tokio::select! {
            biased;
            _ = cancel.wait_for(|cancelled| *cancelled) => return,
            msg = priority_rx.recv(), if priority_open => match msg {
                Some(msg) => msg,
                None => {
                    priority_open = false;
                    continue;
                }
            },
            msg = normal_rx.recv(), if normal_open => match msg {
                Some(msg) => msg,
                None => {
                    normal_open = false;
                    continue;
                }
            },
        };
        let frame = match item {
            Outgoing::Resync => {
                // Clear before sending so any subsequent drop can schedule one follow-up resync.
                ctx.resync_queued.store(false, Ordering::Release);
                Message::Text(WS_RESYNC_FRAME.into())
            }
            Outgoing::Frame(json) => Message::Text(json.into()),
        };
        let bytes = match &frame {
            Message::Text(text) => text.len(),
            Message::Binary(data) => data.len(),
            _ => 0,
        };
        let timeout = ws_send_timeout(bytes);
        let sent = tokio::select! {
            _ = cancel.wait_for(|cancelled| *cancelled) => return,
            sent = tokio::time::timeout(timeout, sink.send(frame)) => sent,
        };
        match sent {
            Ok(Ok(())) => continue,
            Ok(Err(_)) => ctx
                .core
                .home
                .log(&format!("{} WebSocket send failed", ctx.transport)),
            Err(_) => ctx.core.home.log(&format!(
                "{} WebSocket send timed out ({bytes} bytes)",
                ctx.transport
            )),
        }
        return;
    }
}

async fn websocket(mut socket: WebSocket, state: Arc<HttpState>) {
    const MAX_REQUESTS: usize = 32;
    let mut connection = rpc::Connection::default();
    let mut stopping = state.stopping.clone();
    if *stopping.borrow() {
        return;
    }
    let started = Instant::now();
    let timeout = Duration::from_secs(12);
    let (client, recovery) = tokio::select! {
        _ = stopping.changed() => return,
        result = tokio::time::timeout(timeout, handshake(&mut socket, &state, &mut connection)) => {
            match result {
                Ok(Some(client)) => client,
                other => {
                        let reason = if other.is_err() { "timeout" } else { "closed before hello" };
                        state.core.home.log(&format!("local WebSocket handshake {reason} after {}ms", started.elapsed().as_millis()));
                    return;
                }
            }
        }
    };
    {
        let elapsed = started.elapsed().as_millis();
        let recovered = recovery.map(|ms| format!(", recovery {ms}ms to hello")).unwrap_or_default();
        state.core.home.log(&format!("local WebSocket handshake {elapsed}ms{recovered}"));
    }
    let mut events = state.core.events.subscribe();
    let transport = "local";
    let presence = state.core.presence_join();
    connection.presence = Some(presence.id());
    let mut requests = tokio::task::JoinSet::new();
    let mut pending_opens = HashMap::new();
    if *stopping.borrow() {
        return;
    }
    let (sink, mut stream) = socket.split();
    let (priority_tx, priority_rx) = mpsc::channel(WS_PRIORITY_QUEUE);
    let (normal_tx, normal_rx) = mpsc::channel(WS_NORMAL_QUEUE);
    let (writer_cancel, writer_cancel_rx) = watch::channel(false);
    let resync_queued = Arc::new(AtomicBool::new(false));
    let mut writer = tokio::spawn(ws_writer(
        sink,
        priority_rx,
        normal_rx,
        writer_cancel_rx,
        WriterContext {
            resync_queued: resync_queued.clone(),
            transport,
            core: state.core.clone(),
        },
    ));
    let mut writer_done = false;
    let mut close_reason = "outbound queue closed";
    let mut close_code = None;
    let mut resync_pending = false;
    loop {
        let mut completed = None;
        let mut subscriptions_changed = false;
        let mut priority = false;
        let mut recoverable_broadcast = false;
        let message = tokio::select! {
            _ = stopping.changed() => { close_reason = "shutdown"; break; },
            _ = &mut writer => {
                close_reason = "writer stopped";
                writer_done = true;
                break;
            }
            permit = normal_tx.reserve(), if resync_pending && !resync_queued.load(Ordering::Acquire) => {
                match permit {
                    Ok(permit) => {
                        resync_queued.store(true, Ordering::Release);
                        resync_pending = false;
                        permit.send(Outgoing::Resync);
                        continue;
                    }
                    Err(_) => break,
                }
            }
            incoming = stream.next() => {
                let incoming = match incoming {
                    Some(Ok(message)) => message,
                    Some(Err(_)) => {
                        close_reason = "receive failed";
                        break;
                    }
                    None => { close_reason = "end of stream"; break; }
                };
                match incoming {
                    Message::Text(text) => {
                        let Ok(request) = serde_json::from_str::<RpcRequest>(&text) else {
                            close_reason = "invalid request";
                            break;
                        };
                        if !client.valid(&state) {
                            close_reason = "session expired";
                            break;
                        }
                        let thread_id = request.params["threadId"].as_str().map(str::to_owned);
                        if request.method != "app.presence" {
                            state.core.heard_from(presence.id());
                        }
                        subscriptions_changed = request.method == "threads.close";
                        priority = is_priority_method(&request.method);
                        if matches!(request.method.as_str(), "threads.close" | "prefs.set" | "app.presence") {
                            if request.method == "threads.close" {
                                if let Some(id) = thread_id {
                                    pending_opens.remove(&id);
                                }
                            }
                            let response = rpc::dispatch(&state, &client, &mut connection, request).await;
                            serde_json::to_string(&response)
                        } else if requests.len() >= MAX_REQUESTS {
                            priority = true;
                            serde_json::to_string(&json!({
                                "id": request.id,
                                "error": {"code": "busy", "message": "Too many concurrent requests"}
                            }))
                        } else {
                            let opened = if matches!(request.method.as_str(), "threads.open" | "threads.rollback") {
                                thread_id.inspect(|id| {
                                    pending_opens.insert(id.clone(), request.id);
                                })
                            } else {
                                None
                            };
                            let state = state.clone();
                            let client = client.clone();
                            requests.spawn(async move {
                                let mut request_connection = rpc::Connection::default();
                                request_connection.hello = true;
                                let response = rpc::dispatch(&state, &client, &mut request_connection, request).await;
                                (response, request_connection, opened, priority)
                            });
                            continue;
                        }
                    }
                    Message::Close(frame) => {
                        close_code = frame.map(|f| f.code);
                        close_reason = if close_code == Some(HEARTBEAT_TIMEOUT_CLOSE_CODE) {
                            "client heartbeat timed out"
                        } else {
                            "peer closed"
                        };
                        break;
                    }
                    _ => continue,
                }
            }
            Some(result) = requests.join_next(), if !requests.is_empty() => {
                let Ok((response, request_connection, opened, req_priority)) = result else { continue };
                priority = req_priority;
                if opened.is_none_or(|id| {
                    if pending_opens.get(&id) != Some(&response.id) {
                        return false;
                    }
                    pending_opens.remove(&id);
                    true
                }) {
                    completed = Some(request_connection);
                }
                serde_json::to_string(&response)
            }
            event = events.recv() => {
                if !client.valid(&state) {
                    break;
                }
                match event {
                    Ok(event) if !connection.accepts(&event) => continue,
                    Ok(event) if matches!(&*event, verre_proto::rpc::ServerEvent::AppResync {}) => {
                        if !resync_queued.load(Ordering::Acquire) {
                            resync_pending = true;
                        }
                        continue;
                    }
                    Ok(event) => {
                        recoverable_broadcast = is_recoverable_by_resync(&event);
                        serde_json::to_string(&*event)
                    }
                    Err(broadcast::error::RecvError::Lagged(_)) if connection.hello => {
                        if !resync_queued.load(Ordering::Acquire) {
                            resync_pending = true;
                        }
                        continue;
                    }
                    Err(broadcast::error::RecvError::Lagged(_)) => continue,
                    Err(broadcast::error::RecvError::Closed) => break,
                }
            }
        };
        let Ok(message) = message else { break };
        if recoverable_broadcast {
            if resync_queued.load(Ordering::Acquire) {
                continue;
            }
            if resync_pending || normal_tx.capacity() <= WS_NORMAL_EVENT_RESERVE {
                resync_pending = true;
                continue;
            }
            if normal_tx.try_send(Outgoing::Frame(message)).is_err() {
                resync_pending = true;
            }
            continue;
        }
        let mut outgoing = vec![Outgoing::Frame(message)];
        if let Some(completed) = completed {
            subscriptions_changed = true;
            match connection.merge(completed) {
                Some(events) => {
                    for event in events {
                        if connection.accepts(&event) {
                            if let Ok(message) = serde_json::to_string(&*event) {
                                outgoing.push(Outgoing::Frame(message));
                            }
                        }
                    }
                }
                None if !resync_queued.load(Ordering::Acquire) => {
                    resync_pending = true;
                }
                None => {}
            }
        }
        if subscriptions_changed {
            state
                .core
                .presence
                .set_open(presence.id(), connection.open_threads());
        }
        let tx = if priority { &priority_tx } else { &normal_tx };
        let mut failed = false;
        for item in outgoing {
            let queued = tokio::select! {
                _ = stopping.changed() => false,
                _ = &mut writer => {
                    writer_done = true;
                    false
                }
                res = tx.send(item) => res.is_ok(),
            };
            if !queued {
                failed = true;
                break;
            }
        }
        if failed {
            break;
        }
    }
    if close_code == Some(HEARTBEAT_TIMEOUT_CLOSE_CODE) || close_reason == "receive failed" {
        let code = close_code.map(|c| c.to_string()).unwrap_or_else(|| "none".into());
        state.core.home.log(&format!("{transport} WebSocket {close_reason}, code={code}, lifetime={}ms", started.elapsed().as_millis()));
    }
    drop(priority_tx);
    drop(normal_tx);
    if !writer_done {
        writer_cancel.send_replace(true);
        let _ = writer.await;
    }
}

#[derive(Deserialize)]
struct WorkspaceFileQuery {
    #[serde(default)]
    cwd: String,
    path: String,
}

#[derive(Deserialize)]
struct AddAttachmentQuery {
    path: Option<PathBuf>,
}

fn attachment_error(error: verre_agent_api::AgentError) -> Response {
    let status = match error.code {
        ErrorCode::BadRequest => StatusCode::BAD_REQUEST,
        ErrorCode::NotFound => StatusCode::NOT_FOUND,
        _ => StatusCode::INTERNAL_SERVER_ERROR,
    };
    (status, error.message).into_response()
}

/// Takes an image as the request body, or from `path` on this machine for the desktop client.
async fn add_attachment(
    State(state): State<Arc<HttpState>>,
    headers: HeaderMap,
    Query(query): Query<AddAttachmentQuery>,
    body: Body,
) -> Response {
    let Some(client) = auth::bearer_client(&state, &headers) else {
        return StatusCode::UNAUTHORIZED.into_response();
    };
    let device = client.device_key().to_owned();
    let core = state.core.clone();
    let stored = if let Some(path) = query.path {
        tokio::task::spawn_blocking(move || attachments::store_file(&core.home, &device, &path))
            .await
    } else {
        let mut stopping = state.stopping.clone();
        let received = tokio::select! {
            _ = stopping.wait_for(|stopping| *stopping) => Err(StatusCode::SERVICE_UNAVAILABLE),
            received = tokio::time::timeout(UPLOAD_TIMEOUT, receive_image(&state, body)) => {
                received.unwrap_or(Err(StatusCode::REQUEST_TIMEOUT))
            }
        };
        let data = match received {
            Ok(_) if !client.valid(&state) => return StatusCode::UNAUTHORIZED.into_response(),
            Ok(data) => data,
            Err(status) => return status.into_response(),
        };
        tokio::task::spawn_blocking(move || attachments::store(&core.home, &device, &data)).await
    };
    match stored.map_err(internal).and_then(|stored| stored) {
        Ok(Ok(attachment)) => Json(attachment).into_response(),
        Ok(Err(attachments::Rejected::TooLarge)) => StatusCode::PAYLOAD_TOO_LARGE.into_response(),
        Ok(Err(attachments::Rejected::NotAnImage)) => {
            StatusCode::UNSUPPORTED_MEDIA_TYPE.into_response()
        }
        Err(error) => attachment_error(error),
    }
}

async fn receive_image(state: &HttpState, body: Body) -> std::result::Result<Vec<u8>, StatusCode> {
    let _permit = state.uploads.acquire().await;
    let mut chunks = body.into_data_stream();
    let mut data = Vec::new();
    while let Some(chunk) = chunks.next().await {
        data.extend_from_slice(&chunk.map_err(|_| StatusCode::BAD_REQUEST)?);
        if data.len() > attachments::IMAGE_LIMIT {
            return Err(StatusCode::PAYLOAD_TOO_LARGE);
        }
    }
    Ok(data)
}

async fn attachment(
    State(state): State<Arc<HttpState>>,
    headers: HeaderMap,
    UrlPath(id): UrlPath<String>,
) -> Response {
    let Some(client) = auth::bearer_client(&state, &headers) else {
        return StatusCode::UNAUTHORIZED.into_response();
    };
    let core = state.core.clone();
    let read = tokio::task::spawn_blocking(move || {
        attachments::read(&core.home, client.device_key(), &id)
    })
    .await;
    match read.map_err(internal).and_then(|read| read) {
        Ok((mime_type, data)) => (
            [
                (header::CONTENT_TYPE, mime_type),
                (header::X_CONTENT_TYPE_OPTIONS, "nosniff"),
                (header::CACHE_CONTROL, "private, no-store"),
            ],
            data,
        )
            .into_response(),
        Err(error) => attachment_error(error),
    }
}

async fn remove_attachment(
    State(state): State<Arc<HttpState>>,
    headers: HeaderMap,
    UrlPath(id): UrlPath<String>,
) -> Response {
    let Some(client) = auth::bearer_client(&state, &headers) else {
        return StatusCode::UNAUTHORIZED.into_response();
    };
    match attachments::remove(&state.core.home, client.device_key(), &id) {
        Ok(()) => StatusCode::NO_CONTENT.into_response(),
        Err(error) => attachment_error(error),
    }
}

async fn workspace_file(
    State(state): State<Arc<HttpState>>,
    headers: HeaderMap,
    Query(query): Query<WorkspaceFileQuery>,
) -> Response {
    let Some(_) = auth::bearer_client(&state, &headers) else {
        return StatusCode::UNAUTHORIZED.into_response();
    };
    let Ok(permit) = Arc::clone(&state.pdf_streams).try_acquire_owned() else {
        return (
            StatusCode::TOO_MANY_REQUESTS,
            "Too many concurrent PDF previews",
        )
            .into_response();
    };
    let params = verre_proto::rpc::WorkspaceFileParams {
        cwd: query.cwd,
        path: query.path,
        workspace_only: None,
    };
    match state.core.open_workspace_pdf(params, false).await {
        Ok((file, size, name)) => {
            let safe_name: String = name
                .chars()
                .filter(|ch| ch.is_ascii_graphic() && !matches!(ch, '"' | '\\' | ';'))
                .collect();
            let filename = if safe_name.is_empty() {
                "document.pdf"
            } else {
                &safe_name
            };
            let max_bytes = size.min(crate::workspace::PDF_LIMIT as u64);
            let reader = tokio::fs::File::from_std(file).take(max_bytes);
            let body_stream = stream::unfold((reader, permit), |(mut reader, permit)| async move {
                let mut buf = vec![0u8; PDF_STREAM_CHUNK];
                match reader.read(&mut buf).await {
                    Ok(0) => None,
                    Ok(n) => {
                        buf.truncate(n);
                        Some((Ok::<Vec<u8>, io::Error>(buf), (reader, permit)))
                    }
                    Err(error) => Some((Err(error), (reader, permit))),
                }
            });
            let mut response = Response::new(Body::from_stream(body_stream));
            response.headers_mut().insert(
                header::CONTENT_TYPE,
                HeaderValue::from_static("application/pdf"),
            );
            response.headers_mut().insert(
                header::X_CONTENT_TYPE_OPTIONS,
                HeaderValue::from_static("nosniff"),
            );
            response.headers_mut().insert(
                header::CACHE_CONTROL,
                HeaderValue::from_static("private, no-store"),
            );
            if let Ok(len) = HeaderValue::from_str(&max_bytes.to_string()) {
                response.headers_mut().insert(header::CONTENT_LENGTH, len);
            }
            if let Ok(disposition) =
                HeaderValue::from_str(&format!("inline; filename=\"{filename}\""))
            {
                response
                    .headers_mut()
                    .insert(header::CONTENT_DISPOSITION, disposition);
            }
            response
        }
        Err(error) => {
            let status = match error.code {
                ErrorCode::Unauthorized => StatusCode::FORBIDDEN,
                ErrorCode::NotFound => StatusCode::NOT_FOUND,
                ErrorCode::BadRequest => StatusCode::BAD_REQUEST,
                _ => StatusCode::INTERNAL_SERVER_ERROR,
            };
            (status, error.message).into_response()
        }
    }
}

async fn static_ui(State(state): State<Arc<HttpState>>, request: Request) -> Response {
    let uri = request.uri();
    if uri.path() == "/api" || uri.path().starts_with("/api/") {
        return StatusCode::NOT_FOUND.into_response();
    }
    if !matches!(*request.method(), Method::GET | Method::HEAD) {
        return StatusCode::METHOD_NOT_ALLOWED.into_response();
    }
    let target = uri.path().trim_start_matches('/');
    let target = if target.is_empty() {
        "index.html"
    } else {
        target
    };
    if target.contains(['\\', ':'])
        || Path::new(target)
            .components()
            .any(|part| !matches!(part, Component::Normal(_)))
    {
        return StatusCode::NOT_FOUND.into_response();
    }
    let mut asset = None;
    if let Some(root) = &state.web_dir {
        if let Ok(root) = tokio::fs::canonicalize(root).await {
            for name in [target, "index.html"] {
                if let Ok(path) = tokio::fs::canonicalize(root.join(name)).await {
                    if path.starts_with(&root) {
                        if let Ok(bytes) = tokio::fs::read(path).await {
                            asset = Some((name, Body::from(bytes)));
                            break;
                        }
                    }
                }
            }
        }
    } else {
        asset = embedded(target).or_else(|| embedded("index.html"));
    }
    let (name, body) = asset.unwrap_or_else(|| ("index.html", Body::from(PLACEHOLDER)));
    let mime = mime_guess::from_path(name).first_or_octet_stream();
    let body = if request.method() == Method::HEAD {
        Body::empty()
    } else {
        body
    };
    let mut response = Response::new(body);
    response.headers_mut().insert(
        header::CONTENT_TYPE,
        HeaderValue::from_str(mime.as_ref()).unwrap(),
    );
    response.headers_mut().insert(
        header::X_CONTENT_TYPE_OPTIONS,
        HeaderValue::from_static("nosniff"),
    );
    let cache_control = if name.starts_with("assets/") {
        HeaderValue::from_static("public, max-age=31536000, immutable")
    } else {
        HeaderValue::from_static("no-cache")
    };
    response
        .headers_mut()
        .insert(header::CACHE_CONTROL, cache_control);
    response
}

fn embedded(name: &str) -> Option<(&str, Body)> {
    let (_, bytes) = EMBEDDED.iter().find(|(path, _)| *path == name)?;
    Some((name, Body::from(*bytes)))
}

#[cfg(test)]
mod port_tests {
    use super::*;

    #[tokio::test]
    async fn chooses_a_stable_default_and_skips_bound_ports() {
        let first = bind_loopback(None).await.unwrap();
        let second = bind_loopback(None).await.unwrap();
        let first_port = first.local_addr().unwrap().port();
        assert!(first_port >= DEFAULT_PORT);
        assert!(second.local_addr().unwrap().port() > first_port);
    }

    #[tokio::test]
    async fn lagging_websocket_requests_resynchronization_without_closing() {
        use futures_util::{SinkExt, StreamExt};
        use tokio_tungstenite::{connect_async, tungstenite};
        use verre_proto::rpc::ServerEvent;

        let root = tempfile::tempdir().unwrap();
        let home = crate::home::Home::open(root.path().join(".verre"), root.path().into()).unwrap();
        let session = home.new_local_session().unwrap();
        let core = Core::new(home, crate::registry::Registry::default());
        let server = Server::bind(core.clone(), Some(0)).await.unwrap();
        let request = format!("ws://{}/api/ws", server.address());
        let (stop, stopping) = tokio::sync::oneshot::channel();
        let serving = tokio::spawn(server.serve(async {
            let _ = stopping.await;
        }));
        let (mut socket, _) = connect_async(request).await.unwrap();
        socket.send(tungstenite::Message::Text(json!({
            "id": 1, "method": "app.hello", "params": {"protocolVersion": 1, "clientName": "test", "session": session},
        }).to_string().into())).await.unwrap();
        let frame = socket.next().await.unwrap().unwrap();
        assert_eq!(
            serde_json::from_str::<serde_json::Value>(frame.to_text().unwrap()).unwrap()["id"],
            1
        );
        for _ in 0..2048 {
            core.publish(ServerEvent::ProjectsUpdated {
                projects: Vec::new(),
            });
        }
        let frame = socket.next().await.unwrap().unwrap();
        assert_eq!(
            serde_json::from_str::<serde_json::Value>(frame.to_text().unwrap()).unwrap()["event"],
            "app.resync"
        );
        socket
            .send(tungstenite::Message::Text(
                json!({
                    "id": 2, "method": "projects.list", "params": {},
                })
                .to_string()
                .into(),
            ))
            .await
            .unwrap();
        tokio::time::timeout(Duration::from_secs(5), async {
            loop {
                let frame = socket.next().await.unwrap().unwrap();
                let value: serde_json::Value =
                    serde_json::from_str(frame.to_text().unwrap()).unwrap();
                if value["id"] == 2 {
                    assert_eq!(value["result"]["projects"], json!([]));
                    break;
                }
            }
        })
        .await
        .unwrap();
        stop.send(()).unwrap();
        serving.await.unwrap().unwrap();
    }

    #[test]
    fn ws_send_timeout_scales_with_payload_size() {
        assert_eq!(ws_send_timeout(0), Duration::from_secs(15));
        assert_eq!(ws_send_timeout(64 * 1024 - 1), Duration::from_secs(15));
        assert_eq!(ws_send_timeout(64 * 1024), Duration::from_secs(16));
        assert_eq!(ws_send_timeout(512 * 1024), Duration::from_secs(23));
        assert_eq!(ws_send_timeout(16 * 1024 * 1024), Duration::from_secs(90));
    }

    #[tokio::test]
    async fn local_frames_stay_plain_text_even_when_advertising_gzip() {
        use futures_util::{SinkExt, StreamExt};
        use tokio_tungstenite::{
            connect_async,
            tungstenite::{self},
        };

        let root = tempfile::tempdir().unwrap();
        let home = crate::home::Home::open(root.path().join(".verre"), root.path().into()).unwrap();
        let local_session = home.new_local_session().unwrap();
        let core = Core::new(home, crate::registry::Registry::default());
        let mut server = Server::bind(core.clone(), Some(0)).await.unwrap();
        let local_url = format!("ws://{}/api/ws", server.address());
        let (stop, stopping) = tokio::sync::oneshot::channel();
        let serving = tokio::spawn(server.serve(async {
            let _ = stopping.await;
        }));

        let large_value = "repeated-setting-value-".repeat(800);
        core.prefs_set("local", json!({ "blob": large_value }))
            .unwrap();
        // Local desktop client keeps plain text even when advertising gzip (no loopback CPU cost).
        let (mut local, _) = connect_async(&local_url).await.unwrap();
        local
            .send(tungstenite::Message::Text(
                json!({
                    "id": 1,
                    "method": "app.hello",
                    "params": {
                        "protocolVersion": 1,
                        "clientName": "desktop",
                        "session": local_session,
                        "compression": ["gzip"],
                    },
                })
                .to_string()
                .into(),
            ))
            .await
            .unwrap();
        assert!(matches!(
            local.next().await.unwrap().unwrap(),
            tungstenite::Message::Text(_)
        ));
        local
            .send(tungstenite::Message::Text(
                json!({"id": 2, "method": "prefs.get", "params": {}})
                    .to_string()
                    .into(),
            ))
            .await
            .unwrap();
        let frame = local.next().await.unwrap().unwrap();
        assert!(matches!(frame, tungstenite::Message::Text(_)));

        stop.send(()).unwrap();
        serving.await.unwrap().unwrap();
    }

    #[tokio::test]
    async fn burst_events_coalesce_resync_without_flooding() {
        use futures_util::{SinkExt, StreamExt};
        use tokio_tungstenite::{connect_async, tungstenite};
        use verre_proto::rpc::ServerEvent;

        let root = tempfile::tempdir().unwrap();
        let home = crate::home::Home::open(root.path().join(".verre"), root.path().into()).unwrap();
        let session = home.new_local_session().unwrap();
        let core = Core::new(home, crate::registry::Registry::default());
        let server = Server::bind(core.clone(), Some(0)).await.unwrap();
        let request = format!("ws://{}/api/ws", server.address());
        let (stop, stopping) = tokio::sync::oneshot::channel();
        let serving = tokio::spawn(server.serve(async {
            let _ = stopping.await;
        }));

        let (mut socket, _) = connect_async(request).await.unwrap();
        socket
            .send(tungstenite::Message::Text(
                json!({
                    "id": 1,
                    "method": "app.hello",
                    "params": {"protocolVersion": 1, "clientName": "test", "session": session},
                })
                .to_string()
                .into(),
            ))
            .await
            .unwrap();
        let _ = socket.next().await.unwrap().unwrap();

        // Publish 4000 events before the client drains anything; resyncs must stay bounded.
        for _ in 0..4000 {
            core.publish(ServerEvent::ProjectsUpdated {
                projects: Vec::new(),
            });
        }
        // Send a sentinel RPC after publishing so we know when the burst has been processed.
        socket
            .send(tungstenite::Message::Text(
                json!({"id": 2, "method": "threads.find", "params": {"threadId": "missing", "query": ""}})
                    .to_string()
                    .into(),
            ))
            .await
            .unwrap();

        let mut resyncs = 0usize;
        tokio::time::timeout(Duration::from_secs(5), async {
            loop {
                let frame = socket.next().await.unwrap().unwrap();
                let value: serde_json::Value =
                    serde_json::from_str(frame.to_text().unwrap()).unwrap();
                if value["event"] == "app.resync" {
                    resyncs += 1;
                }
                if value["id"] == 2 {
                    break;
                }
            }
        })
        .await
        .unwrap();
        assert!(
            (1..=4).contains(&resyncs),
            "expected coalesced app.resync frames, got {resyncs}"
        );

        stop.send(()).unwrap();
        serving.await.unwrap().unwrap();
    }
}
