/**
 * [INPUT]: 网页正文、浏览器选区、键鼠事件和本地偏好。
 * [OUTPUT]: 按语言和站点切换翻译。分派自定义快捷键与一次性选文。向预览交付同页正文或字幕。剪藏传递正文范围与首发信息。核对来源后定位指定划线。主动取选文时排除输入区。在来源页启动朗读与字幕。条件不符时拒绝启动。按键、按钮或自动打开选区卡。按用户设置和本页临时选择挂载悬浮球。
 * [POS]: 页面入口，与后台交换结构化内容。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { buildCleanBilingualHtml, exportToSipEpub, extractReadingContext, openCleanPrintPdf } from "../lib/bilingualExporter";
import {
  BilingualPageController,
  findTranslatableBlockFromTarget,
  isCodeOrFormElement,
} from "../lib/bilingualPage";
import { installClipReceipt } from "../lib/clipReceipt";
import { companionSourceKey } from "../lib/companionSessions";
import { autoReader, pageLanguage } from "../lib/autoTranslate";
import { bindReadingShortcuts, openTranslation, takeTranslation } from "../lib/readingShortcuts";
import { CompanionDrawer } from "../lib/companionDrawer";
import { DifficultAnnotator } from "../lib/difficultAnnotator";
import { matchesDomain, normalizeHost, toggleDomainInList } from "../lib/domainRules";
import { FloatingPill } from "../lib/floatingPill";
import { ImageOverlay } from "../lib/imageOverlay";
import { InputTranslator } from "../lib/inputTranslator";
import { KnowledgeSpotlight } from "../lib/knowledgeSpotlight";
import { PdfBanner } from "../lib/pdfBanner";
import { detectPdfOrArxivUrl } from "../lib/readability";
import { SelectionEngineChoice } from "../lib/selectionEngineChoice";
import { SelectionPopover } from "../lib/selectionPopover";
import { getBrowserRuntime, loadSettings, sendBgMessage } from "../lib/storage";
import { normalizeSelectionTranslateEngine } from "../lib/types";
import type {
  BilingualDisplayMode,
  DifficultMode,
  EnglishLevel,
  ExtSettings,
  PageContext,
  VocabIndexResponse,
} from "../lib/types";
import { readSelectionAnchor, readTranslatedSelection } from "../lib/selectionAnchor";
import { VocabHighlighter, wordAtPoint } from "../lib/vocabHighlighter";
import { WebHighlighter } from "../lib/webHighlighter";
import { toggleSelectionReader, readLocal } from "../lib/voicePanel";
import { YouTubeSubtitlesController } from "../lib/youtubeSubtitles";

function extractPageHtmlForClip() {
  const clean = buildCleanBilingualHtml("original");
  const siteName =
    document.querySelector('meta[property="og:site_name"]')?.getAttribute("content") ??
    location.hostname;
  const excerpt =
    document.querySelector('meta[name="description"]')?.getAttribute("content") ??
    document.querySelector('meta[property="og:description"]')?.getAttribute("content") ??
    "";
  return {
    ...clean,
    author: clean.author || undefined,
    siteName,
    excerpt,
  };
}

export default defineContentScript({
  matches: ["http://*/*", "https://*/*"],
  runAt: "document_idle",
  async main() {
    let settings: ExtSettings = await loadSettings();
    const host = normalizeHost(location.hostname);
    const isDisabledOnHost = () =>
      !settings.enabled || matchesDomain(host, settings.disabledDomains);
    const auto = autoReader(host, enabled => {
      if (enabled) bilingual.enable(settings.bilingualDisplayMode);
      else bilingual.disable();
      floatingPill.refresh();
    });

    const requestClip = installClipReceipt(extractPageHtmlForClip);
    const bilingual = new BilingualPageController();
    const highlighter = new VocabHighlighter();
    const webHighlights = new WebHighlighter();
    const imageOverlay = new ImageOverlay();
    const spotlight = new KnowledgeSpotlight();
    const inputTranslator = new InputTranslator();
    const popover = new SelectionPopover(new SelectionEngineChoice(() => settings, async (engine) => {
      const result = await sendBgMessage<{ ok: boolean; settings?: ExtSettings }>({
        type: "SIP_SAVE_SETTINGS", patch: { selectionTranslateEngine: engine },
      });
      if (!result?.ok || result.settings?.selectionTranslateEngine !== engine) {
        throw new Error("划词默认未保存");
      }
      settings = { ...settings, selectionTranslateEngine: engine };
    }));
    const pdfBanner = new PdfBanner();

    const extractPageContext = async (): Promise<PageContext> => {
      const text = extractReadingContext();
      const platform = ytSubs.getPlatform();
      const transcript = platform ? ytSubs.getTranscriptText() : "";
      return {
        url: location.href,
        title: document.title || location.href,
        text,
        isVideo: Boolean(platform),
        videoPlatform: platform,
        transcript: transcript || undefined,
      };
    };

    const locateQuote = (id: string, url: string) =>
      !isDisabledOnHost() && settings.webHighlightsEnabled &&
      companionSourceKey(url) === companionSourceKey(location.href) && webHighlights.jumpToHighlight(id);

    const studySelection = (url: string) => {
      if (isDisabledOnHost() || companionSourceKey(url) !== companionSourceKey(location.href)) return "";
      const sel = window.getSelection();
      if (!sel || sel.isCollapsed || sel.rangeCount !== 1) return "";
      const range = sel.getRangeAt(0);
      const node = range.commonAncestorContainer;
      const el = node instanceof Element ? node : node.parentElement;
      if (!el || isCodeOrFormElement(el) || el.closest(".sip-ext-root,input,textarea,select,[contenteditable]")) return "";
      const text = range.toString().trim();
      return text.length <= 18000 ? text : "";
    };

    const drawer = new CompanionDrawer(extractPageContext, () => {
      void refreshVocab(true);
    }, {
      locate: async (id, url) => locateQuote(id, url),
      selection: async url => studySelection(url),
    });

    const difficult = new DifficultAnnotator((hit) => {
      if (isDisabledOnHost()) return;
      void popover.open({
        text: hit.word,
        sentence: hit.sentence,
        rect: hit.rect,
        sourceKind: ytSubs.getPlatform() ?? "web",
        sourceUrl: location.href,
        sourceTitle: document.title,
        targetLang: settings.targetLang,
        onVocabChanged: () => {
          difficult.removeLemma(hit.word);
          void refreshVocab(true);
        },
      });
    });

    const ytSubs = new YouTubeSubtitlesController(
      (hit) => {
        if (isDisabledOnHost()) return;
        void popover.open({
          text: hit.word,
          sentence: hit.sentence,
          rect: hit.rect,
          sourceKind: hit.platform,
          sourceUrl: hit.sourceUrl,
          sourceTitle: hit.videoTitle,
          timestampSec: hit.timestampSec,
          thumbnail: hit.thumbnail,
          targetLang: settings.targetLang,
          onVocabChanged: () => void refreshVocab(true),
        });
      },
      () => {
        void requestClip();
      },
    );

    let selTimer: number | undefined;
    let resumeTimer: number | undefined;
    const pauseDuration = 60 * 60 * 1000;
    let pillHiddenUntilReload = false;
    const floatingPill = new FloatingPill({
      getState: () => ({
        display: settings.pillDisplay,
        active: bilingual.isActive(),
        displayMode: bilingual.getDisplayMode(),
        highlights: webHighlights.getItems(),
      }),
      onSetMode: (mode) => {
        auto.manual();
        if (mode === "off") {
          bilingual.disable();
        } else {
          settings = { ...settings, bilingualDisplayMode: mode };
          bilingual.enable(mode);
          void sendBgMessage({
            type: "SIP_SAVE_SETTINGS",
            patch: { bilingualDisplayMode: mode },
          });
        }
        floatingPill.refresh();
      },
      onOpenCompanion: () => {
        void sendBgMessage({ type: "SIP_OPEN_COMPANION" });
      },
      onOpenSpotlight: () => {
        spotlight.toggle();
      },
      onJumpHighlight: (id) => {
        webHighlights.jumpToHighlight(id);
      },
      onExportEpub: () => exportToSipEpub(),
      onExportPdf: () => openCleanPrintPdf(),
      onClipPage: requestClip,
      onDisplay: async display => {
        const result = await sendBgMessage<{ ok: boolean }>({
          type: "SIP_SAVE_SETTINGS", patch: { pillDisplay: display },
        });
        if (!result?.ok) throw new Error("未保存显示方式");
      },
      onHide: async (scope) => {
        if (scope === "page") {
          pillHiddenUntilReload = true;
          syncFloatingPill();
          return;
        }
        const patch = scope === "hour"
          ? { pillPausedUntil: Date.now() + pauseDuration }
          : scope === "all"
            ? { showFloatingPill: false }
            : { hiddenPillDomains: toggleDomainInList(host, settings.hiddenPillDomains) };
        const result = await sendBgMessage<{ ok: boolean }>({ type: "SIP_SAVE_SETTINGS", patch });
        if (!result?.ok) throw new Error("未保存悬浮球设置");
      },
      onTopChange: (pct) => {
        settings = { ...settings, floatingPillTop: pct };
        void sendBgMessage({
          type: "SIP_SAVE_SETTINGS",
          patch: { floatingPillTop: pct },
        });
      },
    });

    function syncFloatingPill(): void {
      window.clearTimeout(resumeTimer);
      const remaining = settings.pillPausedUntil - Date.now();
      if (remaining > 0 && settings.showFloatingPill) {
        resumeTimer = window.setTimeout(syncFloatingPill, Math.min(remaining, pauseDuration));
      }
      const showPill =
        remaining <= 0 &&
        !isDisabledOnHost() &&
        settings.showFloatingPill &&
        !pillHiddenUntilReload &&
        !matchesDomain(host, settings.hiddenPillDomains) &&
        !ytSubs.isSupportedVideoPage();
      if (showPill) {
        floatingPill.mount(settings.floatingPillTop);
      } else {
        floatingPill.unmount();
      }
    }

    function applySettings(next: ExtSettings): void {
      if (!next.showFloatingPill) pillHiddenUntilReload = false;
      if (settings.selectionTrigger !== next.selectionTrigger) {
        window.clearTimeout(selTimer);
        popover.hideTrigger();
      }
      settings = next;
      const active = !isDisabledOnHost();
      if (!active) popover.hide();
      bilingual.setOptions({
        style: next.bilingualStyle,
        displayMode: next.bilingualDisplayMode,
        engine: next.translateEngine,
        persona: next.translatePersona,
        glossary: next.glossary,
        targetLang: next.targetLang,
      });
      if (!active && bilingual.isActive()) {
        bilingual.disable();
      }
      highlighter.setEnabled(active && next.vocabHighlightEnabled);
      webHighlights.setEnabled(active && next.webHighlightsEnabled);
      imageOverlay.setEnabled(active && next.imageTranslateHover);
      difficult.setConfig(active ? next.englishLevel : "off", next.difficultMode);
      inputTranslator.setOptions({
        enabled: active && next.inputTranslateEnabled,
        engine: next.translateEngine,
      });
      ytSubs.setOptions({
        enabled: active && next.youtubeDualSubEnabled,
        target: next.targetLang, position: next.captionPosition, mode: next.captionMode, first: next.captionFirst, hoverPause: next.captionHoverPause,
        blurZh: next.youtubeBlurZh,
        fontScale: next.youtubeFontScale,
        engine: next.translateEngine,
        smartMergeCaptions: next.smartMergeCaptions,
      });
      auto.sync(next);
      syncFloatingPill();
    }

    async function refreshVocab(force = false): Promise<void> {
      if (isDisabledOnHost()) return;
      try {
        const res = await sendBgMessage<VocabIndexResponse>({
          type: "SIP_VOCAB_INDEX",
          force,
        });
        if (res?.ok && Array.isArray(res.items)) {
          highlighter.setItems(res.items);
          ytSubs.setVocabMap(highlighter.getLookupMap());
        }
      } catch {
        // Sip may not be running yet; silently stay idle
      }
    }

    applySettings(settings);
    if (!isDisabledOnHost()) {
      if (settings.vocabHighlightEnabled) {
        void refreshVocab(false);
      }
      if (settings.webHighlightsEnabled) {
        void webHighlights.syncFromSip(location.href).then(() => floatingPill.refresh());
      }
      pdfBanner.maybeMount();
    }

    // SPA navigation guard: clear stale state & re-sync highlights cleanly
    let lastHref = location.href;
    const handleRouteChange = () => {
      if (location.href === lastHref) return;
      lastHref = location.href;
      requestClip.reset();
      window.clearTimeout(selTimer);
      popover.hide();
      bilingual.resetForNavigation(false);
      auto.sync(settings, true);
      webHighlights.clear();
      if (!isDisabledOnHost() && settings.webHighlightsEnabled) {
        void webHighlights.syncFromSip(location.href).then(() => floatingPill.refresh());
      }
      syncFloatingPill();
      pdfBanner.maybeMount();
    };
    window.addEventListener("popstate", handleRouteChange);
    window.addEventListener("hashchange", handleRouteChange);
    window.setInterval(handleRouteChange, 650);

    // 右键和快捷键始终直达卡片。按钮只展示入口，点击前不请求翻译。
    function openFromSelection(buttonOnly = false): boolean {
      if (isDisabledOnHost()) return false;
      const sel = window.getSelection();
      if (!sel || sel.isCollapsed || sel.rangeCount === 0) return false;
      const range = sel.getRangeAt(0);
      const ancestorEl =
        range.commonAncestorContainer instanceof Element
          ? range.commonAncestorContainer
          : range.commonAncestorContainer.parentElement;
      if (ancestorEl && isCodeOrFormElement(ancestorEl)) return false;
      if (ancestorEl?.closest?.(".sip-ext-root, pre, code, [contenteditable], [role='textbox']")) return false;

      const translatedSelection = readTranslatedSelection(range);
      const anchor = translatedSelection ? null : readSelectionAnchor(range);
      if (!translatedSelection && (!anchor || anchor.text.length < 2)) return false;
      const text = translatedSelection?.selected ?? anchor?.text ?? "";
      const rect = range.getBoundingClientRect();
      if (rect.width === 0 && rect.height === 0) return false;

      const opts = {
        text,
        sentence: anchor?.sentence,
        prefix: anchor?.prefix,
        suffix: anchor?.suffix,
        translatedSelection: translatedSelection ?? undefined,
        rect,
        sourceKind: (ytSubs.getPlatform() ?? "web") as "web" | "youtube" | "bilibili" | "netflix",
        sourceUrl: location.href,
        sourceTitle: document.title,
        targetLang: settings.targetLang,
        onVocabChanged: () => {
          void refreshVocab(true);
          if (settings.englishLevel !== "off") {
            difficult.removeLemma(text);
          }
        },
        onHighlightAdded: (hl: import("../lib/types").WebHighlightItem) => {
          webHighlights.addLocalItem(hl);
          floatingPill.refresh();
        },
        onJumpToHighlight: (id: string) => {
          webHighlights.jumpToHighlight(id);
        },
      };
      if (buttonOnly) popover.showTriggerPill(opts);
      else void popover.open(opts);
      return true;
    }

    // 显式打开已有选区。方向键仍可连续延展选区。
    window.addEventListener("keydown", (ev) => {
      if (ev.key === "Escape") {
        window.clearTimeout(selTimer);
        popover.hideTrigger();
        return;
      }
    }, true);

    // 双击也会触发 mouseup，只保留一个计时器。
    document.addEventListener("mousedown", () => {
      window.clearTimeout(selTimer);
      if (hoverWordTimer !== null) window.clearTimeout(hoverWordTimer);
    }, true);
    document.addEventListener("selectionchange", () => popover.hideTrigger());
    document.addEventListener("scroll", () => popover.hideTrigger(), true);
    document.addEventListener("mouseup", (ev) => {
      if (!ev.isTrusted || isDisabledOnHost() || ev.button !== 0 || settings.selectionTrigger === "shortcut") return;
      const target = ev.target as HTMLElement | null;
      if (target?.closest?.(".sip-ext-root, .sip-ext-gloss, input, textarea, select, pre, code, [contenteditable='true']")) return;
      window.clearTimeout(selTimer);
      const source = location.href;
      selTimer = window.setTimeout(() => {
        if (source !== location.href || settings.selectionTrigger === "shortcut") return;
        openFromSelection(settings.selectionTrigger === "button");
      }, 90);
    });

    // Shift 翻译鼠标所在段落。Option/Alt 悬停查词。
    let hoverWordTimer: number | null = null;
    let lastHoverWord = "";
    let lastPointer: { x: number; y: number } | null = null;
    let shiftHoverTimer: number | null = null;
    let shiftPressTimer: number | null = null;
    let shiftForReading = false;
    let lastShiftBlock: HTMLElement | null = null;
    const translatingShiftBlocks = new WeakSet<HTMLElement>();

    function cancelShiftTimers(): void {
      if (shiftHoverTimer !== null) window.clearTimeout(shiftHoverTimer);
      if (shiftPressTimer !== null) window.clearTimeout(shiftPressTimer);
      shiftHoverTimer = null;
      shiftPressTimer = null;
    }

    function translateHoveredParagraph(): void {
      if (!lastPointer || !document.hasFocus() || isDisabledOnHost() || !settings.shiftHoverParagraph) return;
      const focused = document.activeElement;
      if (focused && focused !== document.body && focused !== document.documentElement) return;
      if (window.getSelection()?.isCollapsed === false) return;
      const target = document.elementFromPoint(lastPointer.x, lastPointer.y);
      if (!target || target.closest(".sip-ext-root")) return;
      const block = findTranslatableBlockFromTarget(target, settings.targetLang);
      if (!block || block === lastShiftBlock || translatingShiftBlocks.has(block)) return;
      lastShiftBlock = block;
      translatingShiftBlocks.add(block);
      void bilingual.translateSingleElement(block).finally(() => translatingShiftBlocks.delete(block));
    }

    document.addEventListener("mousemove", (ev) => {
      lastPointer = { x: ev.clientX, y: ev.clientY };
      if (isDisabledOnHost()) return;
      const target = ev.target as HTMLElement | null;
      if (target?.closest?.(".sip-ext-root")) return;

      if (shiftForReading && ev.shiftKey && !ev.buttons) {
        if (shiftHoverTimer !== null) window.clearTimeout(shiftHoverTimer);
        shiftHoverTimer = window.setTimeout(() => {
          shiftHoverTimer = null;
          translateHoveredParagraph();
        }, 240);
        return;
      }

      if (settings.hoverModifier === "off" || (settings.hoverModifier === "alt" && !ev.altKey)) return;
      if (ev.buttons || window.getSelection()?.isCollapsed === false) return;
      if (hoverWordTimer !== null) window.clearTimeout(hoverWordTimer);
      hoverWordTimer = window.setTimeout(() => {
        hoverWordTimer = null;
        if (isDisabledOnHost() || window.getSelection()?.isCollapsed === false) return;
        const hit = wordAtPoint(ev.clientX, ev.clientY);
        if (!hit) { lastHoverWord = ""; return; }
        const hoverKey = JSON.stringify([hit.word, hit.prefix, hit.suffix, hit.rect.left, hit.rect.top]);
        if (lastHoverWord === hoverKey) return;
        lastHoverWord = hoverKey;
        void popover.open({
          prefix: hit.prefix,
          suffix: hit.suffix,
          onHighlightAdded: (hl) => { webHighlights.addLocalItem(hl); floatingPill.refresh(); },
          onJumpToHighlight: (id) => { webHighlights.jumpToHighlight(id); },
          text: hit.word,
          sentence: hit.sentence,
          rect: hit.rect,
          sourceKind: ytSubs.getPlatform() ?? "web",
          sourceUrl: location.href,
          sourceTitle: document.title,
          targetLang: settings.targetLang,
          onVocabChanged: () => void refreshVocab(true),
        });
      }, 220);
    });

    window.addEventListener("keydown", (ev) => {
      if (ev.key !== "Shift") {
        shiftForReading = false;
        cancelShiftTimers();
        return;
      }
      if (ev.repeat || ev.defaultPrevented || ev.altKey || ev.ctrlKey || ev.metaKey || ev.isComposing) return;
      if (!settings.shiftHoverParagraph || isDisabledOnHost()) return;
      shiftForReading = true;
      // 短暂等待组合键的下一个按键。单独轻按会在松开时立即翻译。
      shiftPressTimer = window.setTimeout(() => {
        shiftPressTimer = null;
        translateHoveredParagraph();
      }, 75);
    }, true);

    document.addEventListener("keyup", (ev) => {
      if (ev.key !== "Shift") return;
      if (shiftPressTimer !== null) translateHoveredParagraph();
      shiftForReading = false;
      cancelShiftTimers();
      lastShiftBlock = null;
    });

    const resetReadingPointer = () => {
      lastPointer = null;
      shiftForReading = false;
      cancelShiftTimers();
      lastShiftBlock = null;
    };
    document.documentElement.addEventListener("mouseleave", resetReadingPointer);
    window.addEventListener("blur", resetReadingPointer);

    function toggleVocab() {
      const next = !settings.vocabHighlightEnabled;
      settings = { ...settings, vocabHighlightEnabled: next };
      highlighter.setEnabled(!isDisabledOnHost() && next);
      if (!isDisabledOnHost() && next) void refreshVocab(false);
      return next;
    }
    bindReadingShortcuts(() => isDisabledOnHost() ? null : settings.shortcuts, {
      selection() {
        if (!openFromSelection()) return false;
        window.clearTimeout(selTimer);
      },
      translate() { auto.manual(); bilingual.toggle(); floatingPill.refresh(); },
      companion() { void sendBgMessage({ type: "SIP_OPEN_COMPANION" }); },
      clip() { void requestClip(); },
      vocab() { toggleVocab(); },
      search() { spotlight.toggle(); },
      timeline: () => ytSubs.control("timeline"),
      loop: () => ytSubs.control("loop"),
      prev: () => ytSubs.control("prev"),
      next: () => ytSubs.control("next"),
      page() {
        if (!bilingual.isActive()) return false;
        const mode = bilingual.getDisplayMode() === "bilingual" ? "translation-only" : "bilingual";
        settings = { ...settings, bilingualDisplayMode: mode };
        bilingual.setOptions({ displayMode: mode });
        floatingPill.refresh();
        void sendBgMessage({ type: "SIP_SAVE_SETTINGS", patch: { bilingualDisplayMode: mode } });
        return true;
      },
      captions: () => ytSubs.toggleVisibility(),
      speak: () => {
        const handled = toggleSelectionReader(studySelection(location.href));
        if (handled) popover.hideTrigger();
        return handled;
      },
      panel: () => void openTranslation({ text: studySelection(location.href), result: "",
        engine: settings.selectionTranslateEngine ?? settings.translateEngine, target: settings.targetLang }),
    });

    // Click on persistent web highlight, CSS.highlights vocab word, or difficult word
    document.addEventListener("click", (ev) => {
      if (isDisabledOnHost()) return;
      const target = ev.target as HTMLElement | null;
      if (target?.closest?.(".sip-ext-root, .sip-ext-gloss, a, button, input, textarea, select")) {
        return;
      }
      if ((window.getSelection()?.toString().trim() ?? "").length > 0) return;

      if (settings.webHighlightsEnabled && webHighlights.handleClick(ev.clientX, ev.clientY)) {
        return;
      }

      if (settings.vocabHighlightEnabled) {
        const vocabHit = highlighter.findVocabAtPoint(ev.clientX, ev.clientY);
        if (vocabHit) {
          void popover.open({
            text: vocabHit.surface,
            sentence: vocabHit.sentence,
            rect: vocabHit.rect,
            sourceKind: ytSubs.getPlatform() ?? "web",
            sourceUrl: location.href,
            sourceTitle: document.title,
            targetLang: settings.targetLang,
            onVocabChanged: () => void refreshVocab(true),
          });
          return;
        }
      }
      if (settings.englishLevel !== "off" && settings.difficultMode === "highlight") {
        const diffHit = difficult.findDifficultAtPoint(ev.clientX, ev.clientY);
        if (diffHit) {
          void popover.open({
            text: diffHit.surface,
            sentence: diffHit.sentence,
            rect: diffHit.rect,
            sourceKind: ytSubs.getPlatform() ?? "web",
            sourceUrl: location.href,
            sourceTitle: document.title,
            targetLang: settings.targetLang,
            onVocabChanged: () => {
              difficult.removeLemma(diffHit.item.lemma);
              void refreshVocab(true);
            },
          });
        }
      }
    });

    // Safari Promise API + Chrome callback API safe listener
    const api = getBrowserRuntime();
    const usesPromiseApi =
      typeof (globalThis as { browser?: { runtime?: unknown } }).browser?.runtime !== "undefined";
    const reply = (sendResponse: (r: unknown) => void, payload: unknown) => {
      if (usesPromiseApi) return Promise.resolve(payload);
      sendResponse(payload);
      return undefined;
    };

    api?.runtime?.onMessage.addListener((rawMsg, _sender, sendResponse) => {
      const msg = (rawMsg ?? {}) as Record<string, unknown>;
      switch (msg.type) {
        case "LOCAL_VOICE": {
          const ok=!isDisabledOnHost() && msg.url===location.href;
          if (ok) {
            if (msg.action==="media") ytSubs.transcribe();
            else readLocal(String(msg.action));
          }
          return reply(sendResponse,{ok});
        }
        case "GET_TAB_STATE":
          return reply(sendResponse, {
            ok: true,
            host, language: isDisabledOnHost() ? undefined : pageLanguage(),
            bilingualActive: bilingual.isActive(),
            displayMode: bilingual.getDisplayMode(),
            vocabHighlightEnabled: settings.vocabHighlightEnabled,
            vocabHitCount: highlighter.getLastHitCount(),
            difficultHitCount: difficult.getLastHitCount(),
            isYouTube: ytSubs.isYouTubeWatch(),
            videoPlatform: ytSubs.getPlatform(),
            hasCues: ytSubs.noteCues().length > 0,
            pdfInfo: detectPdfOrArxivUrl(location.href, document.contentType),
            isAutoDomain: matchesDomain(host, settings.autoBilingualDomains),
            isDisabledDomain: matchesDomain(host, settings.disabledDomains),
          });
        case "TOGGLE_BILINGUAL": {
          if (isDisabledOnHost()) return reply(sendResponse,{ok:false,active:false});
          auto.manual();
          const active = bilingual.toggle();
          floatingPill.refresh();
          return reply(sendResponse, { ok: true, active });
        }
        case "SET_DISPLAY_MODE": {
          const mode = msg.mode as BilingualDisplayMode;
          settings = { ...settings, bilingualDisplayMode: mode };
          bilingual.setOptions({ displayMode: mode });
          if (!bilingual.isActive()) bilingual.enable(mode);
          floatingPill.refresh();
          return reply(sendResponse, { ok: true, active: bilingual.isActive(), mode });
        }
        case "SET_BILINGUAL_STYLE": {
          const style = msg.style as ExtSettings["bilingualStyle"];
          bilingual.setOptions({ style });
          return reply(sendResponse, { ok: true });
        }
        case "TOGGLE_VOCAB_HIGHLIGHTS": {
          const nextEnabled = toggleVocab();
          return reply(sendResponse, {
            ok: true,
            enabled: nextEnabled,
            count: highlighter.getLastHitCount(),
          });
        }
        case "REFRESH_VOCAB_HIGHLIGHTS": {
          const promise = refreshVocab(true).then(() => ({
            ok: true,
            count: highlighter.getLastHitCount(),
          }));
          if (usesPromiseApi) return promise;
          void promise.then((res) => sendResponse(res));
          return true;
        }
        case "SET_DIFFICULT_CONFIG": {
          const level = msg.level as EnglishLevel;
          const mode = msg.mode as DifficultMode;
          settings = { ...settings, englishLevel: level, difficultMode: mode };
          difficult.setConfig(isDisabledOnHost() ? "off" : level, mode);
          const promise = difficult.refresh().then((count) => ({ ok: true, count }));
          if (usesPromiseApi) return promise;
          void promise.then((res) => sendResponse(res));
          return true;
        }
        case "OPEN_SELECTION_LOOKUP": {
          if (isDisabledOnHost()) return reply(sendResponse, { ok: false });
          const sel = window.getSelection();
          const text = String(msg.text ?? sel?.toString() ?? "").trim();
          if (sel && !sel.isCollapsed && sel.rangeCount && sel.toString().trim() === text) {
            window.clearTimeout(selTimer);
            openFromSelection();
          } else if (text) {
            const rect =
              sel && sel.rangeCount > 0
                ? sel.getRangeAt(0).getBoundingClientRect()
                : new DOMRect(window.innerWidth / 2 - 100, 120, 200, 24);
            void popover.open({
              text,
              sentence: text,
              rect,
              sourceKind: ytSubs.getPlatform() ?? "web",
              sourceUrl: location.href,
              sourceTitle: document.title,
              targetLang: settings.targetLang,
              onVocabChanged: () => void refreshVocab(true),
            });
          }
          return reply(sendResponse, { ok: true });
        }
        case "TAKE_TRANSLATION": {
          const sender = _sender as { url?: string };
          const origin = (globalThis as { chrome?: { runtime?: { getURL?: (path: string) => string } } }).chrome?.runtime;
          if (isDisabledOnHost() || !sender?.url || sender.url !== origin?.getURL?.("sidepanel.html")) return reply(sendResponse, {});
          return reply(sendResponse, { draft: takeTranslation(String(msg.url)) });
        }
        case "OPEN_TRANSLATION_DRAWER":
          if (isDisabledOnHost()) return reply(sendResponse, { ok: false });
          drawer.translate();
          return reply(sendResponse, { ok: true });
        case "TOGGLE_COMPANION_DRAWER": {
          const open = drawer.toggle();
          return reply(sendResponse, { ok: true, open });
        }
        case "TOGGLE_SPOTLIGHT": {
          spotlight.toggle();
          return reply(sendResponse, { ok: true });
        }
        case "TRANSLATE_IMAGE": {
          const imageUrl = String(msg.imageUrl ?? "");
          if (imageUrl) void imageOverlay.translateImageUrl(imageUrl);
          return reply(sendResponse, { ok: true });
        }
        case "OPEN_PRINT_PDF": {
          openCleanPrintPdf();
          return reply(sendResponse, { ok: true });
        }
        case "EXPORT_EPUB": {
          const promise = exportToSipEpub();
          if (usesPromiseApi) return promise;
          void promise.then((res) => sendResponse(res));
          return true;
        }
        case "READ_STUDY_SELECTION":
          return reply(sendResponse, {text: typeof msg.url === "string" ? studySelection(msg.url) : ""});
        case "LOCATE_STUDY_QUOTE":
          return reply(sendResponse, {ok: typeof msg.id === "string" && msg.id.length <= 256 &&
            typeof msg.url === "string" && locateQuote(msg.id, msg.url)});
        case "EXPORT_HIGHLIGHTS_MD":
          return reply(sendResponse, { ok: true, markdown: webHighlights.exportPageHighlightsMarkdown() });
        case "EXTRACT_PAGE_CONTEXT": {
          const promise = extractPageContext();
          if (usesPromiseApi) return promise;
          void promise.then((res) => sendResponse(res));
          return true;
        }
        case "GET_CLIP_DRAFT":
          if (msg.url !== location.href) return reply(sendResponse, null);
          return reply(sendResponse, msg.notes ? {
            page: { url: location.href, title: document.title }, rows: ytSubs.noteCues(),
          } : { page: extractPageHtmlForClip() });
        case "EXTRACT_PAGE_FOR_CLIP":
          return reply(sendResponse, extractPageHtmlForClip());
        case "SIP_VOCAB_UPDATED":
          void refreshVocab(true);
          return undefined;
        case "SIP_SETTINGS_UPDATED":
          if (msg.settings) {
            applySettings(msg.settings as ExtSettings);
          } else if ("selectionTranslateEngine" in msg) {
            settings = {
              ...settings, selectionTranslateEngine: normalizeSelectionTranslateEngine(msg.selectionTranslateEngine),
            };
            popover.refreshEnginePreference();
          }
          return undefined;
        default:
          return undefined;
      }
    });
  },
});
