//! Exercise Sip's external-agent boundary without vendor installations or network access.
//! The executable fixture requires Python 3, also used by scripts/prepare.sh.
#![cfg(unix)]

use serde_json::{Value, json};
use std::{
    fs,
    os::unix::fs::PermissionsExt,
    path::PathBuf,
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, Ordering},
    },
    time::Duration,
};
use subcast_core::agents::{self, Kind, Request};
use tokio::time::timeout;

// Reset and warm-up operate on the process-wide pool.
static SERIAL: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

struct Peer {
    path: PathBuf,
    dir: tempfile::TempDir,
}

impl Peer {
    fn new(mode: &str) -> Self {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("custom agent");
        fs::write(&path, include_str!("fixtures/agent.py")).unwrap();
        fs::set_permissions(&path, fs::Permissions::from_mode(0o700)).unwrap();
        fs::write(dir.path().join("mode"), mode).unwrap();
        Self { path, dir }
    }

    fn log(&self) -> Vec<Value> {
        fs::read_to_string(self.dir.path().join("wire.jsonl"))
            .unwrap()
            .lines()
            .map(|line| serde_json::from_str(line).unwrap())
            .collect()
    }

    fn params(&self, method: &str) -> Vec<Value> {
        self.log()
            .into_iter()
            .filter(|m| m["method"] == method)
            .map(|m| m["params"].clone())
            .collect()
    }

    async fn ask(&self, kind: Kind, model: &str) -> String {
        let streamed = Mutex::new(String::new());
        let answer = timeout(
            Duration::from_secs(10),
            agents::complete(
                kind,
                &self.path,
                request(model),
                Arc::new(AtomicBool::new(false)),
                |d| streamed.lock().unwrap().push_str(d),
            ),
        )
        .await
        .unwrap()
        .unwrap_or_else(|e| panic!("{kind:?}: {e}"));
        assert_eq!(streamed.into_inner().unwrap(), answer);
        answer
    }
}

fn request(model: &str) -> Request<'_> {
    Request {
        system: "text only",
        user: "中文\n$HOME",
        model: Some(model),
        effort: Some("high"),
        json: true,
    }
}

