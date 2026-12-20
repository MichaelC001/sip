/**
 * [INPUT]: depends on expect, test from "nsh/test", RssArticle from ../src/types, socialMeta (looksLikeBinaryGarbage, extractArticleSocialPlainText), articleFulltext (shouldAcceptFulltextReplacement), and hnSummaryStream (parsePartialHnSummaryStream)
 * [OUTPUT]: verifies JPEG/binary garbage guards and progressive HN V2 JSON stream parsing
 * [POS]: Regression test suite for list garbled-text fix and HN 讨论速读 V2 streaming UX
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { expect, test } from "nsh/test";
import type { RssArticle } from "../src/types";
import { shouldAcceptFulltextReplacement } from "../src/utils/articleFulltext";
import { parsePartialHnSummaryStream } from "../src/utils/hnSummaryStream";
import { extractArticleSocialPlainText, looksLikeBinaryGarbage } from "../src/utils/socialMeta";

function makeArticle(overrides: Partial<RssArticle>): RssArticle {
  return {
    id: "social:test:hn:50975635",
    sourceId: "social:test",
    sourceName: "Hacker News",
    origin: "social",
    title: "Cloudflare blocks users who try to avoid being fingerprinted",
    summary: "",
    link: "https://lemmy.ml/pictrs/image/demo.jpeg",
    publishedTs: 1_700_000_000_000,
    isRead: false,
    isBookmarked: false,
    hasRewrite: false,
    hasTranslation: false,
    labels: [],
    triageStatus: "",
    readingMinutes: 1,
    highlightCount: 0,
    ...overrides,
  };
}

test("looksLikeBinaryGarbage catches JPEG UTF-8 lossy soup and spares normal text", () => {
  const jpegSoup =
    '<div id="readability-page-1" class="page">\ufffd\ufffd\ufffd\ufffdC\x01\x01\x01\x01\x01\x01\x01\x01\x01\x01\ufffd\ufffd\x11\x08\x03\ufffd\x03\ufffd\x03\x01"\x02\x11\x01';
  expect(looksLikeBinaryGarbage(jpegSoup)).toBe(true);
  expect(looksLikeBinaryGarbage("Cloudflare blocks users who try to avoid being fingerprinted")).toBe(false);
  expect(looksLikeBinaryGarbage("使用加固化的 LibreWolf 用户在 Turnstile 上被拦下。")).toBe(false);
  expect(looksLikeBinaryGarbage("")).toBe(false);
});

test("extractArticleSocialPlainText returns empty string for corrupted JPEG contentHtml", () => {
  const art = makeArticle({
    summary: "",
    contentHtml:
      '<div id="readability-page-1" class="page">\ufffd\ufffd\ufffd\ufffdC\x01\x01\x01\x01\x01\x01\x01\x01k!"1Aq #2Qa\ufffd\ufffd3BSr\ufffd$4Xx\ufffd',
  });
  expect(extractArticleSocialPlainText(art, false)).toBe("");
});

test("shouldAcceptFulltextReplacement rejects garbage HTML and accepts direct-image replacements", () => {
  const garbage = "\ufffd\ufffd\ufffd\ufffd\x01\x01\x01\x01\x01\x01\x01\x01";
  expect(shouldAcceptFulltextReplacement("", garbage, true)).toBe(false);
  expect(
    shouldAcceptFulltextReplacement(
      garbage,
      '<figure><img src="https://lemmy.ml/pictrs/image/demo.jpeg" alt="demo.jpeg" /></figure>',
      false
    )
  ).toBe(true);
  expect(
    shouldAcceptFulltextReplacement(
      null,
      '<figure><img src="https://lemmy.ml/pictrs/image/demo.jpeg" alt="demo.jpeg" /></figure>',
      false
    )
  ).toBe(true);
});

test("parsePartialHnSummaryStream extracts completed fields from incomplete JSON", () => {
  const partial =
    '{"title":"Cloudflare 拦截抗指纹浏览器","mood":"争议撕裂","verdict":"**随机指纹**反成可疑信号，评论区争论隐私与反爬边界。","factCheck":null,"highlights":["放行 WebGL 可通过 Turnstile","攻击方已转为伪装正常指纹","未闭合的第三条';
  const parsed = parsePartialHnSummaryStream(partial);
  expect(parsed.mood).toBe("争议撕裂");
  expect(parsed.verdict).toBe("**随机指纹**反成可疑信号，评论区争论隐私与反爬边界。");
  expect(parsed.factCheck).toBeUndefined();
  expect(parsed.highlights).toEqual([
    "放行 WebGL 可通过 Turnstile",
    "攻击方已转为伪装正常指纹",
  ]);
  expect(parsed.topicHeadings).toEqual([]);

  const withTopics =
    partial + '"],"topics":[{"heading":"随机化为何更独特","summary":"正文","authors":["alice"]},{"heading":"抓取对抗的新常态"';
  const parsed2 = parsePartialHnSummaryStream(withTopics);
  expect(parsed2.topicHeadings).toEqual(["随机化为何更独特", "抓取对抗的新常态"]);
});

test("parsePartialHnSummaryStream streams unclosed bodyMd prose safely", () => {
  const streaming =
    '{"title":"测试标题","mood":"争议较大","verdict":"一句话结论。","factCheck":null,"bodyMd":"## 为何误杀\\n\\n运维 @alice 说“确实如此”，第二段正在写\\';
  const parsed = parsePartialHnSummaryStream(streaming);
  expect(parsed.mood).toBe("争议较大");
  expect(parsed.verdict).toBe("一句话结论。");
  expect(parsed.bodyMd).toBe("## 为何误杀\n\n运维 @alice 说“确实如此”，第二段正在写");

  const trailingUnicode =
    '{"mood":"理性科普","verdict":"结论","bodyMd":"正在输入字符 \\u4e';
  const parsed2 = parsePartialHnSummaryStream(trailingUnicode);
  expect(parsed2.bodyMd).toBe("正在输入字符");
});
