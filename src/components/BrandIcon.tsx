/**
 * [INPUT]: depends on nsh primitives (Image, View), bundled 3x PNG brand icons in assets/brand-icons/* (from yetone/magpie MIT & @lobehub/icons MIT), Icons (Cpu, Terminal, Ico)
 * [OUTPUT]: exports BrandId, BRAND_LABELS, inferBrandId, inferVendorGroup, BrandIcon, EffortBars, EFFORT_ORDER, sortEffortLevels
 * [POS]: Centralized AI vendor, coding agent, and model-family iconography + Magpie-style 4-bar effort meter shared across ChatModelPicker, MagpieModelPicker, SettingsAiAgents, SettingsAiPanel, and SettingsAiScenarios
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { Image, View } from "nsh";
import { Cpu, Ico, Terminal } from "./Icons";

import claudeIcon from "../../assets/brand-icons/claude.png";
import claudecodeIcon from "../../assets/brand-icons/claudecode.png";
import codexIcon from "../../assets/brand-icons/codex.png";
import cohereIcon from "../../assets/brand-icons/cohere.png";
import copilotIcon from "../../assets/brand-icons/copilot.png";
import cursorIcon from "../../assets/brand-icons/cursor.png";
import deepseekIcon from "../../assets/brand-icons/deepseek.png";
import doubaoIcon from "../../assets/brand-icons/doubao.png";
import geminiIcon from "../../assets/brand-icons/gemini.png";
import geminicliIcon from "../../assets/brand-icons/geminicli.png";
import groqIcon from "../../assets/brand-icons/groq.png";
import hunyuanIcon from "../../assets/brand-icons/hunyuan.png";
import kimiIcon from "../../assets/brand-icons/kimi.png";
import lmstudioIcon from "../../assets/brand-icons/lmstudio.png";
import magpieIcon from "../../assets/brand-icons/magpie.png";
import metaIcon from "../../assets/brand-icons/meta.png";
import mimoIcon from "../../assets/brand-icons/mimo.png";
import minimaxIcon from "../../assets/brand-icons/minimax.png";
import mistralIcon from "../../assets/brand-icons/mistral.png";
import ollamaIcon from "../../assets/brand-icons/ollama.png";
import openaiIcon from "../../assets/brand-icons/openai.png";
import opencodeIcon from "../../assets/brand-icons/opencode.png";
import openrouterIcon from "../../assets/brand-icons/openrouter.png";
import perplexityIcon from "../../assets/brand-icons/perplexity.png";
import piIcon from "../../assets/brand-icons/pi.png";
import qwenIcon from "../../assets/brand-icons/qwen.png";
import siliconflowIcon from "../../assets/brand-icons/siliconflow.png";
import stepfunIcon from "../../assets/brand-icons/stepfun.png";
import volcengineIcon from "../../assets/brand-icons/volcengine.png";
import xaiIcon from "../../assets/brand-icons/xai.png";
import zhipuIcon from "../../assets/brand-icons/zhipu.png";

export type BrandId =
  | "claude"
  | "claudecode"
  | "codex"
  | "cohere"
  | "copilot"
  | "cursor"
  | "deepseek"
  | "doubao"
  | "gemini"
  | "geminicli"
  | "groq"
  | "hunyuan"
  | "kimi"
  | "lmstudio"
  | "magpie"
  | "meta"
  | "mimo"
  | "minimax"
  | "mistral"
  | "ollama"
  | "openai"
  | "opencode"
  | "openrouter"
  | "perplexity"
  | "pi"
  | "qwen"
  | "siliconflow"
  | "stepfun"
  | "volcengine"
  | "xai"
  | "zhipu";

const BRAND_ASSETS: Record<BrandId, unknown> = {
  claude: claudeIcon,
  claudecode: claudecodeIcon,
  codex: codexIcon,
  cohere: cohereIcon,
  copilot: copilotIcon,
  cursor: cursorIcon,
  deepseek: deepseekIcon,
  doubao: doubaoIcon,
  gemini: geminiIcon,
  geminicli: geminicliIcon,
  groq: groqIcon,
  hunyuan: hunyuanIcon,
  kimi: kimiIcon,
  lmstudio: lmstudioIcon,
  magpie: magpieIcon,
  meta: metaIcon,
  mimo: mimoIcon,
  minimax: minimaxIcon,
  mistral: mistralIcon,
  ollama: ollamaIcon,
  openai: openaiIcon,
  opencode: opencodeIcon,
  openrouter: openrouterIcon,
  perplexity: perplexityIcon,
  pi: piIcon,
  qwen: qwenIcon,
  siliconflow: siliconflowIcon,
  stepfun: stepfunIcon,
  volcengine: volcengineIcon,
  xai: xaiIcon,
  zhipu: zhipuIcon,
};

export const BRAND_LABELS: Record<BrandId, string> = {
  claude: "Anthropic",
  claudecode: "Claude Code",
  codex: "Codex",
  cohere: "Cohere",
  copilot: "Copilot",
  cursor: "Cursor",
  deepseek: "DeepSeek",
  doubao: "豆包",
  gemini: "Gemini",
  geminicli: "Gemini CLI",
  groq: "Groq",
  hunyuan: "腾讯混元",
  kimi: "Kimi",
  lmstudio: "LM Studio",
  magpie: "Magpie",
  meta: "Meta Llama",
  mimo: "小米 MiMo",
  minimax: "MiniMax",
  mistral: "Mistral",
  ollama: "Ollama",
  openai: "OpenAI",
  opencode: "OpenCode",
  openrouter: "OpenRouter",
  perplexity: "Perplexity",
  pi: "Pi",
  qwen: "Qwen",
  siliconflow: "硅基流动",
  stepfun: "阶跃星辰",
  volcengine: "火山方舟",
  xai: "xAI",
  zhipu: "智谱 GLM",
};

function brandFromModelId(modelId: string): BrandId | null {
  const m = modelId.trim().toLowerCase();
  if (!m) return null;
  if (m.includes("deepseek")) return "deepseek";
  if (m.includes("claude") || m.includes("anthropic")) return "claude";
  if (m.includes("kimi") || m.includes("moonshot")) return "kimi";
  if (m.includes("glm") || m.includes("zhipu") || m.includes("z-ai/") || m.includes("zai/")) return "zhipu";
  if (m.includes("qwen") || m.includes("qwq") || m.includes("tongyi")) return "qwen";
  if (m.includes("minimax") || m.includes("abab")) return "minimax";
  if (m.includes("doubao") || m.includes("seedream") || m.includes("ep-")) return "doubao";
  if (m.includes("gemini") || m.includes("gemma") || m.includes("imagen")) return "gemini";
  if (m.includes("codex")) return "codex";
  if (
    m.includes("gpt") ||
    m.includes("openai") ||
    m.includes("chatgpt") ||
    m.includes("dall-e") ||
    /(^|[/:_-])o[134]($|[-_.:])/i.test(m)
  ) {
    return "openai";
  }
  if (m.includes("grok") || m.includes("x-ai/") || m.includes("xai/")) return "xai";
  if (m.includes("mimo") || m.includes("xiaomi")) return "mimo";
  if (m.includes("mistral") || m.includes("mixtral") || m.includes("codestral") || m.includes("pixtral")) {
    return "mistral";
  }
  if (m.includes("llama") || m.includes("meta-llama")) return "meta";
  if (m.includes("step-") || m.includes("stepfun")) return "stepfun";
  if (m.includes("hunyuan")) return "hunyuan";
  if (m.includes("cohere") || m.includes("command-")) return "cohere";
  if (m.includes("perplexity") || m.includes("sonar")) return "perplexity";
  return null;
}

function brandFromProviderId(providerId: string): BrandId | null {
  const p = providerId.trim().toLowerCase();
  if (!p) return null;
  if (p === "cli-claude" || p === "claude-code" || p === "claudecode") return "claudecode";
  if (p === "cli-codex" || p === "codex") return "codex";
  if (p === "cli-antigravity" || p === "antigravity" || p === "agy") return "gemini";
  if (p === "cli-gemini" || p === "gemini-cli" || p === "geminicli") return "geminicli";
  if (p === "cli-qwen" || p === "qwen-code") return "qwen";
  if (p === "cli-kimi" || p === "kimi-code") return "kimi";
  if (p === "cli-opencode" || p === "opencode") return "opencode";
  if (p === "cli-grok" || p === "grok") return "xai";
  if (p === "cli-dsh" || p === "dsh") return "deepseek";
  if (p === "cli-mimo" || p === "mimo-code") return "mimo";
  if (p === "cli-omp" || p === "omp") return "pi";
  if (p === "cli-codebuddy" || p === "codebuddy") return "hunyuan";
  if (p === "cli-pi" || p === "pi") return "pi";
  if (p === "cli-cursor" || p === "cursor") return "cursor";
  if (p === "cli-copilot" || p === "copilot") return "copilot";
  if (p === "chatgpt" || p === "openai") return "openai";
  if (p === "anthropic" || p === "claude") return "claude";
  if (p === "deepseek") return "deepseek";
  if (p === "google-gemini" || p === "gemini" || p === "google") return "gemini";
  if (p === "doubao" || p === "volcengine" || p === "ark") return "doubao";
  if (p === "qwen" || p === "dashscope" || p === "aliyun") return "qwen";
  if (p === "zhipu" || p === "glm" || p === "bigmodel") return "zhipu";
  if (p === "moonshot" || p === "kimi") return "kimi";
  if (p === "minimax") return "minimax";
  if (p === "siliconflow" || p === "siliconcloud") return "siliconflow";
  if (p === "openrouter") return "openrouter";
  if (p === "ollama") return "ollama";
  if (p === "lmstudio" || p === "lm-studio") return "lmstudio";
  if (p === "magpie" || p === "magpie-local") return "magpie";
  if (p === "xiaomi" || p === "mimo") return "mimo";
  if (p === "xai" || p === "grok") return "xai";
  if (p === "groq") return "groq";
  if (p === "mistral") return "mistral";
  if (p === "cohere") return "cohere";
  if (p === "perplexity") return "perplexity";
  if (p === "stepfun") return "stepfun";
  if (p === "hunyuan" || p === "tencent") return "hunyuan";
  if (p.includes("claude")) return "claude";
  if (p.includes("codex")) return "codex";
  if (p.includes("gemini")) return "gemini";
  if (p.includes("deepseek")) return "deepseek";
  if (p.includes("openai")) return "openai";
  if (p.includes("doubao") || p.includes("volc")) return "volcengine";
  return null;
}

/**
 * Resolve the sharpest brand icon for a provider/model pair.
 * By default, model family takes precedence (so DeepSeek via OpenRouter or Codex shows DeepSeek's whale),
 * falling back to the provider/agent icon. Pass preferProvider=true for provider pills and agent row headers.
 */
