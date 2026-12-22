/**
 * [INPUT]: 页面翻译状态、标注和内容脚本回调。
 * [OUTPUT]: FloatingPill 提供贴边菜单和页面操作入口。
 * [POS]: 剪藏交给本页共享回执，避免菜单再计时或重复提示。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import type { BilingualDisplayMode, WebHighlightItem } from "./types.ts";

export interface FloatingPillCallbacks {
  getState: () => {
    active: boolean;
    displayMode: BilingualDisplayMode;
    highlights: WebHighlightItem[];
  };
  onSetMode: (mode: "off" | "bilingual" | "translation-only") => void;
  onOpenCompanion: () => void;
  onOpenSpotlight?: () => void;
  onJumpHighlight?: (id: string) => void;
  onExportEpub?: () => Promise<{ ok?: boolean; error?: string }>;
  onExportPdf?: () => void;
  onClipPage: () => Promise<{ ok?: boolean; error?: string }>;
  onHideOnHost: () => void;
  onTopChange: (pct: number) => void;
}

const PILL_HOST_ID = "sip-ext-floating-pill-host";

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

export class FloatingPill {
  private host: HTMLDivElement | null = null;
  private shadow: ShadowRoot | null = null;
  private menuOpen = false;
  private topPct = 42;
  private callbacks: FloatingPillCallbacks;

  constructor(callbacks: FloatingPillCallbacks) {
    this.callbacks = callbacks;
    document.addEventListener("mousedown", (ev) => {
      if (!this.menuOpen || !this.host) return;
      if (!ev.composedPath().includes(this.host)) {
        this.menuOpen = false;
        this.render();
      }
    });
    document.addEventListener("keydown", (ev) => {
      if (ev.key === "Escape" && this.menuOpen) {
        this.menuOpen = false;
        this.render();
      }
    });
  }

  mount(topPct = 42): void {
    this.topPct = Math.min(85, Math.max(12, topPct));
    if (!this.host) {
      const host = document.createElement("div");
      host.id = PILL_HOST_ID;
      host.className = "sip-ext-root";
      host.style.cssText =
        "position:fixed;right:0;z-index:2147483640;pointer-events:none;";
      const shadow = host.attachShadow({ mode: "open" });
      const style = document.createElement("style");
      style.textContent = `
        :host { all: initial; }
        * { box-sizing: border-box; font-family: "LXGW WenKai", "Noto Serif SC", "Noto Sans SC", -apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif; }
        button:focus-visible { outline: 2px solid #e96f1a; outline-offset: 2px; }
        .wrap { pointer-events: auto; position: relative; display: flex; align-items: center; }
        .handle {
          display: flex; align-items: center; gap: 5px;
          padding: 6px 8px 6px 10px;
          border-radius: 999px 0 0 999px;
          border: 1px solid rgba(36, 31, 26, 0.14);
          border-right: none;
          background: rgba(255, 253, 249, 0.9);
          backdrop-filter: blur(8px);
          color: #241f1a;
          cursor: pointer;
          opacity: 0.56;
          box-shadow: 0 4px 16px rgba(24, 18, 12, 0.1);
          user-select: none;
          transition: opacity 0.15s ease, background-color 0.14s ease, border-color 0.14s ease;
        }
        .handle:hover, .handle:focus-visible, .handle.open {
          opacity: 1;
          background: #fff8f0;
          border-color: rgba(233, 111, 26, 0.45);
        }
        .handle:active { opacity: 0.82; }
        .dot {
          width: 8px; height: 8px; border-radius: 999px;
          background: #cbbeb0; flex-shrink: 0;
          transition: background-color 0.15s ease;
        }
        .dot.on { background: #e96f1a; }
        .label { font-size: 11px; font-weight: 700; letter-spacing: 0.02em; }
        .menu {
          position: absolute; right: calc(100% + 8px); top: 50%; transform: translateY(-50%);
          width: 224px; max-height: 70vh; overflow-y: auto; padding: 8px; border-radius: 13px;
          border: 1px solid rgba(36, 31, 26, 0.12);
          background: #fffdf9; color: #241f1a;
          box-shadow: 0 14px 36px rgba(20, 15, 10, 0.18);
          display: flex; flex-direction: column; gap: 5px;
        }
        @media (prefers-color-scheme: dark) {
          .handle { background: rgba(32, 29, 25, 0.9); color: #f5f2ed; border-color: rgba(255, 255, 255, 0.14); }
          .handle:hover, .handle.open { background: #2f2a24; }
          .menu { background: #1e1c19; color: #f5f2ed; border-color: rgba(255, 255, 255, 0.14); }
          .seg { background: rgba(255, 255, 255, 0.08) !important; }
          .seg button { color: #bfb6ac !important; }
          .seg button.active { background: rgba(255, 255, 255, 0.16) !important; color: #fff !important; }
          .item:hover, .hl-item:hover { background: rgba(255, 255, 255, 0.08) !important; }
          .divider { background: rgba(255, 255, 255, 0.09) !important; }
        }
        .seg {
          display: grid; grid-template-columns: repeat(3, 1fr); gap: 2px;
          padding: 2px; border-radius: 8px; background: rgba(36, 31, 26, 0.06);
        }
        .seg button {
          border: none; background: transparent; color: #6c6359;
          padding: 4px 2px; border-radius: 6px; font-size: 10.5px; font-weight: 600;
          cursor: pointer; transition: background-color 0.12s ease, color 0.12s ease;
        }
        .seg button.active { background: #fff; color: #e96f1a; box-shadow: 0 1px 2px rgba(0,0,0,0.08); }
        .item {
          border: none; background: transparent; color: inherit;
          text-align: left; border-radius: 8px; padding: 6px 8px;
          font-size: 12px; font-weight: 500; cursor: pointer;
          display: flex; align-items: center; gap: 7px;
          transition: background-color 0.12s ease;
        }
        .item:hover { background: rgba(233, 111, 26, 0.09); }
        .item:active { opacity: 0.78; }
        .item.muted { opacity: 0.7; font-size: 11px; }
        .item:disabled { opacity: 0.55; cursor: default; }
        .divider { height: 1px; background: rgba(36, 31, 26, 0.08); margin: 2px 0; }
        .hl-sec-title { font-size: 10.5px; font-weight: 600; opacity: 0.65; padding: 2px 8px 0; }
        .hl-item {
          border: none; background: transparent; color: inherit; text-align: left;
          border-radius: 7px; padding: 5px 8px; font-size: 11.5px; cursor: pointer;
          display: flex; align-items: center; gap: 6px;
          transition: background-color 0.12s ease;
        }
        .hl-item:hover { background: rgba(233, 111, 26, 0.09); }
        .hl-dot { width: 7px; height: 7px; border-radius: 999px; flex-shrink: 0; }
        .hl-text { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; flex: 1; }
      `;
      shadow.appendChild(style);
      document.documentElement.appendChild(host);
      this.host = host;
      this.shadow = shadow;
    }
    this.host.style.top = `${this.topPct}%`;
    this.render();
  }

  unmount(): void {
    this.menuOpen = false;
    this.host?.remove();
    this.host = null;
    this.shadow = null;
  }

  refresh(): void {
    if (this.host) this.render();
  }

  private render(): void {
    if (!this.shadow) return;
    Array.from(this.shadow.children).forEach((el) => {
      if (el.tagName !== "STYLE") el.remove();
    });
    const st = this.callbacks.getState();
    const highlights = st.highlights ?? [];
    const currentMode: "off" | "bilingual" | "translation-only" = !st.active
      ? "off"
      : st.displayMode === "translation-only"
        ? "translation-only"
        : "bilingual";
    const colorHex = (c?: string) =>
      c === "green" ? "#4ade80" : c === "blue" ? "#60a5fa" : c === "pink" ? "#f472b6" : "#fbbf24";

    const wrap = document.createElement("div");
    wrap.className = "wrap";
    wrap.innerHTML = `
      ${
        this.menuOpen
          ? `<div class="menu" role="menu" aria-label="Sip 快捷控制">
              <div class="seg" role="group" aria-label="显示模式">
                <button type="button" data-mode="off" class="${currentMode === "off" ? "active" : ""}">原文</button>
                <button type="button" data-mode="bilingual" class="${currentMode === "bilingual" ? "active" : ""}">双语</button>
                <button type="button" data-mode="translation-only" class="${currentMode === "translation-only" ? "active" : ""}">仅译</button>
              </div>
              ${
                highlights.length > 0
                  ? `<div class="divider"></div>
                     <div class="hl-sec-title">回到已存摘录（${highlights.length}）</div>
                     ${highlights
                       .slice(0, 5)
                       .map(
                         (hl) =>
                           `<button type="button" class="hl-item" data-jump-hl="${escapeHtml(hl.id)}">
                              <span class="hl-dot" style="background:${colorHex(hl.color)};"></span>
                              <span class="hl-text">${escapeHtml(hl.quoteOrig.slice(0, 48))}</span>
                            </button>`,
                       )
                       .join("")}`
                  : ""
              }
              <div class="divider"></div>
              <button type="button" class="item" data-act="companion">
                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect width="18" height="18" x="3" y="3" rx="2"/><path d="M15 3v18"/></svg>
                <span>伴读大脑</span>
              </button>
              <button type="button" class="item" data-act="spotlight">
                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/></svg>
                <span>知识检索 (⌘⇧K)</span>
              </button>
              <button type="button" class="item" data-act="epub">
                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 19.5v-15A2.5 2.5 0 0 1 6.5 2H20v20H6.5a2.5 2.5 0 0 1 0-5H20"/></svg>
                <span>导出双语 EPUB</span>
              </button>
              <button type="button" class="item" data-act="pdf">
                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/></svg>
                <span>打印双语 PDF</span>
              </button>
              <button type="button" class="item" data-act="clip">
                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M19 21l-7-5-7 5V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2z"/></svg>
                <span>剪藏到 Sip</span>
              </button>
              <button type="button" class="item muted" data-act="hide">
                <span>在此站隐藏悬浮球</span>
              </button>
            </div>`
          : ""
      }
      <button type="button" class="handle ${this.menuOpen ? "open" : ""}" data-act="toggle" aria-expanded="${this.menuOpen}" aria-label="Sip 快捷菜单">
        <span class="dot ${st.active ? "on" : ""}"></span>
        <span class="label">${highlights.length > 0 ? `Sip · ${highlights.length}` : "Sip"}</span>
      </button>
    `;

    const handle = wrap.querySelector<HTMLButtonElement>("[data-act='toggle']");
    if (handle) {
      let dragging = false;
      let startY = 0;
      let startPct = this.topPct;
      let moved = false;
      let handledPointerUp = false;

      handle.addEventListener("pointerdown", (ev) => {
        dragging = true;
        moved = false;
        handledPointerUp = false;
        startY = ev.clientY;
        startPct = this.topPct;
        try {
          handle.setPointerCapture(ev.pointerId);
        } catch {
          // Ignore synthetic pointer events without an active pointer
        }
      });
      handle.addEventListener("pointermove", (ev) => {
        if (!dragging) return;
        const dy = ev.clientY - startY;
        if (Math.abs(dy) > 4) moved = true;
        if (!moved) return;
        const pct = Math.min(85, Math.max(12, startPct + (dy / window.innerHeight) * 100));
        this.topPct = pct;
        if (this.host) this.host.style.top = `${pct}%`;
      });
      handle.addEventListener("pointerup", () => {
        if (!dragging) return;
        dragging = false;
        handledPointerUp = true;
        if (moved) {
          this.callbacks.onTopChange(Math.round(this.topPct));
        } else {
          this.menuOpen = !this.menuOpen;
          this.render();
        }
      });
      // Support keyboard activation (Enter/Space) and native .click() without pointer events
      handle.addEventListener("click", () => {
        if (handledPointerUp) {
          handledPointerUp = false;
          return;
        }
        this.menuOpen = !this.menuOpen;
        this.render();
      });
    }

    wrap.querySelectorAll<HTMLButtonElement>("[data-mode]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const mode = btn.dataset.mode as "off" | "bilingual" | "translation-only";
        this.callbacks.onSetMode(mode);
        this.menuOpen = false;
        this.render();
      });
    });

    wrap.querySelectorAll<HTMLButtonElement>("[data-jump-hl]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const id = btn.dataset.jumpHl;
        this.menuOpen = false;
        this.render();
        if (id) this.callbacks.onJumpHighlight?.(id);
      });
    });

    wrap.querySelector("[data-act='companion']")?.addEventListener("click", () => {
      this.menuOpen = false;
      this.render();
      this.callbacks.onOpenCompanion();
    });

    wrap.querySelector("[data-act='spotlight']")?.addEventListener("click", () => {
      this.menuOpen = false;
      this.render();
      this.callbacks.onOpenSpotlight?.();
    });

    wrap.querySelector("[data-act='epub']")?.addEventListener("click", async () => {
      const btn = wrap.querySelector<HTMLButtonElement>("[data-act='epub']");
      if (btn) btn.disabled = true;
      const res = await this.callbacks.onExportEpub?.().catch(() => ({ ok: false }));
      if (btn) {
        btn.disabled = false;
        const span = btn.querySelector("span");
        if (span) span.textContent = res?.ok ? "已推入 Sip 书架" : "导出失败";
      }
      window.setTimeout(() => {
        this.menuOpen = false;
        this.render();
      }, 1500);
    });

    wrap.querySelector("[data-act='pdf']")?.addEventListener("click", () => {
      this.menuOpen = false;
      this.render();
      this.callbacks.onExportPdf?.();
    });

    wrap.querySelector("[data-act='clip']")?.addEventListener("click", () => {
      this.menuOpen = false;
      this.render();
      void this.callbacks.onClipPage();
    });

    wrap.querySelector("[data-act='hide']")?.addEventListener("click", () => {
      this.menuOpen = false;
      this.callbacks.onHideOnHost();
      this.unmount();
    });

    this.shadow.appendChild(wrap);
  }
}
