/**
 * [INPUT]: 当前页正文和原文、译文节点。
 * [OUTPUT]: 剪藏与伴读只读原文。双语朗读按段读取已完成的译文。打印与 EPUB 保留已完成的翻译。
 * [POS]: 统一正文提取，清理导航和扩展浮层，不改原页面。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { sendBgMessage } from "./storage.ts";
import type { EpubExportResponse } from "./types.ts";

const chrome = "script,style,noscript,nav,footer,form,iframe,.sip-ext-root,.sip-ext-gloss,[hidden],[aria-hidden='true']";

// 有多个 article 时，选区所在正文优先。没有选区时忽略推荐栏和短卡片。
function readingRoot(): HTMLElement {
  const selected = window.getSelection?.()?.anchorNode;
  const element = selected?.nodeType === 1 ? selected as Element : selected?.parentElement;
  const active = element?.closest("article");
  if (active && !active.closest(chrome)) return active as HTMLElement;
  const main = document.querySelector<HTMLElement>("main,[role='main']");
  const articles = Array.from((main ?? document).querySelectorAll<HTMLElement>("article"))
    .filter(el => !el.closest(chrome + ",aside,nav") && !el.parentElement?.closest("article"));
  if (articles.length === 1) return articles[0]!;
  const lead = articles.slice(0, 32).map(el => ({ el, size: el.textContent?.length ?? 0 }))
    .sort((a, b) => b.size - a.size)[0];
  return lead?.el ?? main ?? document.body;
}

// 顺序读取原文，达到上限即停。保留段落换行，避开浮层和已译副本。
export function extractReadingContext(limit = 14_000, includeTranslations = false): string {
  const root = readingRoot();
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const ignore = chrome + ",aside,button,textarea,select" + (includeTranslations
    ? ",.sip-ext-tr[data-sip-loading],.sip-ext-tr[data-sip-error]"
    : ",.sip-ext-tr");
  const block = ".sip-ext-tr,p,li,div,blockquote,h1,h2,h3,h4,h5,h6,figcaption,tr,section,pre";
  let value = "";
  let previous: Element | null = null;
  for (let node = walker.nextNode(); node && value.length < limit; node = walker.nextNode()) {
    const parent = node.parentElement;
    if (!parent || parent.closest(ignore)) continue;
    const raw = node.nodeValue ?? "";
    if (!raw) continue;
    const paragraph = parent.closest(block);
    if (paragraph !== previous && value.length) value += "\n\n";
    previous = paragraph;
    if (value.length < limit) value += raw.slice(0, limit - value.length);
  }
  return value.replace(/[ \t]+/g, " ").replace(/\n{3,}/g, "\n\n").trim().slice(0, limit);
}

function completeLinks(clone: HTMLElement): void {
  for (const el of Array.from(clone.querySelectorAll("a[href],img,video,source"))) {
    const attr = el.tagName === "A" ? "href" : "src";
    let path = el.getAttribute(attr)?.trim();
    if (el.tagName === "IMG" && (!path || path.startsWith("data:"))) {
      path = el.getAttribute("data-src") || el.getAttribute("data-original") || path;
    }
    if (!path || path.startsWith("#")) continue;
    try {
      const url = new URL(path, document.baseURI || location.href);
      if (url.protocol === "http:" || url.protocol === "https:") el.setAttribute(attr, url.href);
    } catch { /* 保留原有的非标准资源引用。 */ }
  }
}

export function buildCleanBilingualHtml(mode: "original" | "bilingual" = "bilingual"): {
  title: string;
  author: string;
  url: string;
  html: string;
} {
  const source = readingRoot();
  const clone = source.cloneNode(true) as HTMLElement;
  const discard = source.matches("article") ? chrome : chrome + ",header,aside";
  clone.querySelectorAll(discard).forEach((n) => n.remove());
  completeLinks(clone);
  const extra = mode === "original" ? ".sip-ext-tr" : ".sip-ext-tr[data-sip-loading],.sip-ext-tr[data-sip-error]";
  clone.querySelectorAll(extra).forEach((node) => node.remove());
  // 切换到仅译文时，仍从保存的真实节点复制原文及链接。
  clone.querySelectorAll("[data-sip-translated]").forEach((node) => {
    for (const attr of Array.from(node.attributes)) {
      if (attr.name.startsWith("data-sip-")) node.removeAttribute(attr.name);
    }
  });
  clone.querySelectorAll(".sip-ext-orig").forEach((wrap) => {
    while (wrap.firstChild) wrap.parentNode?.insertBefore(wrap.firstChild, wrap);
    wrap.remove();
  });
  const author =
    document.querySelector('meta[name="author"]')?.getAttribute("content") ??
    location.hostname;
  return {
    title: document.title || location.hostname,
    author,
    url: location.href,
    html: clone.innerHTML,
  };
}

export function openCleanPrintPdf(): void {
  const doc = buildCleanBilingualHtml();
  const win = window.open("", "_blank");
  if (!win) return;
  win.document.open();
  win.document.write(`<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <title>${doc.title.replace(/</g, "&lt;")}</title>
  <style>
    body {
      max-width: 760px; margin: 36px auto; padding: 0 28px;
      color: #1f1a16; background: #fff;
      font-family: "LXGW WenKai", "Noto Serif SC", "Noto Sans SC", -apple-system, BlinkMacSystemFont, sans-serif;
      font-size: 14.5px; line-height: 1.75;
    }
    h1 { font-size: 24px; line-height: 1.35; margin-bottom: 6px; }
    .meta { font-size: 12px; color: #6e665d; margin-bottom: 24px; }
    .sip-ext-tr {
      display: block; margin-top: 5px; margin-bottom: 10px;
      padding: 6px 10px; border-radius: 8px;
      background: #f7f3ec; color: #2b241e; font-size: 0.95em;
    }
    img { max-width: 100%; height: auto; border-radius: 8px; }
    @media print { body { margin: 12px auto; } }
  </style>
</head>
<body>
  <h1>${doc.title.replace(/</g, "&lt;")}</h1>
  <div class="meta">${doc.author.replace(/</g, "&lt;")} · ${doc.url.replace(/</g, "&lt;")}</div>
  <div>${doc.html}</div>
  <script>setTimeout(() => window.print(), 300);</script>
</body>
</html>`);
  win.document.close();
}

export async function exportToSipEpub(): Promise<EpubExportResponse> {
  const doc = buildCleanBilingualHtml();
  return await sendBgMessage<EpubExportResponse>({
    type: "SIP_EXPORT_EPUB",
    title: doc.title,
    author: doc.author,
    url: doc.url,
    html: doc.html,
    addToBookshelf: true,
  });
}
