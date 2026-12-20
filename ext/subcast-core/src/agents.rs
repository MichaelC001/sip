//! Local subscription agents. Sip owns discovery, login, vendor options, model selection and the FIFO pool.
//! OAR's text clients supervise the subprocesses and speak Claude stream-json, Codex app-server and ACP.
//! Each process gets a private temporary workspace. Hosts call shutdown_pool on exit.
//! The host refuses tool, file and terminal requests.
//! Only run trusted CLIs. The protocol restrictions do not sandbox an executable's own actions.
mod transport;
use transport::{Conn, cancelled};
use anyhow::{anyhow, Result};
use serde::Serialize;
use serde_json::Value;
#[cfg(test)]
use serde_json::json;
use std::collections::{HashMap, VecDeque};
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};
use tokio::process::Command;
use tokio::sync::{oneshot, watch, Mutex, RwLock};

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Kind {
    Claude,
    Codex,
    Antigravity,
    Gemini,
    Qwen,
    Kimi,
    Opencode,
    Copilot,
    Cursor,
    Grok,
    Dsh,
    Codebuddy,
    Kilo,
    Mimo,
    Goose,
    Kiro,
    Auggie,
    Droid,
    Cline,
    Hermes,
    Devin,
    Omp,
    #[serde(rename = "qoder-cn")]
    QoderCn,
}

impl Kind {
    pub const ALL: [Kind; 23] = [
        Kind::Claude,
        Kind::Codex,
        Kind::Antigravity,
        Kind::Gemini,
        Kind::Qwen,
        Kind::Kimi,
        Kind::Opencode,
        Kind::Copilot,
        Kind::Cursor,
        Kind::Grok,
        Kind::Dsh,
        Kind::Codebuddy,
        Kind::Kilo,
        Kind::Mimo,
        Kind::Goose,
        Kind::Kiro,
        Kind::Auggie,
        Kind::Droid,
        Kind::Cline,
        Kind::Hermes,
        Kind::Devin,
        Kind::Omp,
        Kind::QoderCn,
    ];
    pub fn parse(s: &str) -> Option<Kind> {
        let key = s.trim().to_ascii_lowercase();
        let key = key.strip_prefix("cli-").unwrap_or(&key);
        match key {
            "qwen-code" => return Some(Kind::Qwen),
            "opencode2" => return Some(Kind::Opencode),
            "mimo-code" => return Some(Kind::Mimo),
            "aug" => return Some(Kind::Auggie),
            "qoder" | "qodercli" | "qoderclicn" => return Some(Kind::QoderCn),
            "agy" => return Some(Kind::Antigravity),
            "cursor-agent" => return Some(Kind::Cursor),
            "kiro-cli" => return Some(Kind::Kiro),
            _ => {}
        }
        Kind::ALL.into_iter().find(|k| k.id() == key)
    }
    pub fn id(self) -> &'static str {
        match self {
            Kind::Claude => "claude",
            Kind::Codex => "codex",
            Kind::Antigravity => "antigravity",
            Kind::Gemini => "gemini",
            Kind::Qwen => "qwen",
            Kind::Kimi => "kimi",
            Kind::Opencode => "opencode",
            Kind::Copilot => "copilot",
            Kind::Cursor => "cursor",
            Kind::Grok => "grok",
            Kind::Dsh => "dsh",
            Kind::Codebuddy => "codebuddy",
            Kind::Kilo => "kilo",
            Kind::Mimo => "mimo",
            Kind::Goose => "goose",
            Kind::Kiro => "kiro",
            Kind::Auggie => "auggie",
            Kind::Droid => "droid",
            Kind::Cline => "cline",
            Kind::Hermes => "hermes",
            Kind::Devin => "devin",
            Kind::Omp => "omp",
            Kind::QoderCn => "qoder-cn",
        }
    }
    pub fn exe(self) -> &'static str {
        match self {
            Kind::Antigravity => "agy",
            Kind::Cursor => "cursor-agent",
            Kind::Kiro => "kiro-cli",
            Kind::QoderCn => "qoderclicn",
            _ => self.id(),
        }
    }
    fn alt_exes(self) -> &'static [&'static str] {
        match self {
            Kind::Opencode => &["opencode2"],
            Kind::QoderCn => &["qodercli"],
            _ => &[],
        }
    }
    /// Most parallel requests worth running: each is a process (or a session in one) on the user's subscription.
    pub fn max_parallel(self) -> usize { max_parallel_limit() }
}

/// Static catalog metadata for a supported local CLI agent (aligned with Orca's setup registry).
#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct AgentCatalogItem {
    pub id: String,
    pub kind: Kind,
    pub name: &'static str,
    pub exe: &'static str,
    pub login_command: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub login_slash: Option<&'static str>,
    pub install_command: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub windows_install_command: Option<&'static str>,
    pub docs_url: &'static str,
    pub summary: &'static str,
}

pub fn catalog_meta(kind: Kind) -> AgentCatalogItem {
    let (login_command, login_slash, install_command, windows_install_command, docs_url, summary) = match kind {
        Kind::Claude => (
            "claude auth login", None,
            "curl -fsSL https://claude.ai/install.sh | bash",
            Some("irm https://claude.ai/install.ps1 | iex"),
            "https://docs.anthropic.com/claude/docs/claude-code",
            "Anthropic 官方编程助手，支持 stream-json 长连接",
        ),
        Kind::Codex => (
            "codex login", None,
            "curl -fsSL https://chatgpt.com/codex/install.sh | sh",
            Some("irm https://chatgpt.com/codex/install.ps1 | iex"),
            "https://github.com/openai/codex",
            "OpenAI Codex CLI，复用 ChatGPT 订阅额度",
        ),
        Kind::Antigravity => (
            "agy", None,
            "curl -fsSL https://antigravity.google/cli/install.sh | bash",
            Some("irm https://antigravity.google/cli/install.ps1 | iex"),
            "https://antigravity.google/docs/getting-started?tab=cli",
            "Google Antigravity CLI（ACP 协议）",
        ),
        Kind::Gemini => (
            "gemini", Some("/auth"),
            "npm install -g @google/gemini-cli",
            Some("npm install -g @google/gemini-cli"),
            "https://github.com/google-gemini/gemini-cli",
            "Google Gemini CLI（适合 API Key / 企业账号）",
        ),
        Kind::Qwen => (
            "qwen", Some("/auth"),
            "curl -fsSL https://qwen-code-assets.oss-cn-hangzhou.aliyuncs.com/installation/install-qwen-standalone.sh | bash",
            Some("irm https://qwen-code-assets.oss-cn-hangzhou.aliyuncs.com/installation/install-qwen-standalone.ps1 | iex"),
            "https://github.com/QwenLM/qwen-code",
            "阿里通义 Qwen Code CLI",
        ),
        Kind::Kimi => (
            "kimi login", None,
            "curl -fsSL https://code.kimi.com/kimi-code/install.sh | bash",
            None,
            "https://www.kimi.com/code/docs/en/kimi-code-cli/getting-started.html",
            "月之暗面 Kimi Code CLI",
        ),
        Kind::Opencode => (
            "opencode auth login", None,
            "curl -fsSL https://opencode.ai/install | bash",
            None,
            "https://opencode.ai/docs/cli/",
            "开源多模型编程助手 OpenCode（1.x / 2.x）",
        ),
        Kind::Copilot => (
            "copilot login", None,
            "curl -fsSL https://gh.io/copilot-install | bash",
            None,
            "https://docs.github.com/en/copilot/how-tos/set-up/install-copilot-cli",
            "GitHub Copilot CLI，复用 GitHub 订阅",
        ),
        Kind::Cursor => (
            "cursor-agent login", None,
            "curl https://cursor.com/install -fsS | bash",
            None,
            "https://cursor.com/cli",
            "Cursor CLI（cursor-agent ACP 模式）",
        ),
        Kind::Grok => (
            "grok login", None,
            "npm install -g @xai-org/grok-cli",
            None,
            "https://x.ai/cli",
            "xAI Grok CLI",
        ),
        Kind::Dsh => (
            "dsh web", None,
            "npm install -g @deepseek-ai/dsh",
            Some("npm install -g @deepseek-ai/dsh"),
            "https://deepseek-harness.github.io/deepseek-harness/",
            "DeepSeek Harness 官方 CLI（dsh --profile acp）",
        ),
        Kind::Codebuddy => (
            "codebuddy", Some("/login"),
            "npm install -g @tencent-ai/codebuddy-code",
            Some("npm install -g @tencent-ai/codebuddy-code"),
            "https://www.codebuddy.ai/cli",
            "腾讯 CodeBuddy CLI",
        ),
        Kind::Kilo => (
            "kilo auth login", None,
            "curl -fsSL https://kilo.ai/cli/install | bash",
            None,
            "https://kilo.ai/docs/cli",
            "Kilocode CLI（OpenCode 生态）",
        ),
        Kind::Mimo => (
            "mimo auth login", None,
            "curl -fsSL https://mimo.xiaomi.com/install | bash",
            Some("irm https://mimo.xiaomi.com/install.ps1 | iex"),
            "https://mimo.xiaomi.com",
            "小米 MiMo Code CLI",
        ),
        Kind::Goose => (
            "goose configure", None,
            "curl -fsSL https://github.com/aaif-goose/goose/releases/download/stable/download_cli.sh | bash",
            Some("irm https://raw.githubusercontent.com/aaif-goose/goose/main/download_cli.ps1 | iex"),
            "https://goose-docs.ai/docs/quickstart/",
            "Block 开源 Goose Agent CLI",
        ),
        Kind::Kiro => (
            "kiro-cli login", None,
            "curl -fsSL https://cli.kiro.dev/install | bash",
            None,
            "https://kiro.dev/docs/cli/",
            "Kiro CLI（v3 ACP 引擎）",
        ),
        Kind::Auggie => (
            "auggie auth login --headless", None,
            "npm install -g @augmentcode/auggie",
            Some("npm install -g @augmentcode/auggie"),
            "https://docs.augmentcode.com/cli/overview",
            "Augment Auggie CLI",
        ),
        Kind::Droid => (
            "droid", Some("/login"),
            "curl -fsSL https://app.factory.ai/cli | sh",
            None,
            "https://docs.factory.ai/cli/getting-started/quickstart",
            "Factory Droid CLI",
        ),
        Kind::Cline => (
            "cline auth", None,
            "npm install -g cline",
            Some("npm install -g cline"),
            "https://docs.cline.bot/cline-cli/overview",
            "Cline CLI（本地 ACP 会话）",
        ),
        Kind::Hermes => (
            "hermes model", None,
            "curl -fsSL https://hermes-agent.nousresearch.com/install.sh | bash",
            None,
            "https://hermes-agent.nousresearch.com/docs/",
            "NousResearch Hermes Agent CLI",
        ),
        Kind::Devin => (
            "devin auth login", None,
            "curl -fsSL https://cli.devin.ai/install.sh | bash",
            Some("irm https://cli.devin.ai/install.ps1 | iex"),
            "https://devin.ai/cli",
            "Devin CLI（进程内 ACP 模式）",
        ),
        Kind::Omp => (
            "omp", Some("/login"),
            "npm install -g @oh-my-pi/pi-coding-agent",
            Some("npm install -g @oh-my-pi/pi-coding-agent"),
            "https://omp.sh",
            "Oh My Pi（OMP）编码代理 CLI",
        ),
        Kind::QoderCn => (
            "qoderclicn", Some("/login"),
            "curl -fsSL https://qoder.com.cn/install | bash",
            Some("irm https://qoder.com.cn/install.ps1 | iex"),
            "https://docs.qoder.com/cli/overview",
            "Qoder CLI（含中国版 qoderclicn）",
        ),
    };
    AgentCatalogItem {
        id: format!("cli-{}", kind.id()),
        kind,
        name: display(kind),
        exe: kind.exe(),
        login_command,
        login_slash,
        install_command,
        windows_install_command,
        docs_url,
        summary,
    }
}

