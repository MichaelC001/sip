/**
 * [INPUT]: videoPlayer 定位的播放器、字幕响应和扩展阅读设置。
 * [OUTPUT]: 同步整轨、转写稿与已播字幕。按目标语言切换字幕模式与显示顺序。按视频和分集核对笔记字幕。接收本机字幕，阻止后到的站点字幕覆盖。跟随播放器同步双语字幕、时间轴和学习控件。
 * [POS]: 统一 YouTube、B 站和 Netflix 的字幕交互。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { captionPosition } from "./captionPosition.ts";
import { captionHover } from "./captionInteraction.ts";
import type { ExtSettings } from "./types.ts";
import { transcribePage } from "./voicePanel.ts";
import { mergeFragmentedCues, pickClozeWords } from "./captionMerger.ts";
import { sendBgMessage } from "./storage.ts";
import type {
  CaptionCue,
  TranslateEngine,
  VideoPlatform,
  VocabIndexItem,
} from "./types.ts";
import { parseBilibiliCaptions, parseTimedTextPayload, parseVttOrTtmlCaptions, pickPreferredTrack, type PlayerTrack } from "./videoCaptionFormats.ts";
import { ensureYtStyles, HIDE_NATIVE_CLASS, YT_OVERLAY_ID } from "./videoSubtitleStyles.ts";
import { VideoTranscriptPanel } from "./videoTranscriptPanel.ts";

export { parseBilibiliCaptions, parseJson3Captions, parseTimedTextPayload, parseVttOrTtmlCaptions, parseXmlCaptions } from "./videoCaptionFormats.ts";

import { captureVideoFrame, captionTokens, findPlayer, readTranscript, rememberCue } from "./videoPlayer.ts";
export { captureVideoFrame };

export class YouTubeSubtitlesController {
  private target: ExtSettings["targetLang"] = "zh-CN";
  private position: ExtSettings["captionPosition"] = null;
  private placement?: ReturnType<typeof captionPosition>;
  private enabled = false;
  private mode: ExtSettings["captionMode"] = "bilingual";
  private first = false;
  private hoverPause = false;
  private hidden = false;
  private more = false;
  private hover?: ReturnType<typeof captionHover>;
  private history: CaptionCue[] = [];
  private imported = false;
  private requested = false;
  private watch?: number;
  private live?: CaptionCue;
  private blurZh = false;
  private loopCue = false;
  private clozeMode = false;
  private slowMode = false;
  private smartMerge = true;
  private localCues = false;
  private fontScale = 1;
  private engine: TranslateEngine = "auto";
  private cues: CaptionCue[] = [];
  private activeCueIdx = -1;
  private overlay: HTMLDivElement | null = null;
  private player: HTMLElement | null = null;
  private video: HTMLVideoElement | null = null;
  private vocabMap = new Map<string, VocabIndexItem>();
  private translatingRanges = new Set<number>();
  private domZhCache = new Map<string, string>();
  private domFallbackObserver: MutationObserver | null = null;
  private domFallbackTimer: number | null = null;
  private timer: number | null = null;
  private currentVideoKey = "";
  private usingDomFallback = false;
  private lastDomText = "";
  private transcriptPanel: VideoTranscriptPanel;
  private onWordClick: (opts: {
    word: string;
    sentence: string;
    sentenceZh?: string;
    rect: DOMRect;
    timestampSec: number;
    videoTitle: string;
    sourceUrl: string;
    platform: VideoPlatform;
    thumbnail?: string;
  }) => void;
  private onClipPage?: () => void;

  constructor(
    onWordClick: YouTubeSubtitlesController["onWordClick"],
    onClipPage?: () => void,
  ) {
    this.onWordClick = onWordClick;
    this.onClipPage = onClipPage;

    this.transcriptPanel = new VideoTranscriptPanel({
      current: () => this.noteCues(),
      canImport: () => this.getPlatform() === "youtube" && !this.cues.length,
      importTranscript: () => {
        if (this.currentVideoKey !== this.videoKey() || !this.video || this.cues.length) return false;
        const rows = readTranscript(this.video.duration);
        if (!rows.length) return false;
        this.imported = true;
        this.applyParsedCues(rows);
        return true;
      },
      onSeek: (sec) => {
        if (this.video) {
          this.loopCue = false;
          this.video.currentTime = Math.max(0, sec + 0.02);
          this.tick();
        }
      },
      onWordClick: (word, cue, rect) => {
        this.hover?.cancel();
        this.video?.pause();
        const platform = this.getPlatform() ?? "youtube";
        this.onWordClick({
          word,
          sentence: cue.text,
          sentenceZh: cue.zh,
          rect,
          timestampSec: cue.start,
          videoTitle: this.cleanTitle(),
          sourceUrl: this.buildSourceUrl(cue.start),
          platform,
          thumbnail: captureVideoFrame(this.video),
        });
      },
      onClose: () => {
        this.renderCue(this.cues[this.activeCueIdx] ?? this.live);
      },
    });

    // Multi-platform message receiver from MAIN-world public/yt-hook.js
    window.addEventListener("message", (ev) => {
      if (ev.source !== window || ev.data?.source !== "sip-yt-hook") return;
      if (!this.enabled || !this.isSupportedVideoPage()) return;

      const platform = this.getPlatform();
      if (ev.data.page && ev.data.page !== location.pathname + location.search) return;
      if (platform === "youtube" && ev.data.videoId && ev.data.videoId !== this.getVideoId()) return;
      void this.attachForCurrentPage();
      if (!this.video || this.imported || this.localCues) return;
      if (platform === "youtube" && ev.data.type === "TIMEDTEXT" && typeof ev.data.body === "string") {
        this.applyParsedCues(parseTimedTextPayload(ev.data.body));
      } else if (platform === "bilibili" && ev.data.type === "BILI_SUBTITLE" && typeof ev.data.body === "string") {
        this.applyParsedCues(parseBilibiliCaptions(ev.data.body));
      } else if (platform === "netflix" && ev.data.type === "NETFLIX_SUBTITLE" && typeof ev.data.body === "string") {
        this.applyParsedCues(parseVttOrTtmlCaptions(ev.data.body));
      } else if (platform === "youtube" && !this.requested && ev.data.type === "TRACKS" && Array.isArray(ev.data.tracks)) {
        if (this.cues.length > 0) return;
        const track = pickPreferredTrack(ev.data.tracks as PlayerTrack[]);
        if (track?.baseUrl) {
          void this.fetchTrackUrl(track.baseUrl);
        }
      }
    });

    window.addEventListener("yt-navigate-finish", () => {
      if (this.enabled) void this.attachForCurrentPage();
    });

  }

  control(action: "prev" | "next" | "loop" | "timeline") {
    if (!this.enabled || !this.isSupportedVideoPage() || (!this.cues.length && action !== "timeline")) return false;
    if (action === "timeline") this.toggleTranscriptPanel();
    else if (action === "loop") {
      this.loopCue = !this.loopCue;
      if (this.activeCueIdx >= 0) this.renderCue(this.cues[this.activeCueIdx]);
    } else this.jumpCue(action === "prev" ? -1 : 1);
    return true;
  }

  transcribe(): void {
    const key = this.videoKey();
    transcribePage(rows=>{
      if (!this.isSupportedVideoPage() || key !== this.videoKey()) return;
      this.enabled=true;
      void this.attachForCurrentPage();
      if(!this.video) return;
      this.localCues=true;
      this.applyParsedCues(rows,true);
    });
  }

  private applyParsedCues(parsed: CaptionCue[], local=false): void {
    if (this.localCues && !local) return;
    if (parsed.length === 0) return;
    this.stopDomFallback();
    this.history = [];
    this.overlay?.replaceChildren();
    this.player?.classList.remove(HIDE_NATIVE_CLASS);
    this.cues = !local && !this.imported && this.smartMerge ? mergeFragmentedCues(parsed) : parsed;
    this.translatingRanges.clear();
    this.activeCueIdx = -1;
    this.ensureOverlayMounted();
    this.transcriptPanel.setData(this.noteCues(), this.vocabMap);
    this.transcriptPanel.setActiveIndex(-1);
    this.tick();
    if (this.activeCueIdx < 0) this.ensureTranslatedWindow(0);
  }

  toggleTranscriptPanel(): boolean {
    if (!this.transcriptPanel.isOpen()) this.transcriptPanel.setData(this.noteCues(), this.vocabMap);
    const open = this.transcriptPanel.toggle();
    if (open) {
      if (this.cues.length > 0) this.ensureTranslatedWindow(Math.max(0, this.activeCueIdx));
    }
    this.renderCue(this.cues[this.activeCueIdx] ?? this.live);
    return open;
  }

  noteCues(): CaptionCue[] {
    return this.currentVideoKey === this.videoKey() ? (this.usingDomFallback ? this.history : this.cues) : [];
  }

  private videoKey(): string {
    const part = this.getPlatform() === "bilibili" ? new URLSearchParams(location.search).get("p") || "1" : "";
    return [this.getPlatform(), this.getVideoId(), part].join(":");
  }

  getTranscriptText(): string {
    return this.noteCues().map((c) => c.text).join("\n").slice(0, 12000);
  }

  setVocabMap(map: Map<string, VocabIndexItem>): void {
    this.vocabMap = map;
    this.transcriptPanel.setData(this.noteCues(), this.vocabMap);
    this.renderCue(this.cues[this.activeCueIdx] ?? this.live);
  }

  toggleVisibility(): boolean {
    if (!this.enabled || !this.overlay || !this.isSupportedVideoPage()) return false;
    this.hidden = !this.hidden;
    this.overlay.hidden = this.hidden;
    if (this.hidden) {
      this.hover?.leave();
      this.player?.classList.remove(HIDE_NATIVE_CLASS);
    } else {
      if (this.activeCueIdx >= 0) this.ensureTranslatedWindow(this.activeCueIdx);
      this.tick();
      if (this.live) { this.stopDomFallback(); this.lastDomText = ""; this.startDomFallback(); }
    }
    return true;
  }

  setOptions(opts: {
    target?: ExtSettings["targetLang"];
    position?: ExtSettings["captionPosition"];
    mode?: ExtSettings["captionMode"];
    first?: boolean;
    hoverPause?: boolean;
    enabled?: boolean;
    blurZh?: boolean;
    fontScale?: number;
    engine?: TranslateEngine;
    smartMergeCaptions?: boolean;
  }): void {
    const prior = this.mode;
    if (opts.position !== undefined) { this.position = opts.position; this.placement?.update(this.position); }
    const retranslate = (opts.target && opts.target !== this.target) || (opts.engine && opts.engine !== this.engine);
    if (retranslate) {
      this.target = opts.target ?? this.target;
      this.domZhCache = new Map();
      this.translatingRanges.clear();
      if (!this.localCues) this.cues = this.cues.map(c => ({...c, zh:undefined}));
      this.history = this.history.map(c => ({...c, zh:undefined}));
      this.transcriptPanel.setData(this.noteCues(), this.vocabMap);
    }
    const changed = retranslate || (opts.mode !== undefined && prior !== opts.mode) ||
      (opts.first !== undefined && opts.first !== this.first) || (opts.blurZh !== undefined && opts.blurZh !== this.blurZh);
    this.mode = opts.mode ?? prior;
    this.first = opts.first ?? this.first;
    this.hoverPause = opts.hoverPause ?? this.hoverPause;
    if (!this.hoverPause) this.hover?.leave();
    if (opts.blurZh !== undefined) this.blurZh = opts.blurZh;
    if (opts.smartMergeCaptions !== undefined) this.smartMerge = opts.smartMergeCaptions;
    if (opts.fontScale !== undefined) {
      this.fontScale = Math.min(1.6, Math.max(0.75, opts.fontScale));
      this.overlay?.style.setProperty("--sip-yt-scale", String(this.fontScale));
    }
    if (opts.engine) this.engine = opts.engine;
    if (opts.enabled !== undefined) {
      this.enabled = opts.enabled;
      if (this.enabled) {
        if (/(^|\.)(youtube|bilibili|netflix)\.com$/.test(location.hostname))
          this.watch ??= window.setInterval(() => void this.attachForCurrentPage(), 800);
        void this.attachForCurrentPage();
      } else {
        clearInterval(this.watch);
        this.watch = undefined;
        this.detach();
      }
    }
    if (changed && this.enabled) {
      if (retranslate || (prior === "original" && this.mode !== prior)) {
        if (this.usingDomFallback) { this.stopDomFallback(); this.lastDomText = ""; this.startDomFallback(); }
        else this.ensureTranslatedWindow(Math.max(this.activeCueIdx, 0));
      }
      this.renderCue(this.cues[this.activeCueIdx] ?? this.live);
    }
  }

  getPlatform(): VideoPlatform | null {
    const host = location.hostname;
    if (host.includes("youtube.com") && location.pathname === "/watch") return "youtube";
    if (host.includes("bilibili.com") && location.pathname.startsWith("/video/")) return "bilibili";
    if (host.includes("netflix.com") && (/\/watch\/\d+/.test(location.pathname) ||
        (/\/title\/\d+/.test(location.pathname) && document.querySelector('[data-uia="nf-player-wrapper"] video')))) return "netflix";
    return null;
  }

  isYouTubeWatch(): boolean {
    return this.getPlatform() === "youtube";
  }

  isSupportedVideoPage(): boolean {
    return this.getPlatform() !== null;
  }

  private getVideoId(): string {
    const platform = this.getPlatform();
    if (platform === "youtube") return new URLSearchParams(location.search).get("v") ?? "";
    if (platform === "bilibili") return location.pathname.split("/").filter(Boolean)[1] ?? "";
    if (platform === "netflix") return location.pathname.match(/\/(?:watch|title)\/(\d+)/)?.[1] ?? "";
    return "";
  }

  private cleanTitle(): string {
    return document.title
      .replace(/\s*-\s*YouTube$/i, "")
      .replace(/_哔哩哔哩_bilibili$/i, "")
      .trim();
  }

  private buildSourceUrl(sec: number): string {
    const platform = this.getPlatform();
    const s = Math.max(0, Math.floor(sec));
    if (platform === "youtube") {
      return `https://www.youtube.com/watch?v=${this.getVideoId()}&t=${s}s`;
    }
    const base = location.href.split("#")[0];
    if (platform === "bilibili") {
      const url = new URL(base);
      url.searchParams.set("t",String(s));
      return url.href;
    }
    return base;
  }

  private ensureOverlayMounted(): boolean {
    const platform = this.getPlatform();
    if (!platform) return false;
    const { player, video } = findPlayer(platform);
    if (!player || !video) return false;
    if (getComputedStyle(player).position === "static") {
      player.style.position = "relative";
    }
    this.player = player;
    this.video = video;
    ensureYtStyles();
    if (!this.overlay || !this.overlay.isConnected) {
      const overlay = document.createElement("div");
      overlay.id = YT_OVERLAY_ID;
      overlay.className = "sip-ext-root";
      overlay.style.setProperty("--sip-yt-scale", String(this.fontScale));
      player.appendChild(overlay);
      this.overlay = overlay;
      this.placement?.dispose();
      this.placement = captionPosition(overlay, player, this.position);
      this.hover?.dispose();
      this.hover = captionHover(overlay, video, () => this.hoverPause && !this.hidden);
    }
    return true;
  }

  async attachForCurrentPage(): Promise<void> {
    const platform = this.getPlatform();
    if (!platform || !this.getVideoId()) {
      if (this.currentVideoKey) this.detach();
      return;
    }
    const key = this.videoKey();
    const { player, video } = findPlayer(platform);
    if (key === this.currentVideoKey && player === this.player && video === this.video && this.overlay?.isConnected) return;
    if (this.currentVideoKey) this.detach();
    if (!video || !this.ensureOverlayMounted()) return;
    this.currentVideoKey = key;
    if (platform === "youtube") window.postMessage({source:"sip-yt-content", type:"REQUEST_PLAYER_TRACKS"}, "*");

    this.domFallbackTimer = window.setTimeout(() => {
      this.domFallbackTimer = null;
      if (this.enabled && this.currentVideoKey === key && this.cues.length === 0) {
        this.startDomFallback();
      }
    }, 350);

    if (this.timer !== null) window.clearInterval(this.timer);
    this.timer = window.setInterval(() => this.tick(), 160);
  }

  detach(): void {
    if (!this.enabled) this.hover?.leave();
    this.hover?.dispose();
    this.hover = this.live = undefined;
    this.hidden = this.more = this.loopCue = false;
    if (this.timer !== null) {
      window.clearInterval(this.timer);
      this.timer = null;
    }
    this.stopDomFallback();
    this.transcriptPanel.reset();
    this.history = [];
    this.domZhCache = new Map();
    this.requested = this.imported = false;
    this.player?.classList.remove(HIDE_NATIVE_CLASS);
    this.placement?.dispose();
    this.overlay?.remove();
    this.overlay = null;
    this.player = null;
    this.video = null;
    this.cues = [];
    this.localCues = false;
    this.activeCueIdx = -1;
    this.translatingRanges.clear();
    this.lastDomText = "";
    this.currentVideoKey = "";
  }

  private async fetchTrackUrl(baseUrl: string): Promise<void> {
    try {
      const key = this.currentVideoKey;
      const url = new URL(baseUrl, location.origin);
      if (url.origin !== location.origin || url.pathname !== "/api/timedtext" || url.searchParams.has("tlang")) return;
      this.requested = true;
      const video = this.video;
      if (!url.searchParams.has("fmt")) url.searchParams.set("fmt", "json3");
      const response = await fetch(url, {credentials:"include"});
      if (!response.ok) return;
      const body = await response.text();
      if (video !== this.video) return;
      const cues = parseTimedTextPayload(body);
      if (key === this.currentVideoKey && cues.length > 0 && this.cues.length === 0) {
        this.applyParsedCues(cues);
      }
    } catch {
      // Fall through to Tier 3 DOM fallback
    }
  }

  private startDomFallback(): void {
    if (this.domFallbackObserver || !this.player) return;
    this.usingDomFallback = true;
    const selector =
      this.getPlatform() === "bilibili"
        ? ".bpx-player-subtitle-panel-text"
        : this.getPlatform() === "netflix"
          ? ".player-timedtext-text-container"
          : ".ytp-caption-segment";

    const readNative = () => {
      if (!this.usingDomFallback || !this.player || !this.video) return;
      const segs = Array.from(this.player.querySelectorAll<HTMLElement>(selector));
      const text = segs.map((s) => s.textContent ?? "").join(" ").replace(/\s+/g, " ").trim();
      if (!text && this.live) {
        this.live = undefined;
        this.lastDomText = "";
        this.transcriptPanel.setActiveIndex(-1);
        this.overlay?.replaceChildren();
        this.player.classList.remove(HIDE_NATIVE_CLASS);
      }
      if (!text || text === this.lastDomText) return;
      this.lastDomText = text;
      const cue: CaptionCue = {
        start: this.video.currentTime,
        end: this.video.currentTime + 4,
        text,
        zh: this.domZhCache.get(text),
      };
      this.live = cue;
      const idx = rememberCue(this.history, cue);
      this.transcriptPanel.setData(this.history, this.vocabMap);
      this.transcriptPanel.setActiveIndex(idx);
      this.player.classList.toggle(HIDE_NATIVE_CLASS, !this.hidden);
      this.renderCue(cue);
      if (!cue.zh && this.mode !== "original" && !this.hidden) {
        const cache = this.domZhCache;
        void sendBgMessage<{ ok?: boolean; translations?: string[] }>({
          type: "SIP_TRANSLATE_BATCH",
          texts: [text],
          target: this.target,
          engine: this.engine,
          title: this.cleanTitle(),
        })
          .then((res) => {
            const tr = res?.translations?.[0] ?? "";
            if (cache === this.domZhCache && res?.ok && tr && tr.trim() !== text) {
              cache.set(text, tr);
              cue.zh = tr;
              if (this.history.includes(cue)) this.transcriptPanel.refreshTranslations([cue]);
              if (this.live === cue) {
                this.renderCue(cue);
              }
            }
          })
          .catch(() => {});
      }
    };
    this.domFallbackObserver = new MutationObserver(() => {
      if (this.domFallbackTimer !== null) return;
      this.domFallbackTimer = window.setTimeout(() => {
        this.domFallbackTimer = null;
        readNative();
      }, 120);
    });
    this.domFallbackObserver.observe(this.player, {
      childList: true,
      subtree: true,
      characterData: true,
    });
    readNative();
  }

  private stopDomFallback(): void {
    if (this.domFallbackTimer !== null) window.clearTimeout(this.domFallbackTimer);
    this.domFallbackTimer = null;
    this.live = undefined;
    this.usingDomFallback = false;
    this.domFallbackObserver?.disconnect();
    this.domFallbackObserver = null;
  }

  private jumpCue(delta: -1 | 1): void {
    if (!this.video || this.cues.length === 0) return;
    const base = this.activeCueIdx >= 0 ? this.activeCueIdx : 0;
    const nextIdx = Math.min(this.cues.length - 1, Math.max(0, base + delta));
    const target = this.cues[nextIdx];
    if (target) {
      this.video.currentTime = Math.max(0, target.start + 0.02);
      this.activeCueIdx = nextIdx;
      this.transcriptPanel.setActiveIndex(nextIdx);
      this.ensureTranslatedWindow(nextIdx);
      this.renderCue(target);
    }
  }

  private tick(): void {
    if (!this.video || !this.overlay || this.cues.length === 0) return;
    const t = this.video.currentTime;

    if (!this.hidden && this.loopCue && this.activeCueIdx >= 0) {
      const cur = this.cues[this.activeCueIdx];
      if (cur && t > cur.end) {
        this.video.currentTime = cur.start;
        return;
      }
    }

    const idx = this.cues.findIndex((c) => t >= c.start && t < c.end);
    if (idx < 0) {
      if (this.activeCueIdx !== -1) {
        this.activeCueIdx = -1;
        this.transcriptPanel.setActiveIndex(-1);
        this.overlay.innerHTML = "";
        this.player?.classList.remove(HIDE_NATIVE_CLASS);
      }
      return;
    }

    this.player?.classList.toggle(HIDE_NATIVE_CLASS, !this.hidden);
    if (idx !== this.activeCueIdx) {
      this.activeCueIdx = idx;
      this.transcriptPanel.setActiveIndex(idx);
      this.ensureTranslatedWindow(idx);
      this.renderCue(this.cues[idx]);
    }
  }

  private ensureTranslatedWindow(startIdx: number): void {
    if (this.localCues || this.hidden || this.mode === "original") return;
    const track = this.cues;
    const size = 6;
    const chunkStart = Math.floor(startIdx / size) * size;
    if (startIdx - chunkStart >= size - 2 && chunkStart + size < track.length)
      this.ensureTranslatedWindow(chunkStart + size);
    if (this.translatingRanges.has(chunkStart)) return;
    const slice = track.slice(chunkStart, chunkStart + size).filter(c => c.zh === undefined);
    if (!slice.length) return;
    this.translatingRanges.add(chunkStart);
    const texts = slice.map((c) => c.text);
    void sendBgMessage<{ ok?: boolean; translations?: string[] }>({
      type: "SIP_TRANSLATE_BATCH",
      texts,
      target: this.target,
      engine: this.engine,
      title: this.cleanTitle(),
    })
      .then((res) => {
        if (this.cues !== track || !res?.ok || !Array.isArray(res.translations)) return;
        slice.forEach((cue, i) => {
          const result = res.translations?.[i]?.trim();
          if (result) cue.zh = result === cue.text ? "" : result;
        });
        this.transcriptPanel.refreshTranslations(slice);
        if (slice.includes(track[this.activeCueIdx])) {
          this.renderCue(this.cues[this.activeCueIdx]);
        }
      })
      .catch(() => {}).finally(() => { if (this.cues === track) this.translatingRanges.delete(chunkStart); });
  }

  private renderCue(cue: CaptionCue | undefined): void {
    if (!this.overlay || !cue) return;
    const box = document.createElement("div");
    box.className = "sip-yt-box";
    box.title = "拖动字幕 · 双击空白处复位";

    const en = document.createElement("div");
    en.className = "sip-yt-en";
    const clozeTargets = this.clozeMode
      ? new Set(
          pickClozeWords(cue.text, new Set(this.vocabMap.keys())).map((w) => w.toLowerCase()),
        )
      : new Set<string>();
    for (const {tok,clean} of captionTokens(cue.text)) {
      if (!clean) {
        en.appendChild(document.createTextNode(tok));
        continue;
      }
      if (this.clozeMode && clozeTargets.has(clean.toLowerCase())) {
        const inp = document.createElement("input");
        inp.type = "text";
        inp.className = "sip-yt-cloze";
        inp.placeholder = `${clean[0]}${"_".repeat(Math.min(6, Math.max(1, clean.length - 1)))}`;
        inp.style.width = `${Math.max(66, clean.length * 10 + 18)}px`;
        inp.addEventListener("click", (ev) => {
          ev.stopPropagation();
          this.video?.pause();
        });
        inp.addEventListener("keydown", (ev) => {
          ev.stopPropagation();
          if (ev.key === "Enter") {
            if (inp.value.trim().toLowerCase() === clean.toLowerCase()) {
              inp.className = "sip-yt-cloze ok";
              void this.video?.play().catch(() => {});
            } else {
              inp.className = "sip-yt-cloze err";
            }
          } else if (ev.key === "Tab") {
            ev.preventDefault();
            inp.value = clean;
            inp.className = "sip-yt-cloze ok";
          }
        });
        en.appendChild(inp);
        continue;
      }
      const span = document.createElement("span");
      span.className = this.vocabMap.has(clean.toLowerCase())
        ? "sip-yt-word saved"
        : "sip-yt-word";
      span.textContent = tok;
      span.addEventListener("click", (ev) => {
        ev.stopPropagation();
        this.hover?.cancel();
        this.video?.pause();
        const platform = this.getPlatform() ?? "youtube";
        this.onWordClick({
          word: clean,
          sentence: cue.text,
          sentenceZh: cue.zh,
          rect: span.getBoundingClientRect(),
          timestampSec: cue.start,
          videoTitle: this.cleanTitle(),
          sourceUrl: this.buildSourceUrl(cue.start),
          platform,
          thumbnail: captureVideoFrame(this.video),
        });
      });
      en.appendChild(span);
    }
    if (this.mode !== "translated" || !cue.zh || this.clozeMode) box.appendChild(en);

    if (cue.zh && this.mode !== "original") {
      const zh = document.createElement("div");
      zh.className = this.blurZh ? "sip-yt-zh blurred" : "sip-yt-zh";
      zh.textContent = cue.zh;
      if (this.first) box.prepend(zh); else box.appendChild(zh);
    }

    const bar = document.createElement("div");
    bar.className = this.loopCue || this.transcriptPanel.isOpen() ? "sip-yt-bar pinned" : "sip-yt-bar";

    const mkBtn = (label: string, active: boolean, onClick: () => void) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = active ? "sip-yt-btn active" : "sip-yt-btn";
      btn.textContent = label;
      btn.addEventListener("click", (ev) => {
        ev.stopPropagation();
        if (ev.isTrusted) onClick();
      });
      return btn;
    };

    if (this.cues.length > 0) {
      bar.appendChild(mkBtn("上一句", false, () => this.jumpCue(-1)));
      bar.appendChild(
        mkBtn(this.loopCue ? "循环中" : "单句循环", this.loopCue, () => {
          this.loopCue = !this.loopCue;
          this.renderCue(cue);
        }),
      );
      bar.appendChild(mkBtn("下一句", false, () => this.jumpCue(1)));
    }
    bar.appendChild(
        mkBtn(this.transcriptPanel.isOpen() ? "收起字幕栏" : "字幕栏", this.transcriptPanel.isOpen(), () => {
          this.toggleTranscriptPanel();
        }),
    );
    const expand = mkBtn(this.more ? "收起" : "更多", this.more, () => {
      this.more = !this.more;
      this.renderCue(cue);
    });
    expand.setAttribute("aria-expanded", String(this.more));
    bar.appendChild(expand);
    const tools = document.createElement("div");
    tools.className = "sip-yt-tools";
    if (this.more) bar.appendChild(tools);
    tools.appendChild(
      mkBtn(this.clozeMode ? "退出听写" : "听写", this.clozeMode, () => {
        this.clozeMode = !this.clozeMode;
        this.renderCue(cue);
      }),
    );
    tools.appendChild(
      mkBtn(this.slowMode ? "0.75x" : "1.0x", this.slowMode, () => {
        this.slowMode = !this.slowMode;
        if (this.video) this.video.playbackRate = this.slowMode ? 0.75 : 1.0;
        this.renderCue(cue);
      }),
    );
    if (this.mode !== "original") tools.appendChild(
      mkBtn(this.blurZh ? "显示译文" : "模糊译文", this.blurZh, () => {
        this.blurZh = !this.blurZh;
        this.renderCue(cue);
      }),
    );
    if (this.more && this.getPlatform() === "bilibili" && !this.localCues) {
      const track = (lang:string) => document.querySelector<HTMLElement>(
        '.bpx-player-ctrl-subtitle-language-item[data-lan|="'+lang+'"]');
      if (track("zh")?.classList.contains("bpx-state-active") && track("en"))
        tools.appendChild(mkBtn("切换到英文字幕", false, () => track("en")?.click()));
    }
    tools.appendChild(mkBtn("位置复位", false, () => this.placement?.reset()));
    tools.appendChild(mkBtn("本机转写", this.localCues, () => this.transcribe()));
    tools.appendChild(
      mkBtn("A-", false, () => {
        this.setOptions({ fontScale: this.fontScale - 0.1 });
      }),
    );
    tools.appendChild(
      mkBtn("A+", false, () => {
        this.setOptions({ fontScale: this.fontScale + 0.1 });
      }),
    );
    if (this.onClipPage) {
      tools.appendChild(mkBtn("剪藏", false, () => this.onClipPage?.()));
    }

    this.overlay.innerHTML = "";
    this.overlay.appendChild(box);
    this.overlay.appendChild(bar);
    this.placement?.reflow();
  }
}
