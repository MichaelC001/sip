/**
 * [INPUT]: depends on types (DiscoverPreviewTarget)
 * [OUTPUT]: 识别本地剪藏引用。exports isRawFeedUrl, ClassifiedAssistantLink, classifyAssistantLink — routes assistant markdown/card links to Sip's native in-app readers and PreviewDrawer instead of dumping raw RSS URLs or external pages into a browser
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
    path.includes("/feeds/") ||
    lower.includes("format=rss") ||
    lower.includes("format=atom") ||
    lower.includes("format=xml") ||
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
