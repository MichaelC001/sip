/**
 * [INPUT]: NSH 桌面坐标、显示器边界和主窗口所在屏幕。
 * [OUTPUT]: 为快捷键提示选择一块屏幕，并计算避开菜单栏的右上角位置。
 * [POS]: globalHud 在按键时选屏。GlobalShortcutHud 在显示时重新核对可用区域。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import type { Display } from "nsh/desktop";

export const hudSize = { width: 348, height: 68 };

export function hudDisplay(screens: readonly Display[], fallback?: string, pointer?: readonly number[]) {
  if (pointer) {
    const [x, y] = pointer;
    const hit = screens.find(({ bounds: { origin, size } }) =>
      x >= origin.x && x < origin.x + size.width && y >= origin.y && y < origin.y + size.height);
    if (hit) return hit;
  }
  return screens.find(d => d.id === fallback) ?? screens.find(d => d.primary) ?? screens[0];
}

export function hudPosition(screen: Display) {
  const { origin, size } = screen.visibleBounds ?? screen.bounds;
  return {
    x: Math.round(origin.x + Math.max(0, size.width - hudSize.width - 16)),
    y: Math.round(origin.y + 18),
  };
}
