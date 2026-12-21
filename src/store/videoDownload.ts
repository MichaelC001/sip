/**
 * [INPUT]: sipApi 提供真实时间轴样本。播放器传入当前时间、字幕模式和顺序。Storage 只保存用户已确认的偏好。
 * [OUTPUT]: 切换内容、行序、样本或字体时刷新预览。确认时提交匹配的下载参数。
 * [POS]: 播放器、单集列表和视频预览共享一个临时选择。关闭或切换视频后忽略旧回应。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { computed, signal, Storage } from "nsh";
import { sipApi } from "../api/client";
import type { SubtitleFont, VideoDownloadChoices, VideoDownloadFeatures } from "../types";

const preferencesKey = "sip-video-download-v1";
const originalOnly: VideoDownloadFeatures = {
  qualityCaps: [], hasSubtitles: false, hasTranslation: false,
};
type Preview = { state: "loading" | "missing" | "error" | "ready"; url?: string };

export interface DownloadRequest {
  title: string;
  episodeId?: string;
  local?: boolean;
  playbackSec?: number;
  playerContent?: VideoDownloadChoices["subtitleContent"];
  originalFirst?: boolean;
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
export const originalFirst = signal(false);
const sampleIndex = signal(0);
const samples = computed(() => downloadFeatures()?.captionSamples ?? []);
export const bilingual = () => subtitleContent() === "bilingual";
const eligibleSamples = computed(() => samples().filter(s => !bilingual() || s.translation?.trim()));
export const captionSample = computed(() => {
  const selected = samples()[sampleIndex()];
  return selected && eligibleSamples().includes(selected) ? selected : eligibleSamples()[0];
});
export const canCycleSample = () => eligibleSamples().length > 1;
export const samplePosition = () => `${eligibleSamples().indexOf(captionSample()) + 1} / ${eligibleSamples().length}`;

// 下载字体期间允许继续换句或换行序。等字库就绪后只画最新的一句。
const fetching = new Map<SubtitleFont, ReturnType<typeof sipApi.downloadCaptionPreview>>();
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
  const both = mode !== "none" && source.hasTranslation && choices.subtitleContent === "bilingual";
  return {
    ...(height && source.qualityCaps.includes(height) ? { videoMaxHeight: height } : {}),
    subtitleMode: mode,
    subtitleContent: both ? "bilingual" : "original",
    ...(both && choices.originalFirst !== undefined ? {originalFirst: choices.originalFirst} : {}),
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
  sampleIndex.set(0);
  fontPreview.set(null);
  previewEpoch++;
  downloadRequest.set(request);
  if (!request.episodeId) {
    downloadFeatures.set(originalOnly);
    return;
  }
  const [features, prefs] = await Promise.all([
    sipApi.videoDownloadOptions(request.episodeId, request.playbackSec).catch(() => null),
    preferences(),
  ]);
  if (version !== requestEpoch) return;
  const source = features && Array.isArray(features.qualityCaps) ? features : null;
  saved ??= prefs;
  const options = supportedChoices(source ?? originalOnly, saved);
  qualityLimit.set(options.videoMaxHeight);
  subtitleFont.set(saved.subtitleFont === "wenkai" || saved.subtitleFont === "serif" ? saved.subtitleFont : "sans");
  const content = request.playerContent ?? saved.subtitleContent;
  originalFirst.set(request.originalFirst ?? false);
  subtitleContent.set(source?.hasTranslation && content === "bilingual" ? "bilingual" : "original");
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

function refreshPreview() {
  if (subtitleMode() === "burn") void previewSubtitleFont(subtitleFont());
}

export function changeContent(value: VideoDownloadChoices["subtitleContent"]) {
  if (value === subtitleContent()) return;
  subtitleContent.set(value);
  const selected = captionSample();
  if (selected) sampleIndex.set(samples().indexOf(selected));
  refreshPreview();
}

export function swapSubtitleOrder() {
  originalFirst.set(!originalFirst());
  refreshPreview();
}

export function cycleCaptionSample(step: -1 | 1) {
  const list = eligibleSamples();
  if (list.length <= 1) return;
  const next = list[(list.indexOf(captionSample()) + step + list.length) % list.length];
  sampleIndex.set(samples().indexOf(next));
  refreshPreview();
}

export async function previewSubtitleFont(font: SubtitleFont, fetch = false) {
  const version = ++previewEpoch;
  subtitleFont.set(font);
  fontPreview.set({ state: "loading" });
  try {
    const cue = captionSample();
    if (!cue || (bilingual() && !cue.translation)) {
      fontPreview.set({ state: "error" });
      return;
    }
    const pending = fetching.get(font);
    if (pending) {
      await pending;
      if (version !== previewEpoch) return;
    }
    const result = sipApi.downloadCaptionPreview({
      subtitleFont: font, fetch, originalFirst: originalFirst(), text: cue.original,
      ...(bilingual() && cue.translation ? { translation: cue.translation } : {}),
    });
    if (fetch) fetching.set(font, result);
    const res = await result.finally(() => {
      if (fetching.get(font) === result) fetching.delete(font);
    });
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
    originalFirst: originalFirst(),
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