pub fn catalog() -> Vec<AgentCatalogItem> {
    Kind::ALL.into_iter().map(catalog_meta).collect()
}

static MAX_PARALLEL: AtomicUsize = AtomicUsize::new(3);

/// Returns the configured local CLI concurrency cap (clamped to 1..=6).
pub fn max_parallel_limit() -> usize {
    MAX_PARALLEL.load(Ordering::Relaxed).clamp(1, 6)
}

/// Updates the local CLI concurrency cap and immediately wakes queued waiters if capacity increased.
pub fn set_max_parallel(n: usize) {
    MAX_PARALLEL.store(n.clamp(1, 6), Ordering::Relaxed);
    POOL.notify_waiters();
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct PoolStatus {
    pub kind: Kind,
    pub active: usize,
    pub queued: usize,
    pub idle: usize,
    pub max_parallel: usize,
}

static PATH_OVERRIDES: once_cell::sync::Lazy<parking_lot::RwLock<HashMap<Kind, PathBuf>>> =
    once_cell::sync::Lazy::new(Default::default);

pub fn set_path_overrides(map: HashMap<Kind, PathBuf>) {
    *PATH_OVERRIDES.write() = map;
}

pub fn path_overrides() -> HashMap<Kind, PathBuf> {
    PATH_OVERRIDES.read().clone()
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Found {
    pub kind: Kind,
    pub path: String,
    pub version: String,
    /// ready | needsLogin | unknown
    pub login: &'static str,
    pub custom_path: bool,
    pub login_command: &'static str,
    pub install_command: &'static str,
    pub docs_url: &'static str,
}

fn home() -> PathBuf { dirs::home_dir().unwrap_or_default() }

/// Folders to look in, beyond PATH: where the official installers, npm, Homebrew, bun, nvm and volta put them.
fn search_dirs() -> Vec<PathBuf> {
    let h = home();
    let mut v: Vec<PathBuf> = std::env::var_os("PATH").map(|p| std::env::split_paths(&p).collect()).unwrap_or_default();
    if let Some(gh) = std::env::var_os("GROK_HOME") {
        v.push(PathBuf::from(gh).join("bin"));
    }
    for rel in [
        ".local/bin",
        ".antigravity/bin",
        ".antigravity/antigravity/bin",
        ".claude/local",
        ".bun/bin",
        ".npm-global/bin",
        ".cargo/bin",
        ".opencode/bin",
        ".kimi-code/bin",
        ".kilo/bin",
        ".mimocode/bin",
        ".grok/bin",
        ".dsh/bin",
        ".qoder/bin",
        ".volta/bin",
        "bin",
    ] {
        v.push(h.join(rel));
    }
    for d in [
        "/opt/homebrew/bin",
        "/usr/local/bin",
        "/usr/bin",
        "/Applications/Antigravity.app/Contents/Resources/app/bin",
        "/Applications/DeepSeek Harness.app/Contents/Resources/runtime/cli",
    ] {
        v.push(PathBuf::from(d));
    }
    for base in [h.join(".nvm/versions/node"), h.join(".volta/tools/image/node")] {
        if let Ok(rd) = std::fs::read_dir(&base) {
            let mut vers: Vec<PathBuf> = rd.flatten().map(|e| e.path().join("bin")).collect();
            vers.sort();
            v.extend(vers.into_iter().rev());
        }
    }
    if cfg!(windows) {
        if let Some(a) = std::env::var_os("APPDATA") { v.push(PathBuf::from(a).join("npm")); }
        if let Some(l) = std::env::var_os("LOCALAPPDATA") { v.push(PathBuf::from(&l).join("Programs")); v.push(PathBuf::from(l).join("Microsoft\\WinGet\\Links")); }
    }
    let mut seen = std::collections::HashSet::new();
    v.retain(|p| seen.insert(p.clone()));
    v
}

/// PATH for the agents themselves (they start node, git and the like).
pub fn child_path() -> std::ffi::OsString { std::env::join_paths(search_dirs()).unwrap_or_default() }

fn find_with_origin(kind: Kind) -> Option<(PathBuf, bool)> {
    if let Some(ov) = PATH_OVERRIDES.read().get(&kind).cloned() {
        if ov.is_file() {
            return Some((ov, true));
        }
    }
    let candidates: Vec<&str> = std::iter::once(kind.exe()).chain(kind.alt_exes().iter().copied()).collect();
    for d in search_dirs() {
        for base in &candidates {
            let names: Vec<String> = if cfg!(windows) {
                ["exe", "cmd", "bat"].iter().map(|e| format!("{base}.{e}")).collect()
            } else {
                vec![(*base).to_string()]
            };
            for n in &names {
                let p = d.join(n);
                if p.is_file() {
                    return Some((p, false));
                }
            }
        }
    }
    None
}

fn find(kind: Kind) -> Option<PathBuf> {
    find_with_origin(kind).map(|(p, _)| p)
}

/// Where an agent is installed, if it is.
pub fn path_of(kind: Kind) -> Option<PathBuf> { find(kind) }

/// Base Command with PATH and proxy, without disabling CLI self-updates (used by `agent_updates`).
pub(crate) fn base_command(path: &Path) -> Command {
    let is_script = cfg!(windows) && path.extension().is_some_and(|e| e.eq_ignore_ascii_case("cmd") || e.eq_ignore_ascii_case("bat"));
    let mut c = if is_script { let mut c = Command::new("cmd"); c.arg("/C").arg(path); c } else { Command::new(path) };
    c.env("PATH", child_path()).kill_on_drop(true);
    #[cfg(windows)]
    { c.creation_flags(0x08000000); }
    // CLIs only honour HTTPS_PROXY; apps opened from the Dock don't inherit it from the shell.
    let proxy = crate::net::effective_proxy();
    if !proxy.is_empty() { c.env("HTTPS_PROXY", &proxy).env("HTTP_PROXY", &proxy); }
    c
}

/// A Command for an agent executable. Windows .cmd shims need cmd.exe; no console windows either way.
fn command(path: &Path) -> Command {
    let mut c = base_command(path);
    // agy updates itself when it starts: the first start after a release downloads ~230 MB before answering, which
    // made SubCast's first question hang. The terminal agy keeps updating; the copy SubCast starts doesn't.
    if path.file_stem().is_some_and(|n| n.eq_ignore_ascii_case("agy")) { c.env("AGY_CLI_DISABLE_AUTO_UPDATE", "1"); }
    c
}

pub(crate) async fn version_output(path: &Path, secs: u64) -> String {
    output(path, &["--version"], secs)
        .await
        .unwrap_or_default()
        .lines()
        .next()
        .unwrap_or("")
        .trim()
        .chars()
        .take(60)
        .collect()
}

// A quit must also wake agents that are still starting, streaming or listing
// models. The write lock excludes new work until every subscriber has dropped
// its client and scratch files, or the host's exit deadline has expired.
static QUIT: once_cell::sync::Lazy<RwLock<watch::Sender<()>>> =
    once_cell::sync::Lazy::new(|| RwLock::new(watch::Sender::new(())));

fn until_quit<T>(work: impl Future<Output = T>) -> impl Future<Output = Result<T>> {
    // Register before spawning a background close. Otherwise the task may
    // still own a workspace when shutdown observes no outstanding work.
    let job = QUIT.try_read().ok().map(|tx| (tx.subscribe(), work));
    async move {
        let (mut quit, work) = job.ok_or_else(|| anyhow!("已取消"))?;
        tokio::select! {
            biased;
            _ = quit.changed() => Err(anyhow!("已取消")),
            value = work => Ok(value),
        }
    }
}

async fn output(path: &Path, args: &[&str], secs: u64) -> Option<String> {
    until_quit(async {
        let mut c = command(path);
        let dir = work_dir().ok()?;
        c.args(args).stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped()).current_dir(dir.path());
        let out = tokio::time::timeout(Duration::from_secs(secs), c.output()).await.ok()?.ok()?;
        Some(format!("{}{}", String::from_utf8_lossy(&out.stdout), String::from_utf8_lossy(&out.stderr)))
    }).await.ok().flatten()
}

/// Runs an agent's own command line (`claude mcp add …`) with the PATH and proxy it needs: success and its output.
pub async fn run_cli(path: &Path, args: &[&str], secs: u64) -> Result<(bool, String)> {
    let mut c = command(path);
    c.args(args).stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped());
    if let Some(h) = dirs::home_dir() { c.current_dir(h); }
    let out = tokio::time::timeout(Duration::from_secs(secs), c.output()).await.map_err(|_| anyhow!("{} 没有响应", path.display()))??;
    Ok((out.status.success(), format!("{}{}", String::from_utf8_lossy(&out.stdout), String::from_utf8_lossy(&out.stderr))))
}

