/**
 * [INPUT]: depends on expect, test from "nsh/test", aiErrorAction from ../src/utils/aiErrorAction, appStore signals/actions (activeChannel, dismissToast, notify, settingsAiFocusProvider, settingsSection, settingsSubTab, toastMessage)
 * [OUTPUT]: verifies AI auth-expired / misconfigured error classification, social-platform exclusion, assistant prose exclusion, and automatic toast-to-Settings provider deep-linking
 * [POS]: Regression suite for AI error guidance UX across error cards, chat turns, Activity Center, and toasts
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { expect, open, test } from "nsh/test";
import {
  classifyAiAssistantFailureTurn,
  classifyAiError,
} from "../src/utils/aiErrorAction";
import {
  activeChannel,
  dismissToast,
  notify,
  openSettingsPage,
  settingsAiFocusProvider,
  settingsSection,
  settingsSubTab,
  toastMessage,
} from "../src/store/appStore";

test("classifyAiError 精准识别 AI 登录过期与配置异常，排除社交平台和普通临时错误", () => {
  expect(
    classifyAiError("模型调用失败：ChatGPT 登录已过期（invalid_grant），请前往设置重新登录")
  ).toEqual({
    kind: "relogin",
    label: "去重新登录",
    providerId: "chatgpt",
    subTab: "engines",
  });

  expect(classifyAiError("ChatGPT 授权已过期，请在「设置 → AI 模型」重新登录")).toEqual({
    kind: "relogin",
    label: "去重新登录",
    providerId: "chatgpt",
    subTab: "engines",
  });

  expect(classifyAiError("TokenDance 登录态已失效，请重新授权")).toEqual({
    kind: "relogin",
    label: "去重新登录",
    providerId: "tokendance",
    subTab: "engines",
  });

  expect(classifyAiError("OpenRouter token expired")).toEqual({
    kind: "relogin",
    label: "去重新登录",
    providerId: "openrouter",
    subTab: "engines",
  });

  expect(classifyAiError("生图失败：未配置生图模型 API Key")).toEqual({
    kind: "configure",
    label: "去配置模型",
    providerId: undefined,
    subTab: "scenarios",
  });

  expect(classifyAiError("DeepSeek 返回 401 insufficient_quota")).toEqual({
    kind: "configure",
    label: "去配置模型",
    providerId: "deepseek",
    subTab: "engines",
  });

  // Social / media platform auth errors must NEVER route to AI settings
  expect(classifyAiError("X OAuth 登录已过期（invalid_grant），请在设置中重新授权连接")).toBeNull();
  expect(classifyAiError("weibo.com 登录态失效或风控拦截，请重新登录微博")).toBeNull();
  expect(classifyAiError("B 站登录态已过期，请重新登录")).toBeNull();
  expect(classifyAiError("SubCast 里的 YouTube 登录已失效，请重新登录后再试")).toBeNull();
  expect(classifyAiError("当前为小红书访客态或登录已失效，请点击「重新登录」扫码授权")).toBeNull();
  expect(classifyAiError("TED 登录态已失效，请重新登录")).toBeNull();
  expect(classifyAiError("即刻登录态已失效，请点击「重新登录」扫码刷新凭证")).toBeNull();

  // Transient / non-auth errors keep standard retry UX
  expect(classifyAiError("请求超时，请稍后重试")).toBeNull();
  expect(classifyAiError("上游服务返回 502 Bad Gateway")).toBeNull();
  expect(classifyAiError("ffmpeg 渲染失败：exit code 1")).toBeNull();
});

test("classifyAiAssistantFailureTurn 忽略正常问答正文，仅匹配失败回复", () => {
  expect(
    classifyAiAssistantFailureTurn(
      "在这篇文章中，作者解释了 ChatGPT OAuth 刷新失败时的 invalid_grant 以及 API Key 配置方式。"
    )
  ).toBeNull();

  expect(
    classifyAiAssistantFailureTurn(
      "视频生成失败：模型调用失败：ChatGPT 登录已过期（invalid_grant），请前往设置重新登录\n\n请点击下方按钮前往「设置 → AI 模型」重新登录后再试。"
    )
  ).toEqual({
    kind: "relogin",
    label: "去重新登录",
    providerId: "chatgpt",
    subTab: "engines",
  });

  expect(
    classifyAiAssistantFailureTurn("抱歉，请求失败：DeepSeek API Key 未配置")
  ).toEqual({
    kind: "configure",
    label: "去配置模型",
    providerId: "deepseek",
    subTab: "engines",
  });
});

test("notify 对 AI 登录过期错误自动附带「去重新登录」并直达对应服务商设置", () => {
  dismissToast();
  settingsAiFocusProvider.set(null);
  activeChannel.set({ mode: "qiaomu", label: "精选栏目" });

  notify(
    "《Import AI 483》视频生成失败：模型调用失败：ChatGPT 登录已过期（invalid_grant），请前往设置重新登录",
    "error"
  );
  const toast = toastMessage();
  expect(toast?.tone).toBe("error");
  expect(toast?.action?.label).toBe("去重新登录");

  toast?.action?.onPress();
  expect(toastMessage()).toBeNull();
  expect(settingsSection()).toBe("ai");
  expect(settingsSubTab()).toBe("engines");
  expect(settingsAiFocusProvider()).toBe("chatgpt");

  // Already inside Settings -> AI: should not attach a redundant self-navigation action
  settingsSection.set("ai");
  activeChannel.set({ mode: "settings", section: "ai", subTab: "engines", label: "设置" });
  notify("ChatGPT 登录已过期（invalid_grant），请前往设置重新登录", "error");
  expect(toastMessage()?.action).toBeUndefined();

  // Explicit caller action must be preserved
  activeChannel.set({ mode: "qiaomu", label: "精选栏目" });
  notify("ChatGPT 登录已过期（invalid_grant）", "error", {
    label: "自定义操作",
    onPress: () => {},
  });
  expect(toastMessage()?.action?.label).toBe("自定义操作");

  // Clean up
  dismissToast();
  settingsAiFocusProvider.set(null);
  openSettingsPage("general");
});

test("VideoGenErrorCard 与 ImageGenErrorCard 在登录过期时提升「去重新登录」为主按钮", async () => {
  using app = await open("./AiErrorGuidanceFixture.tsx", { locale: "zh-CN" });
  await app.setViewport(900, 700);

  await app.waitFor("id:video-gen-error-primary");
  expect(app.shows("id:video-gen-error-primary")).toBe(true);
  expect(app.shows("id:video-gen-error-retry")).toBe(true);
  await app.press("id:video-gen-error-primary");
  await app.waitFor("text:settings:chatgpt:engines");

  await app.waitFor("id:image-gen-error-primary");
  await app.press("id:image-gen-error-primary");
  await app.waitFor("text:image-settings:chatgpt:engines");

  // Switch to transient error: primary re-login CTA must disappear, retry stays primary
  await app.press("id:toggle-mode");
  await app.waitFor("text:mode:transient");
  expect(app.shows("id:video-gen-error-primary")).toBe(false);
  expect(app.shows("id:image-gen-error-primary")).toBe(false);
  await app.press("id:video-gen-error-retry");
  await app.waitFor("text:video-retried:1");
  await app.press("id:image-gen-error-retry");
  await app.waitFor("text:image-retried:1");
});
