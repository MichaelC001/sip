/**
 * [INPUT]: depends on expect, test from "nsh/test", bookServer from ../src/store/bookStore, and rewriteVaultAssetUrl, resolveSocialMediaUrl, extractArticleThumbnail, extractHtmlImageUrls from ../src/utils/socialMeta
 * [OUTPUT]: verifies stale /vault-asset URL rewriting (including video suffix and literal + preservation) and Markdown thumbnail extraction for local clippings
 * [POS]: Automated regression suite for Web Clippings thumbnails and local video URL healing across Sip restarts
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { expect, test } from "nsh/test";
import { bookServer } from "../src/store/bookStore";
import type { RssArticle } from "../src/types";
import {
  extractArticleThumbnail,
  extractHtmlImageUrls,
  resolveSocialMediaUrl,
  rewriteVaultAssetUrl,
} from "../src/utils/socialMeta";

function makeObsidianArticle(overrides: Partial<RssArticle> = {}): RssArticle {
  return {
    id: "obsdoc:test-1",
    sourceId: "obs:clips",
    sourceName: "网页剪藏",
    origin: "obsidian",
    title: "Test Clip",
    summary: "Summary",
    link: "https://x.com/vista8/status/123456",
    publishedTs: 1000,
    isRead: false,
    isBookmarked: false,
    hasRewrite: false,
    hasTranslation: false,
    ...overrides,
  };
}

test("rewriteVaultAssetUrl heals stale loopback port/token and preserves literal plus signs", () => {
  const prev = bookServer();
  bookServer.set({
    token: "fresh_tok",
    baseUrl: "http://127.0.0.1:54321",
    engineUrl: "http://127.0.0.1:54321/engine/index.html?token=fresh_tok",
  });
  try {
    const staleImg = "http://127.0.0.1:12345/vault-asset?path=%2Ftmp%2Fa%2Bb.jpg&token=old_tok";
    const expectedImg =
      "http://127.0.0.1:54321/vault-asset?path=%2Ftmp%2Fa%2Bb.jpg&token=fresh_tok";
    expect(rewriteVaultAssetUrl(staleImg)).toBe(expectedImg);
    expect(resolveSocialMediaUrl(staleImg, "image")).toBe(expectedImg);

    const staleVideo =
      "http://127.0.0.1:12345/vault-asset/video-01.mp4?path=%2Ftmp%2Fclip%2Fvideo-01.mp4&token=old_tok";
    const expectedVideo =
      "http://127.0.0.1:54321/vault-asset/video-01.mp4?path=%2Ftmp%2Fclip%2Fvideo-01.mp4&token=fresh_tok";
    expect(rewriteVaultAssetUrl(staleVideo)).toBe(expectedVideo);
    expect(resolveSocialMediaUrl(staleVideo, "video")).toBe(expectedVideo);

    const art = makeObsidianArticle({
      image: staleImg,
      videoUrl: staleVideo,
    });
    const thumb = extractArticleThumbnail(art, null);
    expect(thumb).toEqual({
      url: expectedImg,
      kind: "video",
      extraCount: 0,
    });
  } finally {
    bookServer.set(prev);
  }
});

test("extractHtmlImageUrls falls back to Markdown image syntax when no img tags exist", () => {
  const md = "Intro\n\n![cover](http://127.0.0.1:12345/vault-asset?path=%2Ftmp%2Fcover.png&token=old)\n";
  expect(extractHtmlImageUrls(md)).toEqual([
    "http://127.0.0.1:12345/vault-asset?path=%2Ftmp%2Fcover.png&token=old",
  ]);
});
