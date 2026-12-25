/**
 * [INPUT]: 物理键位、修饰键与已保存的覆盖项。
 * [OUTPUT]: 操作名称、默认键、冲突检查和平台显示名。
 * [POS]: 弹窗录制、网页响应和后台命令共用。空串表示停用。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
const mac = /Mac/.test(globalThis.navigator?.platform ?? "");
export const bindings = {
  selection: ["划词翻译", "Alt+Enter"],
  translate: ["翻译整页", "Alt+KeyT"],
  page: ["双语 / 仅译文", "Alt+Shift+KeyM"],
  speak: ["朗读选文", "Alt+Shift+KeyR"],
  panel: ["侧栏翻译", "Alt+Shift+KeyL"],
  companion: ["打开伴读", "Alt+KeyB"],
  search: ["知识库检索", (mac ? "Meta" : "Ctrl") + "+Shift+KeyK"],
  clip: ["剪藏网页", "Alt+KeyS"],
  vocab: ["生词高亮", "Alt+KeyH"],
  captions: ["显隐字幕", "Alt+KeyC"],
  timeline: ["字幕时间轴", "KeyT"],
  loop: ["单句循环", "KeyR"],
  prev: ["上一句", "BracketLeft"],
  next: ["下一句", "BracketRight"],
} as const;
export type Action = keyof typeof bindings;
export type Shortcuts = Partial<Record<Action, string>>;
export const actions = Object.keys(bindings) as Action[];
export const commands = new Map<string, Action>([
  ["toggle-bilingual","translate"], ["open-companion","companion"],
  ["clip-page","clip"], ["toggle-vocab-highlights","vocab"],
]);
const native = new Set(commands.values());
export const combo = (map: Shortcuts, action: Action) => map[action] ?? bindings[action][1];
export function label(map: Shortcuts, action: Action) {
  const key = combo(map, action);
  return key ? key.replace("Key","").replace("Digit","").replace("BracketLeft","[").replace("BracketRight","]")
    .replace("Meta", mac ? "Cmd" : "Win").replace("Alt",mac ? "Option" : "Alt").split("+").join(" + ") : "未设置";
}
export function chord(e: KeyboardEvent) {
  return [e.ctrlKey && "Ctrl", e.altKey && "Alt", e.metaKey && "Meta", e.shiftKey && "Shift", e.code]
    .filter(Boolean).join("+");
}
export function conflict(map: Shortcuts, action: Action, key: string) {
  if (!key) return "";
  if (!/^(Ctrl\+)?(Alt\+)?(Meta\+)?(Shift\+)?(Key[A-Z]|Digit\d|Enter|BracketLeft|BracketRight|Comma|Period|Slash|Semicolon|Backquote|Minus|Equal)$/.test(key))
    return "请用字母、数字、标点或回车";
  if (key !== bindings[action][1] && !/(Alt|Ctrl|Meta)\+/.test(key) && !isVideo(action)) return "请加上 Alt、Ctrl 或 Cmd";
  if (/^(Meta|Ctrl)\+(Shift\+)?(Key[ACFHLNPQRSTVWXZY]|Digit\d|Minus|Equal)$/.test(key) ||
    /^(Alt|Meta)\+(BracketLeft|BracketRight)$/.test(key)) return "浏览器常用组合，请换一个";
  const other = actions.find(k => k !== action && (combo(map,k) === key ||
    (native.has(k) && bindings[k][1] === key)));
  return other ? "已用于「" + bindings[other][0] + "」" : "";
}
export function normalizeShortcuts(raw: unknown) {
  const map: Shortcuts = {};
  if (raw && typeof raw === "object") {
    for (const k of actions) {
      const value = (raw as Shortcuts)[k];
      if (typeof value === "string" && value !== bindings[k][1] &&
        (value === "" || !conflict(raw as Shortcuts, k, value))) map[k] = value;
    }
  }
  return map;
}
export const isVideo = (k: Action) => ["timeline","prev","next","loop"].includes(k);
export function matchShortcut(map: Shortcuts, e: KeyboardEvent) {
  const key = chord(e);
  return actions.find(k => (!native.has(k) || k in map) && combo(map,k) === key);
}
