/**
 * [INPUT]: depends on expect, test from "nsh/test", SipButton helpers, SipTooltip shortcut formatter, aiMemoryPrompt, storeSelectors, and activity store
 * [OUTPUT]: verifies deferred button spinner, cross-platform shortcut formatting, transparent AI memory prefixing, per-ID keyed store isolation, and unified ActivityCenter aggregation
 * [POS]: Automated regression suite for Orca-inspired UX primitives and state architecture
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { effect } from "nsh";
import { expect, test } from "nsh/test";
import {
  classifyLoadingPhase,
  shouldShowButtonSpinner,
  SIP_BUTTON_DEFER_SPINNER_MS,
} from "../src/components/SipButton";
import { formatTranscribeEta, resolveTranscribeStepIndex } from "../src/components/TranscriptionControls";
import { recognition, supportsFastAlignToggle } from "../src/store/transcription";
import { formatPlatformShortcut } from "../src/components/SipTooltip";
import {
  dismissCompletedActivities,
  failedActivityCount,
  mergedActivities,
  runningActivityCount,
  upsertClientActivity,
} from "../src/store/activity";
import { DEFAULT_AI_MEMORY_TEMPLATE, formatAiMemoryPrefix, scoreTextByMemory } from "../src/utils/aiMemoryPrompt";
import { createKeyedRecordStore, replaceRecordEntries } from "../src/utils/storeSelectors";

test("SipButton 遵循按耗时分层反馈：默认 200ms 内隐藏 spinner，超时自动进入慢速与安全解锁态", () => {
  expect(SIP_BUTTON_DEFER_SPINNER_MS).toBe(200);
  expect(shouldShowButtonSpinner(false, 500)).toBe(false);
  expect(shouldShowButtonSpinner(true, 0)).toBe(false);
  expect(shouldShowButtonSpinner(true, 199)).toBe(false);
  expect(shouldShowButtonSpinner(true, 200)).toBe(true);
  expect(shouldShowButtonSpinner(true, 0, 0)).toBe(true);

  expect(classifyLoadingPhase(-1)).toBe("idle");
  expect(classifyLoadingPhase(500)).toBe("pending");
  expect(classifyLoadingPhase(4000)).toBe("slow");
  expect(classifyLoadingPhase(45000)).toBe("stalled");
});

test("SipTooltip 跨平台快捷键格式化在 macOS 与非 macOS 间输出准确键帽", () => {
  expect(formatPlatformShortcut("Mod+Shift+A", true)).toEqual(["⌘", "⇧", "A"]);
  expect(formatPlatformShortcut("Mod+Shift+A", false)).toEqual(["Ctrl", "Shift", "A"]);
  expect(formatPlatformShortcut("Alt+Enter", true)).toEqual(["⌥", "↵"]);
  expect(formatPlatformShortcut("⌘K", true)).toEqual(["⌘K"]);
  expect(formatPlatformShortcut("⌘K", false)).toEqual(["Ctrl", "K"]);
  expect(formatPlatformShortcut("⌥⌘O", false)).toEqual(["Ctrl", "Alt", "O"]);
  expect(formatPlatformShortcut("⌘⇧A", false)).toEqual(["Ctrl", "Shift", "A"]);
  expect(formatPlatformShortcut("⌘,", false)).toEqual(["Ctrl", ","]);
});

test("透明 AI 阅读记忆 MEMORY.md 为空时不注入，非空时输出规范前缀并支持正负偏好打分", () => {
  expect(formatAiMemoryPrefix("")).toBe("");
  expect(formatAiMemoryPrefix("   \n  ")).toBe("");
  const prefix = formatAiMemoryPrefix(DEFAULT_AI_MEMORY_TEMPLATE);
  expect(prefix).toContain("[用户阅读记忆 MEMORY.md]");
  expect(prefix).toContain("关注领域");

  const mem = `
## 关注领域
- AI Agent 工程实践、独立开发
## 不想看 / 降权方向
- 营销软文、标题党
`;
  expect(scoreTextByMemory("深度拆解 AI Agent 工程实践与独立开发", mem)).toBeGreaterThan(0);
  expect(scoreTextByMemory("这是一篇纯营销软文和标题党", mem)).toBeLessThan(0);
});

test("细粒度按 ID 订阅存储（createKeyedRecordStore）修改单项不触发兄弟项重算", () => {
  const store = createKeyedRecordStore<string>();
  store.set("a", "v1");
  store.set("b", "v1");

  let aRuns = 0;
  let bRuns = 0;
  const entryA = store.useEntry(() => "a");
  const entryB = store.useEntry(() => "b");
  effect(() => {
    void entryA();
    aRuns++;
  });
  effect(() => {
    void entryB();
    bRuns++;
  });

  const beforeB = bRuns;
  store.set("a", "v2");
  expect(entryA()).toBe("v2");
  expect(aRuns).toBeGreaterThan(1);
  expect(bRuns).toBe(beforeB);

  const { next, changedKeys } = replaceRecordEntries({ x: 1, y: 2 }, { x: 1, y: 3 });
  expect(changedKeys).toEqual(["y"]);
  expect(next).toEqual({ x: 1, y: 3 });
});

test("统一后台任务中心按 进行中 -> 需要处理 -> 已完成 排序并支持清理已结束任务", () => {
  upsertClientActivity({
    id: "t-done",
    kind: "sync",
    title: "同步订阅",
    message: "已同步 8 篇",
    status: "done",
  });
  upsertClientActivity({
    id: "t-err",
    kind: "webdav",
    title: "WebDAV 同步",
    message: "认证失败",
    status: "error",
  });
  upsertClientActivity({
    id: "t-run",
    kind: "transcribe",
    title: "转写单集",
    message: "处理中",
    status: "running",
    progress: 0.4,
  });

  const ids = mergedActivities().map((it) => it.id);
  expect(ids.indexOf("t-run")).toBeLessThan(ids.indexOf("t-err"));
  expect(ids.indexOf("t-err")).toBeLessThan(ids.indexOf("t-done"));
  expect(runningActivityCount()).toBeGreaterThanOrEqual(1);
  expect(failedActivityCount()).toBeGreaterThanOrEqual(1);

  dismissCompletedActivities();
  const afterIds = mergedActivities().map((it) => it.id);
  expect(afterIds).toContain("t-run");
  expect(afterIds).not.toContain("t-done");
  expect(afterIds).not.toContain("t-err");
});

test("后台任务中心依据 targetKey 与 artifactPath 自动重建跳转与定位回调", () => {
  upsertClientActivity({
    id: "img-history-1",
    kind: "ai",
    title: "AI 生图 · 架构图",
    message: "16:9 图解已生成",
    status: "done",
    targetKey: "article:art-42",
    artifactPath: "/tmp/sip-test-chart.png",
  });
  const entry = mergedActivities().find((it) => it.id === "img-history-1");
  expect(entry).toBeDefined();
  expect(typeof entry?.onOpen).toBe("function");
  expect(typeof entry?.onReveal).toBe("function");
  dismissCompletedActivities();
});

test("TranscriptionCraftStage 4 步流水线阶段映射准确", () => {
  expect(resolveTranscribeStepIndex("download", 0.02)).toBe(0);
  expect(resolveTranscribeStepIndex("extract", 0.08)).toBe(0);
  expect(resolveTranscribeStepIndex("transcribe", 0.04)).toBe(1);
  expect(resolveTranscribeStepIndex("transcribe", 0.90)).toBe(1);
  expect(resolveTranscribeStepIndex("cohere", 0.32)).toBe(1);
  expect(resolveTranscribeStepIndex("aligning", 0.9)).toBe(2);
  expect(resolveTranscribeStepIndex("postprocess", 0.97)).toBe(2);
  expect(resolveTranscribeStepIndex("saving", 0.98)).toBe(3);

  expect(formatTranscribeEta(10, 0.4, "transcribe")).toBeNull();
  expect(formatTranscribeEta(60, 0.4, "paused")).toBeNull();
  expect(formatTranscribeEta(60, 0.4, "cohere")).toBeNull();
  expect(formatTranscribeEta(60, 0.52, "transcribe")).toBe("约剩 1 分钟");
  expect(formatTranscribeEta(30, 0.696, "transcribe")).toBe("约剩 13 秒");
});

test("快速/精准模式判定准确", () => {
  expect(supportsFastAlignToggle("local", "qwen3-asr")).toBe(true);
  expect(supportsFastAlignToggle("local", "qwen3-asr-q4")).toBe(true);
  expect(supportsFastAlignToggle("local", "file:qwen3-asr-0.6b-q4_k.gguf")).toBe(true);
  expect(supportsFastAlignToggle("deepseek", "deepseek-asr")).toBe(true);
  expect(supportsFastAlignToggle("local", "cohere-transcribe-2.0-nano")).toBe(false);
  expect(supportsFastAlignToggle("local", "sensevoice")).toBe(false);
  expect(supportsFastAlignToggle("local", "paraformer")).toBe(false);
  expect(supportsFastAlignToggle("doubao", "bigmodel")).toBe(false);

  expect(
    recognition({
      useCohere: false,
      subcast: { asrEngine: "local", asrModel: "qwen3-asr", asrAlign: false },
      localModels: [],
      asrPresets: [],
      ttsPresets: [],
    } as never).fastMode
  ).toBe(true);
  expect(
    recognition({
      useCohere: false,
      subcast: { asrEngine: "local", asrModel: "qwen3-asr" },
      localModels: [],
      asrPresets: [],
      ttsPresets: [],
    } as never).fastMode
  ).toBe(false);

  const prRec = recognition({
    useCohere: true,
    subcast: {
      asrEngine: "local",
      asrModel: "qwen3-asr",
      asrProofread: true,
      proofreadProvider: "deepseek",
      defaultProvider: "openai",
    },
    providers: [
      { id: "deepseek", name: "DeepSeek", group: "cn", protocol: "openai", baseUrl: "", model: "deepseek-chat", needsKey: true, models: [], hasKey: true },
      { id: "openai", name: "OpenAI", group: "global", protocol: "openai", baseUrl: "", model: "gpt-4o-mini", needsKey: true, models: [], hasKey: true },
    ],
    localModels: [],
    asrPresets: [],
    ttsPresets: [],
  } as never);
  expect(prRec.autoProofread).toBe(true);
  expect(prRec.proofreadModelLabel).toBe("DeepSeek");
});