/// Keep vendor-specific configuration and working files out of other agents' directories.
fn work_dir() -> Result<tempfile::TempDir> {
    Ok(tempfile::Builder::new().prefix("subcast-agent-").tempdir()?)
}

/// Whether the agent has a login, from what it keeps on disk or reports; "unknown" when it can't be told without
/// starting a session (probe() settles it).
async fn login(kind: Kind, path: &Path) -> &'static str {
    let h = home();
    match kind {
        Kind::Claude => match output(path, &["auth", "status", "--json"], 10).await {
            Some(s) => match serde_json::from_str::<Value>(s.trim()).ok().or_else(|| s.find('{').and_then(|i| serde_json::from_str(&s[i..]).ok())) {
                Some(v) if v["loggedIn"].as_bool() == Some(true) => "ready",
                Some(_) => "needsLogin",
                None => "unknown",
            },
            None => "unknown",
        },
        Kind::Codex => {
            let dir = std::env::var_os("CODEX_HOME").map(PathBuf::from).unwrap_or_else(|| h.join(".codex"));
            if dir.join("auth.json").is_file() { "ready" } else { "needsLogin" }
        }
        // agy keeps its Google login in the keychain (service "gemini", account "antigravity"). Checked without
        // reading it (no -w: no keychain prompt). Not starting agy unless logged in matters: a logged-out agy
        // opens a browser on every start.
        Kind::Antigravity => {
            if cfg!(target_os = "macos") {
                let ok = Command::new("/usr/bin/security").args(["find-generic-password", "-s", "gemini", "-a", "antigravity"]).stdout(Stdio::null()).stderr(Stdio::null()).status().await.is_ok_and(|s| s.success());
                if ok { "ready" } else { "needsLogin" }
            } else { "unknown" }
        }
        // Gemini CLI: Google no longer serves personal accounts here (they go to Antigravity); an API key works.
        Kind::Gemini => if std::env::var_os("GEMINI_API_KEY").is_some() || h.join(".gemini/oauth_creds.json").is_file() { "ready" } else { "unknown" },
        Kind::Kimi => if h.join(".kimi/credentials").exists() { "ready" } else { "unknown" },
        Kind::Copilot => if std::env::var_os("GH_TOKEN").is_some() || std::env::var_os("GITHUB_TOKEN").is_some() || h.join(".copilot").exists() { "ready" } else { "unknown" },
        Kind::Grok => if std::env::var_os("XAI_API_KEY").is_some() || h.join(".grok").exists() { "ready" } else { "unknown" },
        Kind::Dsh => if std::env::var_os("DEEPSEEK_API_KEY").is_some() || h.join(".dsh").exists() { "ready" } else { "unknown" },
        _ => "unknown",
    }
}

/// Every agent found on this computer, with its login state. Fast (a few seconds at most, run in parallel).
pub async fn detect() -> Vec<Found> {
    let jobs = Kind::ALL.into_iter().filter_map(|k| find_with_origin(k).map(|(p, custom)| (k, p, custom))).map(|(kind, path, custom_path)| async move {
        let version = version_output(&path, 8).await;
        let login = login(kind, &path).await;
        let meta = catalog_meta(kind);
        Found {
            kind,
            path: path.to_string_lossy().into(),
            version,
            login,
            custom_path,
            login_command: meta.login_command,
            install_command: meta.install_command,
            docs_url: meta.docs_url,
        }
    });
    futures_util::future::join_all(jobs).await
}

/// Starts an agent's session once to see whether it answers (no model call): ready, needsLogin or an error.
pub async fn probe(kind: Kind, path: &Path) -> Result<&'static str> {
    until_quit(async {
        match kind {
            Kind::Claude | Kind::Codex | Kind::Antigravity => Ok(login(kind, path).await),
            _ => {
                let dir = work_dir()?;
                let mut agent = transport::open_acp(kind, path, dir.path()).await?;
                let r = agent.session().await.map(|_| ());
                let _ = agent.close().await;
                match r {
                    Ok(()) => Ok("ready"),
                    Err(e) if e.to_string().contains("auth") || e.to_string().contains("登录") => Ok("needsLogin"),
                    Err(e) => Err(e.into()),
                }
            }
        }
    }).await?
}

/// A model the agent offers (its id, as passed back when asking, a display name, and optional native reasoning efforts).
#[derive(serde::Serialize, Debug, PartialEq, Clone)]
#[serde(rename_all = "camelCase")]
pub struct AgentModel {
    pub id: String,
    pub name: String,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub efforts: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub default_effort: Option<String>,
}

/// The models the agent itself says it can use. Claude Code has no listing (its aliases are fixed in the app).
pub async fn models(kind: Kind, path: &Path) -> Result<Vec<AgentModel>> {
    until_quit(async {
        match kind {
            Kind::Claude => Ok(Vec::new()),
            Kind::Codex => {
                let dir = work_dir()?;
                let mut agent = oar::text::Client::codex(transport::options(path, dir.path())).await?;
                let models = agent.models().await;
                let _ = agent.close().await;
                Ok(parse_codex_models(&models?))
            }
            _ => {
                let dir = work_dir()?;
                let mut agent = transport::open_acp(kind, path, dir.path()).await.map_err(|e| friendly(kind, e))?;
                let models = agent.session().await.map(|s| parse_acp_models(s.metadata()));
                let _ = agent.close().await;
                models.map_err(|e| friendly(kind, e.into()))
            }
        }
    }).await?
}

fn parse_codex_models(list: &[Value]) -> Vec<AgentModel> {
    list.iter().filter(|m| m["hidden"].as_bool() != Some(true)).filter_map(|m| {
        let id = m["model"].as_str().or(m["id"].as_str())?.to_string();
        let name = m["displayName"].as_str().or(m["name"].as_str()).unwrap_or(&id).to_string();
        let mut efforts = Vec::new();
        if let Some(arr) = m["supportedReasoningEfforts"].as_array() {
            for item in arr {
                let raw = item["reasoningEffort"]
                    .as_str()
                    .or_else(|| item.as_str())
                    .map(str::trim)
                    .filter(|s| !s.is_empty());
                if let Some(lvl) = raw {
                    if !efforts.iter().any(|e| e == lvl) {
                        efforts.push(lvl.to_string());
                    }
                }
            }
        }
        let default_effort = m["defaultReasoningEffort"]
            .as_str()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string);
        Some(AgentModel { id, name, efforts, default_effort })
    }).collect()
}

