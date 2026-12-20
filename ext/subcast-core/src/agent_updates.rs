//! [INPUT] OAR release plans, the selected executable and Sip's HTTP client.
//! [OUTPUT] Available Agent updates and the result of an explicit upgrade.
//! [POS] Sip owns caching, user consent, local write policy and version rechecks.
//! [PROTOCOL] Keep this header and the subcast-core index in sync.
use crate::agents::{self, Kind};
use anyhow::{Result, anyhow};
pub use oar::local::maintenance::{
    HomebrewKeg, ReleaseSource, compare_versions, homebrew_owner, is_codex_desktop_bundle,
    is_dsh_desktop_bundle, winget_upgrade,
};
use oar::local::{Agent, maintenance::Upgrade};
use once_cell::sync::Lazy;
use regex::Regex;
use serde::Serialize;
use serde_json::Value;
use std::cmp::Ordering;
use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};
use tokio::sync::{Mutex, Semaphore};

const RELEASE_CACHE_TTL: Duration = Duration::from_secs(3600);
const HTTP_TIMEOUT: Duration = Duration::from_secs(10);
const UPDATER_TIMEOUT: Duration = Duration::from_secs(15 * 60);
const MAX_OUTPUT_BYTES: usize = 64 * 1024;
const UNANSWERABLE_PROMPT: &str = "Install anyways?";

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct UpdatePlan {
    pub runnable: bool,
    pub args: Vec<String>,
    pub command: String,
    pub url: Option<String>,
    pub message: Option<String>,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct AgentCliUpdateInfo {
    pub id: String,
    pub kind: Kind,
    pub name: &'static str,
    pub installed_version: String,
    pub latest_version: String,
    pub runnable: bool,
    pub command: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub url: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub message: Option<String>,
    pub binary_path: String,
    pub real_path: String,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct AgentCliUpdateRunResult {
    pub ok: bool,
    pub kind: Kind,
    pub installed_version: Option<String>,
    pub latest_version: Option<String>,
    pub command: String,
    pub output: String,
}

struct Versions {
    checked: Instant,
    values: HashMap<ReleaseSource, String>,
}

impl Versions {
    fn read(source: &ReleaseSource, doc: &Value) -> Option<Self> {
        // Keep only the version strings. Release documents can include full
        // release notes, asset inventories and unrelated agents.
        let values = if matches!(source, ReleaseSource::AcpRegistry { .. }) {
            Kind::ALL
                .into_iter()
                .map(|kind| ReleaseSource::AcpRegistry { id: kind.id() })
                .filter_map(|feed| Some((feed.clone(), feed.version(doc)?)))
                .collect()
        } else {
            HashMap::from([(source.clone(), source.version(doc)?)])
        };
        (!values.is_empty()).then(|| Self {
            checked: Instant::now(),
            values,
        })
    }
}

type CachedFeed = std::sync::Arc<Mutex<Option<Versions>>>;

// All agents using the ACP registry share one request. Unrelated feeds can
// still run concurrently. Never hold the map lock across HTTP or CLI calls.
static RELEASE_CACHE: Lazy<parking_lot::Mutex<HashMap<String, CachedFeed>>> = Lazy::new(Default::default);
static UPDATE_SEMAPHORE: Lazy<Semaphore> = Lazy::new(|| Semaphore::new(2));
static IN_FLIGHT_UPDATES: Lazy<parking_lot::Mutex<HashSet<Kind>>> = Lazy::new(Default::default);

struct InFlightGuard(Kind);
impl Drop for InFlightGuard {
    fn drop(&mut self) {
        IN_FLIGHT_UPDATES.lock().remove(&self.0);
    }
}

pub fn parse_cli_version(kind: Kind, raw: &str) -> Option<String> {
    Agent::from(kind).parse_version(raw)
}

pub fn release_source(kind: Kind, installed: &str, real_path: &str) -> ReleaseSource {
    Agent::from(kind).maintenance(installed, real_path).source
}

fn is_unwritable_dir(real_path: &str) -> bool {
    let path = Path::new(real_path);
    let Some(dir) = path.parent() else {
        return false;
    };
    let Ok(meta) = std::fs::metadata(dir) else {
        return false;
    };
    if meta.permissions().readonly() {
        return true;
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        let mode = meta.mode();
        // World-writable or sticky? Still might be writable; check owner/other bits conservatively.
        // Without calling libc geteuid, inspect `id -u`? Better: avoid spawning subprocesses;
        // only flag clearly root/read-only dirs when write bits are absent for group/other and dir is in /usr or /opt.
        let p = dir.to_string_lossy();
        let in_system = p.starts_with("/usr/") && !p.starts_with("/usr/local/");
        let owner_only = (mode & 0o022) == 0;
        let owned_by_root = meta.uid() == 0;
        if owned_by_root && owner_only && in_system {
            return true;
        }
    }
    false
}

fn self_plan(exe: &str, args: &[&str]) -> UpdatePlan {
    let command = format!("{exe} {}", args.join(" "));
    UpdatePlan {
        runnable: true,
        args: args.iter().map(|s| (*s).to_string()).collect(),
        command,
        url: None,
        message: None,
    }
}

pub fn update_plan(kind: Kind, installed: &str, real_path: &str, exe: &str) -> UpdatePlan {
    let upgrade = Agent::from(kind).maintenance(installed, real_path).upgrade;
    plan_for(kind, real_path, exe, upgrade)
}

fn plan_for(kind: Kind, real_path: &str, exe: &str, upgrade: Upgrade) -> UpdatePlan {
    let mut plan = match upgrade {
        Upgrade::Invoke(args) => self_plan(exe, args),
        Upgrade::Manual(command) => UpdatePlan {
            runnable: false,
            args: Vec::new(),
            command,
            url: None,
            message: None,
        },
        Upgrade::Desktop { product, url } => UpdatePlan {
            runnable: false,
            args: Vec::new(),
            command: format!("通过 {product} 桌面应用更新"),
            url: Some(url.into()),
            message: None,
        },
    };

    if plan.runnable && kind != Kind::Copilot && is_unwritable_dir(real_path) {
        let dir = Path::new(real_path)
            .parent()
            .map(|d| d.display().to_string())
            .unwrap_or_else(|| real_path.to_string());
        let msg = format!(
            "{} 所在目录（{dir}）没有写入权限，请在终端使用管理员权限或原包管理器升级。",
            agents::display(kind)
        );
        plan.runnable = false;
        plan.args.clear();
        plan.message = Some(msg);
    }
    plan
}

// ── Release Feed Fetchers ────────────────────────────────────────────────────

fn feed_key(source: &ReleaseSource, binary: &Path) -> Option<String> {
    source
        .url()
        .or_else(|| source.check_args().map(|_| format!("cli:{}", binary.display())))
}

async fn fetch_json_timeout(url: &str) -> Result<Value> {
    let res = crate::net::client()
        .get(url)
        .header("Accept", "application/json")
        .header("User-Agent", format!("Sip/{}", env!("CARGO_PKG_VERSION")))
        .timeout(HTTP_TIMEOUT)
        .send()
        .await
        .map_err(crate::net::describe)?;
    if !res.status().is_success() {
        return Err(anyhow!("{url} HTTP {}", res.status()));
    }
    res.json::<Value>().await.map_err(crate::net::describe)
}

async fn fetch_release_version(source: &ReleaseSource, binary: &Path, force: bool) -> Option<String> {
    let started = Instant::now();
    let key = feed_key(source, binary)?;
    let slot = RELEASE_CACHE.lock().entry(key.clone()).or_default().clone();
    let mut cached = slot.lock().await;
    if let Some(versions) = cached.as_ref()
        && (versions.checked >= started || (!force && versions.checked.elapsed() < RELEASE_CACHE_TTL))
    {
        return versions.values.get(source).cloned();
    }
    let doc = if let Some(args) = source.check_args() {
        let (_, output) = agents::run_cli(binary, args, HTTP_TIMEOUT.as_secs()).await.ok()?;
        // Accept trailing diagnostics after the native version document.
        serde_json::Deserializer::from_str(&output)
            .into_iter::<Value>()
            .next()?
            .ok()?
    } else {
        fetch_json_timeout(&key).await.ok()?
    };
    let versions = Versions::read(source, &doc)?;
    cached.insert(versions).values.get(source).cloned()
}

// ── Public Check API ─────────────────────────────────────────────────────────

pub async fn check_all_updates(force: bool) -> Vec<AgentCliUpdateInfo> {
    let found = agents::detect().await;
    let jobs = found.into_iter().map(|f| async move {
        let installed = parse_cli_version(f.kind, &f.version)?;
        let bin_path = PathBuf::from(&f.path);
        let real_path = std::fs::canonicalize(&bin_path)
            .unwrap_or_else(|_| bin_path.clone())
            .to_string_lossy()
            .into_owned();
        let release = Agent::from(f.kind).maintenance(&installed, &real_path);
        let raw_latest = fetch_release_version(&release.source, &bin_path, force).await?;
        let latest = parse_cli_version(f.kind, &raw_latest)?;
        if compare_versions(&installed, &latest) != Ordering::Less {
            return None;
        }
        let exe_name = bin_path
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or(f.kind.exe());
        let plan = plan_for(f.kind, &real_path, exe_name, release.upgrade);
        Some(AgentCliUpdateInfo {
            id: format!("cli-{}", f.kind.id()),
            kind: f.kind,
            name: agents::display(f.kind),
            installed_version: installed,
            latest_version: latest,
            runnable: plan.runnable,
            command: plan.command,
            url: plan.url,
            message: plan.message,
            binary_path: f.path,
            real_path,
        })
    });
    futures_util::future::join_all(jobs)
        .await
        .into_iter()
        .flatten()
        .collect()
}

// ── Safe Updater Execution ───────────────────────────────────────────────────

static ANSI_RE: Lazy<Regex> = Lazy::new(|| {
    Regex::new(r"\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b\][^\x07]*\x07|\x1b[@-Z\\-_]").expect("valid ansi regex")
});
static BACK_TO_START_RE: Lazy<Regex> =
    Lazy::new(|| Regex::new(r"\x1b\[\d{3,}D").expect("valid cursor regex"));

/// Cleans ANSI escape codes and terminal spinner redraws (`\r` / large cursor-left moves).
pub fn plain_updater_output(raw: &str) -> String {
    let rewritten = BACK_TO_START_RE.replace_all(raw, "\r");
    let mut lines: Vec<String> = Vec::new();
    for line in rewritten.split('\n') {
        let stripped = ANSI_RE.replace_all(line, "");
        let last_frame = stripped
            .split('\r')
            .rev()
            .find(|s| !s.trim().is_empty())
            .unwrap_or("")
            .trim_end();
        if !last_frame.is_empty() {
            lines.push(last_frame.to_string());
        }
    }
    lines.join("\n").trim().to_string()
}

/// Self-update is explicit. Leave the vendor's own update setting intact.
async fn run_updater(path: &Path, plan: &UpdatePlan) -> Result<(bool, String)> {
    let result = oar::local::run_command(
        path,
        &agents::command_env(),
        dirs::home_dir().as_deref(),
        plan.args.iter().cloned(),
        UPDATER_TIMEOUT,
        Some(UNANSWERABLE_PROMPT),
    )
    .await
    .map_err(|e| anyhow!("无法启动升级命令 `{}`：{e}", plan.command))?;
    let start = result.output.len().saturating_sub(MAX_OUTPUT_BYTES);
    let output = &result.output[result.output.ceil_char_boundary(start)..];
    let mut cleaned = plain_updater_output(output);
    let reason = if result.prompted {
        Some("更新程序弹出了交互式确认（Install anyways?），无法在后台自动应答，请在终端手动执行升级命令。")
    } else if result.timed_out {
        Some("更新超过 15 分钟未完成，已自动中止。")
    } else {
        None
    };
    if let Some(reason) = reason {
        cleaned = format!("{reason}\n\n{cleaned}").trim_end().to_owned();
    }
    Ok((result.success, cleaned))
}

pub async fn run_update(kind: Kind) -> Result<AgentCliUpdateRunResult> {
    if !IN_FLIGHT_UPDATES.lock().insert(kind) {
        return Err(anyhow!("{} 正在更新中，请稍候…", agents::display(kind)));
    }
    let _in_flight = InFlightGuard(kind);
    let _permit = UPDATE_SEMAPHORE
        .acquire()
        .await
        .map_err(|_| anyhow!("更新队列不可用"))?;

    let bin_path =
        agents::path_of(kind).ok_or_else(|| anyhow!("未找到 {} 可执行文件", agents::display(kind)))?;
    let real_path = std::fs::canonicalize(&bin_path)
        .unwrap_or_else(|_| bin_path.clone())
        .to_string_lossy()
        .into_owned();
    let installed_before_raw = agents::version_output(&bin_path, 8).await;
    let installed_before = parse_cli_version(kind, &installed_before_raw).unwrap_or_default();
    let exe_name = bin_path
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or(kind.exe());
    let release = Agent::from(kind).maintenance(&installed_before, &real_path);
    let plan = plan_for(kind, &real_path, exe_name, release.upgrade);
    if !plan.runnable {
        return Err(anyhow!(
            "{}",
            plan.message
                .unwrap_or_else(|| format!("请手动执行升级命令：{}", plan.command))
        ));
    }
    let latest = fetch_release_version(&release.source, &bin_path, false)
        .await
        .and_then(|raw| parse_cli_version(kind, &raw));

    // Close warm idle processes for this CLI before replacing its binary.
    let _ = agents::reset_pool(Some(kind)).await;

    let (completed, mut cleaned) = run_updater(&bin_path, &plan).await?;

    // Re-probe the installed version after the updater exits.
    let re_bin = agents::path_of(kind).unwrap_or_else(|| bin_path.clone());
    let after_raw = agents::version_output(&re_bin, 8).await;
    let installed_after = parse_cli_version(kind, &after_raw);

    let ok = match (&installed_after, &latest) {
        (Some(after), Some(lat)) => compare_versions(after, lat) != Ordering::Less,
        _ => completed,
    };

    if ok {
        if let Some(key) = feed_key(&release.source, &bin_path) {
            RELEASE_CACHE.lock().remove(&key);
        }
    } else if installed_after.as_deref() == Some(installed_before.as_str()) && !installed_before.is_empty() {
        let loc = if real_path == bin_path.to_string_lossy() {
            bin_path.display().to_string()
        } else {
            format!("{} ({real_path})", bin_path.display())
        };
        let note = format!(
            "版本核验未变化：当前读取的 {loc} 仍为 {installed_before}。如果终端里已升级，可能是 PATH 存在多个副本。"
        );
        cleaned = if cleaned.is_empty() {
            note
        } else {
            format!("{cleaned}\n\n{note}")
        };
    }

    if !ok && cleaned.is_empty() {
        cleaned = "更新命令未输出任何错误信息。".to_string();
    }

    Ok(AgentCliUpdateRunResult {
        ok,
        kind,
        installed_version: installed_after,
        latest_version: latest,
        command: plan.command,
        output: cleaned,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[cfg(unix)]
    #[tokio::test]
    async fn updater_stops_at_a_split_prompt_and_trims_on_a_utf8_boundary() {
        use std::os::unix::fs::PermissionsExt;
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("mock update");
        std::fs::write(
            &path,
            r#"#!/usr/bin/env python3
import sys, time
if sys.argv[1] == "prompt":
    print("正在检查", flush=True)
    print("Install any", end="", file=sys.stderr, flush=True)
    time.sleep(0.05)
    print("ways?", end="", file=sys.stderr, flush=True)
    time.sleep(10)
else:
    print("好" * 26001)
    print("完成")
"#,
        )
        .unwrap();
        std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o700)).unwrap();
        let (ok, output) = tokio::time::timeout(
            Duration::from_secs(5),
            run_updater(&path, &self_plan("mock", &["prompt"])),
        )
        .await
        .unwrap()
        .unwrap();
        assert!(!ok && output.contains("交互式确认") && output.contains("正在检查"));
        let (ok, output) = run_updater(&path, &self_plan("mock", &["finish"])).await.unwrap();
        assert!(ok && output.ends_with("完成"));
        assert!(output.starts_with('好') && !output.contains('�'));
        assert!(output.len() <= MAX_OUTPUT_BYTES);
    }

    #[test]
    fn registry_queries_share_the_feed_but_return_the_requested_version() {
        let cursor = release_source(Kind::Cursor, "1.2.3", "/bin/cursor-agent");
        let droid = release_source(Kind::Droid, "1.2.3", "/bin/droid");
        assert_eq!(cursor.url(), droid.url());
        let versions = Versions::read(
            &cursor,
            &serde_json::json!({
                "agents": [
                    {"id":"cursor","version":"2.1.0"},
                    {"id":"droid","version":"1.2.4"},
                    {"id":"unrelated","version":"1.0.0"}
                ]
            }),
        )
        .unwrap();
        assert_eq!(versions.values.len(), 2);
        assert_eq!(versions.values[&cursor], "2.1.0");
        assert_eq!(versions.values[&droid], "1.2.4");
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn native_update_checks_coalesce_and_allow_a_forced_refresh() {
        use std::os::unix::fs::PermissionsExt;
        let dir = tempfile::tempdir().unwrap();
        let exe = dir.path().join("grok");
        std::fs::write(
            &exe,
            r#"#!/bin/sh
[ "$*" = "update --check --json" ] || exit 1
echo hit >> "$0.count"
echo '{"latestVersion":"2.0.0"}'
echo 'update diagnostic' >&2
"#,
        )
        .unwrap();
        std::fs::set_permissions(&exe, std::fs::Permissions::from_mode(0o700)).unwrap();
        let source = ReleaseSource::GrokCheck;
        let read = |force| fetch_release_version(&source, &exe, force);
        let (first, second) = tokio::join!(read(true), read(true));
        assert_eq!(first.as_deref(), Some("2.0.0"));
        assert_eq!(first, second);
        assert_eq!(read(false).await, first);
        assert_eq!(read(true).await, first);
        assert_eq!(
            std::fs::read_to_string(exe.with_extension("count")).unwrap(),
            "hit\nhit\n"
        );
    }

    #[test]
    fn parses_and_compares_semver_and_cursor_calendar_versions() {
        assert_eq!(parse_cli_version(Kind::Claude, "claude 1.2.3 (Claude Code)"), Some("1.2.3".into()));
        assert_eq!(parse_cli_version(Kind::Codex, "codex-cli v0.126.0"), Some("0.126.0".into()));
        assert_eq!(
            parse_cli_version(Kind::Cursor, "2026.10.21-abcdef1"),
            Some("2026.10.21".into())
        );
        assert_eq!(
            parse_cli_version(Kind::Cursor, "2.1.0-beta.1"),
            Some("2.1.0-beta.1".into())
        );
        assert_eq!(compare_versions("1.2.3", "1.2.4"), Ordering::Less);
        assert_eq!(compare_versions("2.0.0-alpha.1", "2.0.0"), Ordering::Less);
        assert_eq!(compare_versions("2.0.0", "2.0.0"), Ordering::Equal);
        assert_eq!(compare_versions("0.126.0", "0.125.9"), Ordering::Greater);
    }

    #[test]
    fn detects_homebrew_winget_and_desktop_bundles() {
        assert_eq!(
            homebrew_owner("/opt/homebrew/Caskroom/claude-code/1.2.0/claude"),
            Some(HomebrewKeg { keg: "claude-code".into(), cask: true })
        );
        assert_eq!(
            homebrew_owner("/opt/homebrew/Cellar/qwen-code/0.21.0/bin/qwen"),
            Some(HomebrewKeg { keg: "qwen-code".into(), cask: false })
        );
        assert_eq!(
            winget_upgrade(
                r"C:\Users\me\AppData\Local\Microsoft\WinGet\Packages\OpenAI.Codex_123\codex.exe",
                "OpenAI.Codex"
            ),
            Some("winget upgrade --id OpenAI.Codex -e".into())
        );
        assert!(is_codex_desktop_bundle("/Applications/Codex.app/Contents/Resources/codex"));
        assert!(is_dsh_desktop_bundle(
            "/Applications/DeepSeek Harness.app/Contents/Resources/runtime/cli/dsh"
        ));
    }

    #[test]
    fn strips_ansi_and_spinner_frames() {
        let raw = "\x1b[32m⠋ Downloading\r⠙ Downloading\r✓ Updated to 1.2.3\x1b[0m\n\x1b[999DDone\n";
        assert_eq!(plain_updater_output(raw), "✓ Updated to 1.2.3\nDone");
    }

    #[test]
    fn builds_accurate_per_kind_update_plans() {
        let brew_claude = update_plan(
            Kind::Claude,
            "1.0.0",
            "/opt/homebrew/Caskroom/claude-code/1.0.0/claude",
            "claude",
        );
        assert!(!brew_claude.runnable);
        assert_eq!(brew_claude.command, "brew upgrade --cask claude-code");

        let native_claude = update_plan(Kind::Claude, "1.0.0", "/Users/me/.local/bin/claude", "claude");
        assert!(native_claude.runnable);
        assert_eq!(native_claude.args, vec!["update"]);

        let old_codex = update_plan(Kind::Codex, "0.120.0", "/opt/npm/node_modules/@openai/codex/bin/codex", "codex");
        assert!(!old_codex.runnable);
        assert_eq!(old_codex.command, "npm install -g @openai/codex@latest");

        let new_codex = update_plan(Kind::Codex, "0.126.0", "/Users/me/.local/bin/codex", "codex");
        assert!(new_codex.runnable);

        let app_codex = update_plan(Kind::Codex, "0.130.0", "/Applications/Codex.app/Contents/Resources/codex", "codex");
        assert!(!app_codex.runnable);
        assert_eq!(app_codex.url.as_deref(), Some("https://chatgpt.com/codex"));

        let old_qwen = update_plan(Kind::Qwen, "0.19.0", "/Users/me/.local/bin/qwen", "qwen");
        assert!(!old_qwen.runnable);
        let new_qwen = update_plan(Kind::Qwen, "0.20.0", "/Users/me/.local/bin/qwen", "qwen");
        assert!(new_qwen.runnable);

        let old_kimi = update_plan(Kind::Kimi, "1.9.0", "/Users/me/.local/bin/kimi", "kimi");
        assert!(!old_kimi.runnable);
        let new_kimi = update_plan(Kind::Kimi, "2.0.1", "/Users/me/.local/bin/kimi", "kimi");
        assert!(new_kimi.runnable);
        assert_eq!(new_kimi.args, vec!["update", "--yes"]);

        assert!(!update_plan(Kind::Auggie, "1.0.0", "/Users/me/.local/bin/auggie", "auggie").runnable);
        assert!(!update_plan(Kind::Hermes, "0.23.0", "/Users/me/.local/bin/hermes", "hermes").runnable);
        assert!(!update_plan(Kind::Devin, "1.0.0", "/Users/me/.local/bin/devin", "devin").runnable);

        let brew_mimo = update_plan(
            Kind::Mimo,
            "1.0.0",
            "/opt/homebrew/Cellar/mimo-code/1.0.0/bin/mimo",
            "mimo",
        );
        assert!(!brew_mimo.runnable);
        assert_eq!(brew_mimo.command, "brew upgrade mimo-code");

        let native_mimo = update_plan(Kind::Mimo, "1.0.0", "/Users/me/.mimocode/bin/mimo", "mimo");
        assert!(native_mimo.runnable);
        assert_eq!(native_mimo.args, vec!["upgrade"]);
    }
}
