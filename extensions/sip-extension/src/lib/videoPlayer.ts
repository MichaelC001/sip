/**
 * [INPUT]: 站点播放器、已展开的 YouTube 转写稿与当前字幕。
 * [OUTPUT]: 定位主视频，生成截图、逐词片段与可回跳的字幕。
 * [POS]: 为字幕控制器和时间轴提供页面适配。只读站点界面。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import type { CaptionCue, VideoPlatform } from "./types.ts";

export function findPlayer(platform: VideoPlatform) {
  const player = platform === "youtube" ? document.getElementById("movie_player")
    : platform === "bilibili" ? document.querySelector<HTMLElement>(".bpx-player-video-area")
    : document.querySelector<HTMLElement>(".watch-video--player-view")
      ?? document.querySelector<HTMLElement>('[data-uia="nf-player-wrapper"]');
  const video = player?.querySelector<HTMLVideoElement>(platform === "youtube" ? "video.html5-main-video" : "video");
  return { player, video };
}

export function readTranscript(duration: number): CaptionCue[] {
  const rows = document.querySelectorAll<HTMLElement>(
    "[target-id*=transcript] transcript-segment-view-model, ytd-transcript-segment-renderer",
  );
  const cues: CaptionCue[] = [];
  for (const row of rows) {
    if (!row.getClientRects().length || row.closest('[hidden],[aria-hidden="true"]')) continue;
    const time = row.querySelector(".ytwTranscriptSegmentViewModelTimestamp,.segment-timestamp")?.textContent?.trim();
    const text = row.querySelector('[role=text].ytAttributedStringHost,.segment-text')?.textContent?.trim();
    if (!time || !/^\d+(?::\d{2}){1,2}$/.test(time) || !text) continue;
    const start = time.split(":").reduce((n, part) => n * 60 + Number(part), 0);
    const last = cues.at(-1);
    if (last && start < last.start) continue;
    if (last && start === last.start) { last.text += " " + text; continue; }
    if (last) last.end = Math.min(last.start + 12, start);
    cues.push({start, end: Math.min(start + 6, duration > start ? duration : Infinity), text});
  }
  return cues;
}

export function rememberCue(rows: CaptionCue[], cue: CaptionCue) {
  const next = rows.findIndex(c => c.start > cue.start);
  const index = next < 0 ? rows.length : next;
  const prev = rows[index - 1];
  if (prev && (prev.start === cue.start || (prev.end >= cue.start &&
      (prev.text === cue.text || (cue.start - prev.start < 3 && cue.text.startsWith(prev.text)))))) {
    cue.start = prev.start;
    rows[index - 1] = cue;
    return index - 1;
  }
  if (prev) prev.end = Math.min(prev.end, cue.start);
  rows.splice(index, 0, cue);
  return index;
}

const words = typeof Intl.Segmenter === "function" ? new Intl.Segmenter(undefined, {granularity:"word"}) : null;
export function captionTokens(text: string) {
  if (words) return Array.from(words.segment(text), ({segment, isWordLike}) =>
    ({tok:segment, clean:isWordLike && /\p{L}/u.test(segment) ? segment : ""}));
  return text.split(/([\p{L}\p{M}]+(?:['’][\p{L}\p{M}]+)*)/u).map((tok,i) => ({tok,clean:i%2 ? tok : ""}));
}

export function captureVideoFrame(video: HTMLVideoElement | null): string | undefined {
  if (!video || video.videoWidth <= 0 || video.videoHeight <= 0) return undefined;
  try {
    const targetW = Math.min(360, video.videoWidth);
    const scale = targetW / video.videoWidth;
    const targetH = Math.max(1, Math.round(video.videoHeight * scale));
    const canvas = document.createElement("canvas");
    canvas.width = targetW;
    canvas.height = targetH;
    const ctx = canvas.getContext("2d");
    if (!ctx) return undefined;
    ctx.drawImage(video, 0, 0, targetW, targetH);
    const webp = canvas.toDataURL("image/webp", 0.72);
    if (webp.startsWith("data:image/webp") && webp.length <= 64_000) return webp;
    const jpg = canvas.toDataURL("image/jpeg", 0.68);
    if (jpg.startsWith("data:image/jpeg") && jpg.length <= 64_000) return jpg;
    return undefined;
  } catch {
    return undefined;
  }
}
