/**
 * [INPUT]: depends on types (DiscoverPreviewTarget)
 * [OUTPUT]: 识别本地剪藏引用并生成短 sip:// 预览链接与悬停提示。exports isRawFeedUrl, ClassifiedAssistantLink, classifyAssistantLink, PreparedAssistantLink, PreparedAssistantMarkdown, PrepareAssistantMarkdownOptions, prepareAssistantMarkdown — routes assistant markdown/card links to Sip's native in-app readers and PreviewDrawer instead of dumping raw RSS URLs or external pages into a browser
 * [POS]: Pure link classification helper shared by LearningAssistantView and tests
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import type { DiscoverPreviewTarget } from "../types";

export type ClassifiedAssistantLink =
  | { type: "open"; kind: "article" | "media" | "book" | "highlight"; id: string }
  | { type: "preview"; target: DiscoverPreviewTarget }
  | { type: "discover_book"; query: string }
  | { type: "web_article"; url: string; title: string }
  | { type: "ignore" };

function safeDecode(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

function parseQueryParams(queryStr: string): Record<string, string> {
  const out: Record<string, string> = {};
  if (!queryStr) return out;
  for (const pair of queryStr.split("&")) {
    if (!pair) continue;
    const eq = pair.indexOf("=");
    if (eq <= 0) continue;
    const k = safeDecode(pair.slice(0, eq).replace(/\+/g, " "));
    const v = safeDecode(pair.slice(eq + 1).replace(/\+/g, " "));
    out[k] = v;
  }
  return out;
}

function parseUrlParts(raw: string): { host: string; path: string; lower: string } {
  const m = raw.match(/^https?:\/\/([^/?#]+)([^?#]*)/i);
  const host = (m?.[1] ?? "").toLowerCase().replace(/^www\./, "");
  const path = (m?.[2] ?? "").toLowerCase();
  return { host, path, lower: raw.toLowerCase() };
}

/** True when a URL points to a raw RSS / Atom / XML / RSSHub feed rather than a human-readable page. */
export function isRawFeedUrl(rawUrl: string): boolean {
  const clean = (rawUrl || "").trim();
  if (!clean.startsWith("http://") && !clean.startsWith("https://")) return false;
  const { host, path, lower } = parseUrlParts(clean);

  if (
    host === "feedburner.com" ||
    host.endsWith(".feedburner.com") ||
    host.startsWith("feeds.") ||
    host.startsWith("feed.") ||
    host.startsWith("rss.") ||
    host.includes("rsshub") ||
    host.includes("anyfeeder") ||
    host.includes("xyzrank") ||
    host.includes("wechat2rss") ||
    host.includes("weread2rss") ||
    host.includes("bestblogs") ||
    host.includes("feedx.")
  ) {
    return true;
  }

  if (
    path.endsWith(".xml") ||
    path.endsWith(".rss") ||
    path.endsWith(".atom") ||
    path === "/feed" ||
    path.startsWith("/feed/") ||
    path.endsWith("/feed") ||
    path.endsWith("/feed/") ||
    path === "/rss" ||
    path.startsWith("/rss/") ||
    path.endsWith("/rss") ||
    path.endsWith("/rss/") ||
    path === "/atom" ||
    path.endsWith("/atom") ||
    path.endsWith("/feed.json") ||
    path.endsWith("/rss.json") ||
    path.endsWith("/rss.php") ||
    path.endsWith("/feed.php") ||
    path.includes("/feeds/") ||
    lower.includes("format=rss") ||
    lower.includes("format=atom") ||
    lower.includes("format=xml") ||
    lower.includes("feed=rss") ||
    lower.includes("feed=atom") ||
    lower.includes("type=rss") ||
    lower.includes("type=atom") ||
    (host.endsWith("substack.com") && path.includes("/feed"))
  ) {
    return true;
  }

  return false;
}

