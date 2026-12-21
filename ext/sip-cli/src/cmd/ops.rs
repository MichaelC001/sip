/**
 * [INPUT]: sip_native::{APP_VERSION, capabilities, diagnostics, router, state::SipState}, content, resolver
 * [OUTPUT]: Off-runtime safe bridges (`run_capability_off_rt`, `run_rpc_off_rt`), `sip cap list/run`, `print_skill_doc`, deduplicated stdio `sip mcp` (40 official capabilities + `sip_fetch_content`), `sip rpc`, `sip doctor`
 * [POS]: Single-source-of-truth MCP ↔ CLI convergence layer for ext/sip-cli
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
use crate::content::{acquire_content_bundle, AcquireOpts};
use crate::exit::CliError;
use crate::output::Out;
use crate::resolver::resolve_target;
use clap::{Args, Subcommand};
use serde_json::{json, Value};
use sip_native::{capabilities, diagnostics, router, state::SipState};
use std::io::{BufRead, Write};
use std::sync::Arc;
use subcast_core::{ctx::NoopSink, settings};

#[derive(Args)]
pub struct McpArgs {
    /// Expose write capabilities in addition to read-only tools
    #[arg(long)]
    pub write: bool,
}

#[derive(Args)]
pub struct RpcArgs {
    /// Sip native route, e.g. `/capabilities/list` or `/media/shows`
    pub route: String,
    /// Optional JSON request body
    pub body: Option<String>,
}

#[derive(Subcommand)]
pub enum CapCommand {
    /// List all 40 official Sip MCP/CLI capabilities
    List {
        /// Show read-only capabilities only
        #[arg(long)]
        read_only: bool,
        /// Show write capabilities only
        #[arg(long)]
        write_only: bool,
    },
    /// Execute any capability directly by name (zero drift with MCP)
    Run {
        /// Capability name, e.g. `sip_get_daily_briefing` or `sip_export_epub`
        name: String,
        /// Optional JSON arguments object
        args: Option<String>,
    },
}

#[derive(Args)]
pub struct DoctorArgs {}

/// Executes `capabilities::execute_capability` on a dedicated OS thread so nested
/// `state.rt.block_on(...)` inside `mcp_handlers.rs` never panics inside a Tokio worker.
pub async fn run_capability_off_rt(
    state: &Arc<SipState>,
    name: &str,
    args: Value,
    allow_write: bool,
) -> Result<Value, CliError> {
    let st = Arc::clone(state);
    let cap_name = name.to_string();
    let (tx, rx) = tokio::sync::oneshot::channel();
    std::thread::spawn(move || {
        let res = capabilities::execute_capability(&st, &cap_name, &args, allow_write);
        let _ = tx.send(res);
    });
    match rx.await {
        Ok(Ok(val)) => Ok(val),
        Ok(Err(e)) => Err(CliError::from_anyhow(e)),
        Err(_) => Err(CliError::new(crate::exit::ERR, "runtime", "capability worker thread exited unexpectedly")),
    }
}

/// Executes `router::dispatch` on a dedicated OS thread so nested `state.rt.block_on(...)` never panics.
pub async fn run_rpc_off_rt(route: String, body: String) -> Result<Value, CliError> {
    let (tx, rx) = tokio::sync::oneshot::channel();
    std::thread::spawn(move || {
        let res = router::dispatch(&route, &body);
        let _ = tx.send(res);
    });
    match rx.await {
        Ok(Ok(raw)) => Ok(serde_json::from_str(&raw).unwrap_or(Value::String(raw))),
        Ok(Err(e)) => Err(CliError::from_anyhow(e)),
        Err(_) => Err(CliError::new(crate::exit::ERR, "runtime", "rpc worker thread exited unexpectedly")),
    }
}

pub fn run_doctor(state: &Arc<SipState>, _args: DoctorArgs, out: Out) -> Result<(), CliError> {
    let report = diagnostics::run_diagnostics(state);
    let ai_ready = settings::resolve_chat_provider(&state.subcast, None, None)
        .map(|r| settings::provider_ready(&r))
        .unwrap_or(false);
    let ai_model = settings::resolve_chat_provider(&state.subcast, None, None)
        .map(|r| r.provider.model)
        .unwrap_or_default();
    let shows_count = subcast_core::db::list_shows(&state.subcast.db.lock())
        .map(|s| s.len())
        .unwrap_or(0);
    let cap_count = capabilities::all_capabilities().len();
    let payload = json!({
        "version": sip_native::APP_VERSION,
        "dataDir": state.data_dir,
        "headless": sip_native::state::is_headless_cli_mode(),
        "aiReady": ai_ready,
        "aiModel": ai_model,
        "showsCount": shows_count,
        "capabilitiesCount": cap_count,
        "diagnostics": report,
    });
    out.ok(&payload, || {
        println!("Sip CLI v{}", sip_native::APP_VERSION);
        println!("  dataDir      : {}", state.data_dir.display());
        println!("  shows        : {shows_count}");
        println!("  capabilities : {cap_count}");
        println!(
            "  AI           : {} {}",
            if ai_ready { "ready" } else { "not configured" },
            if ai_model.is_empty() { "" } else { &ai_model }
        );
        println!("\n{}", diagnostics::format_diagnostics_markdown(&report));
    });
    Ok(())
}

pub async fn run_rpc(args: RpcArgs, out: Out) -> Result<(), CliError> {
    let body = args.body.unwrap_or_else(|| "{}".to_string());
    let val = run_rpc_off_rt(args.route, body).await?;
    out.ok(&val, || println!("{}", serde_json::to_string_pretty(&val).unwrap_or_default()));
    Ok(())
}

pub async fn run_cap(
    state: &Arc<SipState>,
    cmd: CapCommand,
    out: Out,
) -> Result<(), CliError> {
    match cmd {
        CapCommand::List { read_only, write_only } => {
            let catalog = capabilities::capabilities_catalog_json();
            let mut items: Vec<Value> = catalog["capabilities"]
                .as_array()
                .cloned()
                .unwrap_or_default();
            if read_only {
                items.retain(|c| c["access"].as_str() == Some("read"));
            } else if write_only {
                items.retain(|c| c["access"].as_str() == Some("write"));
            }
            let payload = json!({ "count": items.len(), "capabilities": items });
            out.ok(&payload, || {
                for c in &items {
                    let acc = c["access"].as_str().unwrap_or("?");
                    let name = c["name"].as_str().unwrap_or("");
                    let title = c["title"].as_str().unwrap_or("");
                    println!("[{acc:<5}]  {name:<30}  {title}");
                }
                eprintln!("── {} capabilities (100% synced with Sip MCP) ──", items.len());
            });
            Ok(())
        }
        CapCommand::Run { name, args } => {
            let parsed: Value = match args.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
                Some(raw) => serde_json::from_str(raw)
                    .map_err(|e| CliError::usage(format!("JSON 参数解析失败：{e}")))?,
                None => json!({}),
            };
            let val = run_capability_off_rt(state, &name, parsed, true).await?;
            out.ok(&val, || println!("{}", serde_json::to_string_pretty(&val).unwrap_or_default()));
            Ok(())
        }
    }
}

pub fn print_skill_doc(format: &str) {
    match format.trim().to_ascii_lowercase().as_str() {
        "compact" => {
            println!(
                r#"# Sip CLI Quick Guide
Fast native omnichannel knowledge hub (`sip`, headless, `--json` supported on every command).
- Search local + live: `sip search "<q>" --on local,reddit,hn,youtube,bilibili,github,bluesky,podcast,ted,wechat,blogs --kind all|posts|videos|channels --sort relevance|latest|top`
- One-shot research: `sip research "<topic>" --on local,reddit,hn,youtube [--clip]`
- Fetch subtitles/text/thread: `sip fetch "<Show:latest | URL | ID | ->" [--raw] [--no-enrich]`
- Summarize (streaming): `sip summarize "<target>" --style concise|deep|bullets|timeline [--cached]`
- Ask library/target: `sip ask "<target>" "<q>"` or `sip ask --library "<q>"`
- Clip & triage: `sip clip <url...> [--tags a,b] [--note "..."] [--folder] [--archive] [--summarize]` / `sip mark <ids...> [--read] [--bookmark] [--labels a,b] [--triage inbox|later|archive]`
- Subscriptions: `sip sub <list|preview|add|remove|refresh|packs|pack-install|folder|edit|import-opml|export-opml>`
- Publishing: `sip epub <ids/urls...> [--title "..."] [--kindle]` / `sip digest [--source recommend|unread|briefing] [--kindle] [--obsidian]` / `sip export <caption|highlights|obsidian|kindle|anki|opml|vocab-csv|backup-zip>`
- Learning: `sip recommend` / `sip vocab <list|due|rate|lookup|add|delete>` / `sip highlight <list|add|edit|delete>` / `sip books <list|search|detail|download|import|note>` / `sip ep <show|update>`
- Full parity: `sip cap list` / `sip cap run <name> '<json>'` / `sip mcp [--write]` / `sip rpc <route> '<json>'`"#
            );
        }
        _ => {
            println!(
                r#"---
name: sip-cli
description: Lightning-fast native CLI for Sip (细品) — search, fetch, summarize, clip, subscribe, publish EPUB/Kindle digests, and query personal knowledge across podcasts, YouTube, Bilibili, Reddit, HN, GitHub, Bluesky, X, WeChat, RSS, Obsidian, WeRead, and ebooks.
---

# Sip CLI (`sip`)

Always prefer `--json` when parsing output programmatically. All commands run in headless mode with zero port conflicts against the running desktop app.

## Core Workflows

### 1. Discover & Search Across Every Platform
```bash
sip search "AI Agent" --on local --sort latest --limit 10 --json
sip search "Rust" --on reddit --sort latest --sub rust --limit 8 --json
sip search "Claude Code" --on youtube --kind videos --limit 5 --json
sip search "Karpathy" --on youtube --kind channels --sub-top 1
sip search "MCP" --on hn,github,bluesky --sort latest --limit 5 --json
sip discover blogs "AI" --limit 10
sip research "MCP protocol" --on local,hn,github,youtube --clip
```

### 2. Fetch & Grounded Summarization (Subtitles/Original Text First)
```bash
sip fetch "Lex Fridman:latest" --json
sip summarize "Lex Fridman:latest" --style concise|deep|bullets|timeline
sip ask "Lex Fridman:latest" "What is Plan A?"
sip ask --library "What have I read about AI alignment?"
```

### 3. Subscriptions, Clipping & Inbox Triage
```bash
sip clip "https://example.com/article" --tags "ai,essay" --folder --summarize
sip sub list --kind all --json
sip sub add "https://lexfridman.com/feed/podcast/"
sip sub remove "Lex Fridman Podcast"
sip sub folder create "AI Research"
sip mark <article-id> --read --bookmark --labels "ai" --triage later
sip ep update "Lex Fridman:latest" --watched --favorite --progress 12:30
```

### 4. Publish, Sync & Learn
```bash
sip recommend --limit 10 --json
sip digest --source recommend --limit 8 --title "Morning Digest" --kindle
sip epub <art_id_1> "https://example.com/post" --title "Weekend Pack"
sip export obsidian --query "has:highlights"
sip export backup-zip
sip vocab due --limit 20 --json
sip vocab rate <vocab-id> 3
sip books search "Gödel" --source all
sip books download <id> --source gutenberg --kindle
```

### 5. Direct MCP Capability Parity (40 Tools, Zero Drift)
```bash
sip cap list --json
sip cap run sip_get_daily_briefing '{{"force": false}}'
sip mcp --write
```
"#
            );
        }
    }
}

/// Complementary CLI-only tool exposed alongside the 40 official `capabilities.rs` tools.
fn extra_cli_mcp_tools() -> Vec<Value> {
    vec![json!({
        "name": "sip_fetch_content",
        "title": "Fetch Content Bundle",
        "description": "CLI fast content waterfall returning subtitles/original text/Reddit thread enriched with notes, deep-read, guides, comments, and user highlights.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "target": { "type": "string", "description": "Episode (`Show:latest`, ID), Reddit/HN/social/web URL, article ID, or book ID" },
                "no_enrich": { "type": "boolean", "default": false }
            },
            "required": ["target"]
        }
    })]
}

pub async fn run_mcp(state: &Arc<SipState>, args: McpArgs) -> Result<(), CliError> {
    let stdin = std::io::stdin();

    for line in stdin.lock().lines() {
        let Ok(line) = line else { break };
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        let Ok(req) = serde_json::from_str::<Value>(trimmed) else {
            continue;
        };
        let id = req.get("id").cloned();
        let method = req["method"].as_str().unwrap_or("");
        let params = &req["params"];

        let response = match method {
            "initialize" => Some(json!({
                "jsonrpc": "2.0",
                "id": id,
                "result": {
                    "protocolVersion": "2025-03-26",
                    "serverInfo": {
                        "name": "sip-cli",
                        "version": sip_native::APP_VERSION,
                    },
                    "capabilities": { "tools": {} }
                }
            })),
            "notifications/initialized" | "notifications/cancelled" => None,
            "ping" => Some(json!({ "jsonrpc": "2.0", "id": id, "result": {} })),
            "tools/list" => {
                let mut tools = capabilities::mcp_tools_schema(args.write)
                    .as_array()
                    .cloned()
                    .unwrap_or_default();
                tools.extend(extra_cli_mcp_tools());
                Some(json!({
                    "jsonrpc": "2.0",
                    "id": id,
                    "result": { "tools": tools }
                }))
            }
            "tools/call" => {
                let name = params["name"].as_str().unwrap_or("");
                let arguments = params.get("arguments").cloned().unwrap_or_else(|| json!({}));
                let call_res: Result<Value, String> = match name {
                    "sip_fetch_content" => {
                        let target = arguments["target"].as_str().unwrap_or("");
                        let no_enrich = arguments["no_enrich"].as_bool().unwrap_or(false);
                        match resolve_target(state, target, false, true).await {
                            Ok(r) => {
                                let sink: Arc<dyn subcast_core::ctx::ProgressSink> = Arc::new(NoopSink);
                                acquire_content_bundle(
                                    state,
                                    &r,
                                    &AcquireOpts { no_enrich, ..Default::default() },
                                    &sink,
                                )
                                .await
                                .and_then(|b| serde_json::to_value(b).map_err(Into::into))
                                .map_err(|e| e.message)
                            }
                            Err(e) => Err(e.message),
                        }
                    }
                    _ => run_capability_off_rt(state, name, arguments, args.write)
                        .await
                        .map_err(|e| e.message),
                };

                match call_res {
                    Ok(val) => Some(json!({
                        "jsonrpc": "2.0",
                        "id": id,
                        "result": {
                            "content": [{ "type": "text", "text": serde_json::to_string_pretty(&val).unwrap_or_default() }],
                            "structuredContent": val
                        }
                    })),
                    Err(msg) => Some(json!({
                        "jsonrpc": "2.0",
                        "id": id,
                        "result": {
                            "isError": true,
                            "content": [{ "type": "text", "text": msg }]
                        }
                    })),
                }
            }
            _ => Some(json!({
                "jsonrpc": "2.0",
                "id": id,
                "error": { "code": -32601, "message": format!("Method not found: {method}") }
            })),
        };

        if let Some(resp) = response {
            if let Ok(serialized) = serde_json::to_string(&resp) {
                let mut stdout = std::io::stdout().lock();
                let _ = writeln!(stdout, "{serialized}");
                let _ = stdout.flush();
            }
        }
    }
    Ok(())
}