/// session/new answers with models.availableModels (older agents) or a configOptions entry for "model".
/// Keeps base models deduplicated and attaches native `thought_level` options as `efforts` instead of
/// multiplying model × level into flat strings.
fn parse_acp_models(v: &Value) -> Vec<AgentModel> {
    let mut out: Vec<AgentModel> = Vec::new();
    let mut seen = std::collections::HashSet::new();
    for m in v["models"]["availableModels"].as_array().into_iter().flatten() {
        if let Some(id) = m["modelId"].as_str().map(str::trim).filter(|s| !s.is_empty()) {
            if seen.insert(id.to_string()) {
                out.push(AgentModel {
                    id: id.into(),
                    name: m["name"].as_str().unwrap_or(id).into(),
                    efforts: Vec::new(),
                    default_effort: None,
                });
            }
        }
    }
    if out.is_empty() {
        let cfg_opts = v["configOptions"].as_array().cloned().unwrap_or_default();
        let thought_opt = cfg_opts
            .iter()
            .find(|o| o["id"].as_str() == Some("thought_level") || o["category"].as_str() == Some("thought_level"));
        let levels: Vec<String> = thought_opt
            .and_then(|o| o["options"].as_array())
            .map(|arr| {
                let mut lvls = Vec::new();
                for x in arr.iter().flat_map(|x| x["options"].as_array().cloned().unwrap_or_else(|| vec![x.clone()])) {
                    if let Some(s) = x["value"].as_str().map(str::trim).filter(|s| !s.is_empty()) {
                        if !lvls.iter().any(|e| e == s) {
                            lvls.push(s.to_string());
                        }
                    }
                }
                lvls
            })
            .unwrap_or_default();
        let default_level = thought_opt
            .and_then(|o| o["currentValue"].as_str())
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string);
        for o in cfg_opts.iter().filter(|o| o["id"].as_str() == Some("model") || o["category"].as_str() == Some("model")) {
            let opts = o["options"].as_array().cloned().unwrap_or_default();
            // Options may be grouped: [{ group, options: [...] }].
            for x in opts.iter().flat_map(|x| x["options"].as_array().cloned().unwrap_or_else(|| vec![x.clone()])) {
                if let Some(id) = x["value"].as_str().map(str::trim).filter(|s| !s.is_empty()) {
                    let name = x["name"].as_str().unwrap_or(id).to_string();
                    if seen.insert(id.to_string()) {
                        let has_baked_level = EFFORTS.iter().any(|e| id.ends_with(&format!("-{e}")));
                        out.push(AgentModel {
                            id: id.into(),
                            name,
                            efforts: if has_baked_level { Vec::new() } else { levels.clone() },
                            default_effort: if has_baked_level || levels.is_empty() { None } else { default_level.clone() },
                        });
                    }
                }
            }
        }
    }
    out
}


// ---- requests --------------------------------------------------------------------------------------------

pub struct Request<'a> {
    pub system: &'a str,
    pub user: &'a str,
    pub model: Option<&'a str>,
    /// Native reasoning effort / thought level (e.g. "low", "medium", "high", "xhigh"). None = agent default.
    pub effort: Option<&'a str>,
    /// The answer must be JSON (translation). The prompt asks for it; agents have no JSON mode, so it is only
    /// used to remind them once more.
    pub json: bool,
}

/// One answer from a local agent, streamed through `on_delta`. Uses a warm process when one is free.
pub async fn complete(kind: Kind, path: &Path, req: Request<'_>, cancel: Arc<AtomicBool>, on_delta: impl Fn(&str) + Send) -> Result<String> {
    complete_with_status(kind, path, req, cancel, on_delta, |_| {}).await
}

/// One answer from a local agent with FIFO queue status updates and RAII concurrency slot reclamation.
pub async fn complete_with_status(
    kind: Kind,
    path: &Path,
    mut req: Request<'_>,
    cancel: Arc<AtomicBool>,
    on_delta: impl Fn(&str) + Send,
    on_status: impl Fn(&str) + Send,
) -> Result<String> {
    let reminded;
    if req.json { reminded = format!("{}\n\n(Answer with the JSON only, no Markdown fences, no other text.)", req.user); req.user = &reminded; }
    let result = until_quit(async {
        let _guard = POOL.acquire(kind, cancel.clone(), &on_status).await?;
        on_status("");
        let mut pooled = tokio::select! {
            biased;
            _ = cancelled(&cancel) => return Err(anyhow!("已取消")),
            result = POOL.take_conn(kind, path, req.system, req.model) => result?,
        };
        let result = pooled.conn.ask(kind, &req, &cancel, on_delta).await;
        POOL.return_idle(pooled, result.is_ok(), &cancel).await;
        result
    }).await?;
    match result {
        // An agent can finish a turn with nothing to show (only thinking, a refusal, a cut-off): say so.
        Ok(text) if text.trim().is_empty() => Err(anyhow!("{} 没有给出回答（可能只输出了思考过程，或被中途打断），请重试或换一个模型", display(kind))),
        Ok(text) => Ok(text),
        Err(e) => Err(friendly(kind, e)),
    }
}

/// Keep process exit attribution available to CLI callers even if a vendor
/// diagnostic happens to contain a word like "disconnected".
pub fn runtime_exit_reason(error: &anyhow::Error) -> Option<&str> {
    match error.downcast_ref::<oar::Error>() {
        Some(oar::Error::Rejected {
            code: oar::RejectionCode::RuntimeExited,
            reason,
        }) => Some(reason.as_str()),
        _ => None,
    }
}

fn friendly(kind: Kind, e: anyhow::Error) -> anyhow::Error {
    let m = e.to_string();
    if kind == Kind::Antigravity { if let Some(f) = agy_friendly(&m) { return anyhow!(f); } }
    let name = display(kind);
    let l = m.to_lowercase();
    if l.contains("no longer supported") || l.contains("migrate to") {
        anyhow!("Google 已不再让个人账号使用 {name}。个人 Google 账号请改用 Antigravity CLI（agy）；{name} 只适用于 API Key 或企业版账号")
    } else if l.contains("model is unavailable") || l.contains("model not found") || l.contains("unknown model") {
        anyhow!("{name} 的默认模型不可用，请在 SubCast 里为它选一个模型")
    } else if l.contains("not logged in") || l.contains("login") || l.contains("unauthor") || l.contains("auth_required") || l.contains("authentication") {
        anyhow!("{name} 需要登录：在终端运行 {} 完成登录后，回到 SubCast 点「重新检测」", kind.exe())
    } else if l.contains("rate limit") || l.contains("usage limit") || l.contains("quota") || l.contains("429") || l.contains("limit reached") {
        anyhow!("{name} 的订阅额度暂时用完了（请求太频繁或额度不足）：{}", m.chars().take(160).collect::<String>())
    } else if let Some(reason) = runtime_exit_reason(&e) {
        let message = format!("本机 AI 意外退出：{reason}");
        e.context(message)
    } else { e }
}

/// What agy's own error words mean for the listener, in their words (agy's are Google's status lines). Matched as
/// agy 1.5.x writes them; the wordings are the ones magpie's agy-cli bridge (magpie-community/plugins) has seen.
fn agy_friendly(m: &str) -> Option<String> {
    let l = m.to_lowercase();
    let has = |words: &[&str]| words.iter().any(|w| l.contains(w));
    Some(if has(&[AGY_TOO_OLD, "flag provided but not defined", "unknown command", "unknown flag", "unknown argument"]) {
        "Antigravity CLI 版本太旧，不支持 SubCast 的调用方式：在终端运行 agy update 升级后，回到 SubCast 点「重新检测」".to_string()
    } else if has(&["individual quota reached", "third-party quota reached"]) {
        // "⚠ Individual quota reached. Please upgrade your subscription to increase your limits. Resets in 1h18m40s."
        let third = l.contains("third-party");
        match agy_reset_in(m) {
            Some(t) if third => format!("Antigravity CLI 的 Claude / GPT 额度用完了，{t} 后恢复；Gemini 模型的额度是分开算的，可以先在 SubCast 里换成 Gemini 模型"),
            Some(t) => format!("Antigravity CLI 所用 Google 账号的额度用完了，{t} 后恢复；也可以先在 SubCast 里换一个模型"),
            None if third => String::from("Antigravity CLI 的 Claude / GPT 额度用完了；Gemini 模型的额度是分开算的，可以先在 SubCast 里换成 Gemini 模型"),
            None => String::from("Antigravity CLI 所用 Google 账号的额度用完了，稍后再试，或先在 SubCast 里换一个模型"),
        }
    } else if has(&["credits balance is too low"]) {
        "Antigravity CLI 的 AI 点数余额不足，等额度恢复或在 Google 账号里补充后再试".to_string()
    } else if has(&["violation of terms of service", "service has been disabled"]) {
        "Google 停用了这个账号的 Antigravity 服务（判定违反服务条款），需要先向 Google 申诉".to_string()
    } else if has(&["verification required", "validation_required"]) {
        "Google 要求先验证这个账号：在终端运行 agy，按提示完成验证后再试".to_string()
    } else if has(&["high traffic", "no capacity available", "code 503"]) {
        "Google 的服务器正忙，所选模型暂时没有空余算力：过一分钟再试，或在 SubCast 里换一个模型".to_string()
    } else if has(&["network issue connecting"]) {
        "Antigravity CLI 连不上 Google 的服务器：检查网络或代理后重试".to_string()
    } else if has(&["resource_exhausted", "resource has been exhausted", "resource exhausted", "code 429"]) {
        // agy answers some prompts with a bare 429 that has nothing to do with quota.
        "Antigravity CLI 暂时拒绝了这次请求（Google 返回 429，不一定是额度用完）：稍后再试，或在 SubCast 里换一个模型".to_string()
    } else if has(&["agent execution terminated"]) {
        "Antigravity CLI 回答到一半出错停止了，请重试".to_string()
    } else { return None })
}

/// "… Resets in 1h18m40s." → "1h18m40s".
fn agy_reset_in(m: &str) -> Option<String> {
    let i = m.to_lowercase().find("resets in ")?;
    let t: String = m[i + "resets in ".len()..].chars().take_while(|c| c.is_ascii_alphanumeric()).collect();
    (!t.is_empty()).then_some(t)
}