#[tokio::test]
async fn all_catalog_entries_use_the_selected_binary_and_a_private_workspace() {
    let _guard = SERIAL.lock().await;
    for kind in Kind::ALL {
        let peer = Peer::new("normal");
        let answer = peer.ask(kind, "sample").await;
        let log = peer.log();
        let cwd = PathBuf::from(log[0]["cwd"].as_str().unwrap());
        assert!(cwd.is_dir());
        let args = log[0]["argv"].as_array().unwrap();
        let text = match kind {
            Kind::Claude => {
                assert_eq!(answer, "claude");
                assert!(args.windows(2).any(|p| p == [json!("--tools"), json!("")]));
                assert!(args.contains(&json!("--strict-mcp-config")));
                let pos = args
                    .iter()
                    .position(|v| v == "--system-prompt-file")
                    .unwrap();
                let file = PathBuf::from(args[pos + 1].as_str().unwrap());
                assert_eq!(fs::read_to_string(&file).unwrap(), "text only");
                assert_eq!(fs::metadata(&file).unwrap().permissions().mode() & 0o077, 0);
                agents::reset_pool(Some(kind)).await;
                assert!(!file.exists());
                log[1]["message"]["content"].clone()
            }
            Kind::Codex => {
                assert_eq!(answer, "t1");
                assert!(args.contains(&json!("mcp_servers={}")));
                let thread = &peer.params("thread/start")[0];
                assert_eq!(thread["baseInstructions"], "text only");
                assert_eq!(thread["ephemeral"], true);
                assert_eq!(thread["isolatedDynamicTools"], true);
                assert_eq!(thread["dynamicTools"], json!([]));
                assert_eq!(thread["environments"], json!([]));
                assert_eq!(thread["sandbox"], "read-only");
                assert_eq!(thread["approvalPolicy"], "never");
                let turn = &peer.params("turn/start")[0];
                assert_eq!(turn["effort"], "high");
                turn["input"][0]["text"].clone()
            }
            _ => {
                assert_eq!(answer, "s1好", "{kind:?}");
                let expected: &[&str] = match kind {
                    Kind::Antigravity => &[
                        "acp",
                        "--agent",
                        "subcast",
                        "--include-default-customizations=false",
                        "--disable-telemetry",
                    ],
                    Kind::Kimi
                    | Kind::Opencode
                    | Kind::Kilo
                    | Kind::Mimo
                    | Kind::Goose
                    | Kind::Hermes
                    | Kind::Omp => &["acp"],
                    Kind::Gemini
                    | Kind::Qwen
                    | Kind::Copilot
                    | Kind::Codebuddy
                    | Kind::Auggie
                    | Kind::Cline
                    | Kind::QoderCn => &["--acp"],
                    Kind::Cursor => &["--disable-auto-update", "acp"],
                    Kind::Grok => &["agent", "stdio"],
                    Kind::Dsh => &["--profile", "acp"],
                    Kind::Kiro => &["acp", "--agent-engine", "v3", "--auth-method", "cli"],
                    Kind::Droid => &["exec", "--output-format", "acp"],
                    Kind::Devin => &["acp", "--process-model", "in-process"],
                    Kind::Claude | Kind::Codex => unreachable!(),
                };
                assert_eq!(log[0]["argv"], json!(expected), "{kind:?}");
                if kind == Kind::Antigravity {
                    assert_eq!(log[0]["noUpdate"], "1");
                    let def = log[0]["agent"].as_str().unwrap();
                    assert!(def.contains("tools: []") && def.contains("inheritMcp: false"));
                }
                if kind == Kind::Gemini {
                    assert_eq!(log[0]["noBrowser"], "true");
                }
                assert_eq!(
                    peer.params("initialize")[0]["clientCapabilities"],
                    json!({"fs":{"readTextFile":false,"writeTextFile":false},"terminal":false})
                );
                assert!(
                    log.iter()
                        .any(|m| m["id"] == 42 && m["result"]["outcome"]["outcome"] == "cancelled")
                );
                let settings = peer.params("session/set_config_option");
                assert_eq!(settings[0]["value"], "sample");
                assert_eq!(settings[1]["value"], "high");
                let prompt = peer.params("session/prompt")[0]["prompt"][0]["text"].clone();
                assert!(prompt.as_str().unwrap().starts_with("text only\n\n---\n\n"));
                prompt
            }
        };
        let text = text.as_str().unwrap();
        assert!(text.contains("中文\n$HOME") && text.contains("JSON only"));
        agents::reset_pool(Some(kind)).await;
        assert!(!cwd.exists(), "workspace leaked for {kind:?}");
    }
}

#[tokio::test]
async fn warm_requests_have_new_sessions_and_never_switch_executables_silently() {
    let _guard = SERIAL.lock().await;
    let first = Peer::new("normal");
    let second = Peer::new("normal");
    let kind = Kind::Kimi;
    agents::warm(kind, &first.path).await;
    assert_eq!(first.ask(kind, "a").await, "s1好");
    assert_eq!(first.ask(kind, "b").await, "s2好");
    assert_eq!(second.ask(kind, "b").await, "s1好");
    assert_eq!(first.params("initialize").len(), 1);
    assert_ne!(first.log()[0]["cwd"], second.log()[0]["cwd"]);
    agents::reset_pool(Some(kind)).await;
}

#[tokio::test]
async fn probes_and_model_lists_do_not_send_prompts_or_duplicate_session_creation() {
    let _guard = SERIAL.lock().await;
    let p = Peer::new("legacy");
    assert_eq!(agents::probe(Kind::Gemini, &p.path).await.unwrap(), "ready");
    assert_eq!(
        agents::models(Kind::Gemini, &p.path).await.unwrap()[0].id,
        "sample"
    );
    assert_eq!(p.params("session/new").len(), 2);
    assert!(p.params("session/prompt").is_empty());
    let launches: Vec<_> = p
        .log()
        .into_iter()
        .filter_map(|m| m.get("argv").cloned())
        .collect();
    assert_eq!(
        launches,
        vec![
            json!(["--acp"]),
            json!(["--experimental-acp"]),
            json!(["--experimental-acp"])
        ]
    );
    let p = Peer::new("normal");
    assert_eq!(
        agents::models(Kind::Codex, &p.path).await.unwrap()[0].efforts,
        ["low", "high"]
    );
    assert!(p.params("turn/start").is_empty());
}

