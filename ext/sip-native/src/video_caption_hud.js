/**
 * [INPUT]: 自由舞台提供双语时间窗、整句、标点、起音和字幕安全区。WebKit 提供实际行框。
 * [OUTPUT]: updateHud 绘制双语字幕和进度。按起音整组高亮主字幕里的口播数量。整句超限时按共有停顿和起音试排。双行译文避开词组内部断行。
 * [POS]: video_stage_runtime.rs 嵌入离线舞台。缓存时间窗。断行只在换句或字体加载后检查，不改切点。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
const segmenter = typeof Intl.Segmenter === 'function' ? new Intl.Segmenter('zh', {granularity:'word'}) : null;
const letterCount = s => (s.match(/[\p{L}\p{N}]/gu) || []).length;
const emptyPart = { text: '', at: 0 };
let previousPrimary, previousTranslation, tokens = [], needsMeasure = true;
let captionLayouts = new WeakMap();
document.fonts?.addEventListener('loadingdone', () => {
  needsMeasure = true;
  captionLayouts = new WeakMap();
});

// 沿用导演的口播数词写法。只圈出比例、小数和带单位的量，保留普通词的自然分词。
const writtenQuantity = /\d{4}年(?:\d{1,2}月(?:\d{1,2}日)?)?|\d+(?:[.,:]\d+)*(?:[%％℃]|公里|微米|毫米|千米|千克)?/u;
const writtenChunks = new RegExp(`(${writtenQuantity.source})`, 'gu');
const spokenQuantityChunks = (() => {
  const digits = '[零〇一二两三四五六七八九十百千万亿兆]';
  const decimal = '点[零〇一二三四五六七八九]+';
  // “几十年”不能只亮“十年”。“十分重要”里的“分”也不是时间单位。
  const count = `(?:[几数][十百千万亿兆]+|[零〇一二两三四五六七八九十]${digits}*)`;
  const time = '个?小时|个?月|世纪|年代?|日|分钟|毫秒|秒钟?|分(?=$|[，。！？、零〇一二三四五六七八九十])';
  const unit = `(?:${time}|公里|[千厘毫微纳]?米|千克|公斤|摄氏度|华氏度|美元|元|个?百分点|[倍个项袋所座])`;
  const ratio = `${digits}+分之负?${digits}+(?:${decimal})?`;
  const amount = `负?(?:(?:${ratio}|${count}${decimal})${unit}?|${count}${unit})`;
  return new RegExp(`(${writtenQuantity.source}|${amount})`, 'gu');
})();

function tokenizeSubtitle(text, marks) {
  const words = [];
  let offset = 0, prefix = '';
  function add(word) {
    const n = letterCount(word);
    if (!n) {
      if (words.length) words[words.length - 1].text += word;
      else prefix += word;
      return;
    }
    words.push({text:prefix + word, offset});
    prefix = '';
    offset += n;
  }
  // 无实测起音时按词数估时，合并会让后面的词提前亮起。保留原分词。
  const measured = marks?.length && marks.length === letterCount(text) && marks.every(Number.isFinite);
  const chunks = text.split(measured ? spokenQuantityChunks : writtenChunks);
  chunks.forEach((chunk, i) => {
    if (!chunk) return;
    if (i % 2) add(chunk);
    else if (segmenter) for (const {segment} of segmenter.segment(chunk)) add(segment);
    else for (const word of chunk.match(/[\p{Script=Han}]{1,2}|[A-Za-z]+|./gu) || []) add(word);
  });
  return words.length ? words : [{ text, offset:0 }];
}

function pickPhrase(parts, ratio) {
  if (!parts?.length) return { part:emptyPart, end:1 };
  let i = 0;
  while (i + 1 < parts.length && parts[i + 1].at <= ratio + 1e-8) i++;
  return { part:parts[i], end:parts[i + 1]?.at ?? 1 };
}

function renderKineticPrimary(el, part, end, ratio) {
  if (!el) return;
  if (previousPrimary !== part) {
    previousPrimary = part;
    needsMeasure = true;
    tokens = tokenizeSubtitle(part.text, part.marks);
    el.textContent = '';
    for (const token of tokens) {
      const span = document.createElement('span');
      // 长数字在窄屏上可以折行，仍用同一个高亮时段。汉字按两格计。
      token.keep = token.text.length + (token.text.match(/\p{Script=Han}/gu)?.length ?? 0) < 18;
      span.textContent = token.text;
      el.appendChild(span);
    }
  }
  const local = Math.max(0, (ratio - part.at) / Math.max(0.001, end - part.at));
  let active = Math.min(tokens.length - 1, Math.floor(local * tokens.length));
  if (part.marks?.length) {
    active = -1;
    for (let i = 0; i < tokens.length; i++) {
      if (part.marks[tokens[i].offset] <= ratio + 1e-8) active = i;
    }
  }
  tokens.forEach(({keep}, i) => {
    const span = el.childNodes[i];
    const state = i === active ? 'now' : i < active ? 'past' : 'next';
    const name = 'sip-sw' + (keep ? ' sip-unit' : '') + ' sip-sw-' + state;
    if (span.className !== name) span.className = name;
  });
}

// 只有原文和译文各有一个同类停顿才对齐。忽略时刻、数值范围和网址。
function singlePause(parts) {
  let found;
  for (const [i, {text, ending = ''}] of parts.entries()) {
    // 隐去的尾标点参与判断，不写回字幕，也不占用起音位置。
    for (const match of (text + ending).matchAll(/(?:…+|\.{3,}|—+|[：:；;])[’”」』）)\]]*/gu)) {
      const before = text.slice(0, match.index);
      const end = match.index + match[0].length;
      const after = text.slice(end);
      if ((/\d\s*$/u.test(before) && /^\s*\d/u.test(after)) || after.startsWith('//')) continue;
      if (found) return null;
      const mark = match[0][0];
      const kind = ({'.':'…', '：':':', '；':';'})[mark] ?? mark;
      found = {i, kind, left:text.slice(0, end).trim(), right:after.trim()};
    }
  }
  return found;
}

