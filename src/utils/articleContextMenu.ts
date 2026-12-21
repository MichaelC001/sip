/**
 * [INPUT]: revealFileLabel 按系统显示文件位置。depends on MenuItem from "nsh/desktop", ChannelSelection and RssArticle from "../types"
 * [OUTPUT]: exports shouldShowRecommendationMenu and buildArticleContextMenu (4-group best-practice article context menu with native SF Symbols, clean separators, origin-aware options, and bottom-isolated destructive delete)
 * [POS]: Single source of truth for article right-click context menus across StreamList and SocialStreamView
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { revealFileLabel } from "./desktopFiles";
import type { MenuItem } from "nsh/desktop";
import type { ChannelSelection, RssArticle } from "../types";

export interface BuildArticleContextMenuOptions {
  activeChannelMode: ChannelSelection["mode"];
  isMac: boolean;
  canRetranslateTitle: boolean;
  onToggleRead: () => void;
  onToggleBookmark: () => void;
  onOpenExternal: () => void;
  onCopyLink: () => void;
  onRevealFile: () => void;
  onRetranslateTitle: () => void;
  onStartEpub: () => void;
  onMoreLike: () => void;
  onNotInterested: () => void;
  onMuteSource: () => void;
  onOpenXSettings: () => void;
  onDelete: () => void;
}

export function shouldShowRecommendationMenu(
  art: Pick<RssArticle, "origin">,
  activeChannelMode: ChannelSelection["mode"]
): boolean {
  if (art.origin === "obsidian" || art.origin === "x_bookmark") return false;
  if (activeChannelMode === "bookmarks" || activeChannelMode === "obsidian") return false;
  return true;
}

function joinGroups(groups: MenuItem[][]): MenuItem[] {
  const nonEmpty = groups.filter((g) => g.length > 0);
  const out: MenuItem[] = [];
  for (let i = 0; i < nonEmpty.length; i += 1) {
    if (i > 0) out.push({ type: "separator" });
    out.push(...nonEmpty[i]);
  }
  return out;
}

export function buildArticleContextMenu(
  art: RssArticle,
  opts: BuildArticleContextMenuOptions
): MenuItem[] {
  const isXBookmark = art.origin === "x_bookmark";
  const isLocalFile = art.origin === "obsidian" && Boolean(art.localPath);

  // Group 1: Reading State (highest frequency)
  const readingGroup: MenuItem[] = [
    {
      label: art.isRead ? "标为未读" : "标为已读",
      symbol: art.isRead ? "circle" : "checkmark.circle",
      onSelect: opts.onToggleRead,
    },
  ];
  if (!isXBookmark) {
    readingGroup.push({
      label: art.isBookmarked ? "取消收藏" : "收藏",
      symbol: art.isBookmarked ? "bookmark.slash" : "bookmark",
      onSelect: opts.onToggleBookmark,
    });
  }

  // Group 2: Source Link & Local File Location
  const locationGroup: MenuItem[] = [];
  if (art.link) {
    locationGroup.push(
      {
        label: isXBookmark ? "在 X 查看原帖" : "在浏览器打开原文",
        symbol: "safari",
        onSelect: opts.onOpenExternal,
      },
      {
        label: "复制链接",
        symbol: "link",
        onSelect: opts.onCopyLink,
      }
    );
  }
  if (isLocalFile) {
    locationGroup.push({
      label: revealFileLabel(opts.isMac),
      symbol: "folder",
      onSelect: opts.onRevealFile,
    });
  }

  // Group 3: Tools & Preferences
  const toolGroup: MenuItem[] = [];
  if (opts.canRetranslateTitle) {
    toolGroup.push({
      label: "重新翻译标题",
      symbol: "character.book.closed",
      onSelect: opts.onRetranslateTitle,
    });
  }
  toolGroup.push({
    label: "制作电子书（EPUB）…",
    symbol: "book",
    onSelect: opts.onStartEpub,
  });
  if (shouldShowRecommendationMenu(art, opts.activeChannelMode)) {
    const sourceLabel = art.sourceName?.trim() || "该来源";
    toolGroup.push({
      label: "推荐偏好",
      symbol: "hand.thumbsup",
      submenu: [
        {
          label: "多看这类内容",
          symbol: "hand.thumbsup",
          onSelect: opts.onMoreLike,
        },
        {
          label: "少看这类内容",
          symbol: "hand.thumbsdown",
          onSelect: opts.onNotInterested,
        },
        { type: "separator" },
        {
          label: `暂不看「${sourceLabel}」`,
          symbol: "eye.slash",
          onSelect: opts.onMuteSource,
        },
      ],
    });
  }
  if (isXBookmark) {
    toolGroup.push({
      label: "X 书签同步设置…",
      symbol: "gearshape",
      onSelect: opts.onOpenXSettings,
    });
  }

  // Group 4: Destructive Delete (always isolated at bottom)
  const deleteGroup: MenuItem[] = [
    {
      label: isXBookmark
        ? "移除 / 取消 X 书签…"
        : art.origin === "obsidian"
          ? "删除文章…"
          : "删除",
      symbol: "trash",
      destructive: true,
      onSelect: opts.onDelete,
    },
  ];

  return joinGroups([readingGroup, locationGroup, toolGroup, deleteGroup]);
}
