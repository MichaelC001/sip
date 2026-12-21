//! Offline release planning for a CLI already selected by a host.
//!
//! Network access, caching, display and consent belong to the caller.
//! Only [Upgrade::Invoke] contains arguments suitable for direct execution
//! on the selected executable. Never run a manual instruction as a script.
use super::Agent;
use regex::Regex;
use semver::Version;
use serde_json::Value;
use std::{cmp::Ordering, sync::LazyLock};

/// A vendor, distribution or package manager feed. Hosts can use this as a
/// cache key. An ACP registry response covers more than one agent.
#[derive(Debug, Clone, Hash, Eq, PartialEq)]
pub enum ReleaseSource {
    Npm {
        package: &'static str,
    },
    Github {
        repo: &'static str,
        tag_prefix: &'static str,
    },
    HomebrewCask {
        cask: String,
    },
    HomebrewFormula {
        formula: String,
    },
    AcpRegistry {
        id: &'static str,
    },
    AgyManifest,
    GrokCheck,
    None,
}

/// Manual and desktop instructions are strictly display-only.
#[derive(Debug, Clone, Eq, PartialEq)]
pub enum Upgrade {
    Invoke(&'static [&'static str]),
    Manual(String),
    Desktop {
        product: &'static str,
        url: &'static str,
    },
}

#[derive(Debug, Clone, Eq, PartialEq)]
pub struct Maintenance {
    pub source: ReleaseSource,
    pub upgrade: Upgrade,
}

impl ReleaseSource {
    /// HTTPS endpoint for an optional version check. Grok uses a native query.
    pub fn url(&self) -> Option<String> {
        Some(match self {
            Self::Npm { package } => format!(
                "https://registry.npmjs.org/{}/latest",
                package.replace('/', "%2f")
            ),
            Self::Github { repo, .. } => {
                format!("https://api.github.com/repos/{repo}/releases/latest")
            }
            Self::HomebrewCask { cask } => format!("https://formulae.brew.sh/api/cask/{cask}.json"),
            Self::HomebrewFormula { formula } => {
                format!("https://formulae.brew.sh/api/formula/{formula}.json")
            }
            Self::AcpRegistry { .. } => {
                "https://cdn.agentclientprotocol.com/registry/v1/latest/registry.json".to_owned()
            }
            Self::AgyManifest => antigravity_release_source(
                std::env::consts::OS,
                std::env::consts::ARCH,
                cfg!(target_env = "musl"),
            )?,
            Self::GrokCheck | Self::None => return None,
        })
    }

    pub fn check_args(&self) -> Option<&'static [&'static str]> {
        match self {
            Self::GrokCheck => Some(&["update", "--check", "--json"]),
            _ => None,
        }
    }

    /// Extract the version from a release document or a native query response.
    pub fn version(&self, doc: &Value) -> Option<String> {
        let candidate = match self {
            Self::AcpRegistry { id } => doc["agents"]
                .as_array()?
                .iter()
                .find(|v| v["id"].as_str() == Some(*id))?["version"]
                .as_str()?,
            Self::HomebrewFormula { .. } => doc["versions"]["stable"].as_str()?,
            Self::Github { tag_prefix, .. } => {
                let tag = doc["tag_name"].as_str()?;
                tag.strip_prefix(tag_prefix).unwrap_or(tag)
            }
            Self::GrokCheck => {
                return ["latestVersion", "latest", "version"]
                    .iter()
                    .find_map(|key| version_text(doc[*key].as_str()?).map(str::to_owned));
            }
            Self::None => return None,
            _ => doc["version"].as_str()?,
        };
        version_text(candidate).map(str::to_owned)
    }
}

pub fn antigravity_release_source(platform: &str, arch: &str, musl: bool) -> Option<String> {
    let os = match platform {
        "linux" | "android" | "darwin" => platform,
        "macos" => "darwin",
        "windows" | "win32" => "windows",
        _ => return None,
    };
    let cpu = match arch {
        "x64" | "x86_64" => "amd64",
        "arm64" | "aarch64" => "arm64",
        _ => return None,
    };
    let suffix = if os == "linux" && musl { "_musl" } else { "" };
    Some(format!(
        "https://antigravity-cli-auto-updater-974169037036.us-central1.run.app/manifests/{os}_{cpu}{suffix}.json"
    ))
}

fn version_text(text: &str) -> Option<&str> {
    static PATTERN: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(
            r"(?i)(?:^|[^0-9.])v?([0-9]+\.[0-9]+\.[0-9]+(?:-[a-z0-9.-]+)?(?:\+[a-z0-9.-]+)?)",
        )
        .unwrap()
    });
    Some(PATTERN.captures(text)?.get(1)?.as_str())
}

