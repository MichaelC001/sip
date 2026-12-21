/**
 * [INPUT]: depends on ChannelSelection, ClipsMixedItem, MediaEpisode, ObsidianSource, RssArticle types from "../types"
 * [OUTPUT]: exports normalizeClipComparePath, isWebClipperFolder, looksLikeClipFolder, formatObsidianTabTooltip, formatObsidianChipLabel, toEpochSeconds, mergeClipStreamItems, formatClipArticleOriginLabel, formatClipEpisodeOriginLabel, and isClipsHubChannel
 * [POS]: Pure path classification, disambiguation, mixed-stream merge, and tooltip formatting helpers shared by StreamList clips hub tabs, appStore, Sidebar, and LocalFolderDialog
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import type {
  ChannelSelection,
  ClipsMixedItem,
  MediaEpisode,
  ObsidianSource,
  RssArticle,
} from "../types";

const GENERIC_PARENT_DIRS = new Set([
  "documents",
  "desktop",
  "downloads",
  "users",
  "home",
  "icloud drive",
  "com~apple~clouddocs",
]);

export function normalizeClipComparePath(folderPath?: string | null): string {
  const trimmed = (folderPath ?? "").trim();
  if (!trimmed) return "";
  if (/^[A-Za-z]:[\\/]+$/.test(trimmed)) return trimmed.slice(0, 2) + "\\";
  return trimmed.replace(/[\\/]+$/, "");
}

export function isWebClipperFolder(
  src: Pick<ObsidianSource, "folderPath" | "name" | "recursive">,
  configuredClipPath?: string | null
): boolean {
  const srcPath = normalizeClipComparePath(src.folderPath);
  const cfg = normalizeClipComparePath(configuredClipPath);
  if (cfg) {
    if (srcPath === cfg) return true;
    return (
      Boolean(src.recursive) &&
      (cfg.startsWith(srcPath + "/") || cfg.startsWith(srcPath + "\\"))
    );
  }
  return /([\\/]|^)sip clippings$/i.test(srcPath) || src.name.trim() === "网页剪藏";
}

export function looksLikeClipFolder(folderName: string, folderPath: string): boolean {
  const norm = normalizeClipComparePath(folderPath);
  const leaf = norm.split(/[\\/]/).filter(Boolean).pop() ?? "";
  return /clip|剪藏/i.test(folderName) || /clip|剪藏/i.test(leaf);
}

export function formatObsidianTabTooltip(
  src: Pick<ObsidianSource, "name" | "folderPath" | "fileCount" | "unreadCount">,
  isClipper: boolean
): string {
  const prefix = isClipper ? "Sip 网页剪藏目录" : "本地 Markdown 文件夹";
  const countSummary =
    src.unreadCount > 0
      ? `共 ${src.fileCount} 篇，${src.unreadCount} 未读`
      : `共 ${src.fileCount} 篇`;
  return `${prefix} · ${src.folderPath}（${countSummary}）`;
}

export function formatObsidianChipLabel(
  src: Pick<ObsidianSource, "id" | "name" | "folderPath" | "recursive">,
  allSources: readonly Pick<ObsidianSource, "id" | "name" | "folderPath" | "recursive">[],
  configuredClipPath?: string | null
): { label: string; isDefaultClipper: boolean } {
  const isDefaultClipper = isWebClipperFolder(src, configuredClipPath);
  if (isDefaultClipper) {
    return { label: src.name, isDefaultClipper: true };
  }
  const hasDuplicateName = allSources.some(
    (other) => other.id !== src.id && other.name.trim() === src.name.trim()
  );
  const clipLikeCount = allSources.filter((s) => looksLikeClipFolder(s.name, s.folderPath)).length;
  const shouldDisambiguate =
    hasDuplicateName || (allSources.length >= 2 && clipLikeCount >= 2 && looksLikeClipFolder(src.name, src.folderPath));
  if (!shouldDisambiguate) {
    return { label: src.name, isDefaultClipper: false };
  }
  const segs = normalizeClipComparePath(src.folderPath).split(/[\\/]/).filter(Boolean);
  const parentSeg = segs.length >= 2 ? segs[segs.length - 2] : "";
  if (
    parentSeg &&
    !GENERIC_PARENT_DIRS.has(parentSeg.toLowerCase()) &&
    !src.name.toLowerCase().includes(parentSeg.toLowerCase())
  ) {
    return { label: `${src.name} (${parentSeg})`, isDefaultClipper: false };
  }
  return { label: src.name, isDefaultClipper: false };
}

export function toEpochSeconds(ts?: number | null): number {
  if (typeof ts !== "number" || !Number.isFinite(ts) || ts <= 0) return 0;
  return ts > 1e11 ? Math.floor(ts / 1000) : Math.floor(ts);
}

export function mergeClipStreamItems(
  arts: readonly RssArticle[],
  eps: readonly MediaEpisode[]
): ClipsMixedItem[] {
  const items: ClipsMixedItem[] = [];
  for (const article of arts) {
    items.push({
      kind: "article",
      key: `art:${article.id}`,
      sortTs: toEpochSeconds(article.publishedTs),
      article,
    });
  }
  for (const episode of eps) {
    items.push({
      kind: "episode",
      key: `ep:${episode.id}`,
      sortTs: toEpochSeconds(episode.published),
      episode,
    });
  }
  items.sort((a, b) => {
    if (b.sortTs !== a.sortTs) return b.sortTs - a.sortTs;
    return a.key < b.key ? -1 : a.key > b.key ? 1 : 0;
  });
  return items;
}

export function formatClipArticleOriginLabel(
  art: Pick<RssArticle, "sourceId" | "sourceName">,
  sources: readonly Pick<ObsidianSource, "id" | "name" | "folderPath" | "recursive">[],
  configuredClipPath?: string | null
): string {
  const matched = sources.find((s) => s.id === art.sourceId);
  if (!matched) return art.sourceName || "剪藏";
  if (sources.length < 2) return matched.name;
  return formatObsidianChipLabel(matched, sources, configuredClipPath).label;
}

export function formatClipEpisodeOriginLabel(
  ep: Pick<MediaEpisode, "origin" | "guid" | "platform" | "showTitle">
): string {
  if (ep.origin === "local" || ep.guid.startsWith("local:")) {
    return "本地文件";
  }
  const plat = (ep.platform ?? "").trim().toLowerCase();
  if (plat === "youtube") return "YouTube";
  if (plat === "bilibili") return "B站";
  if (plat === "xiaoyuzhou") return "小宇宙";
  if (ep.showTitle && ep.showTitle.trim() && ep.showTitle.trim() !== "单集") {
    return ep.showTitle.trim();
  }
  return "音视频链接";
}

export function isClipsHubChannel(ch: ChannelSelection): boolean {
  return (
    ch.mode === "clips" ||
    ch.mode === "obsidian" ||
    (ch.mode === "media" &&
      (ch.collection === "imported" || ch.collection === "link" || ch.collection === "local"))
  );
}
