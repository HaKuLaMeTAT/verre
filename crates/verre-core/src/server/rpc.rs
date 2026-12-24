use std::{
    collections::{HashMap, VecDeque},
    path::PathBuf,
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};

use serde::{de::DeserializeOwned, Serialize};
use serde_json::Value;
use tokio::sync::watch;
use verre_agent_api::{AgentError, Result, SendGate};
use verre_proto::{rpc::*, ContentBlock, ThreadSummary, PROTOCOL_VERSION};

use super::{
    auth::Client,
    HttpState,
};
use crate::{
    attachments, bad_request, files, internal, Core,
    sessions::Thread,
};

#[derive(Default)]
pub(super) struct Connection {
    pub(super) hello: bool,
    /// Set on the socket's own connection, so `app.presence` knows which client it describes.
    pub(super) presence: Option<u64>,
    subscriptions: HashMap<String, Subscription>,
}

struct Subscription {
    thread: Arc<Thread>,
    seq: u64,
}

type MessageKey = (String, String);
type StartOutcome = Option<Result<String>>;
type StartReceipt = watch::Receiver<StartOutcome>;

#[derive(Default)]
pub(super) struct StartReceipts(Mutex<VecDeque<(MessageKey, StartReceipt)>>);

impl StartReceipts {
    fn reserve(
        &self,
        key: MessageKey,
        recover_only: bool,
    ) -> Result<(StartReceipt, Option<watch::Sender<StartOutcome>>)> {
        const MAX_RECEIPTS: usize = 256;
        let mut receipts = self.0.lock().unwrap();
        if let Some((_, receipt)) = receipts.iter().find(|(existing, _)| existing == &key) {
            return Ok((receipt.clone(), None));
        }
        if recover_only {
            return Err(delivery_unknown());
        }
        if receipts.len() == MAX_RECEIPTS {
            let finished = receipts
                .iter()
                .position(|(_, receipt)| {
                    receipt.borrow().is_some() || receipt.has_changed().is_err()
                })
                .ok_or_else(|| {
                    AgentError::new(ErrorCode::Busy, "Too many pending thread starts")
                })?;
            receipts.remove(finished);
        }
        let (sender, receipt) = watch::channel(None);
        receipts.push_back((key, receipt.clone()));
        Ok((receipt, Some(sender)))
    }
}

/// Messages on their way to an agent, so that the client that sent one can take it back.
#[derive(Default)]
pub(super) struct Sending(Mutex<HashMap<MessageKey, SendGate>>);

struct SendingMessage {
    sending: Arc<Sending>,
    key: Option<MessageKey>,
    gate: SendGate,
    since: Instant,
}

impl Sending {
    fn begin(self: &Arc<Self>, key: Option<MessageKey>) -> SendingMessage {
        let gate = key.clone().map_or_else(SendGate::default, |key| {
            self.0.lock().unwrap().entry(key).or_default().clone()
        });
        SendingMessage {
            sending: self.clone(),
            key,
            gate,
            since: Instant::now(),
        }
    }

    fn cancel(&self, key: &MessageKey) -> bool {
        let gate = self.0.lock().unwrap().get(key).cloned();
        gate.is_some_and(|gate| gate.cancel())
    }
}

impl SendingMessage {
    /// Records why a message took long or failed, never what it said.
    fn log<T>(&self, core: &Core, target: &str, result: &Result<T>) {
        const SLOW: Duration = Duration::from_secs(5);
        let elapsed = self.since.elapsed();
        let ms = elapsed.as_millis();
        match result {
            Err(error) => core.home.log(&format!(
                "Sending to {target} failed after {ms} ms: {:?}: {error}",
                error.code
            )),
            Ok(_) if elapsed >= SLOW => core.home.log(&format!("Sending to {target} took {ms} ms")),
            Ok(_) => {}
        }
    }
}

impl Drop for SendingMessage {
    fn drop(&mut self) {
        if let Some(key) = &self.key {
            self.sending.0.lock().unwrap().remove(key);
        }
    }
}

fn delivery_unknown() -> AgentError {
    AgentError::new(
        ErrorCode::DeliveryUnknown,
        "Vedex could not confirm delivery. Check the thread history before sending again.",
    )
}