/// Extract a strict semantic version from a CLI banner.
pub fn extract_semver(text: &str) -> Option<Version> {
    Version::parse(version_text(text)?).ok()
}

pub fn version_at_least(installed: Option<&str>, minimum: &str) -> bool {
    installed
        .and_then(extract_semver)
        .zip(Version::parse(minimum).ok())
        .is_some_and(|(a, b)| !a.cmp_precedence(&b).is_lt())
}

// Cursor date tags may use zero-padded components, which are not SemVer.
fn comparable(raw: &str) -> Option<Version> {
    let v = version_text(raw)?;
    if let Ok(version) = Version::parse(v) {
        return Some(version);
    }
    let mut parts = v.split('.');
    let mut next = || parts.next()?.parse::<u64>().ok();
    let (year, month, day) = (next()?, next()?, next()?);
    (parts.next().is_none() && year >= 2000).then(|| Version::new(year, month, day))
}

/// Compare release versions by SemVer precedence with a calendar fallback.
/// Unrecognized strings retain their ordinary lexical ordering.
pub fn compare_versions(left: &str, right: &str) -> Ordering {
    match (comparable(left), comparable(right)) {
        (Some(a), Some(b)) => a.cmp_precedence(&b),
        _ => left.cmp(right),
    }
}

#[derive(Debug, Clone, Eq, PartialEq)]
pub struct HomebrewKeg {
    pub keg: String,
    pub cask: bool,
}

pub fn homebrew_owner(path: &str) -> Option<HomebrewKeg> {
    let path = path.replace('\\', "/");
    let mut parts = path.split('/');
    let marker = parts.find(|s| matches!(*s, "Caskroom" | "Cellar"))?;
    let name = parts.next()?;
    if name.is_empty()
        || parts.next().is_none()
        || !name
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"@+-_.".contains(&b))
    {
        return None;
    }
    Some(HomebrewKeg {
        keg: name.into(),
        cask: marker == "Caskroom",
    })
}

fn supports_release(installed: &str, minimum: &str) -> bool {
    comparable(installed)
        .zip(comparable(minimum))
        .is_some_and(|(a, b)| !a.cmp_precedence(&b).is_lt())
}

impl HomebrewKeg {
    fn matches(&self, agent: Agent, installed: &str) -> bool {
        use Agent::*;
        match (self.cask, self.keg.as_str(), agent) {
            (true, "claude-code" | "claude-code@latest", Claude)
            | (true, "codex", Codex)
            | (true, "grok-build", Grok)
            | (true, "devin-cli", Devin)
            | (false, "gemini-cli", Gemini)
            | (false, "qwen-code", Qwen)
            | (false, "kimi-code", Kimi)
            | (false, "deepseek-harness", Dsh)
            | (false, "mimo-code", Mimo) => true,
            (false, "opencode", Opencode) => supports_release(installed, "2.0.0"),
            _ => false,
        }
    }
    fn instruction(&self) -> Upgrade {
        let flag = if self.cask { "--cask " } else { "" };
        Upgrade::Manual(format!("brew upgrade {flag}{}", self.keg))
    }
    fn feed(&self) -> ReleaseSource {
        if self.cask {
            ReleaseSource::HomebrewCask {
                cask: self.keg.clone(),
            }
        } else {
            ReleaseSource::HomebrewFormula {
                formula: self.keg.clone(),
            }
        }
    }
}

pub fn winget_upgrade(path: &str, id: &str) -> Option<String> {
    let path = path.replace('\\', "/").to_ascii_lowercase();
    let package = format!("/winget/packages/{}_", id.to_ascii_lowercase());
    path.contains(&package)
        .then(|| format!("winget upgrade --id {id} -e"))
}

pub fn is_codex_desktop_bundle(path: &str) -> bool {
    path.split(['/', '\\'])
        .any(|s| matches!(s, "ChatGPT.app" | "Codex.app"))
}

pub fn is_dsh_desktop_bundle(path: &str) -> bool {
    let path = path.replace('\\', "/").to_ascii_lowercase();
    ["/deepseek harness.app/contents/", "/deepseek harness/"]
        .iter()
        .any(|prefix| path.contains(&format!("{prefix}resources/runtime/cli/")))
}

impl Agent {
    /// Extract a printable version without build metadata. Cursor's
    /// calendar builds end in a commit identifier rather than a prerelease.
    pub fn parse_version(self, banner: &str) -> Option<String> {
        let version = version_text(banner)?.split('+').next()?;
        let calendar =
            self == Agent::Cursor && version.split('.').next()?.parse::<u64>().ok()? >= 2000;
        Some(
            if calendar {
                version.split('-').next()?
            } else {
                version
            }
            .into(),
        )
    }