function isMediaUrl(host: string, path: string): boolean {
  if (
    host === "youtube.com" ||
    host === "m.youtube.com" ||
    host === "youtu.be" ||
    host === "music.youtube.com" ||
    host === "bilibili.com" ||
    host === "m.bilibili.com" ||
    host === "b23.tv" ||
    host === "xiaoyuzhoufm.com" ||
    host.endsWith(".xiaoyuzhoufm.com") ||
    host === "podcasts.apple.com" ||
    host === "ted.com" ||
    host === "overcast.fm" ||
    host === "pocketcasts.com" ||
    host.endsWith(".pocketcasts.com")
  ) {
    return true;
  }
  if (host === "open.spotify.com" && (path.startsWith("/show/") || path.startsWith("/episode/"))) {
    return true;
  }
  return false;
}

function isSocialProfileUrl(host: string, path: string): boolean {
  const cleanPath = path.replace(/\/+$/, "");
  if (!cleanPath || cleanPath === "/") return false;

  if (host === "x.com" || host === "twitter.com") {
    if (cleanPath.includes("/status/") || cleanPath.includes("/i/")) return false;
    const segs = cleanPath.split("/").filter(Boolean);
    return segs.length === 1 && !["home", "explore", "search", "notifications", "messages", "settings", "compose"].includes(segs[0]!);
  }
  if (host === "weibo.com" || host === "m.weibo.cn") {
    return cleanPath.startsWith("/u/") || cleanPath.startsWith("/n/");
  }
  if (host === "zhihu.com") {
    return cleanPath.startsWith("/people/") || cleanPath.startsWith("/column/") || cleanPath.startsWith("/org/");
  }
  if (host === "web.okjike.com" || host === "okjike.com") {
    return cleanPath.startsWith("/u/");
  }
  if (host === "bsky.app") {
    return cleanPath.startsWith("/profile/") && !cleanPath.includes("/post/");
  }
  return false;
}

/**
 * Classifies links clicked inside Learning Assistant Markdown or recommendation cards
 * so every article, RSS feed, podcast, YouTube channel, social profile, or book opens
 * inside Sip's native preview/reader UI.
 */
export function classifyAssistantLink(
  rawUrl: string,
  fallbackTitle?: string
): ClassifiedAssistantLink {
  const clean = (rawUrl || "").trim();
  const title = (fallbackTitle || "").trim();
  if (!clean) return { type: "ignore" };

  if (clean.startsWith("sip://open/")) {
    const rest = clean.slice("sip://open/".length);
    const slashIdx = rest.indexOf("/");
    if (slashIdx <= 0) return { type: "ignore" };
    const rawKind = rest.slice(0, slashIdx).toLowerCase();
    const id = safeDecode(rest.slice(slashIdx + 1));
    if (!id) return { type: "ignore" };
    if (["article", "obsidian", "web_clip"].includes(rawKind)) return { type: "open", kind: "article", id };
    if (rawKind === "media" || rawKind === "episode") return { type: "open", kind: "media", id };
    if (rawKind === "book") return { type: "open", kind: "book", id };
    if (rawKind === "highlight") return { type: "open", kind: "highlight", id };
    return { type: "ignore" };
  }

  if (clean.startsWith("sip://preview/")) {
    const rest = clean.slice("sip://preview/".length);
    const qIdx = rest.indexOf("?");
    const kind = (qIdx >= 0 ? rest.slice(0, qIdx) : rest).toLowerCase();
    const params = qIdx >= 0 ? parseQueryParams(rest.slice(qIdx + 1)) : {};
    const targetUrl = (params.url || "").trim();
    const targetTitle = (params.title || title).trim();

    if (kind === "rss" && targetUrl) {
      return {
        type: "preview",
        target: { kind: "rss", url: targetUrl, title: targetTitle || "RSS 预览" },
      };
    }
    if (kind === "media" && targetUrl) {
      return {
        type: "preview",
        target: { kind: "media", input: targetUrl, title: targetTitle || "节目预览" },
      };
    }
    if (kind === "social" && targetUrl) {
      return {
        type: "preview",
        target: { kind: "social", input: targetUrl, title: targetTitle || "账号预览" },
      };
    }
    if (kind === "book") {
      return { type: "discover_book", query: targetTitle };
    }
    return { type: "ignore" };
  }

  if (clean.startsWith("http://") || clean.startsWith("https://")) {
    const { host, path } = parseUrlParts(clean);
    if (isMediaUrl(host, path)) {
      return {
        type: "preview",
        target: { kind: "media", input: clean, title: title || host },
      };
    }
    if (isRawFeedUrl(clean)) {
      return {
        type: "preview",
        target: { kind: "rss", url: clean, title: title || host },
      };
    }
    if (isSocialProfileUrl(host, path)) {
      return {
        type: "preview",
        target: { kind: "social", input: clean, title: title || host },
      };
    }
    return {
      type: "web_article",
      url: clean,
      title: title || host || "网页预览",
    };
  }

  return { type: "ignore" };
}