function pauseLayout(cue, whole) {
  const src = singlePause(cue.parts), dst = singlePause(whole);
  if (!src || src.kind !== dst?.kind) return null;
  const parts = cue.parts.slice();
  const p = parts[src.i], next = parts[src.i + 1];
  const n = letterCount(src.left);
  if (!n || p.marks?.length !== letterCount(p.text)) return null;
  // 缺实测起音、切点贴着相邻起音，或切完有一段来不及读，均保留原来的分段。
  const at = src.right ? p.marks[n] : next?.marks?.[0];
  if (!(at > 0 && at < 1) || at <= p.marks[n - 1]) return null;
  // 沿用 video_captions.rs 中分句的最短停留时长和阅读速度。
  const readable = (text, duration) => {
    const letters = letterCount(text);
    return letters >= 3 && duration * cue.speech >= Math.max(0.9, letters / 22);
  };
  if (!readable(dst.left, at) || !readable(dst.right, 1 - at)) return null;
  if (src.right) {
    if (Math.min(at - p.at, (next?.at ?? 1) - at) * cue.speech < 0.68) return null;
    parts.splice(src.i, 1,
      {text:src.left, at:p.at, marks:p.marks.slice(0, n)},
      {text:src.right, at, marks:p.marks.slice(n)});
  } else if (at !== next.at) {
    return null;
  }
  return {parts, translation:[{text:dst.left, at:0}, {text:dst.right, at}]};
}