/// agy ends a turn whose model call failed normally, with the failure as the reply's last line
/// ("⚠ RESOURCE_EXHAUSTED (code 429): Resource has been exhausted (e.g. check quota)."). That line, if it is one.
fn agy_error_line(text: &str) -> Option<&str> {
    const STARTS: [&str; 10] = ["RESOURCE_EXHAUSTED", "PERMISSION_DENIED", "Individual quota reached", "Third-party quota reached",
        "Verification Required", "Agent execution terminated", "There was a network issue", "Your AI credits balance",
        "Our servers are experiencing high traffic", "This service has been disabled"];
    let last = text.lines().rev().find(|l| !l.trim().is_empty())?.trim();
    let body = last.strip_prefix('⚠')?.trim_start();
    STARTS.iter().any(|s| body.starts_with(s)).then_some(last)
}

pub fn display(kind: Kind) -> &'static str {
    match kind {
        Kind::Claude => "Claude Code",
        Kind::Codex => "Codex",
        Kind::Antigravity => "Antigravity CLI",
        Kind::Gemini => "Gemini CLI",
        Kind::Qwen => "Qwen Code",
        Kind::Kimi => "Kimi Code",
        Kind::Opencode => "OpenCode",
        Kind::Copilot => "GitHub Copilot CLI",
        Kind::Cursor => "Cursor CLI",
        Kind::Grok => "Grok CLI",
        Kind::Dsh => "DeepSeek Harness",
        Kind::Codebuddy => "CodeBuddy",
        Kind::Kilo => "Kilocode",
        Kind::Mimo => "MiMo Code",
        Kind::Goose => "Goose",
        Kind::Kiro => "Kiro CLI",
        Kind::Auggie => "Auggie",
        Kind::Droid => "Factory Droid",
        Kind::Cline => "Cline CLI",
        Kind::Hermes => "Hermes",
        Kind::Devin => "Devin CLI",
        Kind::Omp => "Oh My Pi",
        Kind::QoderCn => "Qoder CLI",
    }
}

// ---- the pool of warm processes ----------------------------------------------------------------------------

const IDLE: Duration = Duration::from_secs(240);
/// Claude Code keeps the conversation in one process; after this many requests it is restarted so old turns
/// don't pile up in every new request.
const CLAUDE_TURNS: u32 = 6;

struct Pooled { kind: Kind, path: PathBuf, key: String, conn: Conn, idle_since: Instant, turns: u32 }

struct Waiter {
    id: u64,
    tx: oneshot::Sender<Result<SlotGuard>>,
    cancel: Arc<AtomicBool>,
}

#[derive(Default)]
struct KindState {
    active: usize,
    generation: u64,
    waiters: VecDeque<Waiter>,
    active_cancels: Vec<(u64, Arc<AtomicBool>)>,
}

struct Pool {
    idle: Mutex<Vec<Pooled>>,
    state: parking_lot::Mutex<HashMap<Kind, KindState>>,
    next_id: AtomicU64,
}

struct SlotGuard {
    kind: Kind,
    generation: u64,
    token_id: u64,
}

impl Drop for SlotGuard {
    fn drop(&mut self) {
        let mut to_wake: Option<(oneshot::Sender<Result<SlotGuard>>, SlotGuard)> = None;
        {
            let mut map = POOL.state.lock();
            if let Some(ks) = map.get_mut(&self.kind) {
                ks.active_cancels.retain(|(id, _)| *id != self.token_id);
                if ks.generation != self.generation {
                    return;
                }
                let limit = max_parallel_limit();
                if ks.active <= limit {
                    while let Some(w) = ks.waiters.pop_front() {
                        if w.tx.is_closed() || w.cancel.load(Ordering::Relaxed) {
                            continue;
                        }
                        ks.active_cancels.push((w.id, w.cancel));
                        let next_guard = SlotGuard {
                            kind: self.kind,
                            generation: ks.generation,
                            token_id: w.id,
                        };
                        to_wake = Some((w.tx, next_guard));
                        break;
                    }
                }
                if to_wake.is_none() {
                    ks.active = ks.active.saturating_sub(1);
                }
            }
        }
        // Send outside the mutex lock so if the receiver already closed and drops SlotGuard,
        // Drop will re-acquire POOL.state cleanly without deadlocking.
        if let Some((tx, guard)) = to_wake {
            let _ = tx.send(Ok(guard));
        }
    }
}

static POOL: once_cell::sync::Lazy<Pool> = once_cell::sync::Lazy::new(|| {
    if let Ok(handle) = tokio::runtime::Handle::try_current() {
        handle.spawn(async {
            loop {
                tokio::time::sleep(Duration::from_secs(30)).await;
                let _ = until_quit(async {
                    let stale: Vec<Pooled> = {
                        let mut v = POOL.idle.lock().await;
                        let (old, keep) = v.drain(..).partition(|p| p.idle_since.elapsed() > IDLE);
                        *v = keep;
                        old
                    };
                    for p in stale { p.conn.close().await; }
                }).await;
            }
        });
    }
    Pool {
        idle: Mutex::new(Vec::new()),
        state: parking_lot::Mutex::new(HashMap::new()),
        next_id: AtomicU64::new(1),
    }
});

impl Pool {
    fn notify_waiters(&self) {
        let mut to_wake: Vec<(oneshot::Sender<Result<SlotGuard>>, SlotGuard)> = Vec::new();
        {
            let mut map = self.state.lock();
            let limit = max_parallel_limit();
            for (&kind, ks) in map.iter_mut() {
                while ks.active < limit {
                    let Some(w) = ks.waiters.pop_front() else { break };
                    if w.tx.is_closed() || w.cancel.load(Ordering::Relaxed) {
                        continue;
                    }
                    ks.active += 1;
                    ks.active_cancels.push((w.id, w.cancel));
                    let guard = SlotGuard {
                        kind,
                        generation: ks.generation,
                        token_id: w.id,
                    };
                    to_wake.push((w.tx, guard));
                }
            }
        }
        for (tx, guard) in to_wake {
            let _ = tx.send(Ok(guard));
        }
    }

    async fn acquire(
        &self,
        kind: Kind,
        cancel: Arc<AtomicBool>,
        on_status: &(impl Fn(&str) + Send),
    ) -> Result<SlotGuard> {
        if cancel.load(Ordering::Relaxed) {
            return Err(anyhow!("已取消"));
        }
        let token_id = self.next_id.fetch_add(1, Ordering::Relaxed);
        let (mut rx, queue_msg) = {
            let mut map = self.state.lock();
            let ks = map.entry(kind).or_default();
            let limit = max_parallel_limit();
            if ks.active < limit && ks.waiters.is_empty() {
                ks.active += 1;
                ks.active_cancels.push((token_id, cancel.clone()));
                return Ok(SlotGuard {
                    kind,
                    generation: ks.generation,
                    token_id,
                });
            }
            let (tx, rx) = oneshot::channel();
            ks.waiters.push_back(Waiter { id: token_id, tx, cancel: cancel.clone() });
            let pos = ks.waiters.len();
            let msg = format!("排队中（前方第 {pos} 位，并发 {}/{}）…", ks.active, limit);
            (rx, msg)
        };
        on_status(&queue_msg);
        loop {
            tokio::select! {
                res = &mut rx => {
                    return match res {
                        Ok(Ok(guard)) => Ok(guard),
                        Ok(Err(e)) => Err(e),
                        Err(_) => Err(anyhow!("AI 连接已重置")),
                    };
                }
                _ = tokio::time::sleep(Duration::from_millis(150)) => {
                    if cancel.load(Ordering::Relaxed) {
                        let mut map = self.state.lock();
                        if let Some(ks) = map.get_mut(&kind) {
                            ks.waiters.retain(|w| w.id != token_id);
                        }
                        return Err(anyhow!("已取消"));
                    }
                }
            }
        }
    }

    async fn take_conn(&self, kind: Kind, path: &Path, system: &str, model: Option<&str>) -> Result<Pooled> {
        // Claude Code's system prompt is fixed per process; the others take it per request.
        let key = if kind == Kind::Claude { format!("{}|{}", model.unwrap_or(""), crate::model::short_hash(system, 16)) } else { String::new() };
        loop {
            let candidate = {
                let mut idle = self.idle.lock().await;
                if let Some(i) = idle.iter().position(|p| p.kind == kind && p.path == path && p.key == key) {
                    Some(idle.remove(i))
                } else {
                    None
                }
            };
            if let Some(p) = candidate {
                if p.conn.is_alive() {
                    return Ok(p);
                }
                p.conn.close().await;
                continue;
            }
            // A warm process of the same kind with another system prompt makes room when idle pool is full.
            let evicted = {
                let mut idle = self.idle.lock().await;
                let cap = max_parallel_limit().max(2);
                if idle.iter().filter(|p| p.kind == kind).count() >= cap {
                    idle.iter().position(|p| p.kind == kind).map(|i| idle.remove(i))
                } else {
                    None
                }
            };
            if let Some(old) = evicted {
                old.conn.close().await;
            }
            break;
        }
        let conn = Conn::open(kind, path, system, model).await?;
        Ok(Pooled { kind, path: path.to_owned(), key, conn, idle_since: Instant::now(), turns: 0 })
    }

