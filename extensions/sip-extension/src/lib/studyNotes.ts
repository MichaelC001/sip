/**
 * [INPUT]: 站点字幕或本地转写的 CaptionCue、来源与读者选择。
 * [OUTPUT]: 打开学习笔记，生成带来源时间点的原文、译文或双语 Markdown。
 * [POS]: 移植乔木剪藏 291a877f 的 learning-record 与 transcript-export。此处不调用模型。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { sendBgMessage } from "./storage.ts";
import type { CaptionCue } from "./types.ts";

export type TranscriptMode = "original" | "translated" | "bilingual";

export async function openStudyNotes(rows: CaptionCue[], title: string, localFile = false) {
  return sendBgMessage<{ ok: boolean; error?: string }>({
    type: "SIP_DESK_BEGIN", draft: { rows, localFile, page: { title, url: localFile ? "" : location.href } },
  }).catch(() => ({ ok: false, error: "无法打开笔记，请重试" }));
}

const TIMED_HOST = /(^|\.)(youtube\.com|youtu\.be|bilibili\.com)$/i;
const INVISIBLE = /[\p{Cf}\p{Cc}\u2028\u2029]/gu;
const safe = (text: string) => text.replace(INVISIBLE, " ").replace(/\s+/g, " ").trim()
  .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/([\\[\]*_~|])/g, "\\$1").replace(/\x60/g, "\\\x60");
const href = (url: URL) => url.href.replace(/\(/g, "%28").replace(/\)/g, "%29");

export function clockLabel(seconds: number) {
  const total = Math.floor(seconds), h = Math.floor(total / 3600), m = Math.floor(total % 3600 / 60), s = total % 60;
  return (h ? h + ":" + String(m).padStart(2, "0") : String(m)) + ":" + String(s).padStart(2, "0");
}

export function noteRows(rows: CaptionCue[]) {
  return rows.filter(row => Number.isFinite(row.start) && row.start >= 0 && row.text?.trim())
    .map(row => ({ ...row, text: row.text.trim(), zh: row.zh?.trim() }))
    .sort((a, b) => a.start - b.start);
}

export function exportTranscript(rows: CaptionCue[], source: string, mode: TranscriptMode) {
  const url = source ? new URL(source) : null;
  if (url && (!/^https?:$/.test(url.protocol) || url.username || url.password)) throw new Error("来源网址无效");
  return rows.map(row => {
    let time = clockLabel(row.start);
    if (url && TIMED_HOST.test(url.hostname)) {
      url.searchParams.delete("start");
      url.searchParams.set("t", String(Math.floor(row.start)));
      time = "[" + time + "](" + href(url) + ")";
    }
    const orig = safe(row.text);
    const zh = safe(row.zh || "");
    const content = mode === "translated" && zh ? zh
      : mode === "bilingual" && zh && orig !== zh ? orig + "  \n" + zh : orig;
    return "**" + time + "**　" + content;
  }).join("\n\n");
}

export function composeNote(title: string, url: string, rows: CaptionCue[], mode: TranscriptMode, reflection: string, outline: string) {
  const transcript = exportTranscript(rows, url, mode);
  const label = safe(title || "音视频");
  const source = url ? "[" + label + "](" + href(new URL(url)) + ")" : label;
  return [
    "来源 · " + source,
    reflection.trim() && "## 我的理解\n\n" + reflection.trim(),
    outline.trim() && "## AI 整理\n\n" + outline.trim(),
    "## 字幕摘录\n\n" + transcript,
  ].filter(Boolean).join("\n\n");
}
