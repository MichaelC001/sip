/**
 * [INPUT]: 视频平台的字幕文本或可选轨道信息。
 * [OUTPUT]: 把 JSON3、XML、VTT、TTML（毫秒和时钟刻度）和 B 站字幕转换为统一时轴，选择优先轨道。
 * [POS]: 字幕控制器共用的格式解析。播放器与网络请求由调用方负责。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import type { CaptionCue } from "./types.ts";

interface Json3Event {
  tStartMs?: number;
  dDurationMs?: number;
  segs?: Array<{ utf8?: string }>;
}

export interface PlayerTrack {
  baseUrl?: string;
  languageCode?: string;
  kind?: string;
  name?: string;
}

export function parseJson3Captions(payload: { events?: Json3Event[] }): CaptionCue[] {
  const events = payload?.events;
  if (!Array.isArray(events)) return [];
  const cues: CaptionCue[] = [];
  for (const ev of events) {
    if (!Array.isArray(ev.segs)) continue;
    const text = ev.segs
      .map((s) => s.utf8 ?? "")
      .join("")
      .replace(/\s+/g, " ")
      .trim();
    if (!text) continue;
    const start = (ev.tStartMs ?? 0) / 1000;
    const end = start + Math.max(1.2, (ev.dDurationMs ?? 2500) / 1000);
    cues.push({ start, end, text });
  }
  return cues;
}

function decodeXmlEntities(s: string): string {
  return s
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&#x27;/gi, "'")
    .replace(/&#(\d+);/g, (_m, n) => String.fromCharCode(Number(n)));
}

export function parseXmlCaptions(xml: string): CaptionCue[] {
  if (!xml || typeof xml !== "string") return [];
  const cues: CaptionCue[] = [];
  const textRe = /<text\s+[^>]*start="([0-9.]+)"(?:\s+dur="([0-9.]+)")?[^>]*>([\s\S]*?)<\/text>/gi;
  let m: RegExpExecArray | null;
  while ((m = textRe.exec(xml)) !== null) {
    const start = parseFloat(m[1]);
    const dur = m[2] ? parseFloat(m[2]) : 2.5;
    const raw = m[3].replace(/<[^>]+>/g, "");
    const text = decodeXmlEntities(raw).replace(/\s+/g, " ").trim();
    if (Number.isFinite(start) && text) {
      cues.push({ start, end: start + Math.max(1.2, dur), text });
    }
  }
  if (cues.length > 0) return cues;

  const pRe = /<p\s+[^>]*t="(\d+)"(?:\s+d="(\d+)")?[^>]*>([\s\S]*?)<\/p>/gi;
  while ((m = pRe.exec(xml)) !== null) {
    const start = parseInt(m[1], 10) / 1000;
    const dur = m[2] ? parseInt(m[2], 10) / 1000 : 2.5;
    const raw = m[3].replace(/<[^>]+>/g, "");
    const text = decodeXmlEntities(raw).replace(/\s+/g, " ").trim();
    if (Number.isFinite(start) && text) {
      cues.push({ start, end: start + Math.max(1.2, dur), text });
    }
  }
  return cues;
}

export function parseBilibiliCaptions(body: string): CaptionCue[] {
  const trimmed = (body ?? "").trim();
  if (!trimmed.startsWith("{")) return [];
  try {
    const parsed = JSON.parse(trimmed) as {
      body?: Array<{ from?: number; to?: number; content?: string }>;
    };
    if (!Array.isArray(parsed.body)) return [];
    const cues: CaptionCue[] = [];
    for (const row of parsed.body) {
      const text = (row.content ?? "").replace(/\s+/g, " ").trim();
      const start = Number(row.from ?? 0);
      const end = Number(row.to ?? start + 2.5);
      if (text && Number.isFinite(start)) {
        cues.push({ start, end: Math.max(start + 0.8, end), text });
      }
    }
    return cues;
  } catch {
    return [];
  }
}

function parseTimestampToken(raw: string, rate = 1): number {
  const clean = raw.trim().replace(",", ".");
  const offset = clean.match(/^(\d+(?:\.\d+)?)(ms|t|s|m|h)$/);
  if (offset) {
    const scale: Record<string,number> = { ms:0.001, t:1/rate, s:1, m:60, h:3600 };
    return Number(offset[1]) * scale[offset[2]];
  }
  if (!/^\d+(?::\d+){0,2}(?:\.\d+)?$/.test(clean)) return NaN;
  return clean.split(":").reduce((n, part) => n * 60 + Number(part), 0);
}

export function parseVttOrTtmlCaptions(body: string): CaptionCue[] {
  const trimmed = (body ?? "").trim();
  if (!trimmed) return [];
  const cues: CaptionCue[] = [];
  const rate = Number(trimmed.match(/\btickRate\s*=\s*["'](\d+)["']/)?.[1]) || 1;
  for (const [, attrs, inner] of trimmed.matchAll(/<p\s+([^>]*)>([\s\S]*?)<\/p>/gi)) {
    const times = new Map(Array.from(attrs.matchAll(/\b(begin|end|dur)\s*=\s*["']([^"']+)["']/g),
      ([,key,val]) => [key,parseTimestampToken(val,rate)] as const));
    const start = times.get("begin");
    if (start === undefined || !Number.isFinite(start)) continue;
    const end = times.get("end") ?? start + (times.get("dur") ?? 2.5);
    const text = decodeXmlEntities(inner.replace(/<br\s*\/?>/gi," ").replace(/<[^>]+>/g,"")).replace(/\s+/g," ").trim();
    if (text && end > start) cues.push({start,end,text});
  }
  if (cues.length) return cues;

  // WebVTT / SRT style
  const blocks = trimmed.replace(/\r\n/g, "\n").split(/\n{2,}/);
  for (const block of blocks) {
    const lines = block.split("\n").map((l) => l.trim()).filter(Boolean);
    const arrowIdx = lines.findIndex((l) => l.includes("-->"));
    if (arrowIdx < 0) continue;
    const [a, b] = lines[arrowIdx].split("-->").map((s) => s.trim().split(/\s+/)[0]);
    const start = parseTimestampToken(a);
    const end = parseTimestampToken(b);
    const text = decodeXmlEntities(
      lines
        .slice(arrowIdx + 1)
        .join(" ")
        .replace(/<[^>]+>/g, ""),
    )
      .replace(/\s+/g, " ")
      .trim();
    if (text && Number.isFinite(start) && end > start) {
      cues.push({ start, end, text });
    }
  }
  return cues;
}

export function parseTimedTextPayload(body: string): CaptionCue[] {
  const trimmed = (body ?? "").trim();
  if (!trimmed) return [];
  if (trimmed.startsWith("{")) {
    try {
      const parsed = JSON.parse(trimmed);
      if (Array.isArray(parsed?.events)) return parseJson3Captions(parsed);
      if (Array.isArray(parsed?.body)) return parseBilibiliCaptions(trimmed);
      return [];
    } catch {
      return [];
    }
  }
  if (trimmed.startsWith("<")) {
    const xmlCues = parseXmlCaptions(trimmed);
    return xmlCues.length > 0 ? xmlCues : parseVttOrTtmlCaptions(trimmed);
  }
  if (trimmed.includes("-->")) {
    return parseVttOrTtmlCaptions(trimmed);
  }
  return [];
}

export function pickPreferredTrack(tracks: PlayerTrack[]): PlayerTrack | null {
  if (!Array.isArray(tracks) || tracks.length === 0) return null;
  return (
    tracks.find((t) => t.languageCode?.startsWith("en") && t.kind !== "asr") ??
    tracks.find((t) => t.languageCode?.startsWith("en")) ??
    tracks.find((t) => !t.languageCode?.startsWith("zh")) ??
    tracks[0] ??
    null
  );
}
