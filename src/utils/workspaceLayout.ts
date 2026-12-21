/**
 * [INPUT]: 使用窗口内宽、工作区内容和用户保存的列宽。
 * [OUTPUT]: 双栏设置页空间不足时使用临时侧栏。fitWorkspace 计算临时列宽、拖拽上限和侧栏显示方式。
 * [POS]: SipShell 分配导航、列表和内容宽度。阅读器与播放器约束各自的右栏。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
export const READING_MIN = 396;
export const INSPECTOR_MIN = 310;
export const PLAYER_MIN = 380;
export const COMPANION_MIN = 290;
export const PLAYER_GUTTER = 8;
const SIDEBAR_MIN = 184;
const STREAM_MIN = 250;
const SPLITTER = 1;

type Pane = "article" | "notes" | "player" | "media" | "studio" | "settings";

export function fitWorkspace(options: {
  width: number;
  pane: Pane;
  navigation: "hidden" | "rail" | "full";
  railWidth: number;
  sidebar: number;
  stream: number;
}) {
  const { pane, navigation } = options;
  const width = Math.max(1, Math.round(options.width));
  const content = pane === "media" ? PLAYER_MIN + COMPANION_MIN + PLAYER_GUTTER
    : pane === "player" ? PLAYER_MIN
    : pane === "notes" ? READING_MIN + SPLITTER + INSPECTOR_MIN
    : pane === "settings" ? 908 : pane === "studio" ? 720 : READING_MIN;
  const listMinimum = pane === "studio" || pane === "settings" ? 0 : STREAM_MIN + SPLITTER;
  // 四栏不能同时满足最小宽度时，让导航临时覆盖列表。列表和正文保持挂载。
  const minimumNav = pane === "settings" && navigation === "rail" ? options.railWidth : SIDEBAR_MIN + SPLITTER;
  const drawer = pane !== "studio" && width < content + listMinimum + minimumNav;
  const inline = !drawer && navigation !== "hidden";
  const maxSidebar = Math.max(SIDEBAR_MIN, Math.min(320, width - content - listMinimum - SPLITTER));
  const sidebar = Math.min(maxSidebar, Math.max(SIDEBAR_MIN, options.sidebar));
  const occupied = !inline ? 0 : navigation === "rail" ? options.railWidth : sidebar + SPLITTER;
  const maxStream = Math.max(STREAM_MIN, Math.min(460, width - content - occupied - SPLITTER));
  const stream = Math.min(maxStream, Math.max(STREAM_MIN, options.stream));
  return { drawer, inline, sidebar, maxSidebar, stream, maxStream };
}
