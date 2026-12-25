/**
 * [INPUT]: 模拟偏好、快捷键、语言标记与多语种正文。
 * [OUTPUT]: 验证低置信度回退、域名优先级、目标语言过滤与录制冲突。
 * [POS]: 浏览器回归之外的纯规则测试。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { autoRule, dominantLanguage } from "../src/lib/autoTranslate.ts";
import { shouldTranslateText } from "../src/lib/bilingualPage.ts";
import { actions, bindings, conflict, matchShortcut, normalizeShortcuts } from "../src/lib/shortcutMap.ts";
import { DEFAULT_EXT_SETTINGS, type ExtSettings } from "../src/lib/types.ts";

test("站点暂停和排除先于按站点与按语言自动翻译，默认不取样", () => {
  const host = "docs.example.org";
  const skip = () => { throw Error("无需检测"); };
  const cfg: ExtSettings = {...DEFAULT_EXT_SETTINGS, autoLanguages:["fr","ja","zh-CN"]};
  const site = {...cfg,autoBilingualDomains:["example.org"]};
  assert.equal(autoRule(DEFAULT_EXT_SETTINGS, host, skip),false);
  assert.equal(autoRule(cfg,host,()=>"ja"),true);
  assert.equal(autoRule(cfg,host,()=>"en"),false);
  assert.equal(autoRule(cfg,host,()=>"zh-CN"),false);
  assert.equal(autoRule(cfg,host,()=>undefined),undefined);
  assert.equal(autoRule(site,host,skip),true);
  assert.equal(autoRule({...site,disabledDomains:[host]},host,skip),false);
  assert.equal(autoRule({...site,neverAutoDomains:[host]},host,skip),false);
});

test("优先正文。保留语言区域代码和未知语言边界", () => {
  const fr = "La lecture est une excellente façon de comprendre le monde et de partager nos connaissances.";
  assert.equal(dominantLanguage([fr, "已经翻译的文字。"],"en-US"),"fr");
  assert.equal(dominantLanguage(["短句"],"zh-Hans"),"zh-CN");
  assert.equal(dominantLanguage(["short"],"pt-BR"),"pt");
  assert.equal(dominantLanguage(["123"]),undefined);
  assert.equal(dominantLanguage([fr],"vi-VN"),undefined);
  assert.ok(shouldTranslateText(fr,"en"));
  assert.ok(!shouldTranslateText(fr,"fr"));
  assert.ok(shouldTranslateText("한국어로 쓰인 문장은 번역할 수 있습니다.","zh-CN"));
  assert.ok(shouldTranslateText("これは日本語で書かれた文章です。","zh-CN"));
  assert.ok(shouldTranslateText("هذا نص باللغة العربية من أجل اختبار الترجمة","en"));
  assert.ok(shouldTranslateText("Пример текста для перевода на другой язык","zh-CN"));
});

test("按物理键匹配，停用后不执行。拒绝重复和非法键位", () => {
  for (const k of actions) assert.equal(conflict({},k,bindings[k][1]),"");
  assert.equal(matchShortcut({}, {code:"KeyK", shiftKey:true,
    metaKey:bindings.search[1].startsWith("Meta"), ctrlKey:bindings.search[1].startsWith("Ctrl")} as KeyboardEvent),"search");
  const ev = {code:"KeyJ", key:"∆", altKey:true} as KeyboardEvent;
  const settings = normalizeShortcuts({selection:"Alt+KeyJ", page:"", vocab:"Meta+KeyW", unsafe:"bad"});
  assert.deepEqual(settings,{selection:"Alt+KeyJ",page:""});
  assert.equal(matchShortcut(settings,ev),"selection");
  assert.match(conflict(settings,"speak","Alt+KeyJ"),/划词/);
  assert.match(conflict(settings,"speak","Alt+KeyT"),/整页/);
  assert.equal(matchShortcut(settings,{code:"KeyM",altKey:true,shiftKey:true} as KeyboardEvent),undefined);
  assert.equal(matchShortcut({}, {code:"KeyT",altKey:true} as KeyboardEvent),undefined);
  assert.equal(matchShortcut({translate:"Alt+KeyJ"},ev),"translate");
});
