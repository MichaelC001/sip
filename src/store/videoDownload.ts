/**
 * [INPUT]: sipApi 提供画质上限、本机字幕状态和烧录字样。Storage 只保存用户已确认的偏好。
 * [OUTPUT]: requestVideoDownload 区分本地导出和在线下载。confirmVideoDownload 仅提交当前来源可用的选项。
 * [POS]: 播放器、单集列表和视频预览共享一个临时选择。关闭或切换视频后忽略旧回应。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { signal, Storage } from "nsh";
import { sipApi } from "../api/client";
import type { SubtitleFont, VideoDownloadChoices, VideoDownloadFeatures } from "../types";
import { t } from "../utils/i18n";

const preferencesKey = "sip-video-download-v1";
const originalOnly: VideoDownloadFeatures = {
  qualityCaps: [], hasSubtitles: false, hasTranslation: false,
};
type Preview = { state: "loading" | "missing" | "error" | "ready"; url?: string };

export interface DownloadRequest {
  title: string;
  episodeId?: string;
  local?: boolean;
  start: (options: VideoDownloadChoices) => void;
}

export const downloadRequest = signal<DownloadRequest | null>(null);
export const downloadFeatures = signal<VideoDownloadFeatures | null>(null);
export const downloadOptionsFailed = signal(false);
export const fontPreview = signal<Preview | null>(null);
export const qualityLimit = signal<number | undefined>(undefined);
export const subtitleMode = signal<VideoDownloadChoices["subtitleMode"]>("none");
export const subtitleContent = signal<VideoDownloadChoices["subtitleContent"]>("original");
export const subtitleFont = signal<SubtitleFont>("sans");
let previewEpoch = 0;
let requestEpoch = 0;
let saved: Partial<VideoDownloadChoices> | undefined;
let write = Promise.resolve();

export function supportedChoices(
  source: VideoDownloadFeatures,
  choices: Partial<VideoDownloadChoices>
): VideoDownloadChoices {
  const height = choices.videoMaxHeight;
  const mode = source.hasSubtitles && (choices.subtitleMode === "soft" || choices.subtitleMode === "burn")
    ? choices.subtitleMode : "none";
  const font = choices.subtitleFont;
  return {
    ...(height && source.qualityCaps.includes(height) ? { videoMaxHeight: height } : {}),
    subtitleMode: mode,
    subtitleContent: mode !== "none" && source.hasTranslation && choices.subtitleContent === "bilingual"
      ? "bilingual" : "original",
    ...(mode === "burn" ? { subtitleFont: font === "serif" || font === "wenkai" ? font : "sans" } : {}),
  };
}

async function preferences(): Promise<Partial<VideoDownloadChoices>> {
  if (saved) return saved;
  try {
    const data = JSON.parse((await Storage.getItem(preferencesKey)) || "{}");
    if (data && typeof data === "object") return data;
  } catch { /* 旧偏好损坏时使用默认值。 */ }
  return {};
}

export async function requestVideoDownload(request: DownloadRequest) {
  const version = ++requestEpoch;
  downloadFeatures.set(null);
  downloadOptionsFailed.set(false);
  subtitleMode.set("none");
  fontPreview.set(null);
  previewEpoch++;
  downloadRequest.set(request);
  if (!request.episodeId) {
    downloadFeatures.set(originalOnly);
    return;
  }
  const [features, prefs] = await Promise.all([
    sipApi.videoDownloadOptions(request.episodeId).catch(() => null),
    preferences(),
  ]);
  if (version !== requestEpoch) return;
  const source = features && Array.isArray(features.qualityCaps) ? features : null;
  saved ??= prefs;
  const options = supportedChoices(source ?? originalOnly, saved);
  qualityLimit.set(options.videoMaxHeight);
  subtitleFont.set(saved.subtitleFont === "wenkai" || saved.subtitleFont === "serif" ? saved.subtitleFont : "sans");
  subtitleContent.set(source?.hasTranslation && saved.subtitleContent === "bilingual" ? "bilingual" : "original");
  downloadOptionsFailed.set(!source);
  downloadFeatures.set(source ?? originalOnly);
  selectSubtitleMode(options.subtitleMode);
}

export function selectSubtitleMode(mode: VideoDownloadChoices["subtitleMode"]) {
  subtitleMode.set(mode);
  if (mode === "burn") void previewSubtitleFont(subtitleFont());
  else {
    previewEpoch++;
    fontPreview.set(null);
  }
}

export async function previewSubtitleFont(font: SubtitleFont, fetch = false) {
  const version = ++previewEpoch;
  subtitleFont.set(font);
  fontPreview.set({ state: "loading" });
  try {
    const res = await sipApi.downloadCaptionPreview(font, t("media.saveFontPreview"), fetch);
    if (version !== previewEpoch) return;
    if (res?.dataUrl) fontPreview.set({ state: "ready", url: res.dataUrl });
    else fontPreview.set({ state: res?.needsDownload ? "missing" : "error" });
  } catch {
    if (version === previewEpoch) fontPreview.set({ state: "error" });
  }
}

export function dismissVideoDownload() {
  requestEpoch++;
  previewEpoch++;
  downloadRequest.set(null);
  fontPreview.set(null);
}

export function canConfirmVideoDownload() {
  return Boolean(downloadRequest() && downloadFeatures() &&
    (subtitleMode() !== "burn" || fontPreview()?.state === "ready"));
}

export function confirmVideoDownload() {
  const request = downloadRequest();
  const source = downloadFeatures();
  if (!request || !source || !canConfirmVideoDownload()) return;
  const choices = supportedChoices(source, {
    videoMaxHeight: qualityLimit(),
    subtitleMode: subtitleMode(),
    subtitleContent: subtitleContent(),
    subtitleFont: subtitleFont(),
  });
  if (request.episodeId && !downloadOptionsFailed()) {
    // 本集没有字幕或只有一种画质时保留其他来源的偏好。
    const next = { ...saved };
    if (source.qualityCaps.length) next.videoMaxHeight = choices.videoMaxHeight;
    if (source.hasSubtitles) next.subtitleMode = choices.subtitleMode;
    if (choices.subtitleMode !== "none" && source.hasTranslation) next.subtitleContent = choices.subtitleContent;
    if (choices.subtitleFont) next.subtitleFont = choices.subtitleFont;
    saved = next;
    const json = JSON.stringify(next);
    write = write.then(() => Storage.setItem(preferencesKey, json)).then(() => {}).catch(() => {});
  }
  dismissVideoDownload();
  request.start(choices);
}
