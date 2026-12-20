//! Smart update checking and safe in-app upgrading for local third-party CLI agents.
//! Absorbs Orca's release-feed lookup, package-manager ownership detection, unwritable-directory
//! guarding, interactive-prompt aborting, ANSI-stripped failure output, and post-update verification.
use crate::agents::{self, Kind};
use anyhow::{anyhow, Result};
use once_cell::sync::Lazy;
use regex::Regex;
use serde::Serialize;
use serde_json::Value;
use std::cmp::Ordering;
use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::Arc;
use std::time::{Duration, Instant};
use tokio::io::AsyncReadExt;
use tokio::sync::{Mutex, Semaphore};

const RELEASE_CACHE_TTL: Duration = Duration::from_secs(3600);
const HTTP_TIMEOUT: Duration = Duration::from_secs(10);
const UPDATER_TIMEOUT: Duration = Duration::from_secs(15 * 60);
const MAX_OUTPUT_BYTES: usize = 64 * 1024;
const UNANSWERABLE_PROMPT: &str = "Install anyways?";
const ACP_REGISTRY_URL: &str = "https://cdn.agentclientprotocol.com/registry/v1/latest/registry.json";
const AGY_MANIFESTS_BASE: &str =
    "https://antigravity-cli-auto-updater-974169037036.us-central1.run.app/manifests";

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum ReleaseSource {
    Npm { package: &'static str },
    Github { repo: &'static str, tag_prefix: &'static str },
    HomebrewCask { cask: String },
    HomebrewFormula { formula: String },
    AcpRegistry { id: &'static str },
    AgyManifest,
    GrokCheck,
    None,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct HomebrewKeg {
    pub keg: String,
    pub cask: bool,
}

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

struct CachedValue<T> {
    value: T,
    fetched_at: Instant,
}

static RELEASE_CACHE: Lazy<Mutex<HashMap<String, CachedValue<Option<String>>>>> =
    Lazy::new(Default::default);
static ACP_REGISTRY_CACHE: Lazy<Mutex<Option<CachedValue<HashMap<String, String>>>>> =
    Lazy::new(Default::default);
static UPDATE_SEMAPHORE: Lazy<Semaphore> = Lazy::new(|| Semaphore::new(2));
static IN_FLIGHT_UPDATES: Lazy<parking_lot::Mutex<HashSet<Kind>>> = Lazy::new(Default::default);

struct InFlightGuard(Kind);
impl Drop for InFlightGuard {
    fn drop(&mut self) {
        IN_FLIGHT_UPDATES.lock().remove(&self.0);
    }
}

// ── Version Parsing & Semver Comparison ──────────────────────────────────────

static SEMVER_RE: Lazy<Regex> = Lazy::new(|| {
    Regex::new(r"(?i)v?(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)").expect("valid semver regex")
});

/// Extracts a normalized semver string from CLI `--version` output or a release tag.
/// For legacy Cursor calendar builds (`YYYY.MM.DD-<commit>`), strips the commit hash suffix.
pub fn parse_cli_version(kind: Kind, raw: &str) -> Option<String> {
    let cap = SEMVER_RE.captures(raw.trim())?;
    let ver = cap.get(1)?.as_str().to_string();
    if kind == Kind::Cursor {
        if let Some(major_str) = ver.split('.').next() {
            if let Ok(major) = major_str.parse::<u64>() {
                if major >= 2000 {
                    return ver.split('-').next().map(str::to_string);
                }
            }
        }
    }
    Some(ver)
}

fn parse_core_and_pre(v: &str) -> Option<([u64; 3], Option<&str>)> {
    let s = v.trim().strip_prefix('v').or_else(|| v.trim().strip_prefix('V')).unwrap_or(v.trim());
    let (core, pre) = match s.split_once('-') {
        Some((c, p)) => (c, Some(p)),
        None => (s, None),
    };
    let mut parts = core.split('.');
    let major = parts.next()?.parse::<u64>().ok()?;
    let minor = parts.next()?.parse::<u64>().ok()?;
    let patch_raw = parts.next()?;
    let patch = patch_raw.split('+').next()?.parse::<u64>().ok()?;
    Some(([major, minor, patch], pre))
}

fn compare_prerelease(a: &str, b: &str) -> Ordering {
    let a_parts: Vec<&str> = a.split('.').collect();
    let b_parts: Vec<&str> = b.split('.').collect();
    for i in 0..a_parts.len().max(b_parts.len()) {
        match (a_parts.get(i), b_parts.get(i)) {
            (Some(ap), Some(bp)) if ap == bp => continue,
            (Some(ap), Some(bp)) => match (ap.parse::<u64>(), bp.parse::<u64>()) {
                (Ok(an), Ok(bn)) => return an.cmp(&bn),
                (Ok(_), Err(_)) => return Ordering::Less,
                (Err(_), Ok(_)) => return Ordering::Greater,
                (Err(_), Err(_)) => return ap.cmp(bp),
            },
            (None, Some(_)) => return Ordering::Less,
            (Some(_), None) => return Ordering::Greater,
            (None, None) => break,
        }
    }
    Ordering::Equal
}

/// Compares two semver strings (`prerelease < stable`).
pub fn compare_versions(a: &str, b: &str) -> Ordering {
    let Some((ac, ap)) = parse_core_and_pre(a) else {
        return a.cmp(b);
    };
    let Some((bc, bp)) = parse_core_and_pre(b) else {
        return a.cmp(b);
    };
    match ac.cmp(&bc) {
        Ordering::Equal => match (ap, bp) {
            (None, None) => Ordering::Equal,
            (Some(_), None) => Ordering::Less,
            (None, Some(_)) => Ordering::Greater,
            (Some(pa), Some(pb)) => compare_prerelease(pa, pb),
        },
        ord => ord,
    }
}

// ── Install Ownership Detection ──────────────────────────────────────────────

static HOMEBREW_RE: Lazy<Regex> =
    Lazy::new(|| Regex::new(r"/(Caskroom|Cellar)/([^/]+)/").expect("valid homebrew regex"));

pub fn homebrew_owner(real_path: &str) -> Option<HomebrewKeg> {
    let normalized = real_path.replace('\\', "/");
    let cap = HOMEBREW_RE.captures(&normalized)?;
    let kind = cap.get(1)?.as_str();
    let keg = cap.get(2)?.as_str().to_string();
    Some(HomebrewKeg { keg, cask: kind == "Caskroom" })
}

fn delivering_homebrew(
    real_path: &str,
    installed: &str,
    casks: &[&str],
    formulae: &[&str],
    since: Option<&str>,
) -> Option<HomebrewKeg> {
    let owner = homebrew_owner(real_path)?;
    let allowed = if owner.cask {
        casks.contains(&owner.keg.as_str())
    } else {
        formulae.contains(&owner.keg.as_str())
    };
    if !allowed {
        return None;
    }
    if let Some(min_ver) = since {
        if compare_versions(installed, min_ver) == Ordering::Less {
            return None;
        }
    }
    Some(owner)
}

fn brew_upgrade_cmd(keg: &HomebrewKeg) -> String {
    if keg.cask {
        format!("brew upgrade --cask {}", keg.keg)
    } else {
        format!("brew upgrade {}", keg.keg)
    }
}

fn brew_release_source(keg: &HomebrewKeg) -> ReleaseSource {
    if keg.cask {
        ReleaseSource::HomebrewCask { cask: keg.keg.clone() }
    } else {
        ReleaseSource::HomebrewFormula { formula: keg.keg.clone() }
    }
}

pub fn winget_upgrade(real_path: &str, package_id: &str) -> Option<String> {
    let lower = real_path.replace('\\', "/").to_lowercase();
    let needle = format!("/winget/packages/{}_", package_id.to_lowercase());
    lower
        .contains(&needle)
        .then(|| format!("winget upgrade --id {package_id} -e"))
}

pub fn is_codex_desktop_bundle(real_path: &str) -> bool {
    let p = real_path.replace('\\', "/");
    p.contains("/Codex.app/") || p.contains("/ChatGPT.app/")
}

pub fn is_dsh_desktop_bundle(real_path: &str) -> bool {
    let p = real_path.replace('\\', "/").to_lowercase();
    p.contains("/deepseek harness.app/contents/resources/runtime/cli/")
        || p.contains("/deepseek harness/resources/runtime/cli/")
}

fn is_npm_install(real_path: &str) -> bool {
    let p = real_path.replace('\\', "/");
    p.contains("/node_modules/")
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

fn own_brew_on_macos_std(real_path: &str) -> bool {
    let p = real_path.replace('\\', "/");
    cfg!(target_os = "macos") && (p.starts_with("/opt/homebrew/") || p.starts_with("/usr/local/"))
}

// ── Per-Kind Release Sources & Update Plans ──────────────────────────────────

pub fn release_source(kind: Kind, installed: &str, real_path: &str) -> ReleaseSource {
    match kind {
        Kind::Claude => {
            if let Some(keg) =
                delivering_homebrew(real_path, installed, &["claude-code", "claude-code@latest"], &[], None)
            {
                return brew_release_source(&keg);
            }
            ReleaseSource::Npm { package: "@anthropic-ai/claude-code" }
        }
        Kind::Codex => {
            if let Some(keg) = delivering_homebrew(real_path, installed, &["codex"], &[], None) {
                return brew_release_source(&keg);
            }
            if is_codex_desktop_bundle(real_path) {
                return ReleaseSource::None;
            }
            ReleaseSource::Github { repo: "openai/codex", tag_prefix: "rust-v" }
        }
        Kind::Antigravity => ReleaseSource::AgyManifest,
        Kind::Gemini => {
            if let Some(keg) = delivering_homebrew(real_path, installed, &[], &["gemini-cli"], None) {
                return brew_release_source(&keg);
            }
            ReleaseSource::Npm { package: "@google/gemini-cli" }
        }
        Kind::Qwen => {
            if let Some(keg) = delivering_homebrew(real_path, installed, &[], &["qwen-code"], None) {
                return brew_release_source(&keg);
            }
            ReleaseSource::Npm { package: "@qwen-code/qwen-code" }
        }
        Kind::Kimi => {
            if let Some(keg) = delivering_homebrew(real_path, installed, &[], &["kimi-code"], None) {
                return brew_release_source(&keg);
            }
            ReleaseSource::Npm { package: "@moonshot-ai/kimi-code" }
        }
        Kind::Opencode => {
            if let Some(keg) = delivering_homebrew(real_path, installed, &[], &["opencode"], Some("2.0.0")) {
                return brew_release_source(&keg);
            }
            if compare_versions(installed, "2.0.0") != Ordering::Less {
                ReleaseSource::Npm { package: "@opencode/cli" }
            } else {
                ReleaseSource::Npm { package: "opencode-ai" }
            }
        }
        Kind::Copilot => ReleaseSource::Npm { package: "@github/copilot" },
        Kind::Cursor => ReleaseSource::AcpRegistry { id: "cursor" },
        Kind::Grok => {
            if let Some(keg) = delivering_homebrew(real_path, installed, &["grok-build"], &[], None) {
                return brew_release_source(&keg);
            }
            ReleaseSource::GrokCheck
        }
        Kind::Dsh => {
            if is_dsh_desktop_bundle(real_path) {
                return ReleaseSource::None;
            }
            if let Some(keg) = delivering_homebrew(real_path, installed, &[], &["deepseek-harness"], None) {
                return brew_release_source(&keg);
            }
            ReleaseSource::Npm { package: "@deepseek-ai/dsh" }
        }
        Kind::Codebuddy => ReleaseSource::Npm { package: "@tencent-ai/codebuddy-code" },
        Kind::Kilo => ReleaseSource::Npm { package: "@kilocode/cli" },
        Kind::Mimo => {
            if let Some(keg) = delivering_homebrew(real_path, installed, &[], &["mimo-code"], None) {
                return brew_release_source(&keg);
            }
            ReleaseSource::Npm { package: "@mimo-ai/cli" }
        }
        Kind::Goose => ReleaseSource::Github { repo: "aaif-goose/goose", tag_prefix: "v" },
        Kind::Auggie => ReleaseSource::Npm { package: "@augmentcode/auggie" },
        Kind::Hermes => ReleaseSource::Github { repo: "NousResearch/hermes-agent", tag_prefix: "v" },
        Kind::Devin => {
            if let Some(keg) = delivering_homebrew(real_path, installed, &["devin-cli"], &[], None) {
                return brew_release_source(&keg);
            }
            ReleaseSource::AcpRegistry { id: "devin" }
        }
        Kind::Omp => ReleaseSource::Npm { package: "@oh-my-pi/pi-coding-agent" },
        Kind::Cline => ReleaseSource::Npm { package: "cline" },
        Kind::Droid => ReleaseSource::AcpRegistry { id: "droid" },
        Kind::Kiro => ReleaseSource::AcpRegistry { id: "kiro" },
        Kind::QoderCn => ReleaseSource::None,
    }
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

fn manual_cmd(command: impl Into<String>) -> UpdatePlan {
    UpdatePlan {
        runnable: false,
        args: Vec::new(),
        command: command.into(),
        url: None,
        message: None,
    }
}

fn manual_url(url: &str, label: &str) -> UpdatePlan {
    UpdatePlan {
        runnable: false,
        args: Vec::new(),
        command: label.to_string(),
        url: Some(url.to_string()),
        message: None,
    }
}

pub fn update_plan(kind: Kind, installed: &str, real_path: &str, exe: &str) -> UpdatePlan {
    let mut plan = match kind {
        Kind::Claude => {
            if let Some(keg) =
                delivering_homebrew(real_path, installed, &["claude-code", "claude-code@latest"], &[], None)
            {
                return manual_cmd(brew_upgrade_cmd(&keg));
            }
            if let Some(cmd) = winget_upgrade(real_path, "Anthropic.ClaudeCode") {
                return manual_cmd(cmd);
            }
            self_plan(exe, &["update"])
        }
        Kind::Codex => {
            if is_codex_desktop_bundle(real_path) {
                return manual_url("https://chatgpt.com/codex", "通过 Codex 桌面应用更新");
            }
            if let Some(keg) = delivering_homebrew(real_path, installed, &["codex"], &[], None) {
                if !own_brew_on_macos_std(real_path) {
                    return manual_cmd(brew_upgrade_cmd(&keg));
                }
            }
            if let Some(cmd) = winget_upgrade(real_path, "OpenAI.Codex") {
                return manual_cmd(cmd);
            }
            if compare_versions(installed, "0.126.0") != Ordering::Less {
                self_plan(exe, &["update"])
            } else if is_npm_install(real_path) {
                manual_cmd("npm install -g @openai/codex@latest")
            } else if let Some(keg) = homebrew_owner(real_path) {
                manual_cmd(brew_upgrade_cmd(&keg))
            } else {
                manual_cmd(agents::catalog_meta(kind).install_command)
            }
        }
        Kind::Antigravity => self_plan(exe, &["update"]),
        Kind::Gemini => {
            if let Some(keg) = delivering_homebrew(real_path, installed, &[], &["gemini-cli"], None) {
                return manual_cmd(brew_upgrade_cmd(&keg));
            }
            manual_cmd("npm install -g @google/gemini-cli@latest")
        }
        Kind::Qwen => {
            if let Some(keg) = delivering_homebrew(real_path, installed, &[], &["qwen-code"], None) {
                return manual_cmd(brew_upgrade_cmd(&keg));
            }
            if compare_versions(installed, "0.20.0") != Ordering::Less {
                self_plan(exe, &["update"])
            } else {
                manual_cmd("npm install -g @qwen-code/qwen-code@latest")
            }
        }
        Kind::Kimi => {
            if let Some(keg) = delivering_homebrew(real_path, installed, &[], &["kimi-code"], None) {
                return manual_cmd(brew_upgrade_cmd(&keg));
            }
            if compare_versions(installed, "2.0.0") != Ordering::Less {
                self_plan(exe, &["update", "--yes"])
            } else {
                manual_cmd(agents::catalog_meta(kind).install_command)
            }
        }
        Kind::Opencode => self_plan(exe, &["upgrade"]),
        Kind::Copilot => self_plan(exe, &["update"]),
        Kind::Cursor => self_plan(exe, &["update"]),
        Kind::Grok => {
            if let Some(keg) = delivering_homebrew(real_path, installed, &["grok-build"], &[], None) {
                return manual_cmd(brew_upgrade_cmd(&keg));
            }
            if let Some(cmd) = winget_upgrade(real_path, "xAI.GrokBuild") {
                return manual_cmd(cmd);
            }
            self_plan(exe, &["update"])
        }
        Kind::Dsh => {
            if let Some(keg) = delivering_homebrew(real_path, installed, &[], &["deepseek-harness"], None) {
                return manual_cmd(brew_upgrade_cmd(&keg));
            }
            if is_dsh_desktop_bundle(real_path) {
                return manual_url(
                    "https://deepseek-harness.github.io/deepseek-harness/",
                    "通过 DeepSeek Harness 桌面应用更新",
                );
            }
            manual_cmd("npm install -g @deepseek-ai/dsh@latest")
        }
        Kind::Codebuddy => self_plan(exe, &["update"]),
        Kind::Kilo => self_plan(exe, &["upgrade"]),
        Kind::Mimo => {
            if let Some(keg) = delivering_homebrew(real_path, installed, &[], &["mimo-code"], None) {
                return manual_cmd(brew_upgrade_cmd(&keg));
            }
            self_plan(exe, &["upgrade"])
        }
        Kind::Goose => self_plan(exe, &["update"]),
        Kind::Auggie => manual_cmd("npm install -g @augmentcode/auggie@latest"),
        Kind::Hermes => {
            if homebrew_owner(real_path).is_some_and(|k| k.keg == "hermes-agent") {
                manual_cmd(agents::catalog_meta(kind).install_command)
            } else {
                manual_cmd("hermes update")
            }
        }
        Kind::Devin => {
            if let Some(keg) = delivering_homebrew(real_path, installed, &["devin-cli"], &[], None) {
                return manual_cmd(brew_upgrade_cmd(&keg));
            }
            manual_cmd("devin update")
        }
        Kind::Omp => self_plan(exe, &["update"]),
        Kind::Cline => manual_cmd("npm install -g cline@latest"),
        Kind::Droid | Kind::Kiro | Kind::QoderCn => {
            manual_cmd(agents::catalog_meta(kind).install_command)
        }
    };

    if plan.runnable && kind != Kind::Copilot && is_unwritable_dir(real_path) {
        let dir = Path::new(real_path)
            .parent()
            .map(|d| d.display().to_string())
            .unwrap_or_else(|| real_path.to_string());
        let msg = format!("{} 所在目录（{dir}）没有写入权限，请在终端使用管理员权限或原包管理器升级。", agents::display(kind));
        plan.runnable = false;
        plan.args.clear();
        plan.message = Some(msg);
    }
    plan
}

// ── Release Feed Fetchers ────────────────────────────────────────────────────

fn cache_key(source: &ReleaseSource) -> Option<String> {
    match source {
        ReleaseSource::Npm { package } => Some(format!("npm:{package}")),
        ReleaseSource::Github { repo, tag_prefix } => Some(format!("gh:{repo}:{tag_prefix}")),
        ReleaseSource::HomebrewCask { cask } => Some(format!("brew-cask:{cask}")),
        ReleaseSource::HomebrewFormula { formula } => Some(format!("brew-formula:{formula}")),
        ReleaseSource::AcpRegistry { id } => Some(format!("acp:{id}")),
        ReleaseSource::AgyManifest => Some("agy-manifest".to_string()),
        ReleaseSource::GrokCheck => Some("grok-check".to_string()),
        ReleaseSource::None => None,
    }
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

fn agy_manifest_platform() -> Option<&'static str> {
    let os = if cfg!(target_os = "macos") {
        "darwin"
    } else if cfg!(target_os = "linux") {
        "linux"
    } else if cfg!(target_os = "windows") {
        "windows"
    } else {
        return None;
    };
    let arch = if cfg!(target_arch = "aarch64") {
        "arm64"
    } else if cfg!(target_arch = "x86_64") {
        "amd64"
    } else {
        return None;
    };
    Some(match (os, arch) {
        ("darwin", "arm64") => "darwin-arm64",
        ("darwin", "amd64") => "darwin-amd64",
        ("linux", "arm64") => "linux-arm64",
        ("linux", "amd64") => "linux-amd64",
        ("windows", "arm64") => "windows-arm64",
        ("windows", "amd64") => "windows-amd64",
        _ => return None,
    })
}

async fn fetch_acp_registry_version(id: &str, force: bool) -> Option<String> {
    if !force {
        let guard = ACP_REGISTRY_CACHE.lock().await;
        if let Some(cached) = guard.as_ref() {
            if cached.fetched_at.elapsed() < RELEASE_CACHE_TTL {
                return cached.value.get(id).cloned();
            }
        }
    }
    let json = fetch_json_timeout(ACP_REGISTRY_URL).await.ok()?;
    let mut map = HashMap::new();
    for entry in json["agents"].as_array().into_iter().flatten() {
        if let (Some(aid), Some(ver)) = (entry["id"].as_str(), entry["version"].as_str()) {
            if !ver.trim().is_empty() {
                map.insert(aid.to_string(), ver.trim().to_string());
            }
        }
    }
    let result = map.get(id).cloned();
    *ACP_REGISTRY_CACHE.lock().await = Some(CachedValue {
        value: map,
        fetched_at: Instant::now(),
    });
    result
}

async fn fetch_grok_latest(path: &Path) -> Option<String> {
    let mut c = agents::base_command(path);
    c.args(["update", "--check", "--json"])
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    let out = tokio::time::timeout(HTTP_TIMEOUT, c.output()).await.ok()?.ok()?;
    let text = String::from_utf8_lossy(&out.stdout);
    let v: Value = serde_json::from_str(text.trim()).ok()?;
    for key in ["latestVersion", "latest", "version"] {
        if let Some(raw) = v[key].as_str() {
            if let Some(ver) = parse_cli_version(Kind::Grok, raw) {
                return Some(ver);
            }
        }
    }
    None
}

async fn fetch_release_version(source: &ReleaseSource, binary_path: &Path, force: bool) -> Option<String> {
    let key = cache_key(source)?;
    if !force && !matches!(source, ReleaseSource::AcpRegistry { .. }) {
        let guard = RELEASE_CACHE.lock().await;
        if let Some(c) = guard.get(&key) {
            if c.fetched_at.elapsed() < RELEASE_CACHE_TTL {
                return c.value.clone();
            }
        }
    }

    let fetched = match source {
        ReleaseSource::Npm { package } => {
            let encoded = package.replace('/', "%2f");
            let url = format!("https://registry.npmjs.org/{encoded}/latest");
            fetch_json_timeout(&url)
                .await
                .ok()
                .and_then(|v| v["version"].as_str().map(str::to_string))
        }
        ReleaseSource::Github { repo, tag_prefix } => {
            let url = format!("https://api.github.com/repos/{repo}/releases/latest");
            fetch_json_timeout(&url).await.ok().and_then(|v| {
                let tag = v["tag_name"].as_str()?;
                let trimmed = tag.strip_prefix(tag_prefix).unwrap_or(tag);
                SEMVER_RE.captures(trimmed).and_then(|c| c.get(1).map(|m| m.as_str().to_string()))
            })
        }
        ReleaseSource::HomebrewCask { cask } => {
            let url = format!("https://formulae.brew.sh/api/cask/{cask}.json");
            fetch_json_timeout(&url)
                .await
                .ok()
                .and_then(|v| v["version"].as_str().map(str::to_string))
        }
        ReleaseSource::HomebrewFormula { formula } => {
            let url = format!("https://formulae.brew.sh/api/formula/{formula}.json");
            fetch_json_timeout(&url)
                .await
                .ok()
                .and_then(|v| v["versions"]["stable"].as_str().map(str::to_string))
        }
        ReleaseSource::AcpRegistry { id } => return fetch_acp_registry_version(id, force).await,
        ReleaseSource::AgyManifest => {
            let plat = agy_manifest_platform()?;
            let url = format!("{AGY_MANIFESTS_BASE}/{plat}.json");
            fetch_json_timeout(&url)
                .await
                .ok()
                .and_then(|v| v["version"].as_str().map(str::to_string))
        }
        ReleaseSource::GrokCheck => fetch_grok_latest(binary_path).await,
        ReleaseSource::None => return None,
    };

    if fetched.is_some() {
        RELEASE_CACHE.lock().await.insert(
            key,
            CachedValue {
                value: fetched.clone(),
                fetched_at: Instant::now(),
            },
        );
    }
    fetched
}

async fn invalidate_cache(source: &ReleaseSource) {
    if let Some(key) = cache_key(source) {
        RELEASE_CACHE.lock().await.remove(&key);
    }
    if matches!(source, ReleaseSource::AcpRegistry { .. }) {
        *ACP_REGISTRY_CACHE.lock().await = None;
    }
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
        let src = release_source(f.kind, &installed, &real_path);
        let raw_latest = fetch_release_version(&src, &bin_path, force).await?;
        let latest = parse_cli_version(f.kind, &raw_latest)?;
        if compare_versions(&installed, &latest) != Ordering::Less {
            return None;
        }
        let exe_name = bin_path
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or(f.kind.exe());
        let plan = update_plan(f.kind, &installed, &real_path, exe_name);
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

fn push_tail(buf: &mut Vec<u8>, chunk: &[u8]) {
    buf.extend_from_slice(chunk);
    if buf.len() > MAX_OUTPUT_BYTES {
        let drop_n = buf.len() - MAX_OUTPUT_BYTES;
        buf.drain(0..drop_n);
    }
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

    let bin_path = agents::path_of(kind)
        .ok_or_else(|| anyhow!("未找到 {} 可执行文件", agents::display(kind)))?;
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
    let plan = update_plan(kind, &installed_before, &real_path, exe_name);
    if !plan.runnable {
        return Err(anyhow!(
            "{}",
            plan.message
                .unwrap_or_else(|| format!("请手动执行升级命令：{}", plan.command))
        ));
    }
    let src = release_source(kind, &installed_before, &real_path);
    let latest = fetch_release_version(&src, &bin_path, false)
        .await
        .and_then(|raw| parse_cli_version(kind, &raw));

    // Close warm idle processes for this CLI before replacing its binary.
    let _ = agents::reset_pool(Some(kind)).await;

    let mut cmd = agents::base_command(&bin_path);
    cmd.args(&plan.args)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    if let Some(h) = dirs::home_dir() {
        cmd.current_dir(h);
    }

    let mut child = cmd
        .spawn()
        .map_err(|e| anyhow!("无法启动升级命令 `{}`：{e}", plan.command))?;
    let mut stdout = child.stdout.take();
    let mut stderr = child.stderr.take();
    let output_buf = Arc::new(Mutex::new(Vec::<u8>::new()));
    let prompt_hit = Arc::new(std::sync::atomic::AtomicBool::new(false));

    fn spawn_stream_reader<R: tokio::io::AsyncRead + Unpin + Send + 'static>(
        stream: Option<R>,
        buf: Arc<Mutex<Vec<u8>>>,
        hit: Arc<std::sync::atomic::AtomicBool>,
    ) -> tokio::task::JoinHandle<()> {
        tokio::spawn(async move {
            let Some(mut s) = stream else { return };
            let mut tmp = [0u8; 4096];
            let mut carry = String::new();
            loop {
                match s.read(&mut tmp).await {
                    Ok(0) | Err(_) => break,
                    Ok(n) => {
                        let slice = &tmp[..n];
                        push_tail(&mut *buf.lock().await, slice);
                        let text = format!("{carry}{}", String::from_utf8_lossy(slice));
                        if text.contains(UNANSWERABLE_PROMPT) {
                            hit.store(true, std::sync::atomic::Ordering::Relaxed);
                        }
                        let keep_from = text.len().saturating_sub(32);
                        carry = text[keep_from..].to_string();
                    }
                }
            }
        })
    }

    let out_task = spawn_stream_reader(stdout.take(), Arc::clone(&output_buf), Arc::clone(&prompt_hit));
    let err_task = spawn_stream_reader(stderr.take(), Arc::clone(&output_buf), Arc::clone(&prompt_hit));

    let started = Instant::now();
    let mut stopped_because: Option<String> = None;
    let exit_status = loop {
        if prompt_hit.load(std::sync::atomic::Ordering::Relaxed) {
            stopped_because = Some(
                "更新程序弹出了交互式确认（Install anyways?），无法在后台自动应答，请在终端手动执行升级命令。"
                    .to_string(),
            );
            let _ = child.start_kill();
            break child.wait().await.ok();
        }
        if started.elapsed() > UPDATER_TIMEOUT {
            stopped_because = Some("更新超过 15 分钟未完成，已自动中止。".to_string());
            let _ = child.start_kill();
            break child.wait().await.ok();
        }
        match child.try_wait() {
            Ok(Some(status)) => break Some(status),
            Ok(None) => tokio::time::sleep(Duration::from_millis(120)).await,
            Err(_) => break None,
        }
    };

    let _ = tokio::time::timeout(Duration::from_secs(3), out_task).await;
    let _ = tokio::time::timeout(Duration::from_secs(3), err_task).await;

    let raw_bytes = output_buf.lock().await.clone();
    let mut cleaned = plain_updater_output(&String::from_utf8_lossy(&raw_bytes));
    if let Some(reason) = &stopped_because {
        if cleaned.is_empty() {
            cleaned = reason.clone();
        } else {
            cleaned = format!("{reason}\n\n{cleaned}");
        }
    }

    // Re-probe the installed version after the updater exits.
    let re_bin = agents::path_of(kind).unwrap_or_else(|| bin_path.clone());
    let after_raw = agents::version_output(&re_bin, 8).await;
    let installed_after = parse_cli_version(kind, &after_raw);

    let ok = match (&installed_after, &latest) {
        (Some(after), Some(lat)) => compare_versions(after, lat) != Ordering::Less,
        _ => stopped_because.is_none() && exit_status.is_some_and(|s| s.success()),
    };

    if ok {
        invalidate_cache(&src).await;
    } else if installed_after.as_deref() == Some(installed_before.as_str())
        && !installed_before.is_empty()
    {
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
