/**
 * [INPUT]: 正文样本、网页语言标记、本机 TinyLD 和站点规则。
 * [OUTPUT]: 识别页面语言与已是目标语言的段落。按来源启动整页翻译。
 * [POS]: 仅在内容脚本内取样。手动开关接管当前页面。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { detectAll } from "tinyld/light";
import { matchesDomain } from "./domainRules.ts";
import { isLanguage, type Language } from "./languages.ts";
import type { ExtSettings } from "./types.ts";

function normalize(value: string) {
  const code = value.toLowerCase().split(/[-_]/)[0];
  return code === "zh" ? "zh-CN" : isLanguage(code) ? code : undefined;
}

export function identify(text: string): Language | undefined {
  const sample = text.slice(0, 1800);
  const letters = sample.match(/\p{L}/gu)?.length ?? 0;
  if (letters < 2) return;
  if ((sample.match(/[ぁ-ヿ]/gu)?.length ?? 0) > letters * .12) return "ja";
  if ((sample.match(/[가-힣]/gu)?.length ?? 0) > letters * .35) return "ko";
  if ((sample.match(/\p{Script=Han}/gu)?.length ?? 0) > letters * 0.35) return "zh-CN";
  if (letters < 16) return;
  const [top, second] = detectAll(sample);
  if (!top || top.accuracy < 0.06 || (second && top.accuracy < second.accuracy * 1.12)) return;
  return normalize(top.lang);
}

export function pageLanguage(): Language | undefined {
  const root = document.querySelector<HTMLElement>("main article, [role=main] article") ??
    document.querySelector<HTMLElement>("article,main,[role=main]") ?? document.body;
  if (!root) return;
  const declared = root.closest("[lang]")?.getAttribute("lang")?.trim();
  const samples: string[] = [];
  let size = 0;
  for (const p of root.querySelectorAll("p,h1,h2,li,blockquote")) {
    if (p.closest("nav,footer,aside,form,pre,code,[contenteditable],[hidden],.sip-ext-root,.sip-ext-tr")) continue;
    const clone = p.cloneNode(true) as Element;
    clone.querySelectorAll(".sip-ext-tr,.sip-ext-gloss,code,script,style,[hidden]").forEach(n => n.remove());
    const text = clone.textContent?.trim().slice(0,900);
    if (!text) continue;
    samples.push(text);
    size += text.length;
    if (size >= 1800 || samples.length >= 24) break;
  }
  if (!samples.length && root.innerText) samples.push(root.innerText.slice(0,1800));
  return dominantLanguage(samples,declared || "");
}

// 分段识别，避免少量引文或页面已带的翻译改变正文语言。
export function dominantLanguage(samples: string[], declared = "") {
  const hint = normalize(declared);
  const weights = new Map<Language, number>();
  let total = 0;
  for (const text of samples) {
    const code = identify(text);
    if (!code) continue;
    total += text.length;
    weights.set(code, (weights.get(code) ?? 0) + text.length);
  }
  if (total < 40 && hint) return hint;
  if (declared && !hint && !/^und$/i.test(declared)) return;
  const [top] = [...weights].sort((a,b)=>b[1]-a[1]);
  if (top && top[1] > total * .55) return top[0];
  return hint ?? (!total ? identify(samples.join(" ")) : undefined);
}

export function autoRule(cfg: ExtSettings, host: string, read: () => Language | undefined) {
  if (!cfg.enabled || matchesDomain(host, cfg.disabledDomains) || matchesDomain(host, cfg.neverAutoDomains)) return false;
  if (matchesDomain(host, cfg.autoBilingualDomains)) return true;
  if (!cfg.autoLanguages.length) return false;
  const lang = read();
  return lang && lang !== cfg.targetLang && cfg.autoLanguages.includes(lang);
}

export function autoReader(host: string, apply: (active: boolean) => void) {
  let timer = 0;
  let manual = false;
  let automatic = false;
  let rules = "";
  let bySite = false;
  function sync(cfg: ExtSettings, navigation = false) {
    const disabled = !cfg.enabled || matchesDomain(host,cfg.disabledDomains);
    const excluded = matchesDomain(host,cfg.neverAutoDomains);
    const site = !disabled && !excluded && matchesDomain(host,cfg.autoBilingualDomains);
    const key = JSON.stringify([disabled, excluded, site, cfg.autoLanguages, cfg.targetLang]);
    if (!navigation && rules === key) return;
    rules = key;
    clearTimeout(timer);
    if (navigation) manual = automatic = false;
    const justEnabled = site && !bySite;
    bySite = site;
    if (manual && !disabled && !justEnabled) return;
    manual = false;
    function check(attempt: number) {
      const next = autoRule(cfg, host, pageLanguage);
      if (next === undefined && attempt < 3) {
        timer = window.setTimeout(() => check(attempt + 1), 350 * (attempt + 1));
      }
      if (!!next !== automatic) apply(automatic = !!next);
    }
    if (navigation) timer = window.setTimeout(() => check(0), 220);
    else check(0);
  }
  return { sync, manual() { clearTimeout(timer); manual = true; automatic = false; } };
}