    /// Use the resolved path (after following a symlink) to select the
    /// distribution and supported updater together. This is a pure lookup.
    pub fn maintenance(self, installed: &str, path: &str) -> Maintenance {
        use Agent::*;
        use ReleaseSource::{AcpRegistry, Github, Npm};
        use Upgrade::{Desktop, Invoke, Manual};
        let at_least = |minimum| supports_release(installed, minimum);
        let registry = || AcpRegistry { id: self.id() };
        let npm = |package| Npm { package };
        let manual = || Manual(self.setup().install.into());
        let from_npm = |package| Manual(format!("npm install -g {package}@latest"));
        let update = Invoke(&["update"]);
        let upgrade = Invoke(&["upgrade"]);
        let owner = homebrew_owner(path);
        let normalized = path.replace('\\', "/");
        let (mut source, mut action) = match self {
            Claude => (npm("@anthropic-ai/claude-code"), update),
            Codex if is_codex_desktop_bundle(path) => (
                ReleaseSource::None,
                Desktop {
                    product: "Codex",
                    url: "https://chatgpt.com/codex",
                },
            ),
            Codex => {
                let how = if at_least("0.126.0") {
                    update
                } else if normalized.contains("/node_modules/") {
                    from_npm("@openai/codex")
                } else {
                    owner.as_ref().map_or_else(manual, HomebrewKeg::instruction)
                };
                (
                    Github {
                        repo: "openai/codex",
                        tag_prefix: "rust-v",
                    },
                    how,
                )
            }
            Antigravity => (ReleaseSource::AgyManifest, update),
            Gemini => (npm("@google/gemini-cli"), from_npm("@google/gemini-cli")),
            Qwen => (
                npm("@qwen-code/qwen-code"),
                if at_least("0.20.0") {
                    update
                } else {
                    from_npm("@qwen-code/qwen-code")
                },
            ),
            Kimi => (
                npm("@moonshot-ai/kimi-code"),
                if at_least("2.0.0") {
                    Invoke(&["update", "--yes"])
                } else {
                    manual()
                },
            ),
            Opencode => (
                npm(if at_least("2.0.0") {
                    "@opencode/cli"
                } else {
                    "opencode-ai"
                }),
                upgrade,
            ),
            Copilot => (npm("@github/copilot"), update),
            Cursor => (registry(), update),
            Grok => (ReleaseSource::GrokCheck, update),
            Dsh if is_dsh_desktop_bundle(path) => (
                ReleaseSource::None,
                Desktop {
                    product: "DeepSeek Harness",
                    url: self.setup().docs,
                },
            ),
            Dsh => (npm("@deepseek-ai/dsh"), from_npm("@deepseek-ai/dsh")),
            Codebuddy => (npm("@tencent-ai/codebuddy-code"), update),
            Kilo => (npm("@kilocode/cli"), upgrade),
            Mimo => (npm("@mimo-ai/cli"), upgrade),
            Goose => (
                Github {
                    repo: "aaif-goose/goose",
                    tag_prefix: "v",
                },
                update,
            ),
            Kiro | Droid => (registry(), manual()),
            Auggie => (npm("@augmentcode/auggie"), from_npm("@augmentcode/auggie")),
            Cline => (npm("cline"), from_npm("cline")),
            Hermes => (
                Github {
                    repo: "NousResearch/hermes-agent",
                    tag_prefix: "v",
                },
                if owner.as_ref().is_some_and(|o| o.keg == "hermes-agent") {
                    manual()
                } else {
                    Manual("hermes update".into())
                },
            ),
            Devin => (registry(), Manual("devin update".into())),
            Omp => (npm("@oh-my-pi/pi-coding-agent"), update),
            QoderCn => (ReleaseSource::None, manual()),
        };
        if !matches!(action, Desktop { .. }) {
            if let Some(keg) = owner.filter(|o| o.matches(self, installed)) {
                source = keg.feed();
                // OpenCode 2 and recent standard macOS Codex builds delegate
                // to the owner via their own vendor updater.
                let standard_codex = self == Codex
                    && cfg!(target_os = "macos")
                    && (normalized.starts_with("/opt/homebrew/")
                        || normalized.starts_with("/usr/local/"));
                if self != Opencode && !standard_codex {
                    action = keg.instruction();
                }
            } else if let Some(cmd) = match self {
                Claude => winget_upgrade(path, "Anthropic.ClaudeCode"),
                Codex => winget_upgrade(path, "OpenAI.Codex"),
                Grok => winget_upgrade(path, "xAI.GrokBuild"),
                _ => None,
            } {
                action = Manual(cmd);
            }
        }
        Maintenance {
            source,
            upgrade: action,
        }
    }
}