export function inferBrandId(
  providerId?: string | null,
  modelId?: string | null,
  preferProvider = false
): BrandId | null {
  const pid = providerId ?? "";
  const mid = modelId ?? "";
  if (preferProvider) {
    return brandFromProviderId(pid) ?? brandFromModelId(mid);
  }
  return brandFromModelId(mid) ?? brandFromProviderId(pid);
}

/** Resolve a human-readable vendor group label for a model ID (used in Magpie-style grouped lists). */
export function inferVendorGroup(modelId: string, fallbackGroup: string): {
  group: string;
  brand: BrandId | null;
} {
  const b = brandFromModelId(modelId);
  if (b) {
    return { group: BRAND_LABELS[b], brand: b };
  }
  return { group: fallbackGroup, brand: brandFromProviderId(fallbackGroup) };
}

export function BrandIcon(props: {
  brand?: BrandId | null;
  providerId?: string | null;
  modelId?: string | null;
  preferProvider?: boolean;
  size?: number;
  fallbackClass?: string;
}) {
  const size = () => props.size ?? 14;
  const resolved = () =>
    props.brand !== undefined
      ? props.brand
      : inferBrandId(props.providerId, props.modelId, Boolean(props.preferProvider));
  const asset = () => {
    const id = resolved();
    return id ? BRAND_ASSETS[id] : null;
  };
  const isAgent = () => (props.providerId ?? "").startsWith("cli-");

  return (
    <If
      when={Boolean(asset())}
      else={
        <Ico
          icon={isAgent() ? Terminal : Cpu}
          size={Math.max(11, size() - 1)}
          class={props.fallbackClass ?? "text-muted-foreground"}
        />
      }
    >
      <Image
        src={asset() as never}
        style={{ width: size(), height: size(), flexShrink: 0 }}
        class="object-contain"
      />
    </If>
  );
}

