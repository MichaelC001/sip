/**
 * [INPUT]: 合成网页、原文定位、清理与剪藏导出。
 * [OUTPUT]: 验证重复选文、路径大小写、保留链接、译文与原文隔离。
 * [POS]: 浏览器真实交互回归的快速补充。只用内存 DOM。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import test from "node:test";
import assert from "node:assert/strict";
import { parseHTML } from "linkedom";
import { buildCleanBilingualHtml, extractReadingContext } from "../src/lib/bilingualExporter.ts";
import { findQuoteRangeInText, extractSentenceAround } from "../src/lib/selectionAnchor.ts";
import { makeHighlightExternalId } from "../src/lib/selectionPopover.ts";

function fixture() {
  const { window, document } = parseHTML(
    '<html><head><title>Reading Notes</title><meta name="author" content="Ada"/></head><body>' +
    '<aside><article>Recent news</article></aside><main>' +
    '<article>Preview</article><article><header><h1>The claim</h1></header>' +
    '<p data-sip-translated="yes" data-sip-ready="1"><span class="sip-ext-orig">An <a href="../source">original</a> sentence.</span>' +
    '<span class="sip-ext-tr">一个译文。</span></p>' +
    '<p>The evidence.<span class="sip-ext-tr" data-sip-error="1"><button>重试本段</button></span></p>' +
    '<img data-src="/figure.jpg" alt="A chart"><div class="sip-ext-root">悬浮提示</div>' +
    '<nav>Comments</nav><button hidden>Sign in</button></article></main></body></html>',
  );
  Object.assign(globalThis, { window, document, location: new URL("https://reading.example.org/docs/item"), NodeFilter: { SHOW_TEXT: 4 } });
  return document;
}

test("第二处相同引文保留原文的精确范围，空格和正则标点不破坏定位", () => {
  const quote = "change (A+B)?";
  const raw = "First change (A+B)? No. Then change \n  (A+B)? Yes.";
  const hit = findQuoteRangeInText(raw, quote, "Then ", " Yes.")!;
  assert.equal(hit.start, raw.lastIndexOf("change"));
  assert.equal(raw.slice(hit.start, hit.end), "change \n  (A+B)?");
  assert.equal(extractSentenceAround(raw, hit.start, hit.end), "Then change (A+B)? Yes.");
  assert.equal(findQuoteRangeInText(raw, "     "), null);
  assert.equal(findQuoteRangeInText(raw, "moved"), null);
});

test("划线编号忽略网页锚点，同时区分不同段落、大小写路径和字幕时间", () => {
  const url = "https://example.org/Topic";
  const id = makeHighlightExternalId(url, "in  context", "the ", " today");
  assert.equal(id, makeHighlightExternalId(url + "#two", "in context", "the ", " today"));
  assert.notEqual(id, makeHighlightExternalId(url.toLowerCase(), "in context", "the ", " today"));
  assert.notEqual(id, makeHighlightExternalId(url, "in context", "a ", " today"));
  assert.notEqual(makeHighlightExternalId(url, "same", "", "", 0), makeHighlightExternalId(url, "same", "", "", 13));
});

test("仅译文模式也只剪藏原文，保留链接与延迟图片，不改动阅读现场", () => {
  const doc = fixture();
  const before = doc.body.innerHTML;
  const saved = buildCleanBilingualHtml("original");
  assert.equal(saved.author, "Ada");
  assert.equal(saved.title, "Reading Notes");
  assert.match(saved.html, /https:\/\/reading.example.org\/source/);
  assert.match(saved.html, /src="https:\/\/reading.example.org\/figure.jpg"/);
  assert.doesNotMatch(saved.html, /译文|重试|悬浮|sip-ext|data-sip|Comments|Recent news|Preview/);
  const bilingual = buildCleanBilingualHtml();
  assert.match(bilingual.html, /一个译文/);
  assert.doesNotMatch(bilingual.html, /重试|悬浮/);
  assert.equal(doc.body.innerHTML, before);
});

test("伴读只取当前文章原文，保留行内链接文字和上下文，独立限制长度", () => {
  fixture();
  const context = extractReadingContext();
  assert.match(context, /An original sentence\./);
  assert.match(context, /The evidence\./);
  assert.doesNotMatch(context, /译文|重试|悬浮|Comments|Recent news|Sign in/);
  assert.ok(extractReadingContext(9).length <= 9);
});