#[tokio::test]
async fn antigravity_checks_readback_and_applies_family_before_thought_level() {
    let _guard = SERIAL.lock().await;
    let p = Peer::new("levels");
    p.ask(Kind::Antigravity, "family-high").await;
    let values: Vec<_> = p
        .params("session/set_config_option")
        .into_iter()
        .map(|v| v["value"].clone())
        .collect();
    assert_eq!(values, ["family-high", "family", "high"]);
    agents::reset_pool(Some(Kind::Antigravity)).await;
}

#[tokio::test]
async fn cancellation_and_exit_reclaim_the_slot_and_the_next_request_starts_clean() {
    let _guard = SERIAL.lock().await;
    for mode in ["wait", "exit"] {
        let p = Peer::new(mode);
        let kind = Kind::Opencode;
        let cancel = Arc::new(AtomicBool::new(false));
        let error = timeout(
            Duration::from_secs(6),
            agents::complete(kind, &p.path, request("m"), cancel.clone(), |_| {
                cancel.store(true, Ordering::Relaxed)
            }),
        )
        .await
        .unwrap()
        .unwrap_err();
        if mode == "wait" {
            assert!(error.to_string().contains("取消"));
        } else {
            assert!(error.to_string().contains("fixture disconnected"));
        }
        assert!(
            !agents::pool_status()
                .iter()
                .any(|s| s.kind == kind && (s.active != 0 || s.idle != 0))
        );
        fs::write(p.dir.path().join("mode"), "normal").unwrap();
        assert_eq!(p.ask(kind, "m").await, "s1好");
        assert_eq!(p.params("initialize").len(), 2);
        agents::reset_pool(Some(kind)).await;
    }
}

#[tokio::test]
async fn resetting_during_initialization_or_model_selection_cancels_before_the_prompt() {
    let _guard = SERIAL.lock().await;
    let kind = Kind::Kimi;
    for mode in ["stall-init", "stall-config"] {
        let peer = Peer::new(mode);
        let cancel = Arc::new(AtomicBool::new(false));
        let request = agents::complete(kind, &peer.path, request("sample"), cancel.clone(), |_| {});
        let reset = async {
            while !peer.dir.path().join("stalled").exists() {
                tokio::time::sleep(Duration::from_millis(15)).await;
            }
            agents::reset_pool(Some(kind)).await;
        };
        let (result, ()) = timeout(Duration::from_secs(6), async {
            tokio::join!(request, reset)
        })
        .await
        .unwrap();
        assert!(cancel.load(Ordering::Relaxed));
        assert!(result.unwrap_err().to_string().contains("取消"));
        assert!(peer.params("session/prompt").is_empty());
        assert!(
            !agents::pool_status()
                .iter()
                .any(|s| s.kind == kind && (s.active != 0 || s.idle != 0))
        );
        fs::write(peer.dir.path().join("mode"), "normal").unwrap();
        assert_eq!(peer.ask(kind, "sample").await, "s1好");
        agents::reset_pool(Some(kind)).await;
    }
}

#[tokio::test]
async fn claude_recycles_after_six_turns_and_host_shutdown_drains_all_clients() {
    let _guard = SERIAL.lock().await;
    let peer = Peer::new("normal");
    let kind = Kind::Claude;
    let launches = || {
        peer.log()
            .into_iter()
            .filter_map(|m| m.get("argv").cloned())
            .map(|args| {
                let args = args.as_array().unwrap();
                let value = |flag: &str| {
                    let i = args.iter().position(|arg| arg == flag).unwrap();
                    args[i + 1].as_str().unwrap().to_owned()
                };
                (
                    value("--model"),
                    PathBuf::from(value("--system-prompt-file")),
                )
            })
            .collect::<Vec<_>>()
    };
    for _ in 0..6 {
        peer.ask(kind, "one").await;
    }
    let first = launches();
    assert_eq!(first.len(), 1);
    assert!(!first[0].1.exists());
    peer.ask(kind, "one").await;
    peer.ask(kind, "two").await;
    let mut changed = request("two");
    changed.system = "different instructions";
    let result = timeout(
        Duration::from_secs(10),
        agents::complete(
            kind,
            &peer.path,
            changed,
            Arc::new(AtomicBool::new(false)),
            |_| {},
        ),
    )
    .await
    .unwrap()
    .unwrap();
    assert_eq!(result, "claude");
    let all = launches();
    assert_eq!(
        all.iter().map(|(m, _)| m.as_str()).collect::<Vec<_>>(),
        ["one", "one", "two", "two"]
    );
    assert_eq!(
        fs::read_to_string(&all[3].1).unwrap(),
        "different instructions"
    );
    let other = Peer::new("normal");
    assert_eq!(other.ask(Kind::Gemini, "sample").await, "s1好");
    let workspace = PathBuf::from(other.log()[0]["cwd"].as_str().unwrap());
    assert!(workspace.is_dir());
    assert!(agents::shutdown_pool(Duration::from_secs(5)).await);
    assert!(all.iter().all(|(_, file)| !file.exists()));
    assert!(!workspace.exists());
    assert!(agents::shutdown_pool(Duration::from_secs(1)).await);
}