export type ActiveClassifiedAssistantLink = Exclude<ClassifiedAssistantLink, { type: "ignore" }>;

export interface PreparedAssistantLink {
  href: string;
  rawUrl: string;
  title: string;
  copyUrl: string;
  classified: ActiveClassifiedAssistantLink;
}

export interface PreparedAssistantMarkdown {
  markdown: string;
  links: Map<string, PreparedAssistantLink>;
}

export interface PrepareAssistantMarkdownOptions {
  streaming?: boolean;
  bareFeedLabel?: string;
  formatHint?: (classified: ActiveClassifiedAssistantLink, title: string) => string;
}

const FENCE_LINE_RE = /^\s{0,3}(`{3,}|~{3,})(.*)$/;
const CJK_STOP_CLASS = "\\s<>`\"'()[\\]\\u2E80-\\u9FFF\\uAC00-\\uD7AF\\uF900-\\uFAFF，。；：！？、）】」』》";
const BARE_URL_RE = new RegExp(`(?:https?:\\/\\/|sip:\\/\\/)[^${CJK_STOP_CLASS}]+`, "g");

function cleanMarkdownLinkLabel(label: string): string {
  let s = label.trim();
  while (s) {
    if (s.startsWith("**") && s.endsWith("**") && s.length > 4) {
      s = s.slice(2, -2).trim();
    } else if (s.startsWith("*") && s.endsWith("*") && s.length > 2) {
      s = s.slice(1, -1).trim();
    } else if (s.startsWith("`") && s.endsWith("`") && s.length > 2) {
      s = s.slice(1, -1).trim();
    } else {
      break;
    }
  }
  return s;
}

function escapeMarkdownTitle(title: string): string {
  return title
    .replace(/\r?\n/g, " ")
    .replace(/\\/g, "\\\\")
    .replace(/"/g, '\\"')
    .trim();
}

function defaultFormatHint(classified: ActiveClassifiedAssistantLink, title: string): string {
  if (classified.type === "preview") {
    if (classified.target.kind === "media") return `在 Sip 内预览节目 · ${title}`;
    if (classified.target.kind === "social") return `在 Sip 内预览账号 · ${title}`;
    return `在 Sip 内预览订阅源 · ${title}`;
  }
  if (classified.type === "discover_book") return `在 Sip 内查找电子书 · ${title}`;
  if (classified.type === "open") {
    if (classified.kind === "media") return `在 Sip 内打开节目 · ${title}`;
    if (classified.kind === "book") return `在 Sip 内打开电子书 · ${title}`;
    if (classified.kind === "highlight") return `在 Sip 内定位划线 · ${title}`;
    return `在 Sip 内阅读文章 · ${title}`;
  }
  return `在 Sip 内预览正文 · ${title}`;
}

function trimTrailingAsciiPunct(url: string): { url: string; trailing: string } {
  let end = url.length;
  while (end > 0 && ".,;:!?".includes(url[end - 1]!)) {
    end -= 1;
  }
  return { url: url.slice(0, end), trailing: url.slice(end) };
}

function defaultBareLabel(
  classified: ActiveClassifiedAssistantLink,
  bareFeedLabel: string
): string {
  if (classified.type === "preview") {
    if (classified.target.kind === "media") return classified.target.title || "节目预览";
    if (classified.target.kind === "social") return classified.target.title || "账号预览";
    return bareFeedLabel;
  }
  if (classified.type === "discover_book") return classified.query || "查找电子书";
  if (classified.type === "open") return "在 Sip 打开";
  return classified.title || "网页预览";
}

/**
 * Rewrites links inside assistant Markdown into short, clean internal `sip://` preview/open hrefs
 * with human-readable Markdown titles so `TextView` hover hints never expose raw `.xml` / encoded
 * feed URLs. Original URLs and labels are preserved in the returned `links` lookup map for clicks
 * and right-click copying.
 */
export function prepareAssistantMarkdown(
  markdown: string,
  options?: PrepareAssistantMarkdownOptions
): PreparedAssistantMarkdown {
  const links = new Map<string, PreparedAssistantLink>();
  if (!markdown || (!markdown.includes("http://") && !markdown.includes("https://") && !markdown.includes("sip://"))) {
    return { markdown: markdown || "", links };
  }

  const streaming = Boolean(options?.streaming);
  const bareFeedLabel = options?.bareFeedLabel ?? "订阅源预览";
  const formatHint = options?.formatHint ?? defaultFormatHint;
  let seq = 0;

  const registerLink = (rawUrl: string, cleanLabel: string): { href: string; hint: string } | null => {
    const classified = classifyAssistantLink(rawUrl, cleanLabel);
    if (classified.type === "ignore") return null;

    seq += 1;
    let href: string;
    let derivedTitle: string;
    let copyUrl: string;

    if (classified.type === "preview") {
      href = `sip://preview/${classified.target.kind}/${seq}`;
      derivedTitle = classified.target.title;
      copyUrl =
        classified.target.kind === "rss"
          ? classified.target.url
          : classified.target.kind === "qiaomu"
            ? classified.target.siteUrl || rawUrl
            : classified.target.input;
    } else if (classified.type === "discover_book") {
      href = `sip://preview/book/${seq}`;
      derivedTitle = classified.query;
      copyUrl = rawUrl;
    } else if (classified.type === "open") {
      href = `sip://open/${classified.kind}/${seq}`;
      derivedTitle = cleanLabel;
      copyUrl = rawUrl;
    } else {
      href = `sip://preview/article/${seq}`;
      derivedTitle = classified.title;
      copyUrl = classified.url;
    }

    const resolvedTitle = cleanLabel || derivedTitle || copyUrl;
    const hint = formatHint(classified, resolvedTitle);
    links.set(href, {
      href,
      rawUrl,
      title: resolvedTitle,
      copyUrl,
      classified,
    });
    return { href, hint };
  };

  const rewriteBareUrls = (text: string, isLastSegmentOfMessage: boolean): string => {
    if (!text.includes("http://") && !text.includes("https://") && !text.includes("sip://")) {
      return text;
    }
    BARE_URL_RE.lastIndex = 0;
    return text.replace(BARE_URL_RE, (match, offset: number, full: string) => {
      const { url, trailing } = trimTrailingAsciiPunct(match);
      if (!url) return match;
      if (streaming && isLastSegmentOfMessage && offset + match.length === full.length) {
        return match;
      }
      const isBareSip = url.startsWith("sip://");
      if (!isBareSip && !isRawFeedUrl(url)) {
        return match;
      }
      const classified = classifyAssistantLink(url);
      if (classified.type === "ignore") return match;
      const label = defaultBareLabel(classified, bareFeedLabel);
      const reg = registerLink(url, isBareSip ? "" : label);
      if (!reg) return match;
      return `[${label}](${reg.href} "${escapeMarkdownTitle(reg.hint)}")${trailing}`;
    });
  };

  const rewriteLine = (line: string, isLastLine: boolean): string => {
    let out = "";
    let plainStart = 0;
    let i = 0;

    const flushPlain = (end: number, isEndOfMessage: boolean) => {
      if (end > plainStart) {
        out += rewriteBareUrls(line.slice(plainStart, end), isEndOfMessage);
      }
      plainStart = end;
    };

    while (i < line.length) {
      // Skip inline backtick code spans verbatim.
      if (line[i] === "`" && (i === 0 || line[i - 1] !== "\\")) {
        flushPlain(i, false);
        const tickStart = i;
        while (i < line.length && line[i] === "`") i += 1;
        const tickLen = i - tickStart;
        let end = i;
        let closed = false;
        while (end < line.length) {
          if (line[end] === "`") {
            const runStart = end;
            while (end < line.length && line[end] === "`") end += 1;
            if (end - runStart === tickLen) {
              out += line.slice(tickStart, end);
              i = end;
              plainStart = i;
              closed = true;
              break;
            }
          } else {
            end += 1;
          }
        }
        if (!closed) {
          out += line.slice(tickStart);
          return out;
        }
        continue;
      }

      // Skip Markdown images ![alt](src) verbatim.
      if (line[i] === "!" && line[i + 1] === "[" && (i === 0 || line[i - 1] !== "\\")) {
        let j = i + 2;
        let depth = 1;
        while (j < line.length && depth > 0) {
          if (line[j] === "\\" && j + 1 < line.length) {
            j += 2;
            continue;
          }
          if (line[j] === "[") depth += 1;
          else if (line[j] === "]") depth -= 1;
          if (depth === 0) break;
          j += 1;
        }
        if (depth === 0 && line[j + 1] === "(") {
          let k = j + 2;
          let parenDepth = 1;
          while (k < line.length && parenDepth > 0) {
            if (line[k] === "\\" && k + 1 < line.length) {
              k += 2;
              continue;
            }
            if (line[k] === "(") parenDepth += 1;
            else if (line[k] === ")") parenDepth -= 1;
            if (parenDepth === 0) break;
            k += 1;
          }
          if (parenDepth === 0) {
            flushPlain(i, false);
            out += line.slice(i, k + 1);
            i = k + 1;
            plainStart = i;
            continue;
          }
        }
      }

      // Scan Markdown links [label](destination "optional title").
      if (line[i] === "[" && (i === 0 || (line[i - 1] !== "\\" && line[i - 1] !== "!"))) {
        const labelStart = i + 1;
        let j = labelStart;
        let depth = 1;
        while (j < line.length && depth > 0) {
          if (line[j] === "\\" && j + 1 < line.length) {
            j += 2;
            continue;
          }
          if (line[j] === "[") depth += 1;
          else if (line[j] === "]") depth -= 1;
          if (depth === 0) break;
          j += 1;
        }
        if (depth === 0 && line[j + 1] === "(") {
          const labelEnd = j;
          const destStart = j + 2;
          let k = destStart;
          let parenDepth = 1;
          while (k < line.length && parenDepth > 0) {
            if (line[k] === "\\" && k + 1 < line.length) {
              k += 2;
              continue;
            }
            if (line[k] === "(") parenDepth += 1;
            else if (line[k] === ")") parenDepth -= 1;
            if (parenDepth === 0) break;
            k += 1;
          }
          if (parenDepth === 0) {
            const label = line.slice(labelStart, labelEnd);
            const trimmedDest = line.slice(destStart, k).trim();
            let rawUrl = trimmedDest;
            if (trimmedDest.startsWith("<")) {
              const gt = trimmedDest.indexOf(">");
              if (gt > 0) rawUrl = trimmedDest.slice(1, gt);
            } else {
              const wsMatch = trimmedDest.search(/\s/);
              if (wsMatch >= 0) rawUrl = trimmedDest.slice(0, wsMatch);
            }
            rawUrl = rawUrl.trim();
            const cleanLabel = cleanMarkdownLinkLabel(label);
            const reg = registerLink(rawUrl, cleanLabel);
            flushPlain(i, false);
            if (reg) {
              out += `[${label}](${reg.href} "${escapeMarkdownTitle(reg.hint)}")`;
            } else {
              out += line.slice(i, k + 1);
            }
            i = k + 1;
            plainStart = i;
            continue;
          }
        }
      }

      i += 1;
    }

    flushPlain(line.length, isLastLine);
    return out;
  };

  const lines = markdown.split("\n");
  let inFence = false;
  let fenceMarker = "";
  const outLines = lines.map((line, idx) => {
    const fm = FENCE_LINE_RE.exec(line);
    if (fm) {
      const marker = fm[1]![0]!;
      if (!inFence) {
        inFence = true;
        fenceMarker = fm[1]!;
      } else if (
        marker === fenceMarker[0] &&
        fm[1]!.length >= fenceMarker.length &&
        /^[ \t]*$/.test(fm[2] ?? "")
      ) {
        inFence = false;
        fenceMarker = "";
      }
      return line;
    }
    if (inFence) return line;
    return rewriteLine(line, idx === lines.length - 1);
  });

  return { markdown: outLines.join("\n"), links };
}