    async fn return_idle(&self, mut p: Pooled, ok: bool, cancel: &AtomicBool) {
        p.turns += 1;
        if !ok || !p.conn.is_alive() || (p.kind == Kind::Claude && p.turns >= CLAUDE_TURNS) {
            p.conn.close().await;
            return;
        }
        p.idle_since = Instant::now();
        let cap = max_parallel_limit().max(2);
        let mut idle = self.idle.lock().await;
        // A reset can race a completed turn or a warm-up. Its old process must
        // not be reinserted after the idle list has been drained.
        if cancel.load(Ordering::Relaxed) {
            drop(idle);
            p.conn.close().await;
            return;
        }
        let kind = p.kind;
        idle.push(p);
        while idle.iter().filter(|x| x.kind == kind).count() > cap {
            if let Some(i) = idle.iter().position(|x| x.kind == kind) {
                let old = idle.remove(i);
                tokio::spawn(until_quit(old.conn.close()));
            } else {
                break;
            }
        }
    }
}

/// Returns live pool status for all detected/active local CLI agent kinds.
pub fn pool_status() -> Vec<PoolStatus> {
    let state_snap: HashMap<Kind, (usize, usize)> = {
        let map = POOL.state.lock();
        map.iter().map(|(&k, ks)| (k, (ks.active, ks.waiters.len()))).collect()
    };
    let idle_snap: HashMap<Kind, usize> = if let Ok(idle) = POOL.idle.try_lock() {
        let mut counts = HashMap::new();
        for p in idle.iter() {
            *counts.entry(p.kind).or_insert(0) += 1;
        }
        counts
    } else {
        HashMap::new()
    };
    let limit = max_parallel_limit();
    Kind::ALL.into_iter().filter_map(|k| {
        let (active, queued) = state_snap.get(&k).copied().unwrap_or((0, 0));
        let idle = idle_snap.get(&k).copied().unwrap_or(0);
        if active > 0 || queued > 0 || idle > 0 || path_of(k).is_some() {
            Some(PoolStatus { kind: k, active, queued, idle, max_parallel: limit })
        } else {
            None
        }
    }).collect()
}

/// Cancels all active/queued tasks and terminates warm processes for `target` (or all CLI kinds if `None`).
pub async fn reset_pool(target: Option<Kind>) -> Vec<PoolStatus> {
    let _ = until_quit(async {
        cancel_requests(target);
        close_idle(target).await;
    }).await;
    pool_status()
}

/// On host exit, cancel queued and active work and release warm processes.
/// Avoid starting the pool or scanning PATH in commands that never used an agent.
/// The return value reports whether the drain finished within the host's budget.
pub async fn shutdown_pool(budget: Duration) -> bool {
    tokio::time::timeout(budget, async {
        let quit = QUIT.write().await;
        let has_pool = once_cell::sync::Lazy::get(&POOL).is_some();
        if has_pool {
            cancel_requests(None);
        }
        quit.send_replace(());
        if has_pool {
            close_idle(None).await;
        }
        quit.closed().await;
    }).await.is_ok()
}

fn cancel_requests(target: Option<Kind>) {
    let mut waiters_to_fail: Vec<oneshot::Sender<Result<SlotGuard>>> = Vec::new();
    {
        let mut map = POOL.state.lock();
        for (&kind, ks) in map.iter_mut() {
            if target.is_some_and(|t| t != kind) {
                continue;
            }
            ks.generation = ks.generation.wrapping_add(1);
            for (_, cancel) in ks.active_cancels.drain(..) {
                cancel.store(true, Ordering::Relaxed);
            }
            while let Some(w) = ks.waiters.pop_front() {
                w.cancel.store(true, Ordering::Relaxed);
                waiters_to_fail.push(w.tx);
            }
            ks.active = 0;
        }
    }
    for tx in waiters_to_fail {
        let _ = tx.send(Err(anyhow!("AI 连接已重置")));
    }
}

async fn close_idle(target: Option<Kind>) {
    let to_close: Vec<Pooled> = {
        let mut idle = POOL.idle.lock().await;
        let (drop_list, keep_list): (Vec<_>, Vec<_>) = idle
            .drain(..)
            .partition(|p| target.map_or(true, |t| p.kind == t));
        *idle = keep_list;
        drop_list
    };
    // Release each connection independently. A slow CLI must not use up
    // the entire quit deadline before another client even sees EOF.
    futures_util::future::join_all(to_close.into_iter().map(|p| p.conn.close())).await;
}

/// Warms an agent up (opening the Q&A panel), so the first question doesn't wait for it to start.
pub async fn warm(kind: Kind, path: &Path) {
    let _ = until_quit(async {
        if kind == Kind::Claude { return; } // its process is bound to a system prompt; nothing to share yet
        let cancel = Arc::new(AtomicBool::new(false));
        if let Ok(_guard) = POOL.acquire(kind, cancel.clone(), &|_| {}).await {
            tokio::select! {
                _ = cancelled(&cancel) => {}
                result = POOL.take_conn(kind, path, "", None) => {
                    if let Ok(p) = result { POOL.return_idle(p, true, &cancel).await; }
                }
            }
        }
    }).await;
}

// ---- Vendor configuration and compatibility ---------------------------------------------------------------

/// Marks a start refused because this agy has no `acp` (agy_friendly turns it into an upgrade hint).
const AGY_TOO_OLD: &str = "agy has no acp server";

/// `agy acp --help` per binary (path, size, modified time), so an update asks again.
static AGY_HELP: once_cell::sync::Lazy<parking_lot::Mutex<HashMap<String, String>>> = once_cell::sync::Lazy::new(Default::default);

async fn agy_acp_help(path: &Path) -> String {
    let key = match std::fs::metadata(path) {
        Ok(md) => format!("{}|{}|{:?}", path.display(), md.len(), md.modified().ok()),
        Err(_) => path.display().to_string(),
    };
    if let Some(h) = AGY_HELP.lock().get(&key) { return h.clone(); }
    let help = output(path, &["acp", "--help"], 15).await.unwrap_or_default();
    // An empty answer (timed out) is asked again next time.
    if !help.trim().is_empty() { AGY_HELP.lock().insert(key, help.clone()); }
    help
}

/// The optional flags this agy's `acp` takes. An agy refuses to start on a flag it doesn't know (both came in 1.5.x),
/// so each is passed only when its help lists it, as magpie's agy bridge does. Err when the help shows no ACP server
/// at all (an agy from before `acp`); an empty help (it didn't answer) is not known to be old, so it goes ahead.
fn agy_flags(help: &str) -> Result<Vec<&'static str>> {
    if !help.trim().is_empty() && !help.contains("--agent") && !help.to_lowercase().contains("agent client protocol") {
        return Err(anyhow!("{AGY_TOO_OLD}"));
    }
    let mut v = Vec::new();
    if help.contains("--include-default-customizations") { v.push("--include-default-customizations=false"); }
    if help.contains("--disable-telemetry") || help.contains("--disable_telemetry") { v.push("--disable-telemetry"); }
    // Intentionally omit `--process-per-session`: keeping one warm agy process cuts session/new from
    // ~2.52s to ~0.01s and warm total latency from ~5.45s to ~2.67s while session/new still isolates context.
    Ok(v)
}

/// The effort words agy puts after a model family in the ids it lists ("gemini-3.8-flash-medium").
const EFFORTS: [&str; 6] = ["minimal", "low", "medium", "high", "xhigh", "max"];

/// Whether a session/set_config_option answer shows `id` set to `value`. agy answers a value it doesn't offer (one of
/// its own listed ids, "gemini-4-neon-high", for the "gemini-4-neon" option) with success and changes nothing, so
/// only its read-back says. An answer without configOptions is taken at its word.
fn config_applied(result: &Value, id: &str, value: &str) -> bool {
    match result["configOptions"].as_array() {
        Some(opts) => opts.iter().find(|o| o["id"].as_str() == Some(id)).is_some_and(|o| o["currentValue"].as_str() == Some(value)),
        None => true,
    }
}

/// A listed id as the model option's value plus a thinking level ("gemini-3.8-flash-medium" → "gemini-3.8-flash",
/// "medium"), from the configOptions an answer gave; the longest value that fits.
fn split_leveled(config_options: &Value, model: &str) -> Option<(String, String)> {
    let opt = config_options.as_array()?.iter().find(|o| o["id"].as_str() == Some("model") || o["category"].as_str() == Some("model"))?;
    let values: Vec<String> = opt["options"].as_array()?.iter()
        .flat_map(|x| x["options"].as_array().cloned().unwrap_or_else(|| vec![x.clone()]))
        .filter_map(|x| x["value"].as_str().map(str::to_string)).collect();
    values.into_iter()
        .filter_map(|v| { let level = model.strip_prefix(v.as_str())?.strip_prefix('-')?; EFFORTS.contains(&level).then(|| (v.clone(), level.to_string())) })
        .max_by_key(|(v, _)| v.len())
}