async fn with_attachments(
    core: &Arc<Core>,
    client: &Client,
    mut content: Vec<ContentBlock>,
) -> Result<Vec<ContentBlock>> {
    let core = core.clone();
    let device = client.device_key().to_owned();
    tokio::task::spawn_blocking(move || {
        attachments::resolve(&core.home, &device, &mut content).map(|()| content)
    })
    .await
    .map_err(internal)?
}

fn client_message_key(
    client: &Client,
    id: Option<String>,
    recover_only: bool,
) -> Result<Option<MessageKey>> {
    let id = id.filter(|id| !id.is_empty());
    if id.as_ref().is_some_and(|id| id.len() > 128) {
        return Err(bad_request("Client message ID is too long"));
    }
    if recover_only && id.is_none() {
        return Err(bad_request(
            "A client message ID is required to recover delivery",
        ));
    }
    Ok(id.map(|id| (client.device_key().to_owned(), id)))
}

impl Connection {
    pub(super) fn accepts(&mut self, event: &ServerEvent) -> bool {
        if !self.hello {
            return false;
        }
        if let ServerEvent::Thread { thread_id, seq, .. } = event {
            let Some(subscription) = self.subscriptions.get_mut(thread_id) else {
                return false;
            };
            if *seq <= subscription.seq {
                return false;
            }
            subscription.seq = *seq;
        }
        true
    }

    /// The threads this connection follows.
    pub(super) fn open_threads(&self) -> impl Iterator<Item = &String> {
        self.subscriptions.keys()
    }

    fn subscribe(&mut self, id: String, thread: Arc<Thread>, seq: u64) {
        self.subscriptions.insert(id, Subscription { thread, seq });
    }

    pub(super) fn merge(&mut self, completed: Self) -> Option<Vec<Arc<ServerEvent>>> {
        let mut replay = Some(Vec::new());
        for (id, subscription) in completed.subscriptions {
            match subscription.thread.events_after(subscription.seq) {
                Some(events) => {
                    if let Some(replay) = &mut replay {
                        replay.extend(events);
                    }
                }
                None => replay = None,
            }
            self.subscriptions.insert(id, subscription);
        }
        replay
    }
}

async fn start(
    core: &Arc<Core>,
    params: ThreadStartParams,
    sending: &SendingMessage,
) -> Result<(ThreadSummary, Arc<Thread>)> {
    let agent = params.agent_id.clone();
    let result = core.start(params, sending.gate.clone()).await;
    sending.log(core, &agent, &result);
    result
}

async fn send(
    core: &Core,
    thread: &Arc<Thread>,
    content: Vec<ContentBlock>,
    attempt: Option<MessageKey>,
    sending: &SendingMessage,
) -> Result<bool> {
    let result = thread.send(content, attempt, sending.gate.clone()).await;
    sending.log(core, &thread.summary().id, &result);
    result
}

pub(super) async fn dispatch(
    state: &HttpState,
    client: &Client,
    connection: &mut Connection,
    request: RpcRequest,
) -> RpcResponse {
    let id = request.id;
    match call(state, client, connection, request).await {
        Ok(result) => RpcResponse {
            id,
            result: Some(result),
            error: None,
        },
        Err(error) => RpcResponse {
            id,
            result: None,
            error: Some(error.into()),
        },
    }
}