function captionLayout(cue, primary, secondary) {
  if (!cue.wholeTranslation || !primary || !secondary || !(maxHeight > 0)) return cue;
  if (captionLayouts.has(cue)) return captionLayouts.get(cue);
  const pill = document.getElementById('sip-sub-pill');
  if (!pill) return cue;
  // 整句和对齐的分句都只在主字幕切点换译文。试排整镜后再恢复当前帧。
  previousTranslation = undefined;
  secondary.style.display = 'block';
  const lineHeight = parseFloat(getComputedStyle(secondary).lineHeight);
  const fits = ({parts, translation}) => lineHeight > 0 && parts.every(p => {
    renderKineticPrimary(primary, p, 1, p.at);
    const text = pickPhrase(translation, p.at).part.text;
    if (secondary.childElementCount || secondary.textContent !== text) secondary.textContent = text;
    return secondary.scrollHeight <= Math.ceil(2 * lineHeight) && pill.scrollHeight <= maxHeight;
  });
  const whole = {parts:cue.parts, translation:[{text:cue.wholeTranslation, at:0}]};
  let chosen = whole;
  if (!fits(whole)) {
    const split = pauseLayout(cue, whole.translation);
    chosen = split && fits(split) ? split : cue;
  }
  captionLayouts.set(cue, chosen);
  return chosen;
}

