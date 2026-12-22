/**
 * [INPUT]: 助理状态仓库与可控制完成顺序的本地 RPC 替身。
 * [OUTPUT]: 验证停止、清空、重试、原句偏好、偏好重排与跨请求回执。
 * [POS]: 助理状态的并发回归。无需模型或真实用户数据。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { expect, test } from "nsh/test";
import { sipApi } from "../src/api/client";
import {
  actOnAssistantNextStep,
  activeAssistantPersona,
  askLearningAssistant,
  assistantBusy,
  assistantConfig,
  assistantHeartbeatBusy,
  assistantLoaded,
  assistantMemoryFiles,
  assistantMessages,
  assistantNextStep,
  assistantPresets,
  assistantUnreadCount,
  clearLearningAssistant,
  loadAssistantMemoryFiles,
  markAssistantSeen,
  refreshAssistantNextStep,
  stopLearningAssistant,
  triggerAssistantHeartbeat,
  updateAssistantConfig,
} from "../src/store/assistant";
import type { AssistantMemoryFiles, AssistantMessage, AssistantNextStep, AssistantStatePayload } from "../src/types";

type AskReply = Awaited<ReturnType<typeof sipApi.askAssistant>>;
type HeartbeatReply = Awaited<ReturnType<typeof sipApi.runAssistantHeartbeat>>;

function pending<T>() {
  let finish!: (value: T) => void;
  const done = new Promise<T>((resolve) => { finish = resolve; });
  return { done, finish };
}

function msg(id: string, role: AssistantMessage["role"] = "assistant", unread = false): AssistantMessage {
  return { id, role, content: id, createdAt: Date.now(), unread };
}

function answer(user: string, reply: string): AskReply {
  const message = msg(reply);
  return {
    messages: [msg(user, "user"), message],
    message,
    model: "本地替身",
    answer: reply,
    memoryMarkdown: "已有偏好",
    heartbeatMarkdown: "",
  };
}

function files(memoryMarkdown: string): AssistantMemoryFiles {
  return { assistantMarkdown: "", userProfileMarkdown: "", heartbeatMarkdown: "", dailyLogs: [], memoryMarkdown };
}

function state(heartbeatEnabled: boolean): AssistantStatePayload {
  return {
    config: { ...assistantConfig(), onboarded: true, heartbeatEnabled },
    activePersona: activeAssistantPersona(),
    presets: [...assistantPresets()],
    messages: [msg("旧回执中的对话")],
    unreadCount: 0,
  };
}

function step(key: string): AssistantNextStep {
  return {
    key, mode: "read", signalKind: "recent_clipping", targetKind: "article", targetId: key,
    sourceId: "合成来源", sourceName: "合成来源", title: key, reasonCode: "recent_clipping",
    reasonCount: 1, reasonDaysAgo: 0, progress: 0, timestamp: 0,
  };
}

function isolated(run: () => Promise<void>) {
  return async () => {
    const api = { ...sipApi };
    const before = {
      cfg: assistantConfig(), messages: assistantMessages(), loaded: assistantLoaded(),
      unread: assistantUnreadCount(), next: assistantNextStep(), files: assistantMemoryFiles(),
    };
    try {
      sipApi.cancelAiJob = async () => ({ ok: true });
      assistantConfig.set({ ...before.cfg, onboarded: true, heartbeatEnabled: true });
      assistantMessages.set([]);
      assistantUnreadCount.set(0);
      assistantNextStep.set(null);
      assistantMemoryFiles.set(files("已有偏好"));
      assistantLoaded.set(true);
      await run();
    } finally {
      stopLearningAssistant();
      Object.assign(sipApi, api);
      assistantConfig.set(before.cfg);
      assistantMessages.set(before.messages);
      assistantLoaded.set(before.loaded);
      assistantUnreadCount.set(before.unread);
      assistantNextStep.set(before.next);
      assistantMemoryFiles.set(before.files);
    }
  };
}

test("助理后台心跳不占用聊天状态，停止后的迟到数据不覆盖新问答", isolated(async () => {
  const heart = pending<HeartbeatReply>();
  const old = pending<AskReply>();
  const fresh = pending<AskReply>();
  const inflight: string[] = [];
  const cancelled: string[] = [];
  sipApi.runAssistantHeartbeat = () => heart.done;
  sipApi.askAssistant = (payload) => {
    inflight.push(payload.streamKey!);
    return inflight.length === 1 ? old.done : fresh.done;
  };
  sipApi.cancelAiJob = async (payload) => {
    if (payload.requestId) cancelled.push(payload.requestId);
    return { ok: true };
  };

  const earlyHeart = triggerAssistantHeartbeat();
  expect(assistantHeartbeatBusy()).toBe(false);
  const earlyAsk = askLearningAssistant("同一问题");
  stopLearningAssistant();
  const newerAsk = askLearningAssistant("同一问题");
  expect(inflight.length).toBe(2);
  expect(inflight[0] === inflight[1]).toBe(false);
  expect(cancelled).toEqual([inflight[0]]);
  expect(assistantMessages().map((m) => m.content)).toEqual(["同一问题"]);

  fresh.finish(answer("新问题", "新回答"));
  await newerAsk;
  old.finish(answer("旧问题", "旧回答"));
  await earlyAsk;
  heart.finish({
    status: "SPOKE", spoke: true, message: msg("旧提醒", "assistant", true),
    config: state(false).config, unreadCount: 1,
  });
  expect(await earlyHeart).toBe(false);
  expect(assistantMessages().map((m) => m.id)).toEqual(["新问题", "新回答"]);
  expect(assistantConfig().heartbeatEnabled).toBe(true);
  expect(assistantBusy()).toBe(false);
}));

test("助理清空尚未返回时保留新问题，写入失败后允许重试", isolated(async () => {
  assistantMessages.set([msg("原对话")]);
  sipApi.clearAssistantChat = async () => { throw new Error("暂时无法写入"); };
  await clearLearningAssistant();
  expect(assistantMessages().map((m) => m.id)).toEqual(["原对话"]);

  const clear = pending<{ ok: boolean; messages: AssistantMessage[] }>();
  const asks: string[] = [];
  sipApi.clearAssistantChat = () => clear.done;
  sipApi.askAssistant = async ({ question }) => { asks.push(question); return answer(question, "完成"); };
  const clearing = clearLearningAssistant();
  const asking = askLearningAssistant("清空后提问");
  expect(asks).toEqual([]);
  expect(assistantMessages().at(-1)?.content).toBe("清空后提问");
  clear.finish({ ok: true, messages: [] });
  await Promise.all([clearing, asking]);
  expect(asks).toEqual(["清空后提问"]);
  expect(assistantMessages().map((m) => m.id)).toEqual(["清空后提问", "完成"]);
}));

test("助理设置按用户顺序写入一次，过时回执不替换对话和记忆", isolated(async () => {
  assistantMessages.set([msg("当前对话")]);
  const previous = assistantMessages();
  const read = pending<AssistantMemoryFiles>();
  sipApi.getAssistantMemoryFiles = () => read.done;
  const oldRead = loadAssistantMemoryFiles();

  const order: boolean[] = [];
  let extraWrites = 0;
  sipApi.saveSettings = async () => { extraWrites++; throw new Error("不应重复保存"); };
  sipApi.updateAssistantConfig = async (payload) => {
    order.push(payload.heartbeatEnabled!);
    return state(payload.heartbeatEnabled!);
  };
  await Promise.all([
    updateAssistantConfig({ heartbeatEnabled: false, memoryMarkdown: "新的偏好" }),
    updateAssistantConfig({ heartbeatEnabled: true }),
  ]);
  read.finish(files("旧偏好"));
  expect(await oldRead).toBe(null);
  expect(order).toEqual([false, true]);
  expect(extraWrites).toBe(0);
  expect(assistantConfig().heartbeatEnabled).toBe(true);
  expect(assistantMessages()).toBe(previous);
  expect(assistantMemoryFiles()?.memoryMarkdown).toBe("新的偏好");
}));

test("显式偏好附上原句，普通打开和摘要预览不当成原句", isolated(async () => {
  const quoted = { ...step("同名观察"), startQuote: "湿地修复让更多鸟类回到浅滩。", sourceExcerpt: "无关摘要" };
  const seen: (string | undefined)[] = [];
  sipApi.actAssistantNextStep = async payload => {
    seen.push(payload.startQuote);
    return { ok: true, nextStep: null };
  };
  await actOnAssistantNextStep(quoted, "more_like");
  await actOnAssistantNextStep(quoted, "not_interested");
  await actOnAssistantNextStep(quoted, "open");
  await actOnAssistantNextStep({ ...quoted, startQuote: null }, "more_like");
  expect(seen).toEqual([quoted.startQuote, quoted.startQuote, undefined, undefined]);
}));

test("助理下一步行动忽略旧刷新结果，保持对话和阅读锚点", isolated(async () => {
  assistantMessages.set([msg("当前对话")]);
  const previous = assistantMessages();
  const ignored = pending<{ nextStep: AssistantNextStep | null }>();
  sipApi.getAssistantNextStep = () => ignored.done;
  sipApi.actAssistantNextStep = async () => ({ ok: true, nextStep: step("下一个") });
  const refresh = refreshAssistantNextStep();
  expect(await actOnAssistantNextStep(step("当前"), "skip")).toBe(true);
  ignored.finish({ nextStep: step("过期") });
  await refresh;
  expect(assistantNextStep()?.key).toBe("下一个");
  expect(assistantMessages()).toBe(previous);
}));

test("助理回答和未读标记失败时均可重试", isolated(async () => {
  assistantMessages.set([msg("尚未查看", "assistant", true)]);
  assistantUnreadCount.set(1);
  sipApi.markAssistantSeen = async () => { throw new Error("不可写入"); };
  await markAssistantSeen();
  expect(assistantUnreadCount()).toBe(1);
  sipApi.markAssistantSeen = async () => ({ ok: true, unreadCount: 0 });
  await markAssistantSeen();
  expect(assistantUnreadCount()).toBe(0);

  sipApi.askAssistant = async () => { throw new Error("暂时不可用"); };
  await askLearningAssistant("可重试的问题");
  expect(assistantMessages().at(-1)?.content.includes("暂时不可用")).toBe(true);
  sipApi.askAssistant = async () => answer("可重试的问题", "重试完成");
  await askLearningAssistant("可重试的问题");
  expect(assistantMessages().map((m) => m.id)).toEqual(["尚未查看", "可重试的问题", "重试完成"]);
}));

test("修改偏好后原地更新建议，迟到的旧刷新与仅改提醒都不能换掉它", isolated(async () => {
  assistantNextStep.set(step("烹饪"));
  const old = pending<{ nextStep: AssistantNextStep | null }>();
  sipApi.getAssistantNextStep = () => old.done;
  const refresh = refreshAssistantNextStep();
  sipApi.updateAssistantConfig = async input => ({
    ...state(Boolean(input.heartbeatEnabled)), nextStep: step(input.memoryMarkdown ? "天文学" : "提醒回执"),
  });
  expect(await updateAssistantConfig({ memoryMarkdown: "## 关注领域\n- 天文学" })).toBe(true);
  expect(assistantNextStep()?.key).toBe("天文学");
  old.finish({ nextStep: step("烹饪") });
  await refresh;
  await updateAssistantConfig({ quietHoursStart: 0 });
  expect(assistantNextStep()?.key).toBe("天文学");
}));

test("保存偏好的同时换一条，保留新建议", isolated(async () => {
  const started = pending<void>();
  const save = pending<AssistantStatePayload>();
  sipApi.updateAssistantConfig = () => { started.finish(); return save.done; };
  sipApi.actAssistantNextStep = async () => ({ ok: true, nextStep: step("星际尘埃") });
  const writing = updateAssistantConfig({ memoryMarkdown: "## 关注领域\n- 天文学" });
  await started.done;
  await actOnAssistantNextStep(step("黑洞"), "skip");
  save.finish({ ...state(true), nextStep: step("黑洞") });
  await writing;
  expect(assistantNextStep()?.key).toBe("星际尘埃");
}));