// ── Magpie-style Reasoning Effort Ordering & 4-Bar Visual Meter ─────────────

export const EFFORT_ORDER = [
  "off",
  "none",
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
  "persistent",
] as const;

export const CODEX_DEFAULT_EFFORTS = ["minimal", "low", "medium", "high", "xhigh"] as const;

/**
 * Resolve available native reasoning-effort levels for any local CLI Agent or cloud provider.
 * Guarantees Codex CLI (`cli-codex`) and ChatGPT GPT-5+/6+ reasoning models always expose
 * effort controls even before a remote model pull or when using a custom model ID.
 */
export function resolveProviderEfforts(
  subcast: Record<string, unknown> | undefined,
  providersList:
    | ReadonlyArray<{ id: string; model?: string; modelEfforts?: Record<string, string[]> }>
    | undefined,
  providerId: string,
  modelId?: string
): string[] {
  const pid = providerId.trim();
  if (!pid) return [];
  const provs = (subcast?.providers as Record<string, Record<string, unknown>> | undefined) ?? {};
  const saved = provs[pid];
  const provMeta = providersList?.find((p) => p.id === pid);
  const effModel =
    (modelId ?? "").trim() ||
    (typeof saved?.model === "string" ? saved.model.trim() : "") ||
    (provMeta?.model ?? "").trim();

  const extractList = (src: unknown, key: string): string[] => {
    if (!src || typeof src !== "object" || Array.isArray(src)) return [];
    const raw = (src as Record<string, unknown>)[key];
    if (!Array.isArray(raw)) return [];
    return raw.filter((x): x is string => typeof x === "string" && x.trim().length > 0);
  };

  const firstNonEmpty = (src: unknown): string[] => {
    if (!src || typeof src !== "object" || Array.isArray(src)) return [];
    for (const v of Object.values(src as Record<string, unknown>)) {
      if (Array.isArray(v)) {
        const clean = v.filter((x): x is string => typeof x === "string" && x.trim().length > 0);
        if (clean.length > 0) return clean;
      }
    }
    return [];
  };

  if (effModel) {
    for (const src of [saved?.modelEfforts, provMeta?.modelEfforts]) {
      const hit = extractList(src, effModel);
      if (hit.length > 0) return sortEffortLevels(hit);
    }
  } else {
    for (const src of [saved?.modelEfforts, provMeta?.modelEfforts]) {
      const first = firstNonEmpty(src);
      if (first.length > 0) return sortEffortLevels(first);
    }
  }

  // Codex CLI natively accepts reasoning effort on every turn (`turn/start` effort param)
  if (pid === "cli-codex") {
    const anySaved = firstNonEmpty(saved?.modelEfforts);
    return sortEffortLevels(anySaved.length > 0 ? anySaved : CODEX_DEFAULT_EFFORTS);
  }

  // ChatGPT SIWC / OpenAI reasoning models fallback
  if ((pid === "chatgpt" || pid === "openai") && /(?:gpt-[56]|codex|o[134])/i.test(effModel)) {
    return ["low", "medium", "high", "xhigh"];
  }

  return [];
}

