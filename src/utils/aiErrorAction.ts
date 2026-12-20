/**
 * [INPUT]: Pure utility with zero runtime imports
 * [OUTPUT]: exports AiErrorGuidance, classifyAiError, classifyAiAssistantFailureTurn
 * [POS]: Shared classifier converting AI auth-expired / misconfigured errors into direct Settings navigation CTAs across error cards, chat turns, Activity Center, and toasts
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */

export interface AiErrorGuidance {
  kind: "relogin" | "configure";
  label: string;
  providerId?: string;
  subTab: "engines" | "scenarios";
}

const SOCIAL_OR_MEDIA_AUTH_RE =
  /微博|weibo|即刻|jike|知乎|zhihu|小红书|xiaohongshu|youtube|b\s*站|bilibili|ted|微信读书|weread|公众号|wechat_mp|reddit|\bx\s*(?:oauth|登录|授权|cookie|返回)/i;

const AI_PROVIDER_OR_CONTEXT_RE =
  /chatgpt|chatgpt-siwc|tokendance|openrouter|deepseek|anthropic|claude|gemini|siliconflow|硅基流动|openai|豆包|seedream|火山方舟|模型调用失败|ai\s*模型|视频生成|生图/i;

const RELOGIN_SIGNAL_RE =
  /invalid_grant|登录已过期|登录态已失效|授权已过期|请前往设置重新登录|重新登录|重新授权|失去套餐直连|尚未授权套餐直连|客户端标识校验失败|刷新令牌响应无效|refresh\s+token\s+revoked|token\s+expired/i;

const CONFIGURE_SIGNAL_RE =
  /请先在设置|尚未连接\s*ai|连接\s*ai\s*模型|尚未就绪|未配置.*(?:模型|密钥|key|生图|视频|api)|api\s*key|api_key|invalid_api_key|incorrect\s+api\s+key|authentication_error|insufficient_quota|余额不足|额度不足|未设置.*密钥/i;

const HTTP_AUTH_RE = /\b401\b|\b403\b|unauthorized/i;

const ASSISTANT_FAILURE_TURN_RE =
  /尚未就绪|抱歉，请求失败|视频生成失败|视频生成启动失败|查询视频进度失败|生图失败|模型调用失败/;

function inferAiProviderId(text: string): string | undefined {
  if (/chatgpt-siwc|chatgpt/i.test(text)) return "chatgpt";
  if (/tokendance/i.test(text)) return "tokendance";
  if (/openrouter/i.test(text)) return "openrouter";
  if (/deepseek/i.test(text)) return "deepseek";
  if (/anthropic|claude/i.test(text)) return "anthropic";
  if (/google-gemini|gemini/i.test(text)) return "google-gemini";
  if (/siliconflow|硅基流动/i.test(text)) return "siliconflow";
  if (/openai/i.test(text)) return "openai";
  if (/doubao|seedream|火山方舟/i.test(text)) return "doubao";
  return undefined;
}

export function classifyAiError(err: unknown): AiErrorGuidance | null {
  const raw = String(err ?? "").trim();
  if (!raw) return null;

  const hasAiContext = AI_PROVIDER_OR_CONTEXT_RE.test(raw);
  if (SOCIAL_OR_MEDIA_AUTH_RE.test(raw) && !hasAiContext) {
    return null;
  }

  const providerId = inferAiProviderId(raw);
  const hasAiProvider = Boolean(providerId);

  if (
    ((hasAiProvider || hasAiContext) && RELOGIN_SIGNAL_RE.test(raw)) ||
    (/chatgpt/i.test(raw) && /重新登录|过期|失效/.test(raw))
  ) {
    return {
      kind: "relogin",
      label: "去重新登录",
      providerId,
      subTab: "engines",
    };
  }

  if (
    CONFIGURE_SIGNAL_RE.test(raw) ||
    ((hasAiProvider || hasAiContext) && HTTP_AUTH_RE.test(raw))
  ) {
    const isMediaScenario = !providerId && /生图|视觉图解|讲解视频/.test(raw);
    return {
      kind: "configure",
      label: "去配置模型",
      providerId,
      subTab: isMediaScenario ? "scenarios" : "engines",
    };
  }

  return null;
}

export function classifyAiAssistantFailureTurn(content: string): AiErrorGuidance | null {
  const raw = String(content ?? "").trim();
  if (!raw || !ASSISTANT_FAILURE_TURN_RE.test(raw)) return null;
  return classifyAiError(raw);
}
