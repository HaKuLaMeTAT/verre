use axum::{
    extract::State,
    http::{header, HeaderMap, HeaderValue, StatusCode},
    response::{IntoResponse, Response},
    Json,
};
use serde::Deserialize;
use serde_json::json;
use verre_proto::rpc::AuthSession;

use super::HttpState;
use crate::home::device_token_hash;

#[derive(Clone)]
pub(super) struct Client {
    token_hash: String,
}

impl Client {
    pub(super) fn authenticate(state: &HttpState, token: &str) -> Option<Self> {
        // Only locally issued sessions are valid, even if older paired devices are on disk.
        let client = Self { token_hash: device_token_hash(token) };
        client.valid(state).then_some(client)
    }

    pub(super) fn valid(&self, state: &HttpState) -> bool {
        state.core.home.check_local_session_hash(&self.token_hash)
    }

    pub(super) fn device_key(&self) -> &'static str {
        "local"
    }
}

#[derive(Deserialize)]
pub(super) struct LocalRequest {
    token: String,
}

pub(super) async fn local(
    State(state): State<std::sync::Arc<HttpState>>,
    Json(request): Json<LocalRequest>,
) -> Response {
    if !state.core.home.check_token(&request.token) {
        return StatusCode::UNAUTHORIZED.into_response();
    }
    match state.core.home.new_local_session() {
        Ok(token) => session_response(token, false),
        Err(_) => StatusCode::INTERNAL_SERVER_ERROR.into_response(),
    }
}

pub(super) fn bearer_client(
    state: &HttpState,
    headers: &HeaderMap,
) -> Option<Client> {
    headers
        .get(header::AUTHORIZATION)
        .and_then(|value| value.to_str().ok())
        .and_then(|value| value.split_once(' '))
        .filter(|(scheme, _)| scheme.eq_ignore_ascii_case("bearer"))
        .and_then(|(_, token)| Client::authenticate(state, token))
}

pub(super) async fn session(
    State(state): State<std::sync::Arc<HttpState>>,
    headers: HeaderMap,
) -> Response {
    let Some(_) = bearer_client(&state, &headers) else {
        return StatusCode::UNAUTHORIZED.into_response();
    };
    with_no_store(
        Json(json!({"authenticated": true, "remoteClient": false})).into_response(),
    )
}

fn session_response(session: String, remote_client: bool) -> Response {
    with_no_store(
        Json(AuthSession {
            session,
            remote_client,
        })
        .into_response(),
    )
}

fn with_no_store(mut response: Response) -> Response {
    response
        .headers_mut()
        .insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    response
}