async fn call(
    state: &HttpState,
    client: &Client,
    connection: &mut Connection,
    request: RpcRequest,
) -> Result<Value> {
    let core = &state.core;
    let params = request.params;
    let method = request.method.as_str();
    if !connection.hello && method != "app.hello" {
        return Err(bad_request("Call app.hello first"));
    }
    match method {
        "app.hello" => {
            if connection.hello {
                return Err(bad_request("app.hello already completed"));
            }
            let params: HelloParams = parse(params)?;
            if params.protocol_version != PROTOCOL_VERSION {
                return Err(bad_request(format!(
                    "Expected protocol version {PROTOCOL_VERSION}"
                )));
            }
            connection.hello = true;
            output(core.app_info(false))
        }
        "app.ping" => empty(),
        "agents.list" => output(AgentsResult {
            agents: core.agents(false).await,
        }),
        #[cfg(feature = "acp")]
        "agents.dshBalance" => {
            output(core.dsh_balance().await?)
        }
        #[cfg(all(windows, feature = "acp", feature = "codex"))]
        "agents.browserPaths" => {
            let [node, cli] = crate::registry::browser_paths()?;
            output([node, cli, core.home.root().join("browser-output")])
        }
        #[cfg(all(windows, feature = "codex"))]
        "agents.computerPaths" => {
            let missing = || crate::not_found("Computer Use runtime unavailable");
            let exe = std::env::current_exe().map_err(|_| missing())?;
            let folder = exe.parent().ok_or_else(missing)?.join("computer-host");
            let entry = folder.join("host.mjs");
            let path = std::fs::read_to_string(folder.join("runtime.txt")).map_err(|_| missing())?;
            let resources = std::path::Path::new(path.trim().trim_start_matches('\u{feff}'));
            let bin = resources.join("cua_node/bin");
            let node = bin.join("node.exe");
            if !resources.is_absolute() || !node.is_file() || !entry.is_file()
                || !resources.join("codex.exe").is_file()
                || !bin.join("node_modules/@oai/sky/package.json").is_file()
            {
                return Err(missing());
            }
            output([node, entry])
        }
        "agents.refresh" => {
            let agents = core.agents(true).await;
            core.request_history_refresh();
            output(AgentsResult { agents })
        }
        "agents.authenticate" => {
            output(core.authenticate(parse(params)?).await?)
        }
        "agents.options" => {
            let params: AgentOptionsParams = parse(params)?;
            output(core.agent_options(params).await?)
        }
        "agents.mentions" => {
            let params: AgentMentionsParams = parse(params)?;
            output(core.agent_mentions(params).await?)
        }
        "projects.list" => output(ProjectsResult {
            projects: core.projects()?,
        }),
        "projects.add" => {
            output(core.add_project(parse(params)?)?)
        }
        "projects.remove" => {
            core.remove_project(parse(params)?)?;
            empty()
        }
        "projects.update" => output(core.update_project(parse(params)?)?),
        "threads.list" => output(core.threads(parse(params)?)?),
        "threads.active" => output(core.active_threads()?),
        "threads.open" => {
            let params: ThreadOpenParams = parse(params)?;
            let (snapshot, thread) = core
                .open(
                    &params.thread_id,
                    params.limit,
                    params.collapsed.unwrap_or(false),
                )
                .await?;
            connection.subscribe(params.thread_id, thread, snapshot.seq);
            output(snapshot)
        }
        "threads.close" => {
            let params: ThreadIdParams = parse(params)?;
            connection.subscriptions.remove(&params.thread_id);
            empty()
        }
        "threads.items" => {
            let params: ThreadItemsParams = parse(params)?;
            let thread = core.thread(&params.thread_id).await?;
            output(thread.items(
                params.before,
                params.after,
                params.limit,
                params.collapsed.unwrap_or(false),
            ))
        }
        "threads.item" => {
            let params: ThreadItemParams = parse(params)?;
            let thread = core.thread(&params.thread_id).await?;
            output(ThreadItemResult {
                item: thread.full_item(&params.item_id)?,
            })
        }
        "threads.find" => {
            let params: ThreadFindParams = parse(params)?;
            if params.query.trim().is_empty() {
                output(ThreadFindResult {
                    matches: Vec::new(),
                })
            } else {
                output(core.thread(&params.thread_id).await?.find(&params.query))
            }
        }
        "threads.turns" => {
            let params: ThreadIdParams = parse(params)?;
            output(core.thread(&params.thread_id).await?.turns())
        }
        "threads.start" => {
            let mut params: ThreadStartParams = parse(params)?;
            let recover_only = params.recover_only.unwrap_or_default();
            let key = client_message_key(client, params.client_message_id.take(), recover_only)?;
            if !recover_only {
                params.content = with_attachments(core, client, params.content).await?;
            }
            let (summary, thread) = if let Some(key) = key {
                let (mut receipt, sender) = state.starts.reserve(key.clone(), recover_only)?;
                let mut gate = SendGate::default();
                if let Some(sender) = sender {
                    let sending = state.sending.begin(Some(key));
                    gate = sending.gate.clone();
                    let core = core.clone();
                    let mut stopping = state.stopping.clone();
                    tokio::spawn(async move {
                        let result = tokio::select! {
                            biased;
                            _ = stopping.wait_for(|stopping| *stopping) => {
                                Err(AgentError::new(ErrorCode::Busy, "Vedex is shutting down"))
                            }
                            result = start(&core, params, &sending) => {
                                result.map(|(summary, _)| summary.id)
                            }
                        };
                        sender.send_replace(Some(result));
                    });
                }
                let outcome = gate
                    .unless_cancelled(async {
                        receipt
                            .wait_for(Option::is_some)
                            .await
                            .map(|outcome| outcome.clone())
                            .map_err(|_| delivery_unknown())
                    })
                    .await?;
                let id = outcome.ok_or_else(delivery_unknown)??;
                let thread = core.thread(&id).await?;
                (thread.snapshot(Some(1), false).thread, thread)
            } else {
                start(core, params, &state.sending.begin(None)).await?
            };
            connection.subscribe(summary.id.clone(), thread, 0);
            output(ThreadResult { thread: summary })
        }
        "threads.fork" => {
            let params: ThreadForkParams = parse(params)?;
            let (summary, thread) = core.fork_thread(params).await?;
            let seq = thread.snapshot(Some(1), false).seq;
            connection.subscribe(summary.id.clone(), thread, seq);
            output(ThreadResult { thread: summary })
        }
        "threads.rollback" => {
            let (snapshot, thread) = core.rollback_thread(parse(params)?).await?;
            connection.subscribe(snapshot.thread.id.clone(), thread, snapshot.seq);
            output(snapshot)
        }
        "threads.rewindFiles" => output(core.rewind_thread_files(parse(params)?).await?),
        "threads.sideQuestion" => output(core.side_question(parse(params)?).await?),
        "threads.clearSideAnswers" => {
            let params: ThreadIdParams = parse(params)?;
            core.thread(&params.thread_id).await?.clear_side_answers();
            empty()
        }
        "threads.send" => {
            let mut params: ThreadSendParams = parse(params)?;
            let recover_only = params.recover_only.unwrap_or_default();
            let key = client_message_key(client, params.client_message_id, recover_only)?;
            if recover_only {
                let thread = core
                    .sessions
                    .get(&params.thread_id)
                    .ok_or_else(delivery_unknown)?;
                let key = key.ok_or_else(delivery_unknown)?;
                return if thread.confirm_send(&key).await {
                    empty()
                } else {
                    Err(delivery_unknown())
                };
            }
            let sending = state.sending.begin(key.clone());
            params.content = with_attachments(core, client, params.content).await?;
            let thread = core.thread(&params.thread_id).await?;
            let sent = if let Some(key) = key {
                let core = core.clone();
                let mut stopping = state.stopping.clone();
                tokio::spawn(async move {
                    tokio::select! {
                        biased;
                        _ = stopping.wait_for(|stopping| *stopping) => {
                            Err(AgentError::new(ErrorCode::Busy, "Vedex is shutting down"))
                        }
                        result = send(&core, &thread, params.content, Some(key), &sending) => result,
                    }
                })
                .await
                .map_err(internal)??
            } else {
                send(core, &thread, params.content, None, &sending).await?
            };
            if sent {
                core.wake_archived_thread(&params.thread_id);
            }
            empty()
        }
        "threads.cancelSend" => {
            let params: ThreadCancelSendParams = parse(params)?;
            let key = (client.device_key().to_owned(), params.client_message_id);
            output(ThreadCancelSendResult {
                cancelled: state.sending.cancel(&key),
            })
        }
        "threads.cancelQueued" => {
            let params: ThreadQueueCancelParams = parse(params)?;
            let cancelled = core
                .thread(&params.thread_id)
                .await?
                .cancel_queued(&params.queue_id);
            output(ThreadQueueCancelResult { cancelled })
        }
        "threads.interrupt" => {
            let params: ThreadIdParams = parse(params)?;
            core.thread(&params.thread_id).await?.interrupt().await?;
            empty()
        }
        "threads.setOption" => {
            let params: ThreadSetOptionParams = parse(params)?;
            output(
                core.thread(&params.thread_id)
                    .await?
                    .set_option(params)
                    .await?,
            )
        }
        "threads.respond" => {
            let params: ThreadRespondParams = parse(params)?;
            core.thread(&params.thread_id)
                .await?
                .respond(params)
                .await?;
            empty()
        }
        "projects.archiveThreads" => output(
            core.archive_project_threads_everywhere(parse(params)?)
                .await?,
        ),
        "threads.update" => output(ThreadResult {
            thread: core.update_thread_everywhere(parse(params)?).await?,
        }),
        method @ ("threads.delete" | "threads.deletePreview") => {
            if method == "threads.deletePreview" {
                let params: ThreadIdParams = parse(params)?;
                return output(core.delete_children(&params.thread_id)?);
            }
            let params: ThreadDeleteParams = parse(params)?;
            core.delete_thread(&params.thread_id, &params.child_ids)
                .await?;
            empty()
        }
        "threads.acknowledgeFailure" => output(ThreadResult {
            thread: core.acknowledge_failure(parse(params)?)?,
        }),
        "threads.attach" => {
            let params: ThreadIdParams = parse(params)?;
            core.thread(&params.thread_id).await?.resume().await?;
            empty()
        }
        "threads.detach" => {
            let params: ThreadDetachParams = parse(params)?;
            core.thread(&params.thread_id)
                .await?
                .detach(params.force.unwrap_or(false))
                .await?;
            empty()
        }
        "threads.raw" => {
            let params: ThreadRawParams = parse(params)?;
            output(core.thread(&params.thread_id).await?.raw(params)?)
        }
        "search.threads" => output(core.search(parse(params)?)?),
        "fs.list" => {
            let params: FsListParams = parse(params)?;
            let path = params
                .path
                .map(PathBuf::from)
                .unwrap_or_else(|| core.home.user_home().to_owned());
            output(
                tokio::task::spawn_blocking(move || files::list(&path))
                    .await
                    .map_err(internal)??,
            )
        }
        "fs.find" => {
            let params: FsFindParams = parse(params)?;
            output(
                tokio::task::spawn_blocking(move || files::find(params))
                    .await
                    .map_err(internal)??,
            )
        }
        "workspace.gitStatus" => {
            let params: WorkspacePathParams = parse(params)?;
            let cwd = PathBuf::from(&params.cwd);
            output(core.git_status(&cwd, false).await?)
        }
        "workspace.gitDiff" => {
            let params: GitDiffParams = parse(params)?;
            let cwd = PathBuf::from(&params.cwd);
            output(core.git_diff(&cwd, &params.path, false).await?)
        }
        "workspace.readVisualization" => output(
            core.read_visualization(parse(params)?, false).await?,
        ),
        "workspace.readFile" => output(
            core.read_workspace_file(parse(params)?, false)
                .await?,
        ),
        "workspace.worktrees" => {
            let params: WorkspacePathParams = parse(params)?;
            let cwd = PathBuf::from(&params.cwd);
            output(core.worktrees(&cwd, false).await?)
        }
        "workspace.openExternal" => {
            core.open_external(parse(params)?).await?;
            empty()
        }
        "app.notify" => {
            core.notify(parse(params)?);
            empty()
        }
        "app.setBadge" => {
            let params: BadgeParams = parse(params)?;
            core.set_badge(params);
            empty()
        }
        "schedules.list" => output(core.schedules.list()?),
        "schedules.change" => {
            core.change_schedule(parse(params)?)?;
            empty()
        }
        "settings.get" => output(core.home.settings()),
        "prefs.get" => output(Prefs {
            prefs: core.home.prefs(client.device_key()),
        }),
        "prefs.set" => {
            let params: Prefs = parse(params)?;
            core.prefs_set(client.device_key(), params.prefs)?;
            empty()
        }
        "app.presence" => {
            let params: PresenceParams = parse(params)?;
            if let Some(id) = connection.presence {
                core.set_presence(id, params.visible);
            }
            empty()
        }
        "settings.update" => {
            let params: SettingsUpdateParams = parse(params)?;
            output(core.update_settings(params).await?)
        }
        "storage.status" => output(core.storage_status().await?),
        "storage.clearDiagnostics" => {
            output(core.clear_diagnostics().await?)
        }
        "storage.set" => {
            let params: StorageSetParams = parse(params)?;
            let core = core.clone();
            // Finishes even if this connection drops, so a move is never left half recorded.
            output(
                tokio::spawn(async move { core.set_storage(params).await })
                    .await
                    .map_err(internal)??,
            )
        }
        _ => Err(AgentError::new(
            ErrorCode::NotFound,
            format!("Unknown RPC method: {method}"),
        )),
    }
}

fn parse<T: DeserializeOwned>(params: Value) -> Result<T> {
    let params = if params.is_null() {
        Value::Object(Default::default())
    } else {
        params
    };
    serde_json::from_value(params)
        .map_err(|error| bad_request(format!("Invalid parameters: {error}")))
}

fn output(value: impl Serialize) -> Result<Value> {
    serde_json::to_value(value).map_err(internal)
}

fn empty() -> Result<Value> {
    output(Empty::default())
}
