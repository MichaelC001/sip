use super::*;

// Stable identifiers for executable profiles. Some profiles use a different
// transport from their full SDK runtime (notably Qwen and Droid).
macro_rules! profiles {
    ($($kind:ident $id:literal $name:literal),+ $(,)?) => {
        /// A supported local CLI. Identifiers are independent of display names.
        #[derive(Clone, Copy, Debug, Eq, Hash, PartialEq, Serialize)]
        pub enum Agent { $(#[serde(rename = $id)] $kind),+ }
        impl Agent {
            pub const ALL: &[Self] = &[$(Self::$kind),+];
            pub const fn id(self) -> &'static str {
                match self { $(Self::$kind => $id),+ }
            }
            pub const fn name(self) -> &'static str {
                match self { $(Self::$kind => $name),+ }
            }
        }
    };
}

profiles! {
    Claude "claude" "Claude Code",
    Codex "codex" "Codex",
    Antigravity "antigravity" "Antigravity CLI",
    Gemini "gemini" "Gemini CLI",
    Qwen "qwen" "Qwen Code",
    Kimi "kimi" "Kimi Code",
    Opencode "opencode" "OpenCode",
    Copilot "copilot" "GitHub Copilot CLI",
    Cursor "cursor" "Cursor CLI",
    Grok "grok" "Grok CLI",
    Dsh "dsh" "DeepSeek Harness",
    Codebuddy "codebuddy" "CodeBuddy",
    Kilo "kilo" "Kilocode",
    Mimo "mimo" "MiMo Code",
    Goose "goose" "Goose",
    Kiro "kiro" "Kiro CLI",
    Auggie "auggie" "Auggie",
    Droid "droid" "Factory Droid",
    Cline "cline" "Cline CLI",
    Hermes "hermes" "Hermes",
    Devin "devin" "Devin CLI",
    Omp "omp" "Oh My Pi",
    QoderCn "qoder-cn" "Qoder CLI",
}

impl Agent {
    pub const fn exe(self) -> &'static str {
        match self {
            Self::Antigravity => "agy",
            Self::Cursor => "cursor-agent",
            Self::Kiro => "kiro-cli",
            Self::QoderCn => "qoderclicn",
            _ => self.id(),
        }
    }

    pub(super) fn binaries(self) -> impl Iterator<Item = &'static str> {
        std::iter::once(self.exe()).chain(match self {
            Self::Opencode => Some("opencode2"),
            Self::QoderCn => Some("qodercli"),
            _ => None,
        })
    }

    /// Accept a profile identifier, executable name or common distribution alias.
    pub fn parse(input: &str) -> Option<Self> {
        let key = input.trim().to_ascii_lowercase();
        match key.as_str() {
            "aug" => Some(Self::Auggie),
            "mimo-code" => Some(Self::Mimo),
            "qoder" => Some(Self::QoderCn),
            "qwen-code" => Some(Self::Qwen),
            name => Self::ALL
                .iter()
                .copied()
                .find(|p| p.id() == name || p.binaries().any(|b| b == name)),
        }
    }

    pub(super) fn acp_args(self) -> &'static [&'static str] {
        match self {
            Self::Antigravity => &["acp", "--agent"],
            Self::Cursor => &["--disable-auto-update", "acp"],
            Self::Grok => &["agent", "stdio"],
            Self::Dsh => &["--profile", "acp"],
            Self::Kiro => &["acp", "--agent-engine", "v3", "--auth-method", "cli"],
            Self::Droid => &["exec", "--output-format", "acp"],
            Self::Devin => &["acp", "--process-model", "in-process"],
            Self::Copilot
            | Self::Codebuddy
            | Self::Auggie
            | Self::Cline
            | Self::QoderCn
            | Self::Gemini
            | Self::Qwen => &["--acp"],
            Self::Kimi
            | Self::Opencode
            | Self::Kilo
            | Self::Mimo
            | Self::Goose
            | Self::Hermes
            | Self::Omp => &["acp"],
            Self::Claude | Self::Codex => unreachable!("native text transport"),
        }
    }

    pub(super) fn configure(self, env: &mut Environment) {
        let overrides: &[(&str, Option<&str>)] = match self {
            Self::Antigravity => &[("AGY_CLI_DISABLE_AUTO_UPDATE", Some("1"))],
            Self::Gemini => &[("NO_BROWSER", Some("true"))],
            Self::Copilot => &[
                ("COPILOT_ALLOW_ALL", None),
                ("COPILOT_ASSISTED_APPROVAL", None),
            ],
            Self::Kilo => &[("KILO_ENABLE_QUESTION_TOOL", Some("false"))],
            Self::Mimo => &[("MIMOCODE_ENABLE_QUESTION_TOOL", Some("false"))],
            Self::Droid => &[
                ("DROID_DISABLE_AUTO_UPDATE", Some("true")),
                ("FACTORY_DROID_AUTO_UPDATE_ENABLED", Some("false")),
            ],
            Self::Cline => &[("CLINE_SESSION_BACKEND_MODE", Some("local"))],
            Self::Omp => &[("PI_NO_PTY", Some("1"))],
            _ => &[],
        };
        for &(name, value) in overrides {
            set_env_value(env, name, value.map(str::to_owned));
        }
    }
}
