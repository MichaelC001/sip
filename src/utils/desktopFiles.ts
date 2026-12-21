/**
 * [INPUT]: os 提供实际平台。url 按本机规则编码盘符、网络共享和保留字符。
 * [OUTPUT]: revealFileLabel 供文件菜单使用。desktopFiles 提供文件操作文案。toFileUrl 和 localFilePath 在媒体地址和文件路径间转换。
 * [POS]: 书架拖放、语音播放和导出共用。保留原生文件引用交给后端解析。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { platform } from "os";
import { fileURLToPath, pathToFileURL } from "url";

export function desktopFileLabels(system: string) {
  const isMac = system === "macos" || system === "darwin";
  const windows = system === "windows" || system === "win32";
  const manager = isMac ? "访达" : windows ? "资源管理器" : "文件管理器";
  const trash = isMac ? "废纸篓" : "回收站";
  return { manager, trash, reveal: `在${manager}中显示`, open: `在${manager}中打开` };
}

export const desktopFiles = desktopFileLabels(platform());

export function revealFileLabel(mac: boolean): string {
  if (mac) return "在访达中显示文件";
  return desktopFiles.manager === "资源管理器" ? "在资源管理器中显示文件" : "在文件管理器中显示";
}

export function toFileUrl(path: string): string {
  if (!path || /^(?:https?|file|data|blob):/i.test(path)) return path;
  try {
    return pathToFileURL(path).href;
  } catch {
    return path;
  }
}

export function localFilePath(input: string): string {
  if (!/^file:/i.test(input) || input.includes("/.file/id=")) return input;
  try {
    return fileURLToPath(input);
  } catch {
    return input;
  }
}