#[tokio::test]
async fn a_delayed_eof_does_not_keep_scratch_files_past_the_quit_budget() {
    let _guard = SERIAL.lock().await;
    let peer = Peer::new("stall-close");
    assert_eq!(peer.ask(Kind::Claude, "sample").await, "claude");
    let launch = &peer.log()[0];
    let cwd = PathBuf::from(launch["cwd"].as_str().unwrap());
    let args = launch["argv"].as_array().unwrap();
    let flag = args
        .iter()
        .position(|v| v == "--system-prompt-file")
        .unwrap();
    let prompt = PathBuf::from(args[flag + 1].as_str().unwrap());
    assert!(prompt.is_file() && cwd.is_dir());
    let next = Peer::new("normal");
    // Poll shutdown first so we exercise admission while the old peer
    // deliberately holds its end of the pipe open.
    let (drained, listing) = tokio::join!(
        biased;
        agents::shutdown_pool(Duration::from_millis(150)),
        agents::models(Kind::Gemini, &next.path)
    );
    assert!(!drained);
    assert!(listing.unwrap_err().to_string().contains("取消"));
    assert!(!next.dir.path().join("wire.jsonl").exists());
    assert!(!prompt.exists() && !cwd.exists());
    assert_eq!(next.ask(Kind::Gemini, "sample").await, "s1好");
    assert!(agents::shutdown_pool(Duration::from_secs(1)).await);
}

#[tokio::test]
async fn shutdown_waits_for_active_workspaces_before_reporting_success() {
    let _guard = SERIAL.lock().await;
    let active = Peer::new("stall-prompt");
    let warming = Peer::new("stall-init");
    let listing = Peer::new("stall-init");
    let probing = Peer::new("stall-init");
    let cancel = Arc::new(AtomicBool::new(false));
    let ask = agents::complete(
        Kind::Claude,
        &active.path,
        request("sample"),
        cancel.clone(),
        |_| {},
    );
    let warm = agents::warm(Kind::Kimi, &warming.path);
    let models = agents::models(Kind::Gemini, &listing.path);
    let probe = agents::probe(Kind::Qwen, &probing.path);
    let quit = async {
        let peers = [&active, &warming, &listing, &probing];
        while peers.iter().any(|p| !p.dir.path().join("stalled").exists()) {
            tokio::time::sleep(Duration::from_millis(5)).await;
        }
        let mut files: Vec<PathBuf> = peers
            .iter()
            .map(|p| PathBuf::from(p.log()[0]["cwd"].as_str().unwrap()))
            .collect();
        let args = active.log()[0]["argv"].as_array().unwrap().clone();
        let i = args
            .iter()
            .position(|a| a == "--system-prompt-file")
            .unwrap();
        files.push(PathBuf::from(args[i + 1].as_str().unwrap()));
        assert!(files.iter().all(|p| p.exists()));
        let drained = agents::shutdown_pool(Duration::from_millis(150)).await;
        let remaining: Vec<_> = files
            .iter()
            .enumerate()
            .filter_map(|(i, p)| p.exists().then_some(i))
            .collect();
        assert!(
            drained && remaining.is_empty(),
            "drained={drained}, remaining={remaining:?}"
        );
    };
    let (answer, (), models, probe, ()) = timeout(Duration::from_secs(6), async {
        tokio::join!(ask, warm, models, probe, quit)
    })
    .await
    .unwrap();
    assert!(cancel.load(Ordering::Relaxed));
    assert!(answer.is_err() && models.is_err() && probe.is_err());
    // A later standalone invocation may reuse the same host runtime.
    let next = Peer::new("normal");
    assert_eq!(next.ask(Kind::Gemini, "sample").await, "s1好");
    assert!(agents::shutdown_pool(Duration::from_secs(1)).await);
}
