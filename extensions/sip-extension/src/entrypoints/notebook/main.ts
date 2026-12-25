/**
 * [INPUT]: 后台交接的 ClipDraft、离线回执和 Sip 既有翻译与问答接口。
 * [OUTPUT]: 按所选语言补译字幕。预览、校对、导出与发送共用一份 Markdown。
 * [POS]: 独立扩展页。正文只经白名单渲染。离线记录只在用户操作后重发。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import DOMPurify from "dompurify";
import { marked } from "marked";
import type { ClipDraft } from "../../lib/clipDesk.ts";
import type { ClipDocument, ClipResult } from "../../lib/clipReceipt.ts";
import type { PendingClip } from "../../lib/offlineClips.ts";
import { createMarkdownContent } from "../../lib/clipMarkdown.ts";
import { composeNote, noteRows, type TranscriptMode } from "../../lib/studyNotes.ts";
import { loadSettings, sendBgMessage } from "../../lib/storage.ts";

const el = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const button = (id: string) => el<HTMLButtonElement>(id);
const text = (id: string) => el<HTMLTextAreaElement>(id);
const status = (message = "") => { el("status").textContent = message; };
const report = (error: unknown) => status(error instanceof Error ? error.message : "操作失败，请重试");
const kind = (label: string) => {
  el("kind").textContent = label;
  document.title = label + " · Sip";
};

async function request<T extends object = ClipResult>(type: string, fields = {}) {
  const res = await sendBgMessage<T & ClipResult>({ type, ...fields });
  if (!res?.ok) throw new Error(res?.error || "未收到 Sip 的回执，请稍后重试");
  return res;
}

let busy = false;
async function run(label: string, action: () => Promise<void>) {
  if (busy) return;
  busy = true;
  const controls = document.querySelectorAll<HTMLButtonElement | HTMLTextAreaElement | HTMLSelectElement>(
    "button:enabled,textarea:enabled,select:enabled");
  controls.forEach(control => control.disabled = true);
  status(label);
  try { await action(); }
  catch (error) { report(error); }
  finally {
    controls.forEach(control => control.disabled = false);
    busy = false;
  }
}

function preview(md: string) {
  const body = DOMPurify.sanitize(marked.parse(md, { async: false, gfm: true }), {
    RETURN_DOM_FRAGMENT: true, ALLOW_DATA_ATTR: false, ALLOW_ARIA_ATTR: false,
    ALLOWED_TAGS: "p a img h1 h2 h3 h4 h5 h6 ul ol li blockquote pre code br strong em del hr table tbody thead tr th td sup sub".split(" "),
    ALLOWED_ATTR: ["href", "alt", "title"],
  });
  body.querySelectorAll("a").forEach(link => {
    if (!/^https?:\/\//i.test(link.getAttribute("href") || "")) return link.replaceWith(...link.childNodes);
    link.target = "_blank";
    link.rel = "noopener noreferrer";
  });
  body.querySelectorAll("img").forEach(img => {
    const label = document.createElement("span");
    label.className = "image";
    label.textContent = "图片 · " + (img.alt || "保留原链接");
    img.replaceWith(label);
  });
  el("content").replaceChildren(body);
}

async function list(message = "") {
  kind("离线剪藏");
  el("queue").hidden = true;
  const { items } = await request<{ items: PendingClip[] }>("SIP_DESK_LIST");
  const root = el("items");
  root.replaceChildren();
  status(message);
  el("outbox").hidden = false;
  button("retry").hidden = !items.length;
  if (!items.length) {
    const empty = document.createElement("div");
    empty.className = "empty";
    empty.textContent = "没有待发送的剪藏";
    root.append(empty);
  }
  const retry = (batch: PendingClip[]) => run("正在发送…", async () => {
    let count = 0;
    let failure = "";
    for (const item of batch) {
      status("正在发送 " + (count + 1) + " / " + batch.length);
      try { await request("SIP_DESK_RETRY", { id: item.id }); count++; }
      catch (error) {
        failure = error instanceof Error ? error.message : "发送失败";
        break;
      }
    }
    await list("已发送 " + count + " 条" + (failure ? " · " + failure : ""));
  });
  button("retry").onclick = () => void retry(items);
  for (const item of items) {
    const row = document.createElement("div");
    row.className = "row";
    const title = document.createElement("b");
    title.textContent = item.page.title || item.page.url;
    const meta = document.createElement("small");
    meta.textContent = new URL(item.page.url).hostname + " · " + new Date(item.expires).toLocaleString("zh-CN") + " 到期";
    const info = document.createElement("div");
    info.append(title, meta);
    const send = document.createElement("button");
    send.textContent = "发送";
    send.onclick = () => void retry([item]);
    const remove = document.createElement("button");
    remove.textContent = "删除";
    remove.onclick = () => {
      if (confirm("删除这条本机暂存？删除后无法恢复。")) void run("正在删除…", async () => {
        await request("SIP_DESK_DELETE", { id: item.id });
        await list("已删除本机暂存");
      });
    };
    row.append(info, send, remove);
    root.append(row);
  }
}

function editor({ page, rows: cues, localFile }: ClipDraft) {
  const notes = !!cues;
  const rows = noteRows(cues || []);
  if (notes && !rows.length) throw new Error("没有可导出的字幕");
  const original = notes ? "" : (page.markdown || createMarkdownContent(page.html || "", page.url)).trim();
  if (!notes && !original) throw new Error("未找到正文，请返回网页使用一键剪藏");
  const initialTitle = (page.title || page.url || "音视频") + (notes ? " · 学习笔记" : "");
  const title = text("title"), md = text("md"), thought = text("thought");
  const mode = el<HTMLSelectElement>("mode");
  const settings = el<HTMLFieldSetElement>("settings");
  button("tools").onclick = () => el("controls").scrollIntoView({ block: "start" });
  const host = page.url ? new URL(page.url).hostname : "本地文件";
  let outline = "", custom = false, done = false, dirty = false;
  let noteId = crypto.randomUUID(), copy = false, submitted = false;
  const modified = () => notes || copy || md.value !== original || title.value.trim() !== initialTitle;
  const meta = () => {
    el("meta").textContent = [host, page.author, page.published?.slice(0, 10), notes ? rows.length + " 句" : md.value.replace(/\s/g, "").length.toLocaleString() + " 字"]
      .filter(Boolean).join(" · ");
    el("hint").textContent = localFile ? "本地文件没有网页来源，可复制或下载笔记。"
      : modified() ? "保存为独立副本，保留原剪藏。" : "同一网址会沿用已有剪藏。";
  };
  const sizeTitle = () => {
    title.style.height = "auto";
    title.style.height = title.scrollHeight + "px";
  };
  const render = () => {
    meta();
    if (md.hidden) preview(md.value);
  };
  const view = (reading: boolean) => {
    md.hidden = reading;
    el("content").hidden = !reading;
    button("read").ariaPressed = String(reading);
    button("edit").ariaPressed = String(!reading);
    render();
  };
  const generate = () => {
    md.value = composeNote(page.title || "", page.url, rows, mode.value as TranscriptMode, thought.value, outline);
    const missing = rows.filter(row => !row.zh).length;
    el("coverage").textContent = missing ? missing + " 句缺译，保留原文。" : "所有字幕均有译文。";
    button("translate").hidden = missing === 0;
    render();
  };
  const changed = () => {
    if (submitted) {
      noteId = crypto.randomUUID();
      submitted = false;
    }
    dirty = true;
    status();
    meta();
  };
  const snapshot = (): ClipDocument => {
    const url = new URL(page.url);
    if (modified()) url.searchParams.set("sip_note", noteId);
    const { author, published, siteName } = page;
    return { title: title.value.trim(), url: url.href, markdown: md.value, clipScope: "article", author, published, siteName };
  };

  kind(notes ? "学习笔记" : "剪藏预览");
  el("workspace").hidden = false;
  title.value = initialTitle;
  sizeTitle();
  window.addEventListener("resize", sizeTitle);
  title.oninput = () => { sizeTitle(); changed(); };
  md.value = original;
  md.oninput = () => {
    if (notes) {
      custom = true;
      settings.hidden = true;
      button("reset").hidden = false;
    }
    changed();
  };
  button("reset").onclick = () => {
    if (!confirm("用字幕与「我的理解」重新排版？手动编辑的正文将被替换。")) return;
    custom = false;
    settings.hidden = false;
    button("reset").hidden = true;
    generate();
    view(true);
    changed();
  };
  button("edit").onclick = () => { view(false); md.focus(); };
  button("read").onclick = () => view(true);
  button("save").hidden = button("stash").hidden = !!localFile;
  if (notes) {
    settings.hidden = false;
    mode.value = rows.some(row => row.zh) ? "bilingual" : "original";
    mode.onchange = () => { generate(); changed(); };
    let refresh = 0;
    thought.oninput = () => {
      changed();
      clearTimeout(refresh);
      refresh = window.setTimeout(() => {
        if (!custom && !done && !busy) generate();
      }, 180);
    };
    thought.onchange = () => { clearTimeout(refresh); if (!custom && !done) generate(); };
    generate();
    // 桌面伴读按 Unicode 字符截取前 9000 字。
    const limit = 9000;
    const source = Array.from(rows.map(row => row.text).join("\n").slice(0, 2 * (limit + 1)));
    el("ai-hint").textContent = "按需调用 Sip 配置的翻译或 AI 服务。" +
      (source.length > limit ? "要点仅取前 9,000 字符。" : "");
    button("outline").onclick = () => void run("正在提炼要点…", async () => {
      const { answer } = await request<{ answer?: string }>("SIP_AI_ASK", {
        title: page.title, url: page.url, text: source.slice(0, limit).join(""), history: [],
        question: "仅根据字幕，用中文列出 3 到 5 个具体学习要点和 2 个复习问题。不要加入链接、图片或 HTML。",
      });
      if (!answer?.trim()) throw new Error("未收到要点，原笔记已保留");
      outline = answer.trim().replace(/</g, "&lt;").replace(/!\[/g, "\\![");
      generate();
      changed();
      status("已插入要点和复习问题，请核对原文");
    });
    button("translate").onclick = () => void run("正在补译…", async () => {
      const cfg = await loadSettings();
      const missing = rows.filter(row => !row.zh);
      try {
        for (let i = 0; i < missing.length; i += 20) {
          const chunk = missing.slice(i, i + 20);
          status("正在补译 " + (i + 1) + " / " + missing.length);
          const { translations } = await request<{ translations?: string[] }>("SIP_TRANSLATE_BATCH", {
            texts: chunk.map(row => row.text), target: cfg.targetLang, engine: cfg.translateEngine, title: page.title,
          });
          if (translations?.length !== chunk.length) throw new Error("译文不完整，可重试补译");
          chunk.forEach((row, j) => { row.zh = translations[j]?.trim(); });
        }
      } finally {
        if (mode.value === "original") mode.value = "bilingual";
        generate();
        changed();
      }
      status("已更新字幕译文");
    });
  } else view(true);
  status();

  const output = () => {
    if (!title.value.trim() || !md.value.trim()) throw new Error("请填写标题和正文");
    return "# " + title.value.trim().replace(/\s+/g, " ") + "\n\n" + md.value + "\n";
  };
  button("copy").onclick = () => void run("正在复制…", async () => {
    await navigator.clipboard.writeText(output());
    status("已复制 Markdown");
  });
  button("download").onclick = () => void run("正在导出…", async () => {
    const link = document.createElement("a");
    link.href = URL.createObjectURL(new Blob([output()], { type: "text/markdown;charset=utf-8" }));
    link.download = title.value.replace(/[\\/:*?"<>|]/g, "-").slice(0, 80) + ".md";
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 30000);
    status("已请求下载 Markdown");
  });
  const submit = (offline: boolean) => run(offline ? "正在暂存…" : "正在保存…", async () => {
    output();
    submitted = true;
    const result = await request(offline ? "SIP_DESK_PUT" : "SIP_DESK_SAVE", { page: snapshot() });
    if (!offline && !result.articleId) throw new Error("未收到文章编号，请重试或暂存");
    done = true;
    dirty = false;
    title.readOnly = md.readOnly = true;
    settings.hidden = button("reset").hidden = button("stash").hidden = true;
    button("open").hidden = offline;
    button("open").onclick = () => void run("正在打开…", async () => {
      await request("SIP_CLIP_OPEN", { articleId: result.articleId });
      status("已在 Sip 中打开");
    });
    button("save").textContent = "编辑新副本";
    button("save").classList.remove("primary");
    button("save").onclick = () => {
      done = false;
      copy = true;
      submitted = false;
      noteId = crypto.randomUUID();
      title.readOnly = md.readOnly = false;
      settings.hidden = !notes || custom;
      button("reset").hidden = !custom;
      button("open").hidden = true;
      button("stash").hidden = false;
      button("save").textContent = "保存到 Sip";
      button("save").classList.add("primary");
      button("save").onclick = () => void submit(false);
      status();
      view(false);
    };
    view(true);
    status(offline ? "已暂存 7 天，启动 Sip 后请到「离线剪藏」发送" : "已保存到 Sip");
  });
  button("save").onclick = () => void submit(false);
  button("stash").onclick = () => void submit(true);
  window.addEventListener("beforeunload", event => {
    if (dirty && !done) { event.preventDefault(); event.returnValue = true; }
  });
}

async function start() {
  const id = location.hash.slice(1);
  if (!id) return list();
  const { draft } = await request<{ draft: ClipDraft }>("SIP_DESK_TAKE", { id });
  editor(draft);
}
void start().catch(report);
