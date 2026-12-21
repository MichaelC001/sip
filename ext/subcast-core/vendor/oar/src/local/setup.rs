//! Display-only instructions for people configuring local executables.
//! These strings are never evaluated by OAR or used as updater arguments.

use super::Agent;

/// Vendor setup information for a settings panel. The host supplies localized
/// descriptions. A slash command is entered inside the running CLI.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Setup {
    pub login: &'static str,
    pub slash: Option<&'static str>,
    pub install: &'static str,
    pub windows: Option<&'static str>,
    pub docs: &'static str,
}

impl Agent {
    pub fn setup(self) -> Setup {
        use Agent::*;

        let login = match self {
            Claude => "claude auth login",
            Codex => "codex login",
            Kimi => "kimi login",
            Opencode => "opencode auth login",
            Copilot => "copilot login",
            Cursor => "cursor-agent login",
            Grok => "grok login",
            Dsh => "dsh web",
            Kilo => "kilo auth login",
            Mimo => "mimo auth login",
            Goose => "goose configure",
            Kiro => "kiro-cli login",
            Auggie => "auggie auth login --headless",
            Cline => "cline auth",
            Hermes => "hermes model",
            Devin => "devin auth login",
            _ => self.exe(),
        };
        let slash = match self {
            Gemini | Qwen => Some("/auth"),
            Codebuddy | Droid | Omp | QoderCn => Some("/login"),
            _ => None,
        };
        let install = match self {
            Claude => "curl -fsSL https://claude.ai/install.sh | bash",
            Codex => "curl -fsSL https://chatgpt.com/codex/install.sh | sh",
            Antigravity => "curl -fsSL https://antigravity.google/cli/install.sh | bash",
            Gemini => "npm install -g @google/gemini-cli",
            Qwen => {
                "curl -fsSL https://qwen-code-assets.oss-cn-hangzhou.aliyuncs.com/installation/install-qwen-standalone.sh | bash"
            }
            Kimi => "curl -fsSL https://code.kimi.com/kimi-code/install.sh | bash",
            Opencode => "curl -fsSL https://opencode.ai/install | bash",
            Copilot => "curl -fsSL https://gh.io/copilot-install | bash",
            Cursor => "curl https://cursor.com/install -fsS | bash",
            Grok => "npm install -g @xai-org/grok-cli",
            Dsh => "npm install -g @deepseek-ai/dsh",
            Codebuddy => "npm install -g @tencent-ai/codebuddy-code",
            Kilo => "curl -fsSL https://kilo.ai/cli/install | bash",
            Mimo => "curl -fsSL https://mimo.xiaomi.com/install | bash",
            Goose => {
                "curl -fsSL https://github.com/aaif-goose/goose/releases/download/stable/download_cli.sh | bash"
            }
            Kiro => "curl -fsSL https://cli.kiro.dev/install | bash",
            Auggie => "npm install -g @augmentcode/auggie",
            Droid => "curl -fsSL https://app.factory.ai/cli | sh",
            Cline => "npm install -g cline",
            Hermes => "curl -fsSL https://hermes-agent.nousresearch.com/install.sh | bash",
            Devin => "curl -fsSL https://cli.devin.ai/install.sh | bash",
            Omp => "npm install -g @oh-my-pi/pi-coding-agent",
            QoderCn => "curl -fsSL https://qoder.com.cn/install | bash",
        };
        let windows = match self {
            Claude => Some("irm https://claude.ai/install.ps1 | iex"),
            Codex => Some("irm https://chatgpt.com/codex/install.ps1 | iex"),
            Antigravity => Some("irm https://antigravity.google/cli/install.ps1 | iex"),
            Gemini | Dsh | Codebuddy | Auggie | Cline | Omp => Some(install),
            Qwen => Some(
                "irm https://qwen-code-assets.oss-cn-hangzhou.aliyuncs.com/installation/install-qwen-standalone.ps1 | iex",
            ),
            Mimo => Some("irm https://mimo.xiaomi.com/install.ps1 | iex"),
            Goose => Some(
                "irm https://raw.githubusercontent.com/aaif-goose/goose/main/download_cli.ps1 | iex",
            ),
            Devin => Some("irm https://cli.devin.ai/install.ps1 | iex"),
            QoderCn => Some("irm https://qoder.com.cn/install.ps1 | iex"),
            _ => None,
        };
        let docs = match self {
            Claude => "https://docs.anthropic.com/claude/docs/claude-code",
            Codex => "https://github.com/openai/codex",
            Antigravity => "https://antigravity.google/docs/getting-started?tab=cli",
            Gemini => "https://github.com/google-gemini/gemini-cli",
            Qwen => "https://github.com/QwenLM/qwen-code",
            Kimi => "https://www.kimi.com/code/docs/en/kimi-code-cli/getting-started.html",
            Opencode => "https://opencode.ai/docs/cli/",
            Copilot => "https://docs.github.com/en/copilot/how-tos/set-up/install-copilot-cli",
            Cursor => "https://cursor.com/cli",
            Grok => "https://x.ai/cli",
            Dsh => "https://deepseek-harness.github.io/deepseek-harness/",
            Codebuddy => "https://www.codebuddy.ai/cli",
            Kilo => "https://kilo.ai/docs/cli",
            Mimo => "https://mimo.xiaomi.com",
            Goose => "https://goose-docs.ai/docs/quickstart/",
            Kiro => "https://kiro.dev/docs/cli/",
            Auggie => "https://docs.augmentcode.com/cli/overview",
            Droid => "https://docs.factory.ai/cli/getting-started/quickstart",
            Cline => "https://docs.cline.bot/cline-cli/overview",
            Hermes => "https://hermes-agent.nousresearch.com/docs/",
            Devin => "https://devin.ai/cli",
            Omp => "https://omp.sh",
            QoderCn => "https://docs.qoder.com/cli/overview",
        };
        Setup {
            login,
            slash,
            install,
            windows,
            docs,
        }
    }
}
