/**
 * [INPUT]: Sip 翻译引擎共用的语言代码。
 * [OUTPUT]: 网页、字幕和侧栏的选项与持久化校验。
 * [POS]: 只包含语言表。检测器只进入网页内容脚本。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
export const languages = {
  "zh-CN": "中文", en: "英语", ja: "日语", ko: "韩语", fr: "法语", de: "德语",
  es: "西班牙语", it: "意大利语", pt: "葡萄牙语", ru: "俄语", nl: "荷兰语",
  sv: "瑞典语", pl: "波兰语", tr: "土耳其语", el: "希腊语", ar: "阿拉伯语",
  he: "希伯来语", hi: "印地语", th: "泰语", fi: "芬兰语",
} as const;
export type Language = keyof typeof languages;
export const languageCodes = Object.keys(languages) as Language[];
export function isLanguage(code: unknown): code is Language {
  return typeof code === "string" && Object.hasOwn(languages, code);
}
export function languageOptions(value: Language, prefix = "") {
  return languageCodes.map(code =>
    `<option value="${code}" ${code === value ? "selected" : ""}>${prefix}${languages[code]}</option>`).join("");
}
