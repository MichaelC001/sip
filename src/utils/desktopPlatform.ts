/**
 * [INPUT]: NSH 的 os.platform 提供系统名。浏览器预览缺少 os 时读取平台标识。
 * [OUTPUT]: normalizePlatform 合并 Windows 和 macOS 的别名。提供两端判断函数。
 * [POS]: 字体、文件操作、快捷键和更新共用。此层不依赖界面或阅读状态。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { platform } from "os";

export function normalizePlatform(name: string): string {
  switch (name.trim().toLowerCase()) {
    case "windows":
    case "win32":
      return "windows";
    case "macos":
    case "darwin":
      return "macos";
    default:
      return name.trim().toLowerCase();
  }
}

function detectPlatform(): string {
  try {
    const name = platform();
    if (name) return normalizePlatform(name);
  } catch {
    // 浏览器预览没有原生系统模块。
  }
  const nav = (globalThis as { navigator?: { platform?: string; userAgent?: string } }).navigator;
  const info = `${nav?.platform ?? ""} ${nav?.userAgent ?? ""}`;
  if (/\b(Win32|Win64|Windows)\b/i.test(info)) return "windows";
  if (/Mac|iPhone|iPad|iPod/i.test(info)) return "macos";
  return "unknown";
}

export const desktopPlatform = detectPlatform();
export const isWindowsPlatform = () => desktopPlatform === "windows";
export const isMacPlatform = () => desktopPlatform === "macos";
