/**
 * [INPUT]: depends on ObsidianSource type from "../types"
 * [OUTPUT]: exports normalizeClipComparePath, isWebClipperFolder, looksLikeClipFolder, and formatObsidianTabTooltip
 * [POS]: Pure path classification and tooltip formatting helpers shared by StreamList clips hub tabs and LocalFolderDialog
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import type { ObsidianSource } from "../types";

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
