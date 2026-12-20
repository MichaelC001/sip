/**
 * [INPUT]: depends on expect, test from "nsh/test", MenuItem from "nsh/desktop", RssArticle from "../src/types", and buildArticleContextMenu / shouldShowRecommendationMenu from "../src/utils/articleContextMenu"
 * [OUTPUT]: verifies 4-group best-practice article context menu across local web clips, RSS feeds, saved view, and X bookmarks, including separator hygiene and bottom-isolated destructive delete
 * [POS]: Unit test suite for unified article right-click context menus
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { expect, test } from "nsh/test";
import type { MenuItem } from "nsh/desktop";
import type { RssArticle } from "../src/types";
import {
  buildArticleContextMenu,
  shouldShowRecommendationMenu,
} from "../src/utils/articleContextMenu";

function makeArticle(overrides: Partial<RssArticle>): RssArticle {
  return {
    id: "art-1",
    sourceId: "src-1",
    sourceName: "示例来源",
    origin: "personal",
    title: "Example Article Title",
    summary: "Summary",
    link: "https://example.com/post",
    publishedTs: 1700000000000,
    isRead: false,
    isBookmarked: false,
    hasRewrite: false,
    hasTranslation: false,
    ...overrides,
  };
}

function makeOpts(overrides: Partial<Parameters<typeof buildArticleContextMenu>[1]> = {}) {
  return {
    activeChannelMode: "personal" as const,
    isMac: true,
    canRetranslateTitle: false,
    onToggleRead: () => {},
    onToggleBookmark: () => {},
    onOpenExternal: () => {},
    onCopyLink: () => {},
    onRevealFile: () => {},
    onRetranslateTitle: () => {},
    onStartEpub: () => {},
    onMoreLike: () => {},
    onNotInterested: () => {},
    onMuteSource: () => {},
    onOpenXSettings: () => {},
    onDelete: () => {},
    ...overrides,
  };
}

function isSeparator(item: MenuItem): boolean {
  return "type" in item && item.type === "separator";
}

function assertCleanSeparators(items: MenuItem[]) {
  expect(items.length).toBeGreaterThan(0);
  expect(isSeparator(items[0])).toBe(false);
  expect(isSeparator(items[items.length - 1])).toBe(false);
  for (let i = 1; i < items.length; i += 1) {
    expect(isSeparator(items[i - 1]) && isSeparator(items[i])).toBe(false);
  }
}

function labelsOf(items: MenuItem[]): string[] {
  return items
    .filter((it): it is Exclude<MenuItem, { type: "separator" }> => !("type" in it))
    .map((it) => it.label ?? "");
}

test("local web clip (obsidian) hides recommendation noise, shows reveal file, and isolates delete at bottom", () => {
  const art = makeArticle({
    origin: "obsidian",
    sourceName: "网页剪藏",
    localPath: "/Users/demo/Clips/example.md",
  });
  expect(shouldShowRecommendationMenu(art, "obsidian")).toBe(false);

  const items = buildArticleContextMenu(art, makeOpts({ activeChannelMode: "obsidian" }));
  assertCleanSeparators(items);
  const labels = labelsOf(items);
  expect(labels).toContain("标为已读");
  expect(labels).toContain("收藏");
  expect(labels).toContain("在浏览器打开原文");
  expect(labels).toContain("复制链接");
  expect(labels).toContain("在访达中显示文件");
  expect(labels).toContain("制作电子书（EPUB）…");
  expect(labels).not.toContain("推荐偏好");
  expect(labels[labels.length - 1]).toBe("删除文章…");

  const last = items[items.length - 1];
  expect("destructive" in last && last.destructive === true).toBe(true);
});

test("RSS article in feed stream includes recommendation submenu and delete at bottom", () => {
  const art = makeArticle({ origin: "personal", isRead: true, isBookmarked: true });
  expect(shouldShowRecommendationMenu(art, "personal")).toBe(true);

  const items = buildArticleContextMenu(
    art,
    makeOpts({ activeChannelMode: "personal", canRetranslateTitle: true })
  );
  assertCleanSeparators(items);
  const labels = labelsOf(items);
  expect(labels).toContain("标为未读");
  expect(labels).toContain("取消收藏");
  expect(labels).toContain("重新翻译标题");
  expect(labels).toContain("推荐偏好");
  expect(labels[labels.length - 1]).toBe("删除");
});

test("saved (bookmarks) view suppresses recommendation submenu while keeping delete", () => {
  const art = makeArticle({ origin: "qiaomu", isBookmarked: true });
  expect(shouldShowRecommendationMenu(art, "bookmarks")).toBe(false);

  const items = buildArticleContextMenu(art, makeOpts({ activeChannelMode: "bookmarks" }));
  assertCleanSeparators(items);
  const labels = labelsOf(items);
  expect(labels).toContain("取消收藏");
  expect(labels).not.toContain("推荐偏好");
  expect(labels[labels.length - 1]).toBe("删除");
});

test("x_bookmark omits bookmark and recommendation menus and isolates X delete at bottom", () => {
  const art = makeArticle({ origin: "x_bookmark", link: "https://x.com/user/status/123" });
  expect(shouldShowRecommendationMenu(art, "bookmarks")).toBe(false);

  const items = buildArticleContextMenu(art, makeOpts({ activeChannelMode: "bookmarks" }));
  assertCleanSeparators(items);
  const labels = labelsOf(items);
  expect(labels).not.toContain("收藏");
  expect(labels).not.toContain("取消收藏");
  expect(labels).not.toContain("推荐偏好");
  expect(labels).toContain("在 X 查看原帖");
  expect(labels).toContain("复制链接");
  expect(labels).toContain("X 书签同步设置…");
  expect(labels[labels.length - 1]).toBe("移除 / 取消 X 书签…");
});
