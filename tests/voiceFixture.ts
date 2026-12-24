/**
 * [INPUT]: 每个测试窗口用 Storage 选择模拟引擎和响应时间。
 * [OUTPUT]: 拦截五个录音接口。仅记录顺序和编号。即使取消仍会返回迟到结果。
 * [POS]: AssistantStudy 的听写夹具。禁止请求真实麦克风或云服务。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { Storage } from "nsh";
import { sipApi } from "../src/api/client";

let count = 0;
sipApi.voiceStatus = async () => {
  const mode = await Storage.getItem("voice.mode");
  if (mode === "none") return { kind: "none" };
  if (mode === "cloud") return { kind: "cloud", id: "test-asr", name: "Test ASR" };
  return { kind: "local", id: "local-fixture" };
};
sipApi.voiceStart = async (token, kind) => {
  await Storage.setItem("voice.source", kind);
  await Storage.setItem("voice.token", token);
  const mode = await Storage.getItem("voice.mode");
  if (mode === "denied") throw new Error("VOICE_PERMISSION");
  if (mode === "late-open") await new Promise(resolve => setTimeout(resolve, 200));
  return { ok: true };
};
sipApi.voiceLevel = async () => ({
  level: [0.06, 0.55, 0.27, 0.12, 0.04, 0.13, 0.79][count++ % 7]!,
  complete: await Storage.getItem("voice.mode") === "limit",
});
sipApi.voiceFinish = async token => {
  await Storage.setItem("voice.finished", token);
  const mode = await Storage.getItem("voice.mode");
  if (mode === "late") await new Promise(resolve => setTimeout(resolve, 350));
  if (mode === "failed") throw new Error("VOICE_TRANSCRIPTION");
  return { text: mode === "empty" ? "" : (await Storage.getItem("voice.words")) ?? "主动复述" };
};
sipApi.voiceCancel = async token => {
  await Storage.setItem("voice.cancelled", token);
  return { ok: true };
};
