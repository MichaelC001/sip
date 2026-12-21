/**
 * [INPUT]: appStore 在切换栏目之前提交位置。ArticleReader 记录滚动偏移。
 * [OUTPUT]: 同一栏目内的直接跳转区分文章或单集。记录目标在原列表的序号。提供窗口内后退、前进与最近阅读位置。新路径截断前进记录。
 * [POS]: 只在内存保存栏目、筛选值和标识。正文和节目详情仍由各自仓库读取。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { computed, signal } from "nsh";
import type { ChannelSelection, StreamModality } from "../types";
export type StreamFilter = "all" | "unread" | "bookmarked" | "transcribed" | "highlighted";
export type LinkPlatform = "all" | "youtube" | "bilibili" | "xiaoyuzhou" | "other" | "local";
export type HnSort = "default" | "points" | "comments";

export interface ForYouReadingTarget {
  kind: "deep" | "hot" | "brief";
  id: string;
  title: string;
  badge: string;
}

export interface BrowsePoint {
  channel: ChannelSelection;
  articleId: string | null;
  episodeId: string | null;
  scrollY: number;
  position?: number;
  nextUnreadId?: string;
  streamModality: StreamModality;
  streamFilter: StreamFilter;
  platform: string;
  links: LinkPlatform;
  sort: HnSort;
  briefing?: ForYouReadingTarget | null;
  search: boolean;
  query: string;
}

// 滚动不驱动导航栏重绘。离开当前栏目时才复制数值。
let lastArticle: string | null = null;
let lastY = 0;
export function noteReadingPosition(article: string | null, y: number) {
  lastArticle = article;
  lastY = Math.max(0, y);
}

export function readingPosition(article: string | null) {
  return article && article === lastArticle ? lastY : 0;
}

export type BrowseDirection = "back" | "forward";
const limit = 32;
const past = signal<BrowsePoint[]>([]);
const future = signal<BrowsePoint[]>([]);
export const backTarget = computed(() => past()[past().length - 1]?.channel);
export const forwardTarget = computed(() => future()[future().length - 1]?.channel);

function destination(ch: ChannelSelection) {
  // 同一来源重命名、同一书架换筛选、同一本书跳章不新增历史。
  switch (ch.mode) {
    case "personal": return ["personal", ch.groupName, ch.feedId];
    case "social": return ["social", ch.platform, ch.feedId];
    case "qiaomu": return ["qiaomu", ch.divider, ch.sourceId];
    case "obsidian": return ["obsidian", ch.sourceId];
    case "media": return ["media", ch.collection, ch.showId];
    case "book-reader": return ["book-reader", ch.bookId];
    case "x_bookmarks": return ["x_bookmarks", ch.folder];
    default: return [ch.mode];
  }
}

function samePage(a: ChannelSelection, b: ChannelSelection) {
  if (a.mode !== b.mode) return false;
  const fields = destination(b);
  return destination(a).every((value, i) => value === fields[i]);
}

function samePoint(a: BrowsePoint, b: BrowsePoint) {
  return samePage(a.channel, b.channel) && a.articleId === b.articleId && a.episodeId === b.episodeId &&
    sameFilters(a, b);
}

export function sameFilters(a: BrowsePoint, b: BrowsePoint) {
  return a.streamModality === b.streamModality && a.query === b.query && a.streamFilter === b.streamFilter &&
    a.platform === b.platform && a.links === b.links && a.sort === b.sort;
}

function append(points: BrowsePoint[], point: BrowsePoint) {
  const last = points[points.length - 1];
  const end = last && samePoint(last, point) ? points.length - 1 : points.length;
  return [...points.slice(Math.max(0, end - limit + 1), end), point];
}

export function recordDeparture(point: BrowsePoint, next: ChannelSelection, targetId?: string) {
  if (next.mode === "settings" || point.channel.mode === "settings") return;
  if (samePage(point.channel, next) && (!targetId || targetId === (point.articleId ?? point.episodeId))) return;
  if ("fromWalk" in point.channel && point.channel.fromWalk) return;
  past.update(list => append(list, point));
  if (future().length) future.set([]);
}

export function moveInHistory(direction: BrowseDirection, here: BrowsePoint) {
  const [from, to] = direction === "back" ? [past, future] : [future, past];
  const list = from();
  let index = list.length - 1;
  while (index >= 0 && samePoint(here, list[index])) index--;
  if (list.length) from.set(list.slice(0, Math.max(0, index)));
  if (index < 0) return;
  to.update(entries => append(entries, here));
  return list[index];
}