fn acp_args(kind: Kind) -> &'static [&'static str] {
    match kind {
        // Its own agent definition (written into the work folder): no tools, none of the user's MCP servers,
        // skills or customisations.
        // --include-default-customizations=false and --disable-telemetry too, where this agy has them (agy_flags).
        Kind::Antigravity => &["acp", "--agent", "subcast"],
        Kind::Kimi | Kind::Opencode | Kind::Kilo | Kind::Mimo | Kind::Goose | Kind::Hermes | Kind::Omp => &["acp"],
        Kind::Copilot | Kind::Codebuddy | Kind::Auggie | Kind::Cline | Kind::QoderCn => &["--acp"],
        Kind::Cursor => &["--disable-auto-update", "acp"],
        Kind::Grok => &["agent", "stdio"],
        Kind::Dsh => &["--profile", "acp"],
        Kind::Kiro => &["acp", "--agent-engine", "v3", "--auth-method", "cli"],
        Kind::Droid => &["exec", "--output-format", "acp"],
        Kind::Devin => &["acp", "--process-model", "in-process"],
        _ => &[],
    }
}

fn acp_env(kind: Kind) -> &'static [(&'static str, &'static str)] {
    match kind {
        Kind::Gemini => &[("NO_BROWSER", "true")],
        Kind::Kilo => &[("KILO_ENABLE_QUESTION_TOOL", "false")],
        Kind::Mimo => &[("MIMOCODE_ENABLE_QUESTION_TOOL", "false")],
        Kind::Droid => &[("DROID_DISABLE_AUTO_UPDATE", "true"), ("FACTORY_DROID_AUTO_UPDATE_ENABLED", "false")],
        Kind::Cline => &[("CLINE_SESSION_BACKEND_MODE", "local")],
        Kind::Omp => &[("PI_NO_PTY", "1")],
        _ => &[],
    }
}

fn acp_scrub_env(kind: Kind) -> &'static [&'static str] {
    match kind {
        Kind::Copilot => &["COPILOT_ALLOW_ALL", "COPILOT_ASSISTED_APPROVAL"],
        _ => &[],
    }
}

/// Gemini CLI has taken `--acp` since 0.34 and `--experimental-acp` from 0.1.13 (still accepted, deprecated);
/// Qwen Code, its fork, followed it. Older versions have neither and exit with yargs' "Unknown argument: acp".
const ACP_FLAGS: [&str; 2] = ["--acp", "--experimental-acp"];

/// The flag each executable accepted, so later starts try it first and don't spend a process on the other.
static ACP_FLAG: once_cell::sync::Lazy<parking_lot::Mutex<HashMap<PathBuf, &'static str>>> = once_cell::sync::Lazy::new(Default::default);

fn uses_acp_flag(kind: Kind) -> bool { matches!(kind, Kind::Gemini | Kind::Qwen) }

/// The flags to try, the one that worked last time first.
fn acp_flag_order(known: Option<&'static str>) -> Vec<&'static str> {
    let mut v: Vec<&'static str> = known.into_iter().collect();
    v.extend(ACP_FLAGS.iter().copied().filter(|f| Some(*f) != known));
    v
}

/// What yargs prints when a version doesn't know the flag: "Unknown argument: acp",
/// "Unknown arguments: experimental-acp, experimentalAcp".
fn is_unknown_acp_arg(stderr: &str) -> bool {
    stderr.lines().any(|l| { let l = l.to_lowercase(); l.contains("unknown argument") && l.contains("acp") })
}

fn upgrade_command(kind: Kind) -> &'static str {
    if kind == Kind::Qwen { "npm i -g @qwen-code/qwen-code" } else { "npm i -g @google/gemini-cli" }
}

/// Said instead of the raw yargs error when neither flag is known.
fn too_old(kind: Kind, path: &Path) -> anyhow::Error {
    let (name, at, cmd) = (display(kind), path.display(), upgrade_command(kind));
    anyhow!("{name} 版本太旧，不支持 SubCast 需要的 ACP 模式（{at}）。请在终端运行 {cmd} 升级，再回到 SubCast 点「重新检测」")
}

#[cfg(test)]
mod live {
    use super::*;
    /// AGENTS=claude,codex,gemini… : asks each a tiny question twice (cold, then warm) and prints the times.
    /// MODEL=… asks on that model; ASK=… asks that instead.
    #[tokio::test(flavor = "multi_thread")]
    #[ignore]
    async fn ask_each_agent() {
        let want = std::env::var("AGENTS").unwrap_or_default();
        for f in detect().await {
            println!("found {:?} {} login={} at {}", f.kind, f.version, f.login, f.path);
            if !want.split(',').any(|w| w == f.kind.id()) { continue; }
            for round in ["cold", "warm"] {
                if round == "warm" { tokio::time::sleep(Duration::from_secs(5)).await; } // as between two questions
                let t0 = Instant::now();
                let (model, ask) = (std::env::var("MODEL").ok(), std::env::var("ASK").ok());
                let user = ask.as_deref().unwrap_or(r#"Reply exactly {"ok":true}"#);
                let r = complete(f.kind, Path::new(&f.path), Request { system: if ask.is_some() { "" } else { "Answer with JSON only." }, user, model: model.as_deref(), effort: None, json: ask.is_none() }, Arc::new(AtomicBool::new(false)), |_| {}).await;
                println!("  {round}: {:.1}s -> {:?}", t0.elapsed().as_secs_f64(), r.map(|s| s.chars().take(80).collect::<String>()));
            }
        }
    }
}

#[cfg(test)]
mod model_list_tests {
    use super::*;
    #[test]
    fn reads_codex_and_acp_listings() {
        let codex = json!({
            "data": [
                {
                    "id": "a",
                    "model": "gpt-x",
                    "displayName": "GPT X",
                    "defaultReasoningEffort": "medium",
                    "supportedReasoningEfforts": [
                        { "reasoningEffort": "low", "description": "Fast" },
                        { "reasoningEffort": "medium" },
                        { "reasoningEffort": "high" }
                    ]
                },
                { "model": "old", "hidden": true }
            ]
        });
        assert_eq!(
            parse_codex_models(codex["data"].as_array().unwrap()),
            vec![AgentModel {
                id: "gpt-x".into(),
                name: "GPT X".into(),
                efforts: vec!["low".into(), "medium".into(), "high".into()],
                default_effort: Some("medium".into()),
            }]
        );
        let acp = json!({ "sessionId": "s", "models": { "currentModelId": "k3", "availableModels": [{ "modelId": "k3", "name": "Kimi K3" }] } });
        assert_eq!(parse_acp_models(&acp)[0].id, "k3");
        assert!(parse_acp_models(&acp)[0].efforts.is_empty());
        let cfg = json!({
            "configOptions": [
                {
                    "id": "model",
                    "options": [
                        { "group": "x", "options": [{ "value": "m1", "name": "M1" }] },
                        { "value": "m2" },
                        { "value": "gpt-oss-120b-medium", "name": "GPT-OSS 120B (Medium)" }
                    ]
                },
                {
                    "id": "thought_level",
                    "currentValue": "high",
                    "options": [{ "value": "low" }, { "value": "medium" }, { "value": "high" }]
                }
            ]
        });
        let parsed = parse_acp_models(&cfg);
        // Deduplicated base models only (no m1-low / m1-high Cartesian explosion).
        assert_eq!(parsed.iter().map(|m| m.id.as_str()).collect::<Vec<_>>(), ["m1", "m2", "gpt-oss-120b-medium"]);
        assert_eq!(parsed[0].efforts, vec!["low", "medium", "high"]);
        assert_eq!(parsed[0].default_effort.as_deref(), Some("high"));
        assert!(parsed[2].efforts.is_empty());
    }
}

#[cfg(test)]
mod agy_tests {
    use super::*;

    // As agy 1.5.16 answers session/new (shortened).
    fn options() -> Value {
        json!([
            { "id": "model", "category": "model", "type": "select", "currentValue": "gemini-4-neon", "options": [
                { "value": "gemini-4-neon", "name": "Gemini 4 Neon" }, { "value": "gemini-3.8-flash", "name": "Gemini 3.8 Flash" },
                { "value": "claude-sonnet-5-5", "name": "Claude Sonnet 5.5" }, { "value": "gpt-oss-120b-medium", "name": "GPT-OSS 120B (Medium)" }] },
            { "id": "thought_level", "category": "thought_level", "type": "select", "currentValue": "high", "options": [{ "value": "low" }, { "value": "high" }] }
        ])
    }

    #[test]
    fn a_listed_id_agy_ignores_is_not_applied() {
        // agy answered set_config_option model=gemini-4-neon-high with success and kept gemini-4-neon.
        let r = json!({ "configOptions": options() });
        assert!(!config_applied(&r, "model", "gemini-4-neon-high"));
        assert!(config_applied(&r, "model", "gemini-4-neon"));
        assert!(config_applied(&r, "thought_level", "high"));
        // Agents that answer {} are taken at their word.
        assert!(config_applied(&json!({}), "model", "anything"));
    }

    #[test]
    fn listed_ids_split_into_family_and_level() {
        let o = options();
        assert_eq!(split_leveled(&o, "gemini-3.8-flash-medium"), Some(("gemini-3.8-flash".into(), "medium".into())));
        assert_eq!(split_leveled(&o, "claude-sonnet-5-5-low"), Some(("claude-sonnet-5-5".into(), "low".into())));
        // A value that is itself a model (its "-medium" is part of the name) has nothing to split.
        assert_eq!(split_leveled(&o, "gpt-oss-120b-medium"), None);
        assert_eq!(split_leveled(&o, "gemini-9-unknown-high"), None);
        assert_eq!(split_leveled(&o, "gemini-3.8-flash-turbo"), None);
    }

