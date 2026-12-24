#[cfg(feature = "claude")]
#[path = "fixtures/claude.rs"]
mod claude;
#[cfg(feature = "codex")]
#[path = "fixtures/codex.rs"]
mod codex;
mod fixtures;

use std::{
    collections::{BTreeMap, VecDeque},
    fs,
    io::{BufRead, Write},
    net::SocketAddr,
    path::Path,
    sync::{atomic::Ordering, Arc},
    time::Duration,
};

use fixtures::Fake;
use futures_util::{SinkExt, StreamExt};
use serde_json::{json, Value};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::TcpStream,
    sync::oneshot,
};
use tokio_tungstenite::{
    connect_async,
    tungstenite::{client::IntoClientRequest, http::HeaderValue, Message},
    MaybeTlsStream, WebSocketStream,
};
use verre_agent_api::Agent;
use verre_core::{home::Home, registry::Registry, server::Server, Core};

const REMOTE_HOST: &str = "verre.example.test:8443";
const REMOTE_ORIGIN: &str = "https://verre.example.test:8443";

fn main() {
    #[cfg(feature = "codex")]
    if std::env::args().nth(1).as_deref() == Some("app-server") {
        codex::fake();
        return;
    }
    #[cfg(feature = "codex")]
    if std::env::args().nth(1).as_deref() == Some("--codex-rollback") {
        tokio::runtime::Runtime::new().unwrap().block_on(async {
            tokio::time::timeout(Duration::from_secs(45), codex::exercise()).await.unwrap();
        });
        return;
    }
    #[cfg(feature = "claude")]
    if std::env::args().nth(1).as_deref() == Some("-p") {
        claude::fake();
        return;
    }
    let temp = tempfile::tempdir().unwrap();
    // Temp paths can be spelled through a symlink (macOS) or an 8.3 short name (Windows).
    let canonical = temp.path().canonicalize().unwrap();
    let resolved = match canonical
        .to_str()
        .and_then(|text| text.strip_prefix(r"\\?\"))
    {
        Some(plain) => std::path::PathBuf::from(plain),
        None => canonical,
    };
    let path = resolved.as_path();
    std::env::set_var("HOME", path);
    std::env::set_var("USERPROFILE", path);
    std::env::remove_var("VERRE_HOME");
    std::env::remove_var("VERRE_WEB_DIR");
    std::env::set_var(
        "VERRE_TEST_LAN_ADDRESS",
        "Wi-Fi=127.0.0.1,Tailscale=100.122.170.93",
    );
    let cwd = path.join("workspace");
    fs::create_dir_all(&cwd).unwrap();
    fs::write(cwd.join(".gitignore"), "ignored.rs\n").unwrap();
    fs::write(cwd.join("file.rs"), "sentinel").unwrap();
    fs::write(cwd.join("ignored.rs"), "sentinel").unwrap();
    for agent_dir in [".claude", ".codex", ".gemini", ".agents", ".devin"] {
        fs::create_dir(path.join(agent_dir)).unwrap();
        fs::write(path.join(agent_dir).join("sentinel"), agent_dir).unwrap();
    }
    let browser = std::env::args().nth(1).as_deref() == Some("--browser-fixture");
    // The browser smoke scrolls a history longer than one page back to its first item.
    let transcript = if browser {
        let mut transcript: String = (1..=450)
            .map(|line| format!("History line {line}\n"))
            .collect();
        fs::write(
            cwd.join("figure.html"),
            r#"<img src="/must-not-load" onerror="window.untrusted=true">
            <script type="application/json" data-viz-chart>{"charts":[
              {"title":"Score by level","columns":["level","score","prior"],"rows":[["Low",0.4,0.5],["High",0.62,null]],"spec":{"type":"line","x":"level","y":["score","prior"],"valueFormat":{"style":"percent"}}},
              {"title":"Samples","rows":[{"mode":"A","count":2},{"mode":"B","count":4}],"spec":{"type":"bar","x":"mode","y":"count"}}
            ]}</script><script>window.untrusted=true</script>"#,
        )
        .unwrap();
        fs::write(
            cwd.join("other.html"),
            "<script>window.untrusted=true</script>",
        )
        .unwrap();
        fs::write(
            cwd.join("broken.html"),
            r#"<script type="application/json" data-viz-chart>{broken</script>"#,
        )
        .unwrap();
        fs::write(
            cwd.join("relative.html"),
            r#"<script type="application/json" data-viz-chart>{"title":"Relative count","rows":[{"k":"X","n":3}],"spec":{"type":"bar","x":"k","y":"n"}}</script>"#,
        )
        .unwrap();
        let marker = |file: &Path| {
            let args = json!({"path": file.to_string_lossy().replace('\\', "/"), "mode": "wide"});
            format!("\u{e200}visualize\u{e202}{args}\u{e201}")
        };
        let figure = marker(&cwd.join("figure.html"));
        let outside = marker(&path.join("outside.html"));
        let missing = marker(&cwd.join("missing.html"));
        let other = marker(&cwd.join("other.html"));
        let broken = marker(&cwd.join("broken.html"));
        let relative = "\u{e200}visualize\u{e202}{\"path\":\"relative.html\"}\u{e201}";
        transcript.push_str(&format!(
            "Source \u{e200}cite\u{e202}turn1view0\u{e201} again \u{e200}cite\u{e202}turn1view0\u{e202}turn2search1\u{e201}\n`{figure}`\n{outside}\n{missing}\n{other}\n{broken}\n{figure}\n{relative}\n"
        ));
        transcript
    } else {
        "\n\n".to_owned()
    };
    fs::write(path.join(".claude/fake-transcript"), transcript).unwrap();
    let fake_bin = path.join("bin");
    fs::create_dir(&fake_bin).unwrap();
    let before = tree(path);
    tokio::runtime::Builder::new_multi_thread()
        .enable_all()
        .build()
        .unwrap()
        .block_on(async {
            if browser {
                browser_fixture(path, &cwd).await;
                return;
            }
            tokio::time::timeout(
                Duration::from_secs(30),
            exercise(path, &cwd, &fake_bin),
            )
            .await
            .unwrap();
            #[cfg(feature = "claude")]
            tokio::time::timeout(Duration::from_secs(30), claude::exercise())
                .await
                .unwrap();
            #[cfg(feature = "codex")]
            tokio::time::timeout(Duration::from_secs(30), codex::exercise())
                .await
                .unwrap();
        });
    assert_eq!(before, tree(path));
    assert!(path.join(".verre/config.json").exists());
    assert!(path.join(".verre/state.json").exists());
    assert!(path.join(".verre/raw").is_dir());
    assert!(path.join(".verre/index.db").is_file());
}

async fn browser_fixture(path: &Path, cwd: &Path) {
    let fake = Arc::new(Fake {
        starts: Default::default(),
        cwd: cwd.to_owned(),
        prompts: Default::default(),
        attaches: Default::default(),
        hold_attach: Default::default(),
        detaches: Default::default(),
        shutdowns: Default::default(),
        background: Arc::new(true.into()),
        authenticated: Default::default(),
        history_path: path.join(".claude/fake-transcript"),
        reads: Default::default(),
        option_reads: Default::default(),
        items: Default::default(),
        rolled_back: Default::default(),
    });
    let authenticated = fake.authenticated.clone();
    let home = Home::open(path.join(".verre"), path.to_owned()).unwrap();
    let registry = Registry::new([fake as Arc<dyn Agent>]).unwrap();
    let server = Server::bind(Core::new(home, registry), Some(0))
        .await
        .unwrap();
    println!("{}", server.local_url());
    std::io::stdout().flush().unwrap();
    server
        .serve(async move {
            let _ = tokio::task::spawn_blocking(move || {
                for line in std::io::stdin()
                    .lock()
                    .lines()
                    .map_while(std::result::Result::ok)
                {
                    assert_eq!(line, "complete-sign-in");
                    authenticated.store(true, Ordering::Relaxed);
                    println!("sign-in completed");
                }
            })
            .await;
        })
        .await
        .unwrap();
}

async fn exercise(path: &Path, cwd: &Path, fake_bin: &Path) {
    fs::create_dir(path.join(".verre")).unwrap();
    fs::write(
        path.join(".verre/config.json"),
        json!({
            "agents": {"fake": {"enabled": true, "extraArgs": ["--fixture"], "env": {"CUSTOM": "local-value"}}},
            "customAcpAgents": [{"id": "example", "name": "Example", "command": "example", "env": {"CUSTOM": "custom-value"}}]
        }).to_string(),
    ).unwrap();
    let fake = Arc::new(Fake {
        starts: Default::default(),
        cwd: cwd.to_owned(),
        prompts: Default::default(),
        attaches: Default::default(),
        hold_attach: Default::default(),
        detaches: Default::default(),
        shutdowns: Default::default(),
        background: Default::default(),
        authenticated: Default::default(),
        history_path: path.join(".claude/fake-transcript"),
        reads: Default::default(),
        option_reads: Default::default(),
        items: Default::default(),
        rolled_back: Default::default(),
    });
    let home = Home::discover().unwrap();
    assert_eq!(home.root(), path.join(".verre"));
    let local_token = home.local_token();
    let registry = || {
        Registry::new([fake.clone() as Arc<dyn Agent>])
            .unwrap()
            .watch_history("fake", vec![path.join(".claude")])
    };
    let core = Core::new(home, registry());
    for _ in 0..2 {
        verre_agent_api::drift::report("fake", "record", Some("unmapped_fixture"));
        core.refresh_history().await;
    }
    let log = fs::read_to_string(path.join(".verre/logs/core.log")).unwrap();
    assert_eq!(
        log.matches("Native format drift: fake record (unmapped_fixture)")
            .count(),
        1
    );
    core.refresh_history().await;
    assert_eq!(fake.reads.load(Ordering::Relaxed), 2);
    core.refresh_history().await;
    assert_eq!(fake.reads.load(Ordering::Relaxed), 2);
    drop(core);
    let index = path.join(".verre/index.db");
    fs::remove_file(&index).unwrap();
    let core = Core::new(Home::discover().unwrap(), registry());
    core.refresh_history().await;
    assert_eq!(fake.reads.load(Ordering::Relaxed), 4);
    drop(core);
    fs::write(&index, b"not a SQLite database").unwrap();
    let core = Core::new(Home::discover().unwrap(), registry());
    core.refresh_history().await;
    assert_eq!(fake.reads.load(Ordering::Relaxed), 6);
    drop(core);
    let core = Core::new(Home::discover().unwrap(), registry());
    assert_eq!(core.threads(Default::default()).unwrap().threads.len(), 2);
    core.refresh_history().await;
    assert_eq!(fake.reads.load(Ordering::Relaxed), 6);
    let navigator = core.clone();
    let server = Server::bind(core, Some(0)).await.unwrap();
    let addr = server.address();
    assert_eq!(addr.ip().to_string(), "127.0.0.1");
    assert_eq!(
        server.local_url(),
        format!("http://{addr}/#token={local_token}")
    );
    let origin = format!("http://{addr}");
    let (stop, shutdown) = oneshot::channel();
    let serving = tokio::spawn(server.serve(async {
        let _ = shutdown.await;
    }));

    let health = http(addr, "GET", "/api/health", &[], None).await;
    assert_eq!(health.status, 200);
    assert_eq!(
        http(
            addr,
            "GET",
            "/api/health",
            &[("Host", "untrusted.test")],
            None
        )
        .await
        .status,
        403
    );
    assert_eq!(
        http(addr, "GET", "/some/ui/route", &[], None).await.status,
        200
    );
    assert_eq!(
        http(addr, "GET", "/api/auth/session", &[], None)
            .await
            .status,
        401
    );
    let mut unauthenticated = Client::connect(addr, "", &origin).await;
    assert_eq!(
        unauthenticated.request("threads.list", json!({})).await["error"]["code"],
        "unauthorized"
    );
    assert_eq!(
        unauthenticated.request("app.ping", json!({})).await["error"]["code"],
        "unauthorized"
    );
    assert_eq!(
        unauthenticated.request("app.hello", hello()).await["error"]["code"],
        "unauthorized"
    );
    unauthenticated
        .wait_closed_within(Duration::from_secs(6))
        .await;
    assert_eq!(
        http(
            addr,
            "POST",
            "/api/auth/local",
            &[],
            Some(json!({"token": "wrong"}))
        )
        .await
        .status,
        401
    );
    let local = http(
        addr,
        "POST",
        "/api/auth/local",
        &[("Origin", &origin)],
        Some(json!({"token": local_token})),
    )
    .await;
    assert_eq!(local.status, 200);
    let session = local.body["session"].as_str().unwrap().to_owned();
    let auth = format!("Bearer {session}");
    let headers = [("Authorization", auth.as_str())];
    let route = "/api/attachments";
    let gif = "GIF89a attached";
    assert_eq!(http_text(addr, "POST", route, &[], gif).await.status, 401);
    assert_eq!(http_text(addr, "POST", route, &headers, "text").await.status, 415);
    let added = http_text(addr, "POST", route, &headers, gif).await;
    assert_eq!(added.status, 200);
    assert_eq!(added.body["mimeType"], "image/gif");
    let attachment_path = format!("{route}/{}", added.body["id"].as_str().unwrap());
    assert_eq!(http(addr, "GET", &attachment_path, &headers, None).await.raw_body, gif);
    assert_eq!(http(addr, "DELETE", &attachment_path, &headers, None).await.status, 204);
    assert_eq!(http(addr, "GET", &attachment_path, &headers, None).await.status, 404);

    assert_eq!(socket_error(addr, "http://untrusted.test").await, 403);
    assert_eq!(
        http(
            addr,
            "GET",
            "/api/auth/session",
            &[("Authorization", &format!("Bearer {session}"))],
            None
        )
        .await
        .body["remoteClient"],
        false
    );

    let mut first = Client::connect(addr, &session, &origin).await;
    let mut second = Client::connect(addr, &session, &origin).await;
    assert_eq!(first.call("app.hello", hello()).await["protocolVersion"], 1);
    second.call("app.hello", hello()).await;
    let preview = first
        .call(
            "workspace.readFile",
            json!({"cwd": cwd, "path": "file.rs", "workspaceOnly": true}),
        )
        .await;
    assert_eq!(preview["resolvedPath"], "file.rs");
    for invalid in [
        json!({"cwd": "", "path": cwd.join("file.rs"), "workspaceOnly": true}),
        json!({"cwd": cwd, "path": cwd.join("file.rs"), "workspaceOnly": true}),
        json!({"cwd": cwd, "path": "../workspace/file.rs", "workspaceOnly": true}),
    ] {
        assert_eq!(
            first.request("workspace.readFile", invalid).await["error"]["code"],
            "bad_request"
        );
    }
    first.call("app.presence", json!({"visible": true})).await;
    assert_eq!(first.call("app.ping", json!({})).await, json!({}));
    let agents = first.call("agents.list", json!({})).await;
    assert_eq!(agents["agents"][0]["id"], "fake");
    let options = first
        .call("agents.options", json!({"agentId": "fake", "cwd": cwd}))
        .await;
    assert_eq!(options["needsSession"], true);
    assert_eq!(fake.option_reads.load(Ordering::Relaxed), 0);
    let options = first
        .call(
            "agents.options",
            json!({"agentId": "fake", "cwd": cwd, "prepare": true}),
        )
        .await;
    assert_eq!(options["needsSession"], false);
    assert_eq!(options["options"][0]["currentValue"], "native");
    let mentions = first
        .call("agents.mentions", json!({"agentId": "fake", "cwd": cwd}))
        .await;
    assert_eq!(mentions["targets"][0]["insert"], "$review");
    assert_eq!(mentions["targets"][0]["kind"], "skill");
    assert_eq!(
        mentions["targets"][0]["description"],
        cwd.file_name().unwrap().to_string_lossy().as_ref()
    );
    let remote_headers = [("Host", REMOTE_HOST), ("Origin", REMOTE_ORIGIN)];
    assert_eq!(
        http(addr, "GET", "/api/health", &remote_headers, None)
            .await
            .status,
        403
    );
    for method in [
        "remote.status", "remote.set", "remote.createPairing", "remote.revokeDevice",
        "voice.status", "voice.transcribe", "push.status", "app.checkUpdate", "app.installUpdate",
    ] {
        assert_eq!(first.request(method, json!({})).await["error"]["code"], "not_found", "{method}");
    }
    let local_settings = first.call("settings.get", json!({})).await;
    assert_eq!(local_settings["agents"]["fake"]["env"]["CUSTOM"], "local-value");
    for key in ["voice", "customAcpAgents", "remoteResume"] {
        assert!(local_settings.get(key).is_none());
    }
    assert_eq!(http(addr, "POST", "/api/auth/pair", &[], Some(json!({}))).await.status, 404);
    assert_eq!(socket_error(addr, REMOTE_ORIGIN).await, 403);
    first
        .call("prefs.set", json!({"prefs": {"theme": "dark"}}))
        .await;
    assert_eq!(
        second.call("prefs.get", json!({})).await["prefs"]["theme"],
        "dark"
    );
    let encode_q = |text: &str| -> String {
        text.bytes()
            .map(|b| match b {
                b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => {
                    (b as char).to_string()
                }
                _ => format!("%{b:02X}"),
            })
            .collect()
    };
    let pdf_bytes = b"%PDF-1.4\n%%EOF\n";
    fs::write(cwd.join("guide.pdf"), pdf_bytes).unwrap();
    let pdf_query = format!(
        "/api/workspace/file?cwd={}&path=guide.pdf",
        encode_q(&cwd.to_string_lossy())
    );
    assert_eq!(http(addr, "GET", &pdf_query, &[], None).await.status, 401);
    let authorization = format!("Bearer {session}");
    let pdf_headers = [("Authorization", authorization.as_str())];
    let pdf_reply = http(addr, "GET", &pdf_query, &pdf_headers, None).await;
    assert_eq!(pdf_reply.status, 200);
    assert!(pdf_reply
        .headers
        .to_ascii_lowercase()
        .contains("content-type: application/pdf"));
    assert_eq!(pdf_reply.raw_body, "%PDF-1.4\n%%EOF\n");
    let bad_pdf_query = format!(
        "/api/workspace/file?cwd={}&path=file.rs",
        encode_q(&cwd.to_string_lossy())
    );
    assert_eq!(
        http(addr, "GET", &bad_pdf_query, &pdf_headers, None)
            .await
            .status,
        400
    );
    fs::remove_file(cwd.join("guide.pdf")).unwrap();
    let spare = path.join("spare-project");
    fs::create_dir(&spare).unwrap();
    navigator.emit_navigate("fake:clicked".into());
    drop(navigator);
    let added = first.call("projects.add", json!({"path": spare})).await["path"].clone();
    let listed = |projects: &Value| {
        projects["projects"]
            .as_array()
            .unwrap()
            .iter()
            .any(|project| project["path"] == added)
    };
    let navigated = first
        .take_event(|frame| frame["event"] == "app.navigate")
        .await;
    assert_eq!(navigated["data"]["threadId"], "fake:clicked");
    assert!(listed(&first.call("projects.list", json!({})).await));
    first.call("projects.remove", json!({"path": added})).await;
    assert!(!listed(&first.call("projects.list", json!({})).await));
    fs::remove_dir(&spare).unwrap();
    assert_eq!(
        first
            .call("workspace.readFile", json!({"cwd": cwd, "path": "file.rs"}))
            .await,
        json!({"path": "file.rs", "resolvedPath": "file.rs", "sizeBytes": 8,
            "content": {"kind": "text", "text": "sentinel", "language": "rust", "truncated": false}})
    );
    assert_eq!(
        first
            .call("workspace.worktrees", json!({"cwd": cwd}))
            .await,
        json!({"isRepo": false, "mainRoot": null, "worktrees": []})
    );
    assert_eq!(
        first
            .call("agents.options", json!({"agentId": "fake", "cwd": cwd}))
            .await["needsSession"],
        false
    );

    let content = json!([{"type": "text", "text": "  Exact \r\nテキスト \"\u{1f30d}\"\n"}, {"type": "file", "path": "file.rs", "name": null}]);
    let start =
        json!({"agentId": "fake", "cwd": cwd, "content": content, "options": {"model": "chosen"}});
    assert_eq!(
        first.request("threads.start", start.clone()).await["error"]["code"],
        "auth_required"
    );
    first.until_agent_auth("required").await;
    let auth_id = first
        .send_request(
            "agents.authenticate",
            json!({"agentId": "fake", "methodId": "fake-login"}),
        )
        .await;
    first.call("projects.list", json!({})).await;
    assert!(!fake.authenticated.load(Ordering::Relaxed));
    second.call("projects.add", json!({"path": fake_bin})).await;
    let updated = first.recv().await;
    assert_eq!(updated["event"], "projects.updated");
    let auth = first.recv_response(auth_id).await;
    assert!(auth["error"].is_null());
    first.until_agent_auth("ok").await;
    let mut start = start;
    start["clientMessageId"] = json!("initial-message");
    let mut recovery = start.clone();
    recovery["recoverOnly"] = json!(true);
    assert_eq!(
        second.request("threads.start", recovery.clone()).await["error"]["code"],
        "delivery_unknown"
    );
    assert_eq!(fake.starts.load(Ordering::Relaxed), 0);
    let mut observer = Client::connect(addr, &session, &origin).await;
    observer.call("app.hello", hello()).await;
    let (started, duplicate) = tokio::join!(
        first.call("threads.start", start.clone()),
        second.call("threads.start", start),
    );
    let id = started["thread"]["id"].as_str().unwrap();
    assert_eq!(id, "fake:live");
    assert_eq!(duplicate["thread"]["id"], id);
    assert_eq!(
        second.call("threads.start", recovery.clone()).await["thread"]["id"],
        id
    );
    assert_eq!(fake.starts.load(Ordering::Relaxed), 1);
    let mut seq = 0;
    let mut delta = String::new();
    let mut start_statuses = Vec::new();
    loop {
        let (next_seq, event) = first.thread_event(id).await;
        assert_eq!(next_seq, seq + 1);
        seq = next_seq;
        if event["type"] == "text_delta" {
            delta.push_str(event["delta"].as_str().unwrap());
        }
        if let Some(status) = event["thread"]["status"].as_str() {
            if start_statuses.last().is_none_or(|last| last != status) {
                start_statuses.push(status.to_owned());
            }
            if status == "awaiting_input" {
                break;
            }
        }
    }
    assert_eq!(delta, "Fake stream");
    assert_eq!(start_statuses, ["idle", "running", "awaiting_input"]);
    loop {
        let frame = observer.recv().await;
        assert_ne!(frame["event"], "thread.completed");
        if frame["event"] == "threads.upserted"
            && frame["data"]["threads"]
                .as_array()
                .unwrap()
                .iter()
                .any(|thread| thread["id"] == id && thread["status"] == "awaiting_input")
        {
            break;
        }
    }
    assert_eq!(
        serde_json::to_value(&fake.prompts.lock().unwrap()[0]).unwrap(),
        content
    );
    let opened = second.call("threads.open", json!({"threadId": id})).await;
    assert_eq!(opened["seq"], seq);
    assert_eq!(opened["thread"]["title"], "Agent title");
    assert_eq!(opened["thread"]["model"], "chosen");
    assert_eq!(opened["items"][0]["content"], content);
    assert_eq!(opened["items"][1]["text"], "Fake stream");
    assert_eq!(opened["items"][2]["resolution"], Value::Null);
    let filtered = second
        .call("threads.list", json!({"sources": ["cli"]}))
        .await;
    assert!(filtered["threads"]
        .as_array()
        .unwrap()
        .iter()
        .all(|thread| thread["id"] != id));
    let attention = second.call("threads.active", json!({})).await;
    assert_eq!(attention["threads"][0]["id"], id);
    assert_eq!(attention["threads"][0]["status"], "awaiting_input");
    assert!(attention["nextCursor"].is_null());
    assert_eq!(
        first
            .request("threads.detach", json!({"threadId": id}))
            .await["error"]["code"],
        "busy"
    );
    assert_eq!(fake.detaches.load(Ordering::Relaxed), 0);
    fake.background.store(true, Ordering::Relaxed);
    let queued = json!({
        "threadId": id,
        "content": [{"type": "text", "text": "Queued"}],
        "clientMessageId": "queued-message"
    });
    tokio::join!(
        first.call("threads.send", queued.clone()),
        second.call("threads.send", queued),
    );
    second
        .call(
            "threads.send",
            json!({"threadId": id, "content": [], "clientMessageId": "queued-message", "recoverOnly": true}),
        )
        .await;
    assert_eq!(
        second
            .request(
                "threads.send",
                json!({"threadId": id, "content": content, "clientMessageId": "absent-message", "recoverOnly": true}),
            )
            .await["error"]["code"],
        "delivery_unknown"
    );
    let snapshot = second.call("threads.open", json!({"threadId": id})).await;
    assert_eq!(snapshot["queue"].as_array().unwrap().len(), 1);
    assert_eq!(
        first
            .request(
                "threads.rollback",
                json!({
                    "threadId": id,
                    "beforeTurnId": "turn-1",
                    "lastSeenUserMessageId": opened["items"][0]["id"],
                    "allowBackgroundRelease": true,
                }),
            )
            .await["error"]["code"],
        "busy"
    );
    assert_eq!(fake.detaches.load(Ordering::Relaxed), 0);
    assert_eq!(fake.prompts.lock().unwrap().len(), 1);
    second.call("threads.respond", json!({"threadId": id, "requestId": "permission", "resolution": {"type": "selected", "optionId": "allow"}})).await;
    let mut resolved = false;
    loop {
        let (next_seq, event) = first.thread_event(id).await;
        assert_eq!(next_seq, seq + 1);
        seq = next_seq;
        resolved |= event["item"]["resolution"]["optionId"] == "allow";
        if event["item"]["content"][0]["text"] == "Queued" {
            break;
        }
    }
    assert!(resolved);
    loop {
        let frame = observer.recv().await;
        if frame["event"] == "thread.completed" {
            assert_eq!(frame["data"]["thread"]["id"], id);
            break;
        }
    }
    second
        .call("threads.interrupt", json!({"threadId": id}))
        .await;
    loop {
        let (_, event) = first.thread_event(id).await;
        if event["item"]["stopReason"] == "cancelled" {
            break;
        }
    }
    first
        .call(
            "threads.setOption",
            json!({"threadId": id, "optionId": "model", "value": "updated"}),
        )
        .await;
    let original = second.call("threads.open", json!({"threadId": id})).await;
    drop(second);
    let mut second = Client::connect(addr, &session, &origin).await;
    second.call("app.hello", hello()).await;
    let reopened = second.call("threads.open", json!({"threadId": id})).await;
    assert_eq!(original, reopened);
    assert_eq!(reopened["thread"]["model"], "updated");
    let last_user = reopened["items"]
        .as_array()
        .unwrap()
        .iter()
        .rfind(|item| item["type"] == "user_message")
        .unwrap();
    let mut edit = json!({
        "threadId": id,
        "beforeTurnId": last_user["turnId"],
        "lastSeenUserMessageId": last_user["id"],
    });
    assert_eq!(
        first.request("threads.rollback", edit.clone()).await["error"]["code"],
        "background_work"
    );
    edit["allowBackgroundRelease"] = json!(true);
    let mut stale = edit.clone();
    stale["lastSeenUserMessageId"] = opened["items"][0]["id"].clone();
    assert_eq!(
        first.request("threads.rollback", stale).await["error"]["code"],
        "bad_request"
    );
    edit["beforeTurnId"] = json!("missing");
    assert_eq!(
        first.request("threads.rollback", edit).await["error"]["code"],
        "bad_request"
    );
    assert_eq!(fake.detaches.load(Ordering::Relaxed), 0);
    assert!(!fake.rolled_back.load(Ordering::Relaxed));
    first.call("threads.close", json!({"threadId": id})).await;
    first.events.clear();
    assert_eq!(
        first
            .request("threads.detach", json!({"threadId": id}))
            .await["error"]["code"],
        "background_work"
    );
    assert_eq!(fake.detaches.load(Ordering::Relaxed), 0);
    first
        .call("threads.detach", json!({"threadId": id, "force": true}))
        .await;
    fake.background.store(false, Ordering::Relaxed);
    let (_, detached) = second
        .until_event(id, |event| event["thread"]["live"] == false)
        .await;
    assert_eq!(detached["thread"]["live"], false);
    loop {
        let frame = observer.recv().await;
        assert_ne!(frame["event"], "thread.completed");
        if frame["event"] == "threads.upserted"
            && frame["data"]["threads"]
                .as_array()
                .unwrap()
                .iter()
                .any(|thread| thread["id"] == id && thread["live"] == false)
        {
            break;
        }
    }
    let dormant = second.call("threads.open", json!({"threadId": id})).await;
    assert_eq!(dormant["options"][0]["currentValue"], "updated");
    assert_eq!(dormant["options"], reopened["options"]);
    assert!(fake.shutdowns.load(Ordering::Relaxed) > 0);
    assert_eq!(dormant["thread"]["live"], false);
    fake.hold_attach.store(true, Ordering::Relaxed);
    let prompts = fake.prompts.lock().unwrap().len();
    let taken_back = first
        .send_request(
            "threads.send",
            json!({
                "threadId": id,
                "content": [{"type": "text", "text": "Taken back"}],
                "clientMessageId": "taken-back",
            }),
        )
        .await;
    tokio::time::sleep(Duration::from_millis(100)).await;
    assert_eq!(
        first
            .call(
                "threads.cancelSend",
                json!({"clientMessageId": "taken-back"})
            )
            .await["cancelled"],
        true
    );
    assert_eq!(
        first.recv_response(taken_back).await["error"]["code"],
        "cancelled"
    );
    fake.hold_attach.store(false, Ordering::Relaxed);
    assert_eq!(
        first
            .call(
                "threads.cancelSend",
                json!({"clientMessageId": "taken-back"})
            )
            .await["cancelled"],
        false
    );
    assert_eq!(fake.prompts.lock().unwrap().len(), prompts);
    assert_eq!(fake.attaches.load(Ordering::Relaxed), 0);
    tokio::join!(
        first.call("threads.attach", json!({"threadId": id})),
        second.call("threads.attach", json!({"threadId": id})),
    );
    second
        .until_event(id, |event| event["thread"]["live"] == true)
        .await;
    let attached = second.call("threads.open", json!({"threadId": id})).await;
    assert_eq!(attached["thread"]["live"], true);
    assert_eq!(attached["items"], dormant["items"]);
    assert_eq!(attached["options"], dormant["options"]);
    assert_eq!(fake.attaches.load(Ordering::Relaxed), 1);
    first
        .call(
            "threads.send",
            json!({"threadId": id, "content": [{"type": "text", "text": "Resumed"}]}),
        )
        .await;
    second
        .until_event(id, |event| event["item"]["content"][0]["text"] == "Resumed")
        .await;
    first.call("agents.list", json!({})).await;
    assert!(first
        .events
        .iter()
        .all(|event| event["event"] != "thread.event"));
    assert_eq!(fake.attaches.load(Ordering::Relaxed), 1);
    for (question, answer) in [
        ("One?", "Side answer: One? after []"),
        ("Two?", "Side answer: Two? after [\"One?\"]"),
    ] {
        let side = json!({"threadId": id, "question": question});
        assert_eq!(
            first.call("threads.sideQuestion", side).await["answer"],
            answer
        );
    }
    let (_, asked) = second
        .until_event(id, |event| event["answers"][1]["question"] == "Two?")
        .await;
    assert_eq!(asked["type"], "side_answers");
    let resumed = second.call("threads.open", json!({"threadId": id})).await;
    assert_eq!(resumed["sideAnswers"], asked["answers"]);
    first
        .call("threads.clearSideAnswers", json!({"threadId": id}))
        .await;
    second
        .until_event(id, |event| event["answers"] == json!([]))
        .await;
    assert_eq!(resumed["options"][0]["currentValue"], "updated");
    assert_eq!(fake.detaches.load(Ordering::Relaxed), 1);
    let resumed_items = resumed["items"].as_array().unwrap();
    let resumed_ids: std::collections::HashSet<&str> = resumed_items
        .iter()
        .map(|item| item["id"].as_str().unwrap())
        .collect();
    assert_eq!(resumed_ids.len(), resumed_items.len());
    assert_eq!(
        resumed_items
            .iter()
            .filter(|item| item["type"] == "user_message" && item["content"][0]["text"] == "Resumed")
            .count(),
        1
    );
    fake.authenticated.store(false, Ordering::Relaxed);
    let send = json!({"threadId": id, "content": [{"type": "text", "text": "Retry after login"}]});
    first
        .call("threads.interrupt", json!({"threadId": id}))
        .await;
    second
        .until_event(id, |event| event["thread"]["status"] == "idle")
        .await;
    assert_eq!(
        first.request("threads.send", send.clone()).await["error"]["code"],
        "auth_required"
    );
    let snapshot = second.call("threads.open", json!({"threadId": id})).await;
    let failed = &snapshot["thread"];
    let failure_id = failed["unseenFailureId"].as_str().unwrap();
    assert_eq!(failed["status"], "error");
    let active = second.call("threads.active", json!({})).await;
    assert!(active["threads"]
        .as_array()
        .unwrap()
        .iter()
        .any(|thread| thread["id"] == id));
    let acknowledged = first
        .call(
            "threads.acknowledgeFailure",
            json!({"threadId": id, "failureId": failure_id}),
        )
        .await;
    assert_eq!(acknowledged["thread"]["status"], "error");
    assert_eq!(acknowledged["thread"]["updatedAt"], failed["updatedAt"]);
    assert_eq!(acknowledged["thread"]["archived"], failed["archived"]);
    assert!(acknowledged["thread"]["unseenFailureId"].is_null());
    let active = second.call("threads.active", json!({})).await;
    assert!(active["threads"]
        .as_array()
        .unwrap()
        .iter()
        .all(|thread| thread["id"] != id));
    assert_eq!(
        second.call("threads.open", json!({"threadId": id})).await["items"],
        snapshot["items"]
    );
    assert_eq!(
        first.request("threads.send", send.clone()).await["error"]["code"],
        "auth_required"
    );
    let stale = first
        .call(
            "threads.acknowledgeFailure",
            json!({"threadId": id, "failureId": failure_id}),
        )
        .await;
    let new_failure = stale["thread"]["unseenFailureId"].as_str().unwrap();
    assert_ne!(new_failure, failure_id);
    first.until_agent_auth("required").await;
    first
        .call(
            "agents.authenticate",
            json!({"agentId": "fake", "methodId": "fake-login"}),
        )
        .await;
    first.until_agent_auth("ok").await;
    first.call("threads.send", send).await;
    assert_eq!(
        first.call("threads.raw", json!({"threadId": id})).await["entries"],
        json!([])
    );

    let page = first
        .call("threads.list", json!({"sources": ["cli"], "limit": 1}))
        .await;
    assert_eq!(page["threads"][0]["id"], "fake:history");
    let next = first
        .call(
            "threads.list",
            json!({"sources": ["cli"], "limit": 1, "cursor": page["nextCursor"]}),
        )
        .await;
    assert_eq!(next["threads"][0]["id"], "fake:readonly");
    assert_eq!(
        first
            .request("threads.attach", json!({"threadId": "fake:readonly"}))
            .await["error"]["code"],
        "not_resumable"
    );
    assert_eq!(
        first
            .request(
                "threads.send",
                json!({"threadId": "fake:readonly", "content": []})
            )
            .await["error"]["code"],
        "not_resumable"
    );
    let history = first
        .call(
            "threads.open",
            json!({"threadId": "fake:history", "limit": 2}),
        )
        .await;
    assert_eq!(history["options"][0]["currentValue"], "native");
    assert_eq!(history["commands"][0]["name"], "help");
    assert_eq!(history["hasMore"], true);
    assert_eq!(history["items"][0]["ordinal"], 4);
    let older = first
        .call(
            "threads.items",
            json!({"threadId": "fake:history", "before": 4, "limit": 4}),
        )
        .await;
    assert_eq!(older["hasMore"], false);
    assert_eq!(older["items"].as_array().unwrap().len(), 3);
    let reads = fake.reads.load(Ordering::Relaxed);
    writeln!(
        fs::OpenOptions::new()
            .append(true)
            .open(&fake.history_path)
            .unwrap(),
        "External writer says 中文全文检索 <unsafe>."
    )
    .unwrap();
    let (seq, event) = tokio::time::timeout(
        Duration::from_secs(5),
        first.until_event("fake:history", |event| {
            event["type"] == "item_added" && event["item"]["id"] == "external-0"
        }),
    )
    .await
    .unwrap();
    assert_eq!(seq, history["seq"].as_u64().unwrap() + 1);
    assert_eq!(event["item"]["ordinal"], 6);
    assert_eq!(fake.reads.load(Ordering::Relaxed), reads + 1);
    let refreshed_history = first
        .call("threads.open", json!({"threadId": "fake:history"}))
        .await;
    let history_items = refreshed_history["items"].as_array().unwrap();
    assert_eq!(history_items.len(), 6);
    let history_ids: std::collections::HashSet<&str> = history_items
        .iter()
        .map(|item| item["id"].as_str().unwrap())
        .collect();
    assert_eq!(history_ids.len(), history_items.len());
    assert_eq!(
        history_items
            .iter()
            .filter(|item| item["id"] == "external-0")
            .count(),
        1
    );
    for (query, marked) in [
        ("external writer", "<mark>External writer</mark>"),
        ("全文检索", "<mark>全文检索</mark>"),
        ("中", "<mark>中</mark>"),
    ] {
        let hits = first.call("search.threads", json!({"query": query})).await;
        assert_eq!(hits["hits"][0]["thread"]["id"], "fake:history");
        let snippet = hits["hits"][0]["snippet"].as_str().unwrap();
        assert!(snippet.contains(marked), "{snippet}");
        assert!(snippet.contains("&lt;unsafe&gt;"));
        assert_eq!(hits["hits"][0]["itemId"], "external-0");
    }
    let hits = first
        .call("search.threads", json!({"query": "extern writ"}))
        .await;
    assert_eq!(hits["hits"][0]["itemId"], "external-0", "{hits}");
    for query in ["EXTERNAL writer", "全文"] {
        let found = first
            .call(
                "threads.find",
                json!({"threadId": "fake:history", "query": query}),
            )
            .await;
        assert_eq!(
            found["matches"],
            json!([{"itemId": "external-0", "ordinal": 6, "count": 1}])
        );
    }
    let rename = first
        .call(
            "threads.update",
            json!({"threadId": "fake:history", "title": "Renamed"}),
        )
        .await;
    assert_eq!(rename["thread"]["title"], "Renamed");
    let hits = first
        .call("search.threads", json!({"query": "Renamed"}))
        .await;
    assert_eq!(hits["hits"][0]["snippet"], "<mark>Renamed</mark>");
    first.call("projects.add", json!({"path": path})).await;
    first
        .call("projects.update", json!({"path": path, "hidden": true}))
        .await;
    assert_eq!(
        first
            .call("search.threads", json!({"query": "Renamed", "limit": 1}))
            .await["hits"][0]["thread"]["id"],
        "fake:history",
        "hiding a folder keeps the projects inside it"
    );
    first
        .call("projects.update", json!({"path": cwd, "hidden": true}))
        .await;
    assert_eq!(
        first
            .call("search.threads", json!({"query": "Renamed", "limit": 1}))
            .await["hits"],
        json!([])
    );
    let hidden = first
        .call(
            "search.threads",
            json!({"query": "Renamed", "includeHidden": true}),
        )
        .await;
    assert_eq!(hidden["hits"][0]["thread"]["id"], "fake:history");
    first
        .call("projects.update", json!({"path": cwd, "hidden": false}))
        .await;
    first.call("projects.remove", json!({"path": path})).await;
    first
        .call(
            "threads.update",
            json!({"threadId": "fake:history", "archived": true}),
        )
        .await;
    assert_eq!(
        first
            .request("threads.attach", json!({"threadId": "fake:history"}))
            .await["error"]["code"],
        "bad_request"
    );
    let archived_hit = first
        .call("search.threads", json!({"query": "Renamed"}))
        .await;
    assert_eq!(archived_hit["hits"][0]["thread"]["id"], "fake:history");
    assert_eq!(archived_hit["hits"][0]["thread"]["archived"], true);
    let list = first
        .call("threads.list", json!({"sources": ["cli"]}))
        .await;
    assert_eq!(list["threads"].as_array().unwrap().len(), 1);
    let archived = first
        .call(
            "threads.list",
            json!({"sources": ["cli"], "includeArchived": true}),
        )
        .await;
    assert_eq!(archived["threads"].as_array().unwrap().len(), 2);
    let projects = first.call("projects.list", json!({})).await;
    assert!(projects["projects"]
        .as_array()
        .unwrap()
        .iter()
        .any(|project| { project["path"] == json!(cwd) && project["threadCount"] == 3 }));
    assert_eq!(
        first.request("projects.remove", json!({"path": cwd})).await["error"]["code"],
        "bad_request"
    );
    first
        .call("projects.remove", json!({"path": fake_bin}))
        .await;
    let projects = first.call("projects.list", json!({})).await;
    assert!(projects["projects"]
        .as_array()
        .unwrap()
        .iter()
        .all(|project| project["path"] != json!(fake_bin)));
    first.call("projects.add", json!({"path": cwd})).await;
    let project = first
        .call(
            "projects.update",
            json!({"path": cwd, "name": "Pinned", "pinned": true, "hidden": true}),
        )
        .await;
    assert_eq!(project["name"], "Pinned");
    assert_eq!(project["hidden"], true);
    assert_eq!(project["added"], true);
    let projects = first.call("projects.list", json!({})).await;
    assert_eq!(projects["projects"][0]["hidden"], true);
    first.call("threads.open", json!({"threadId": id})).await;
    let child_store = fake.history_path.with_file_name("fake-child");
    fs::write(&child_store, "Child started\n").unwrap();
    let saw_child_upsert = tokio::time::timeout(Duration::from_secs(5), async {
        let mut saw_child_upsert = false;
        loop {
            let frame = match first.events.pop_front() {
                Some(frame) => frame,
                None => first.recv().await,
            };
            if frame["event"] == "threads.upserted"
                && frame["data"]["threads"].as_array().is_some_and(|threads| {
                    threads
                        .iter()
                        .any(|thread| thread["id"] == "fake:external-child")
                })
            {
                saw_child_upsert = true;
            }
            if frame["event"] == "thread.event"
                && frame["data"]["threadId"] == id
                && frame["data"]["event"]["type"] == "item_updated"
                && frame["data"]["event"]["item"]["id"] == "child-tool"
                && frame["data"]["event"]["item"]["childThreadIds"]
                    == json!(["fake:external-child"])
            {
                return saw_child_upsert;
            }
        }
    })
    .await
    .unwrap();
    assert!(
        saw_child_upsert,
        "child summary upsert must arrive before the parent tool call exposes childThreadIds"
    );
    let children = first.call("threads.list", json!({"parentId": id})).await;
    assert_eq!(children["threads"][0]["id"], "fake:external-child");
    assert_eq!(children["threads"][0]["parent"]["confidence"], "exact");
    assert_eq!(children["threads"][0]["parent"]["callId"], "spawn");
    assert_eq!(
        first.call("threads.open", json!({"threadId": id})).await["thread"]["childCount"],
        1
    );
    fs::remove_file(child_store).unwrap();
    fs::write(&fake.history_path, "\n\n").unwrap();
    let files = first.call("fs.list", json!({"path": cwd})).await;
    assert_eq!(files["entries"].as_array().unwrap().len(), 3);
    assert_eq!(
        first
            .call("fs.find", json!({"cwd": cwd, "query": ".rs"}))
            .await["paths"],
        json!(["file.rs"])
    );
    let settings = first
        .call(
            "settings.update",
            json!({"patch": {"idleReleaseMinutes": 0, "remoteResume": true}}),
        )
        .await;
    assert_eq!(settings["idleReleaseMinutes"], 0);
    assert!(settings.get("remoteResume").is_none());
    stop.send(()).unwrap();
    serving.await.unwrap().unwrap();
    let home = reopen_home().await;
    assert_eq!(home.settings().idle_release_minutes, 0);
    assert_eq!(home.local_token(), local_token);
    assert_eq!(fake.option_reads.load(Ordering::Relaxed), 1);
    let state = fs::read_to_string(home.root().join("state.json")).unwrap();
    assert!(!state.contains(&session));
    assert_eq!(
        serde_json::from_str::<Value>(&state).unwrap()["threads"][id]["options"]["model"],
        "updated"
    );
    let restarted = Server::bind(Core::new(home, registry()), Some(0))
        .await
        .unwrap();
    let restarted_addr = restarted.address();
    let (stop, shutdown) = oneshot::channel();
    let serving = tokio::spawn(restarted.serve(async {
        let _ = shutdown.await;
    }));
    let mut resumed = Client::connect(
        restarted_addr,
        &session,
        &format!("http://{restarted_addr}"),
    )
    .await;
    resumed.call("app.hello", hello()).await;
    assert_eq!(socket_error(restarted_addr, REMOTE_ORIGIN).await, 403);
    let prompt_count = fake.prompts.lock().unwrap().len();
    assert_eq!(
        resumed.request("threads.start", recovery).await["error"]["code"],
        "delivery_unknown"
    );
    assert_eq!(
        resumed
            .request(
                "threads.send",
                json!({"threadId": id, "content": [], "clientMessageId": "queued-message", "recoverOnly": true}),
            )
            .await["error"]["code"],
        "delivery_unknown"
    );
    assert_eq!(fake.starts.load(Ordering::Relaxed), 1);
    assert_eq!(fake.prompts.lock().unwrap().len(), prompt_count);
    assert_eq!(
        resumed.call("prefs.get", json!({})).await["prefs"]["theme"],
        "dark"
    );
    resumed
        .call("agents.options", json!({"agentId": "fake", "cwd": cwd}))
        .await;
    assert_eq!(fake.option_reads.load(Ordering::Relaxed), 1);
    stop.send(()).unwrap();
    serving.await.unwrap().unwrap();
}

fn hello() -> Value {
    json!({"clientName": "e2e", "protocolVersion": 1, "futureField": true})
}

struct Client {
    socket: WebSocketStream<MaybeTlsStream<TcpStream>>,
    next_id: u64,
    events: VecDeque<Value>,
    session: String,
}

impl Client {
    async fn connect(addr: SocketAddr, session: &str, origin: &str) -> Self {
        let (socket, _) = connect_async(ws_request(addr, origin)).await.unwrap();
        Self {
            socket,
            next_id: 0,
            events: VecDeque::new(),
            session: session.into(),
        }
    }

    async fn recv(&mut self) -> Value {
        let frame = self.socket.next().await.unwrap().unwrap();
        serde_json::from_str(frame.to_text().unwrap()).unwrap()
    }

    async fn wait_closed_within(&mut self, timeout: Duration) {
        tokio::time::timeout(timeout, async {
            while let Some(Ok(message)) = self.socket.next().await {
                if matches!(message, Message::Close(_)) {
                    break;
                }
            }
        })
        .await
        .unwrap();
    }

    async fn request(&mut self, method: &str, params: Value) -> Value {
        let id = self.send_request(method, params).await;
        self.recv_response(id).await
    }

    async fn send_request(&mut self, method: &str, mut params: Value) -> u64 {
        if method == "app.hello" {
            params["session"] = json!(self.session);
        }
        self.next_id += 1;
        let id = self.next_id;
        self.socket
            .send(Message::Text(
                json!({"id": id, "method": method, "params": params})
                    .to_string()
                    .into(),
            ))
            .await
            .unwrap();
        id
    }

    async fn recv_response(&mut self, id: u64) -> Value {
        loop {
            let frame = self.recv().await;
            if frame["id"] == id {
                return frame;
            }
            assert!(frame["event"].is_string(), "{frame}");
            self.events.push_back(frame);
        }
    }

    async fn call(&mut self, method: &str, params: Value) -> Value {
        let response = self.request(method, params).await;
        assert!(response["error"].is_null(), "{method}: {response}");
        response["result"].clone()
    }

    async fn thread_event(&mut self, id: &str) -> (u64, Value) {
        self.until_event(id, |_| true).await
    }

    /// Takes the first matching event and leaves the others queued for later steps.
    async fn take_event(&mut self, predicate: impl Fn(&Value) -> bool) -> Value {
        if let Some(index) = self.events.iter().position(&predicate) {
            return self.events.remove(index).unwrap();
        }
        loop {
            let frame = self.recv().await;
            if predicate(&frame) {
                return frame;
            }
            self.events.push_back(frame);
        }
    }

    async fn until_agent_auth(&mut self, state: &str) {
        loop {
            let frame = match self.events.pop_front() {
                Some(frame) => frame,
                None => self.recv().await,
            };
            if frame["event"] == "agents.updated"
                && frame["data"]["agents"][0]["auth"]["state"] == state
            {
                return;
            }
        }
    }

    async fn until_event(&mut self, id: &str, predicate: impl Fn(&Value) -> bool) -> (u64, Value) {
        loop {
            let frame = match self.events.pop_front() {
                Some(frame) => frame,
                None => self.recv().await,
            };
            if frame["event"] == "thread.event"
                && frame["data"]["threadId"] == id
                && predicate(&frame["data"]["event"])
            {
                return (
                    frame["data"]["seq"].as_u64().unwrap(),
                    frame["data"]["event"].clone(),
                );
            }
        }
    }
}

fn ws_request(
    addr: SocketAddr,
    origin: &str,
) -> tokio_tungstenite::tungstenite::handshake::client::Request {
    let mut request = format!("ws://{addr}/api/ws").into_client_request().unwrap();
    request
        .headers_mut()
        .insert("origin", HeaderValue::from_str(origin).unwrap());
    if let Some(host) = origin.strip_prefix("https://") {
        request
            .headers_mut()
            .insert("host", HeaderValue::from_str(host).unwrap());
    }
    request
}

async fn socket_error(addr: SocketAddr, origin: &str) -> u16 {
    match connect_async(ws_request(addr, origin)).await.unwrap_err() {
        tokio_tungstenite::tungstenite::Error::Http(response) => response.status().as_u16(),
        error => panic!("Unexpected WebSocket error: {error}"),
    }
}

struct HttpReply {
    status: u16,
    headers: String,
    raw_body: String,
    body: Value,
}

async fn http(
    addr: SocketAddr,
    method: &str,
    path: &str,
    headers: &[(&str, &str)],
    body: Option<Value>,
) -> HttpReply {
    let body = body.map(|value| value.to_string()).unwrap_or_default();
    http_text(addr, method, path, headers, &body).await
}

async fn http_text(
    addr: SocketAddr,
    method: &str,
    path: &str,
    headers: &[(&str, &str)],
    body: &str,
) -> HttpReply {
    let mut socket = TcpStream::connect(addr).await.unwrap();
    let mut request = format!("{method} {path} HTTP/1.1\r\nConnection: close\r\n");
    if !headers
        .iter()
        .any(|(key, _)| key.eq_ignore_ascii_case("host"))
    {
        request.push_str(&format!("Host: {addr}\r\n"));
    }
    for (key, value) in headers {
        request.push_str(&format!("{key}: {value}\r\n"));
    }
    request.push_str(&format!(
        "Content-Type: application/json\r\nContent-Length: {}\r\n\r\n{body}",
        body.len()
    ));
    socket.write_all(request.as_bytes()).await.unwrap();
    let mut data = Vec::new();
    socket.read_to_end(&mut data).await.unwrap();
    let data = String::from_utf8(data).unwrap();
    let (headers, body) = data.split_once("\r\n\r\n").unwrap();
    let status = headers.split_whitespace().nth(1).unwrap().parse().unwrap();
    assert!(!headers.to_ascii_lowercase().contains("\r\nset-cookie:"));
    HttpReply {
        status,
        headers: headers.to_owned(),
        raw_body: body.to_owned(),
        body: serde_json::from_str(body).unwrap_or(Value::Null),
    }
}

fn tree(path: &Path) -> BTreeMap<String, Option<Vec<u8>>> {
    fn walk(root: &Path, dir: &Path, output: &mut BTreeMap<String, Option<Vec<u8>>>) {
        for entry in fs::read_dir(dir).unwrap() {
            let entry = entry.unwrap();
            let path = entry.path();
            let relative = path.strip_prefix(root).unwrap();
            if relative.starts_with(".verre") {
                continue;
            }
            let directory = path.is_dir();
            output.insert(
                relative.to_string_lossy().into_owned(),
                (!directory).then(|| fs::read(&path).unwrap()),
            );
            if directory {
                walk(root, &path, output);
            }
        }
    }
    let mut output = BTreeMap::new();
    walk(path, path, &mut output);
    output
}

/// The data folder of a core that just stopped; its tasks may still be letting go of the lock.
async fn reopen_home() -> Home {
    let deadline = std::time::Instant::now() + Duration::from_secs(10);
    loop {
        match Home::discover() {
            Ok(home) => return home,
            Err(error)
                if error.code == verre_proto::rpc::ErrorCode::Busy
                    && std::time::Instant::now() < deadline =>
            {
                tokio::time::sleep(Duration::from_millis(50)).await;
            }
            Err(error) => panic!("{error}"),
        }
    }
}