// ---- 双行译文 ----
// 只有原断点拆开专名、数量或留下孤立虚词、句首词时才重排。
function phraseBreak(words, split, width, gap) {
  const scale = /^(?:ten|dozen|hundred|thousand|million|billion|trillion)s?$/i;
  const unit = /^(?:%|°[CF]|[kmc]?m|m?s|[km]?g|fps|[KMGT]B|(?:kilo)?(?:grams?|met(?:er|re)s?)|(?:milli)?seconds?|minutes?|hours?)$/i;
  const initial = /^(?:(?:[A-Z]\.)+|(?:Mr|Mrs|Ms|Dr|Prof)\.)$/;
  const end = w => /[.!?…]["’”)]?$/.test(w) && !initial.test(w);
  const name = w => /^\p{Lu}[\p{L}\p{M}\d'’-]*$/u.test(w) || initial.test(w);
  const joined = i => {
    const a = words[i-1].text, b = words[i].text.replace(/[,.;:!?]$/, '');
    if (/^(?:a|an|the|of|and|or|to|for|from|in|at|by|with|per)$/i.test(a)) return true;
    if (name(a) && (name(b) || initial.test(words[i].text))) return true;
    if (i > 1 && end(words[i-2].text) && name(a)) return true;
    if (b === 'of' && scale.test(words[i+1]?.text)) return true;
    return /^[+\-−\p{Sc}]?\d+(?:[.,]\d+)*$/u.test(a) && (scale.test(b) || unit.test(b));
  };
  if (!split || !joined(split)) return 0;
  const total = words.reduce((sum, w) => sum + w.width + gap, -gap);
  let left = -gap, best = 0, cost = Infinity;
  for (let i = 1; i < words.length - 1; i++) {
    left += words[i-1].width + gap;
    if (i < 2 || joined(i)) continue;
    const right = total - left - gap, wider = Math.max(left, right);
    // 两边都要放得下，且短行至少占长行的一半。先找停顿，再比较行宽。
    if (wider > width || Math.min(left, right) * 2 < wider) continue;
    const prev = words[i-1].text;
    const rank = end(prev) || /[,;:]$/.test(prev) ? 0 : words[i].text === 'of' ? 2 : 1;
    const score = rank + Math.abs(left - right) / total;
    if (score < cost) { cost = score; best = i; }
  }
  return best;
}

function fitTranslation(el, text) {
  // 字体替换、倒序进入或主字幕切换后，先恢复浏览器自然断行。
  if (el.childElementCount) el.textContent = text;
  if (!el.firstChild || !document.createRange || !/\p{Script=Latin}/u.test(text) ||
      /[^\p{Script=Latin}\p{M}\d\p{P}\p{Sc} °+−]/u.test(text)) return;
  const parts = text.split(' ');
  if (parts.length < 4 || parts.length > 48 || parts.includes('')) return;
  const range = document.createRange(), node = el.firstChild;
  range.selectNodeContents(node);
  const rows = range.getClientRects();
  if (rows.length !== 2 || rows[1].top - rows[0].top < rows[0].height / 2) return;
  const mid = (rows[0].top + rows[1].top) / 2;
  const words = [];
  let start = 0, split = 0, gap;
  for (const word of parts) {
    range.setStart(node, start);
    range.setEnd(node, start + word.length);
    const rects = range.getClientRects();
    if (rects.length !== 1) return;
    const r = rects[0];
    if (!split && r.top > mid) split = words.length;
    else if (words.length && gap == null) gap = r.left - words.at(-1).right;
    words.push({text:word, width:r.width, right:r.right, start});
    start += word.length + 1;
  }
  if (!(gap >= 0)) return;
  const before = el.getBoundingClientRect();
  const cut = phraseBreak(words, split, before.width, gap);
  if (!cut) return;
  const at = words[cut].start;
  const pair = [text.slice(0, at - 1), text.slice(at)].map(value => {
    const span = document.createElement('span');
    span.style.cssText = 'all:unset;white-space:nowrap';
    span.textContent = value;
    return span;
  });
  // 保留原空格。禁止改变字幕框宽高、增加行数或靠缩字号容纳词组。
  el.replaceChildren(pair[0], ' ', pair[1]);
  const next = el.getBoundingClientRect();
  const [a, b] = pair.map(span => span.getBoundingClientRect());
  if (next.width !== before.width || next.height !== before.height || a.top >= b.top ||
      Math.min(a.left, b.left) < next.left - 1 || Math.max(a.right, b.right) > next.right + 1) el.textContent = text;
}

function updateHud(t) {
  const clamped = Math.max(0, Math.min(TOTAL, Number(t) || 0));
  const bar = document.getElementById('sip-progress-bar');
  if (bar && TOTAL > 0) bar.style.width = ((clamped / TOTAL) * 100).toFixed(3) + '%';
  const hud = document.getElementById('sip-sub-hud');
  if (!hud) return;
  const active = SHOW_SUBS && CUES.find(cue => clamped >= cue.startSec && clamped < cue.endSec);
  if (!active) { hud.style.opacity = '0'; return; }
  const ratio = Math.min(1, (clamped - active.startSec) / Math.max(0.1, active.speech));
  const line = document.getElementById('sip-sub-primary');
  const secondary = document.getElementById('sip-sub-secondary');
  const layout = captionLayout(active, line, secondary);
  const primary = pickPhrase(layout.parts, ratio);
  const translation = pickPhrase(layout.translation, ratio).part;
  if (!primary.part.text && !translation.text) { hud.style.opacity = '0'; return; }
  renderKineticPrimary(line, primary.part, primary.end, ratio);
  if (previousTranslation !== translation) {
    previousTranslation = translation;
    if (secondary) {
      secondary.textContent = translation.text;
      secondary.style.display = translation.text ? 'block' : 'none';
    }
    needsMeasure = true;
  }
  if (needsMeasure) {
    if (secondary && translation.text) {
      try { fitTranslation(secondary, translation.text); }
      catch { secondary.textContent = translation.text; }
    }
    const pill = document.getElementById('sip-sub-pill');
    if (pill) {
      // 同镜只有一段译文时按实际字体预留高度。逆序定位也能得到相同基线。
      const reference = !translation.text && active.translation?.find(p => p.text);
      const secondary = reference && document.getElementById('sip-sub-secondary');
      if (secondary) {
        secondary.textContent = reference.text;
        secondary.style.display = 'block';
      }
      const h = pill.scrollHeight;
      if (secondary) {
        secondary.textContent = '';
        secondary.style.display = 'none';
      }
      const scale = maxHeight > 0 && h > maxHeight ? maxHeight / h : 1;
      pill.style.marginBottom = Math.max(0, h - pill.scrollHeight) * scale + 'px';
      pill.style.transform = 'scale(' + scale + ')';
    }
    needsMeasure = false;
  }
  // 镜头直接衔接，不在每个切点上下跳动或闪黑。只使用全片末尾的余量淡出。
  const fade = Math.min(0.20, Math.max(0, TOTAL - active.startSec - active.speech));
  hud.style.opacity = String(fade > 0 ? Math.min(1, (TOTAL - clamped) / fade) : 1);
}
