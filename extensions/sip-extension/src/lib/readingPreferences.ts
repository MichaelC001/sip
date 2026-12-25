/**
 * [INPUT]: 当前站点、已识别语言、设置快照与保存回执。
 * [OUTPUT]: 弹窗二级页提供语言多选、站点排除与逐项按键录制。
 * [POS]: 按键校验与网页分派共用 shortcutMap。保存成功后才更新可见状态。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { actions, bindings, chord, combo, conflict, label, type Action } from "./shortcutMap.ts";
import { isLanguage, languageCodes, languages, languageOptions } from "./languages.ts";
import { matchesDomain } from "./domainRules.ts";
import { sendBgMessage } from "./storage.ts";
import type { ExtSettings } from "./types.ts";

export function languageRow(s: ExtSettings) {
  const count = s.autoLanguages.filter(code => code !== s.targetLang).length;
  return `<label class="row"><span class="row-title">译为</span>
    <select id="target-lang" aria-label="译入语言">${languageOptions(s.targetLang)}</select></label>
    <button class="row pref-link" id="auto-languages">按语言自动翻译<span>${count ? count + " 种" : "关闭"}　›</span></button>`;
}

export function bindPreferences(app: HTMLElement, settings: ExtSettings, host: string, lang: unknown,
  refresh: (s: ExtSettings) => Promise<void>) {
  const home = app.querySelector<HTMLElement>(".wrap")!;
  let busy = false;
  async function save(patch: Partial<ExtSettings>) {
    if (busy) return false;
    busy = true;
    const r = await sendBgMessage<{ok:boolean;settings:ExtSettings}>({type:"SIP_SAVE_SETTINGS",patch}).catch(()=>null);
    busy = false;
    if (!r?.ok) return false;
    settings = r.settings;
    return true;
  }
  function sheet(title: string, content: string) {
    const top = window.scrollY;
    home.hidden = true;
    const root = document.createElement("section");
    root.className = "pref-sheet";
    root.innerHTML = `<header><button class="text-link" id="pref-back">‹ 返回</button><b>${title}</b>
      <button class="text-link" id="pref-reset"></button></header>
      ${content}<div class="pref-status" role="status"></div>`;
    app.append(root);
    root.querySelector<HTMLButtonElement>("#pref-back")!.onclick = async () => {
      if (busy) return;
      await refresh(settings);
      window.scrollTo(0,top);
    };
    window.scrollTo(0,0);
    return {
      root, reset:root.querySelector<HTMLButtonElement>("#pref-reset")!,
      message(text:string, error=false) {
        const status = root.querySelector<HTMLElement>(".pref-status")!;
        status.textContent = text;
        status.classList.toggle("err",error);
      },
    };
  }
  const target = home.querySelector<HTMLSelectElement>("#target-lang")!;
  target.onchange = async () => {
    target.disabled = true;
    if (isLanguage(target.value) && await save({targetLang:target.value})) await refresh(settings);
    else {
      target.value = settings.targetLang;
      target.disabled = false;
      target.insertAdjacentHTML("afterend", '<span role="alert">未保存</span>');
    }
  };
  home.querySelector<HTMLButtonElement>("#auto-languages")!.onclick = () => {
    const {root,reset,message} = sheet("按语言自动翻译", `
      <p>打开所选语言的网页时，自动译为${languages[settings.targetLang]}。</p>
      <div class="lang-grid">${languageCodes.map(code =>
        `<button data-lang="${code}">${languages[code]}<small>${code===settings.targetLang ? "目标" : lang===code ? "本页" : ""}</small></button>`).join("")}</div>
      ${host ? '<label class="row rule"><span>此站不自动翻译</span><input id="never-auto" type="checkbox" class="toggle"></label>' : ""}`);
    reset.textContent = "清空";
    const never = root.querySelector<HTMLInputElement>("#never-auto");
    const inherited = settings.neverAutoDomains.find(d => d !== host && matchesDomain(host,[d]));
    if (never && inherited) {
      never.disabled = true;
      never.previousElementSibling!.textContent = "由 " + inherited + " 排除";
    }
    const buttons = root.querySelectorAll<HTMLButtonElement>("[data-lang]");
    function update() {
      buttons.forEach(b => {
        const code = b.dataset.lang!;
        b.disabled = code === settings.targetLang;
        b.ariaPressed = String(!b.disabled && settings.autoLanguages.some(k=>k===code));
      });
      if (never) never.checked = matchesDomain(host,settings.neverAutoDomains);
    }
    async function change(patch:Partial<ExtSettings>) {
      if (busy) return;
      const ok = await save(patch);
      update();
      message(ok ? "已保存" : "未能保存，请重试", !ok);
    }
    reset.onclick = () => void change({autoLanguages:[]});
    buttons.forEach(b => b.onclick = () => {
      const code = b.dataset.lang;
      if (!isLanguage(code)) return;
      const next = new Set(settings.autoLanguages);
      if (!next.delete(code)) next.add(code);
      void change({autoLanguages:[...next]});
    });
    if (never) never.onchange = () => void change({
      neverAutoDomains: never.checked ? [...settings.neverAutoDomains,host] :
        settings.neverAutoDomains.filter(d=>d!==host),
    });
    update();
    message("仅在本机识别语言。站点排除优先于自动规则。");
  };
  home.querySelector<HTMLButtonElement>("#shortcuts")!.onclick = () => {
    const {root,reset,message} = sheet("快捷键", `
      <p>点右侧按键后直接录入。Esc 取消，删除键停用。</p>
      <div class="key-list">${actions.map(k =>
        `${k==="captions" ? '<div class="subheading">视频</div>' : ""}
        <div class="row"><span>${bindings[k][0]}</span>
        <button id="key-${k}" aria-label="${bindings[k][0]}"></button></div>`).join("")}</div>`);
    let recording: Action | undefined;
    const button = (k:Action) => root.querySelector<HTMLButtonElement>("#key-"+k)!;
    reset.textContent = "恢复默认";
    function update() {
      for (const k of actions) {
        const b = button(k);
        b.textContent = recording===k ? "按下组合键…" : label(settings.shortcuts,k);
        b.classList.toggle("changed",k in settings.shortcuts);
        b.ariaPressed = String(recording===k);
      }
    }
    async function commit(shortcuts:ExtSettings["shortcuts"]) {
      if (busy) return;
      recording = undefined;
      const ok = await save({shortcuts});
      update();
      message(ok ? "已保存" : "未能保存，请重试", !ok);
    }
    reset.onclick = () => void commit({});
    for (const k of actions) {
      const b = button(k);
      b.onclick = () => {
        if (busy) return;
        recording = recording === k ? undefined : k;
        b.focus({preventScroll:true});
        update();
        message(recording ? "录制中 · " + bindings[k][0] : "");
      };
      b.onblur = () => { if (recording===k) { recording=undefined; update(); message(""); } };
      b.onkeydown = e => {
        if (recording !== k || e.key === "Tab") return;
        e.preventDefault();
        e.stopPropagation();
        if (e.repeat || e.isComposing || ["Control","Alt","Meta","Shift"].includes(e.key)) return;
        if (e.key === "Escape") { recording=undefined; update(); message("已取消"); return; }
        const next = ["Backspace","Delete"].includes(e.key) ? "" : chord(e);
        const reason = conflict(settings.shortcuts,k,next);
        if (reason) return message(reason,true);
        if (next===combo(settings.shortcuts,k)) { recording=undefined; update(); message("按键未变"); return; }
        void commit({...settings.shortcuts,[k]:next});
      };
    }
    update();
    message("系统与浏览器快捷键优先。视频按键仅在字幕页生效。");
  };
}
