/**
 * [INPUT]: NSH signal 与伴读偏好中的可选标签。
 * [OUTPUT]: 校验标签上限，解析当前页，记录临时专注与画面状态。
 * [POS]: 设置页和伴读栏共用标签规则。SipShell 与播放器共用退出顺序。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { signal } from "nsh";

export const optionalMediaTabs = ["deep", "cards", "guide"] as const;
export type OptionalMediaTab = typeof optionalMediaTabs[number];
export type CompanionTab = "transcript" | OptionalMediaTab | "chat";
export const mediaTabLimit = 2;

// 缺省时保留精读和卡片。空数组表示用户只保留字幕和问答。
export function readMediaTabs(raw: unknown): OptionalMediaTab[] {
  if (!Array.isArray(raw)) return ["deep", "cards"];
  return optionalMediaTabs.filter(id => raw.includes(id)).slice(0, mediaTabLimit);
}

export function visibleMediaTab(tab: CompanionTab, enabled: readonly OptionalMediaTab[], transcript: boolean): CompanionTab {
  if (tab === "chat" || (tab === "transcript" ? transcript : enabled.includes(tab))) return tab;
  return transcript ? "transcript" : enabled[0] ?? "chat";
}

// 不写入偏好。全屏临时盖住专注阅读，退出全屏后恢复。
export const mediaFocus = signal<"off" | "reading" | "video">("off");
export const mediaFocused = () => mediaFocus() !== "off";
export function exitMediaFocus() {
  mediaFocus.set(mediaFocus() === "video" ? "reading" : "off");
}