    #[test]
    fn optional_flags_follow_the_help() {
        let new = "Usage: agy acp [flags]\n\nStart the Agent Client Protocol (ACP) stdio server\n  --agent  Agent\n  --disable-telemetry  If true\n  --include-default-customizations  Include default customizations (default true)\n  --process-per-session  Serve each session from an isolated worker process\n";
        assert_eq!(agy_flags(new).unwrap(), ["--include-default-customizations=false", "--disable-telemetry"]);
        let older = "Usage: agy acp [flags]\n\nStart the Agent Client Protocol (ACP) stdio server\n  --agent  Agent\n";
        assert!(agy_flags(older).unwrap().is_empty());
        // No answer: not known to be old.
        assert!(agy_flags("").unwrap().is_empty());
        // An agy from before `acp` prints its own usage.
        let before = "Usage of agy:\n  --model  Model for the current CLI session\n  -p  Short alias for --print\n";
        let e = agy_flags(before).unwrap_err();
        assert!(friendly(Kind::Antigravity, e).to_string().contains("agy update"));
    }

    #[test]
    fn errors_agy_writes_as_the_reply() {
        let quota = "Here is part of it.\n\n⚠ Individual quota reached. Please upgrade your subscription to increase your limits. Resets in 1h18m40s.\n";
        let line = agy_error_line(quota).unwrap();
        let f = friendly(Kind::Antigravity, anyhow!("{line}")).to_string();
        assert!(f.contains("1h18m40s") && f.contains("额度用完"), "{f}");
        let third = friendly(Kind::Antigravity, anyhow!("⚠ Third-party quota reached. Please switch to Gemini models. Resets in 3h22m19s.")).to_string();
        assert!(third.contains("Claude / GPT") && third.contains("3h22m19s"), "{third}");
        let r429 = agy_error_line("\n⚠ RESOURCE_EXHAUSTED (code 429): Resource has been exhausted (e.g. check quota).\n").unwrap();
        assert!(friendly(Kind::Antigravity, anyhow!("{r429}")).to_string().contains("429"));
        let busy = "⚠ Our servers are experiencing high traffic right now, please try again in a minute. (UNAVAILABLE (code 503): No capacity available for model gemini-3.8-flash-high on the server)";
        assert!(friendly(Kind::Antigravity, anyhow!("{}", agy_error_line(busy).unwrap())).to_string().contains("服务器正忙"));
        let banned = "⚠ This service has been disabled in this account for violation of Terms of Service. Please submit an appeal to continue using this product.";
        assert!(friendly(Kind::Antigravity, anyhow!("{}", agy_error_line(banned).unwrap())).to_string().contains("申诉"));
        // An answer that merely mentions a warning is an answer.
        assert_eq!(agy_error_line("{\"ok\":true}"), None);
        assert_eq!(agy_error_line("⚠ Note: this word has two meanings."), None);
        assert_eq!(agy_error_line("⚠ RESOURCE_EXHAUSTED came up earlier.\nBut here is the answer."), None);
    }

    #[test]
    fn start_failures_of_an_old_agy_say_to_update() {
        let f = friendly(Kind::Antigravity, anyhow!("本机 AI 意外退出：flag provided but not defined: -disable-telemetry")).to_string();
        assert!(f.contains("agy update"), "{f}");
        // Other agents keep their own wording.
        let g = friendly(Kind::Kimi, anyhow!("flag provided but not defined: -x")).to_string();
        assert!(!g.contains("agy"));
    }
}

#[cfg(test)]
mod acp_flag_tests {
    use super::*;
    #[test]
    fn tries_the_remembered_flag_first() {
        assert_eq!(acp_flag_order(None), ["--acp", "--experimental-acp"]);
        assert_eq!(acp_flag_order(Some("--experimental-acp")), ["--experimental-acp", "--acp"]);
        assert_eq!(acp_flag_order(Some("--acp")), ["--acp", "--experimental-acp"]);
        assert!(uses_acp_flag(Kind::Gemini) && uses_acp_flag(Kind::Qwen) && !uses_acp_flag(Kind::Kimi));
        assert!(acp_args(Kind::Gemini).is_empty());
    }

    #[test]
    fn recognises_yargs_rejecting_the_flag() {
        // What Gemini CLI 0.1.9 prints for each flag.
        assert!(is_unknown_acp_arg("Usage: gemini [options]\n\nUnknown argument: acp\n"));
        assert!(is_unknown_acp_arg("Unknown arguments: experimental-acp, experimentalAcp"));
        assert!(!is_unknown_acp_arg("Unknown argument: disable-telemetry"));
        assert!(!is_unknown_acp_arg("Error authenticating: acp session failed"));
        assert!(!is_unknown_acp_arg(""));
    }

    #[test]
    fn too_old_names_the_install_and_the_upgrade() {
        let m = too_old(Kind::Gemini, Path::new("/opt/homebrew/bin/gemini")).to_string();
        assert!(m.starts_with("Gemini CLI 版本太旧"), "{m}");
        assert!(m.contains("/opt/homebrew/bin/gemini") && m.contains("npm i -g @google/gemini-cli"), "{m}");
        assert!(!m.contains("Unknown argument"));
        assert!(too_old(Kind::Qwen, Path::new("qwen")).to_string().contains("@qwen-code/qwen-code"));
    }

    #[test]
    fn writes_and_cleans_up_claude_system_prompt_file() {
        let path;
        {
            let f = transport::write_system_prompt_file("long transcript\n中文测试").unwrap();
            path = f.path().to_owned();
            assert_eq!(std::fs::read_to_string(&path).unwrap(), "long transcript\n中文测试");
        }
        assert!(!path.exists());
    }

    /// GEMINI_PATH=/path/to/gemini : starts it the way SubCast does and prints the outcome and the flag it took.
    #[tokio::test(flavor = "multi_thread")]
    #[ignore]
    async fn start_given_gemini() {
        let path = PathBuf::from(std::env::var("GEMINI_PATH").expect("GEMINI_PATH"));
        let r = probe(Kind::Gemini, &path).await;
        println!("probe: {r:?}\nflag: {:?}", ACP_FLAG.lock().get(&path));
    }
}

#[cfg(test)]
mod pool_tests {
    use super::*;

    static TEST_LOCK: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

    #[tokio::test(flavor = "multi_thread")]
    async fn slot_guard_releases_on_future_drop_and_wakes_fifo_waiter() {
        let _lock = TEST_LOCK.lock().await;
        let _ = reset_pool(Some(Kind::Opencode)).await;
        set_max_parallel(1);

        let c1 = Arc::new(AtomicBool::new(false));
        let g1 = POOL.acquire(Kind::Opencode, c1, &|_| {}).await.unwrap();

        let order = Arc::new(parking_lot::Mutex::new(Vec::new()));
        let status_seen = Arc::new(parking_lot::Mutex::new(String::new()));

        let o1 = Arc::clone(&order);
        let s1 = Arc::clone(&status_seen);
        let h1 = tokio::spawn(async move {
            let c = Arc::new(AtomicBool::new(false));
            let _g = POOL.acquire(Kind::Opencode, c, &|msg| {
                *s1.lock() = msg.to_string();
            }).await.unwrap();
            o1.lock().push(1usize);
        });

        // Give h1 a moment to enqueue before spawning h2 so FIFO order is deterministic.
        tokio::time::sleep(Duration::from_millis(30)).await;
        let o2 = Arc::clone(&order);
        let h2 = tokio::spawn(async move {
            let c = Arc::new(AtomicBool::new(false));
            let _g = POOL.acquire(Kind::Opencode, c, &|_| {}).await.unwrap();
            o2.lock().push(2usize);
        });

        tokio::time::sleep(Duration::from_millis(30)).await;
        assert!(status_seen.lock().contains("排队中"));

        // Simulate timeout dropping the active future while holding g1.
        let timed_out = tokio::time::timeout(Duration::from_millis(20), async move {
            let _held = g1;
            std::future::pending::<()>().await;
        }).await;
        assert!(timed_out.is_err());

        h1.await.unwrap();
        h2.await.unwrap();
        assert_eq!(*order.lock(), vec![1, 2]);
        let snap = pool_status().into_iter().find(|s| s.kind == Kind::Opencode);
        assert!(snap.is_none_or(|s| s.active == 0 && s.queued == 0));

        set_max_parallel(3);
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn reset_pool_clears_active_and_fails_queued_waiters() {
        let _lock = TEST_LOCK.lock().await;
        let _ = reset_pool(Some(Kind::Qwen)).await;
        set_max_parallel(1);

        let c1 = Arc::new(AtomicBool::new(false));
        let g1 = POOL.acquire(Kind::Qwen, c1.clone(), &|_| {}).await.unwrap();

        let h_wait = tokio::spawn(async move {
            let c2 = Arc::new(AtomicBool::new(false));
            POOL.acquire(Kind::Qwen, c2, &|_| {}).await
        });
        tokio::time::sleep(Duration::from_millis(30)).await;

        let _ = reset_pool(Some(Kind::Qwen)).await;
        assert!(c1.load(Ordering::Relaxed));
        let err = h_wait.await.unwrap().err().unwrap();
        assert!(err.to_string().contains("重置"));

        drop(g1);
        let snap = pool_status().into_iter().find(|s| s.kind == Kind::Qwen);
        assert!(snap.is_none_or(|s| s.active == 0 && s.queued == 0));

        set_max_parallel(3);
    }
}