export function sortEffortLevels(levels: readonly string[]): string[] {
  const deduped = Array.from(new Set(levels.map((x) => x.trim()).filter(Boolean)));
  return deduped.sort((a, b) => {
    const ia = EFFORT_ORDER.indexOf(a.toLowerCase() as (typeof EFFORT_ORDER)[number]);
    const ib = EFFORT_ORDER.indexOf(b.toLowerCase() as (typeof EFFORT_ORDER)[number]);
    if (ia >= 0 && ib >= 0) return ia - ib;
    if (ia >= 0) return -1;
    if (ib >= 0) return 1;
    return a.localeCompare(b);
  });
}

function litBarCount(effort: string, levels: readonly string[]): number {
  const val = effort.trim().toLowerCase();
  if (!val || val === "off" || val === "none" || val === "auto" || val === "default") return 0;
  const activeLevels = sortEffortLevels(levels).filter(
    (x) => !["off", "none", "auto", "default"].includes(x.toLowerCase())
  );
  if (activeLevels.length === 0) return 2;
  const idx = activeLevels.findIndex((x) => x.toLowerCase() === val);
  if (idx < 0) return 2;
  return Math.max(1, Math.min(4, Math.round(((idx + 1) / activeLevels.length) * 4)));
}

/** 4 ascending bars visualizing reasoning effort level (inspired by yetone/magpie). */
export function EffortBars(props: {
  effort: () => string;
  levels: () => readonly string[];
  activeClass?: string;
}) {
  const lit = () => litBarCount(props.effort(), props.levels());
  const barHeights = [4, 6, 9, 12];
  return (
    <View class="flex-row items-end gap-[1.5px]" style={{ height: 12, flexShrink: 0 }}>
      <Each of={barHeights}>
        {(h, idx) => (
          <View
            class={
              idx() < lit()
                ? props.activeClass ?? "bg-sip-accent rounded-[1px]"
                : "bg-muted-foreground/30 rounded-[1px]"
            }
            style={{ width: 2.5, height: h() }}
          />
        )}
      </Each>
    </View>
  );
}
