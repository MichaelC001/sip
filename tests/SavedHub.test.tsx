/**
 * [INPUT]: ReaderScale 挂载 SipShell。sipApi 替身控制 appStore 和 saved 的读写顺序。
 * [OUTPUT]: 验证剪藏总数与 X 书签异步刷新。验证预览、收藏、取消、删除与撤销的数字。覆盖本地重扫、云同步、跨页筛选、切集和迟到响应。
 * [POS]: 从播放器、阅读器和侧栏验收同一份站内收藏。X 书签单独计数。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import type { Signal } from "nsh";
import { expect, open, test } from "nsh/test";
import { sipApi } from "../src/api/client";
import {
  activeArticle, activeChannel, activeEpisodeDetail, allLabels, articleChat, articleError, articleLoading, articles,
  articleVersion, canLoadRemoteHistory, deleteArticleById, deleteMediaEpisodeById, dismissToast, episodeLoading,
  ensureEpisodeTranscript, episodes, flushActiveReadTracker, highlights, highlightsLoading, loadCurrentStream,
  loadOlderEpisodes, moreArticles, moreEpisodes, obsidianSources, openArticle,
  openEpisode, openPreviewArticle, pagingArticles, pagingEpisodes, personalFeeds, previewSession, readerReturnStack,
  reloadAfterCloudSync, remoteHistoryExhausted, rescanObsidianSource, restoreDeletedArticle, restoreTranscript, saveArticleMeta,
  searchQuery, selectedArticleId, selectedEpisodeId, streamError, streamFilter, streamLoading, streamModality,
  toggleArticleBookmark, toggleArticleRead, toggleEpisodeFavorite, unmountObsidianSource, vaultRevision, visibleArticles, visibleEpisodes,
} from "../src/store/appStore";
import { refreshXStatus, xBookmarkCount, xStatus, xFolders } from "../src/store/xBookmarks";
import { lastSavedTab, readSavedPage, refreshSavedCounts, savedCounts } from "../src/store/saved";
import { clearPrefetchCache, getPrefetchedArticle, setPrefetchedArticle } from "../src/utils/articlePrefetch";
import type { MediaEpisode, ObsidianSource, RssArticle, XBookmarksStatus } from "../src/types";

const sidebar = "id:sidebar-saved-btn";
const mediaTab = "id:saved-tab-media";
const articleTab = "id:saved-tab-bookmarks";
const xTab = "id:saved-tab-x-bookmarks";
const favorite = "id:media-favorite-btn";
const bookmark = "id:article-bookmark";
const video = "id:stream-episode-ep-120";
const article = "id:stream-article-article-0";
const count = (button: string, n: number) => button + " >> text:" + n;
const reader = (saved = "video") => open("./ReaderScale.tsx", {
  clock: {}, locale: "zh-CN", platform: "macos", width: 1380, height: 860,
  storage: { "audit.size": "12", "audit.group": "audio", "audit.saved": saved },
});

test("播放器收藏视频后直接进入音视频收藏，取消文章和视频时列表与数字同步", async () => {
  using app = await reader();
  await app.waitFor(bookmark);
  await app.waitFor(count("id:sidebar-clips-btn", 11));
  await app.press(bookmark);
  await app.waitFor(count(sidebar, 1));
  await app.press("text:我的频道");
  await app.waitFor(favorite);
  await app.waitUntil(() => app.accessibility(video)?.selected === true);
  await app.press(favorite);
  await app.waitFor(count(sidebar, 2));
  expect(app.accessibility(favorite)?.selected).toBe(true);
  await app.press(sidebar);
  await app.waitFor(count(mediaTab, 1));
  await app.waitFor(count(articleTab, 1));
  await app.waitFor(count(xTab, 9));
  await app.waitFor(video);
  expect(app.shows("id:stream-episode-ep-121")).toBe(false);
  expect(app.shows("id:stream-episode-ep-0")).toBe(false);

  await app.press(articleTab);
  await app.waitFor(article);
  await app.waitUntil(() => app.accessibility(bookmark)?.selected === true);
  await app.press(bookmark);
  await app.waitFor(count(articleTab, 0));
  await app.waitFor(count(sidebar, 1));
  expect(app.shows(article)).toBe(false);

  await app.press(mediaTab);
  await app.waitFor(video);
  await app.waitUntil(() => app.accessibility(favorite)?.selected === true);
  await app.press(favorite);
  await app.waitFor(count(mediaTab, 0));
  await app.waitUntil(() => !app.shows(video));
  expect(app.shows(sidebar + "-count")).toBe(false);
  expect(app.shows(count(xTab, 9))).toBe(true);
  expect(app.shows(count("id:sidebar-clips-btn", 11))).toBe(true);
});

test("关闭 X 书签仍可检索首屏之外的已收藏播客，分类数字始终统计全部收藏", async () => {
  using app = await reader("paged");
  await app.waitFor(count(sidebar, 85));
  await app.press(sidebar);
  await app.waitFor(count(mediaTab, 85));
  expect(app.shows(xTab)).toBe(false);
  await app.press(mediaTab);
  await app.waitFor(video);
  await app.press("id:stream-search-toggle");
  const input = "id:stream-search-input";
  await app.waitFor(input);
  await app.type(input, "85");
  await app.submit(input);
  const podcast = "id:stream-episode-ep-204";
  await app.waitFor(podcast);
  expect(app.shows(video)).toBe(false);
  expect(app.shows(count(mediaTab, 85))).toBe(true);
  await app.press(podcast);
  await app.waitUntil(() => app.accessibility(podcast)?.selected === true);
  await app.waitUntil(() => app.accessibility(favorite)?.selected === true);
  await app.press(favorite);
  await app.waitFor(count(sidebar, 84));
  await app.waitFor(count(mediaTab, 84));
  expect(app.shows(podcast)).toBe(false);
});

test("在仅收藏筛选中按 S 取消文章收藏，当前行立即移除", async () => {
  using app = await reader();
  await app.waitFor(bookmark);
  await app.keyboard.press("s");
  await app.waitFor(count(sidebar, 1));
  await app.press("id:stream-filter-btn");
  await app.press("id:stream-filter-bookmarked");
  await app.waitUntil(() => !app.shows("id:stream-article-article-1"));
  expect(app.shows(article)).toBe(true);
  await app.keyboard.press("s");
  await app.waitUntil(() => !app.shows(article));
  expect(app.shows(sidebar + "-count")).toBe(false);
});

// ---- 隔离窗口之外的状态和接口 ----
function snapshot<T>(state: Signal<T>) {
  const value = state();
  return () => state.set(value);
}

function isolated(run: () => Promise<void>) {
  return async () => {
    const api = { ...sipApi };
    const reset = [
      snapshot(xBookmarkCount), snapshot(xStatus), snapshot(xFolders),
      snapshot(activeChannel), snapshot(allLabels), snapshot(streamFilter), snapshot(streamModality), snapshot(searchQuery),
      snapshot(streamError), snapshot(streamLoading), snapshot(lastSavedTab), snapshot(savedCounts),
      snapshot(articles), snapshot(moreArticles), snapshot(pagingArticles), snapshot(activeArticle),
      snapshot(articleChat), snapshot(articleLoading), snapshot(articleError), snapshot(articleVersion),
      snapshot(selectedArticleId), snapshot(previewSession), snapshot(readerReturnStack), snapshot(personalFeeds),
      snapshot(obsidianSources), snapshot(vaultRevision), snapshot(highlights), snapshot(highlightsLoading),
      snapshot(episodes), snapshot(moreEpisodes), snapshot(pagingEpisodes), snapshot(activeEpisodeDetail),
      snapshot(episodeLoading), snapshot(selectedEpisodeId), snapshot(canLoadRemoteHistory), snapshot(remoteHistoryExhausted),
    ];
    try {
      sipApi.recordBehaviorEvent = async () => ({ ok: true });
      sipApi.recordLearningHeartbeat = async () => ({ ok: true });
      streamFilter.set("all");
      streamModality.set("all");
      previewSession.set(null);
      searchQuery.set("");
      savedCounts.set({ articles: 0, episodes: 0 });
      await run();
    } finally {
      dismissToast();
      flushActiveReadTracker();
      clearPrefetchCache();
      Object.assign(sipApi, api);
      for (const restore of reset) restore();
    }
  };
}

function gate() {
  let release!: () => void;
  const wait = new Promise<void>(resolve => { release = resolve; });
  return { wait, release };
}

function makeEpisode(id: string, isFavorite = false): MediaEpisode {
  return { id, title: "播客 " + id, showId: "podcast", guid: id, progress: 0, hasTranscript: false, deep: false, isFavorite };
}

function makeArticle(id: string, publishedTs: number, isBookmarked = false): RssArticle {
  return {
    id, sourceId: "feed", sourceName: "阅读", origin: "personal", title: "文章 " + id, summary: "摘要",
    link: "", publishedTs, contentHtml: "<p>完整正文</p>", isRead: true, isBookmarked,
    hasRewrite: false, hasTranslation: false,
  };
}

test("单集写入失败能重试，连点后切集只写一次且不改变新集状态", isolated(async () => {
  const first = makeEpisode("1");
  const second = makeEpisode("2");
  const write = gate();
  const page = gate();
  const writes: string[] = [];
  episodes.set([first, second]);
  selectedEpisodeId.set(first.id);
  activeEpisodeDetail.set({ episode: first, chat: [], isFavorite: false });
  savedCounts.set({ articles: 3, episodes: 0 });
  let persisted = false;
  sipApi.getSavedCounts = async () => ({ articles: 3, episodes: Number(persisted) });
  sipApi.setEpisodeFavorite = async () => { throw Error("模拟写入失败"); };
  await toggleEpisodeFavorite();
  expect(activeEpisodeDetail()?.isFavorite).toBe(false);
  expect(savedCounts().episodes).toBe(0);

  sipApi.setEpisodeFavorite = async (id, favorite) => {
    writes.push(id);
    await write.wait;
    persisted = favorite;
    return { ok: true, isFavorite: favorite };
  };
  const loading = readSavedPage("episodes", async () => {
    const ids = persisted ? [first.id] : [];
    await page.wait;
    return ids;
  });
  const firstClick = toggleEpisodeFavorite();
  const repeatClick = toggleEpisodeFavorite();
  selectedEpisodeId.set(second.id);
  activeEpisodeDetail.set({ episode: second, chat: [], isFavorite: false });
  write.release();
  await Promise.all([firstClick, repeatClick]);
  page.release();
  expect(await loading).toEqual([first.id]);
  expect(writes).toEqual([first.id]);
  expect(activeEpisodeDetail()?.isFavorite).toBe(false);
  expect(episodes().find(e => e.id === first.id)?.isFavorite).toBe(true);
  expect(savedCounts()).toEqual({ articles: 3, episodes: 1 });
}));

test("先发出的收藏计数迟到时不能覆盖新数字", isolated(async () => {
  const slow = gate();
  sipApi.getSavedCounts = async () => {
    await slow.wait;
    return { articles: 4, episodes: 0 };
  };
  const old = refreshSavedCounts();
  sipApi.getSavedCounts = async () => ({ articles: 4, episodes: 1 });
  const current = refreshSavedCounts();
  slow.release();
  await Promise.all([old, current]);
  expect(savedCounts()).toEqual({ articles: 4, episodes: 1 });
}));

test("未订阅预览中保存后切文再打开，旧菜单也能取消且预取副本同步", isolated(async () => {
  const item = makeArticle("1", 1);
  const other = makeArticle("2", 2);
  let saved = false;
  const changes: boolean[] = [];
  sipApi.getSavedCounts = async () => ({ articles: Number(saved), episodes: 2 });
  sipApi.setArticleBookmark = async (id, value) => {
    if (id !== item.id) throw Error("写入对象错误");
    changes.push(value);
    saved = value;
    return { ok: true };
  };
  await refreshSavedCounts();
  setPrefetchedArticle(item, []);
  await openPreviewArticle(item, [item, other], "试读", "test:preview");
  for (const next of [true, false]) {
    // 菜单保留初次渲染的引用，第二次操作应读取当前状态。
    await toggleArticleBookmark(item);
    await openArticle(other.id);
    expect(activeArticle()?.isBookmarked).toBe(false);
    await openArticle(item.id);
    expect(activeArticle()?.isBookmarked).toBe(next);
    expect(articles()[0].isBookmarked).toBe(next);
    expect(getPrefetchedArticle(item.id)?.article.isBookmarked).toBe(next);
    expect(savedCounts()).toEqual({ articles: Number(next), episodes: 2 });
  }
  expect(changes).toEqual([true, false]);
}));

test("保存标签的响应迟到，不能把刚取消的文章重新标成收藏", isolated(async () => {
  const item = makeArticle("标签", 1, true);
  const updating = gate();
  let saved = true;
  sipApi.getSavedCounts = async () => ({ articles: Number(saved), episodes: 0 });
  sipApi.setArticleBookmark = async (_, next) => {
    saved = next;
    return { ok: true };
  };
  sipApi.updateArticleMeta = async ({ labels }) => {
    await updating.wait;
    return { article: { ...item, labels }, allLabels: labels ?? [] };
  };
  activeChannel.set({ mode: "personal", label: "订阅" });
  articles.set([item]);
  selectedArticleId.set(item.id);
  activeArticle.set(item);
  await refreshSavedCounts();
  const pending = saveArticleMeta(item.id, { labels: ["已读"] });
  await toggleArticleBookmark(item);
  updating.release();
  await pending;
  for (const row of [activeArticle(), articles()[0]]) {
    expect(row?.labels).toEqual(["已读"]);
    expect(row?.isBookmarked).toBe(false);
  }
  expect(savedCounts().articles).toBe(0);
}));

for (const switchFeed of [false, true]) {
  test("删除后撤销同步总数并保持" + (switchFeed ? "新订阅范围" : "收藏顺序"), isolated(async () => {
    const old = makeArticle("旧文", 1, true);
    const recent = makeArticle("新文", 2, true);
    const outside = { ...makeArticle("其他", 3), sourceId: "elsewhere" };
    const undo = { id: old.id };
    let deleted = false;
    const rows = () => deleted ? [recent] : [old, recent];
    sipApi.getSavedCounts = async () => ({ articles: rows().length, episodes: 1 });
    sipApi.listArticles = async opts => ({
      articles: opts.onlyBookmarked ? rows() : [outside], hasMore: false,
    });
    sipApi.getArticle = async id => ({ article: [old, recent, outside].find(a => a.id === id)! });
    sipApi.deleteArticle = async id => {
      deleted = id === old.id;
      return { ok: true, deleted, trashedFile: false, snapshot: undo };
    };
    sipApi.restoreArticle = async value => {
      if (value !== undo) throw Error("撤销快照错误");
      deleted = false;
      return { ok: true, restored: true, article: old };
    };
    activeChannel.set({ mode: "bookmarks", label: "收藏" });
    articles.set(rows());
    selectedArticleId.set(recent.id);
    activeArticle.set(recent);
    await refreshSavedCounts();
    expect(savedCounts().articles).toBe(2);
    expect(await deleteArticleById(old)).toBe(true);
    expect(visibleArticles().map(a => a.id)).toEqual([recent.id]);
    expect(savedCounts()).toEqual({ articles: 1, episodes: 1 });
    if (switchFeed) {
      activeChannel.set({ mode: "personal", feedId: outside.sourceId, label: "其他订阅" });
      articles.set([outside]);
      selectedArticleId.set(outside.id);
      activeArticle.set(outside);
    }
    expect(await restoreDeletedArticle(undo)).toBe(true);
    expect(savedCounts()).toEqual({ articles: 2, episodes: 1 });
    expect(visibleArticles().map(a => a.id)).toEqual(switchFeed ? [outside.id] : [old.id, recent.id]);
    expect(selectedArticleId()).toBe(switchFeed ? outside.id : recent.id);
  }));
}

test("移除已收藏的导入单集，只有确认删除才减少总数并清空当前集", isolated(async () => {
  const item = { ...makeEpisode("本地", true), showId: "single", origin: "local" };
  activeChannel.set({ mode: "media", collection: "local", label: "本地音视频" });
  episodes.set([item]);
  await openEpisode(item.id, { episode: item, isFavorite: true, chat: [] });
  let deleted = false;
  sipApi.getSavedCounts = async () => ({ articles: 1, episodes: deleted ? 0 : 1 });
  sipApi.deleteMediaEpisode = async () => ({ deleted, removedFile: false });
  await refreshSavedCounts();
  expect(await deleteMediaEpisodeById(item.id)).toBe(false);
  expect(savedCounts().episodes).toBe(1);
  expect(selectedEpisodeId()).toBe(item.id);
  deleted = true;
  expect(await deleteMediaEpisodeById(item.id)).toBe(true);
  expect(savedCounts()).toEqual({ articles: 1, episodes: 0 });
  expect(selectedEpisodeId()).toBe(null);
  expect(activeEpisodeDetail()).toBe(null);
  expect(visibleEpisodes()).toEqual([]);
}));

for (const initial of [false, true]) {
  test("单集详情迟到保留刚刚" + (initial ? "取消的收藏" : "新增的收藏"), isolated(async () => {
    const item = makeEpisode("延迟", initial);
    const detail = gate();
    let saved = initial;
    sipApi.getSavedCounts = async () => ({ articles: 2, episodes: Number(saved) });
    sipApi.setEpisodeFavorite = async (_, value) => {
      saved = value;
      return { ok: true, isFavorite: saved };
    };
    sipApi.getEpisodeDetail = async () => {
      await detail.wait;
      return { episode: { ...item }, chat: [], isFavorite: initial, guide: "迟到的导读" };
    };
    episodes.set([item]);
    await refreshSavedCounts();
    const opening = openEpisode(item.id);
    expect(activeEpisodeDetail()?.isFavorite).toBe(initial);
    await toggleEpisodeFavorite();
    detail.release();
    await opening;
    expect(activeEpisodeDetail()?.guide).toBe("迟到的导读");
    expect(activeEpisodeDetail()?.isFavorite).toBe(!initial);
    expect(activeEpisodeDetail()?.episode.isFavorite).toBe(!initial);
    expect(episodes()[0].isFavorite).toBe(!initial);
    expect(savedCounts()).toEqual({ articles: 2, episodes: Number(!initial) });
  }));
}

for (const action of ["恢复字幕", "问答读取字幕"]) {
  test(action + "返回旧详情时，字幕可以更新，收藏仍保留", isolated(async () => {
    const item = makeEpisode("有字幕");
    const loading = gate();
    let saved = false;
    sipApi.getSavedCounts = async () => ({ articles: 0, episodes: Number(saved) });
    sipApi.setEpisodeFavorite = async (_, next) => {
      saved = next;
      return { ok: true, isFavorite: saved };
    };
    sipApi.restoreTranscript = sipApi.getEpisodeDetail = async () => {
      await loading.wait;
      return {
        episode: { ...item, hasTranscript: true }, isFavorite: false, chat: [],
        transcript: { episodeId: item.id, source: "native", language: "zh", segments: [{ start: 0, end: 3, text: "新字幕" }] },
      };
    };
    episodes.set([item]);
    await openEpisode(item.id, { episode: item, chat: [], isFavorite: false });
    const pending = action === "恢复字幕" ? restoreTranscript(item.id, "old") :
      ensureEpisodeTranscript(item.id, { purpose: "chat" });
    await toggleEpisodeFavorite();
    loading.release();
    await pending;
    expect(activeEpisodeDetail()?.transcript?.segments[0].text).toBe("新字幕");
    expect(activeEpisodeDetail()?.isFavorite).toBe(true);
    expect(episodes()[0].isFavorite).toBe(true);
    expect(savedCounts().episodes).toBe(1);
  }));
}

test("普通频道仅看收藏，取消页尾后按有效条数续查，不混入外部频道或未收藏节目", isolated(async () => {
  const first = makeEpisode("甲", true);
  const last = makeEpisode("乙", true);
  const next = makeEpisode("丙", true);
  const rows = [makeEpisode("未存"), first, last, next, { ...makeEpisode("组外", true), showId: "other" }];
  const requests: unknown[] = [];
  sipApi.listEpisodes = async (showId, _limit, offset, _collection, _platform, _scope, filters) => {
    requests.push([showId, filters?.onlyFavorites, offset]);
    const list = rows.filter(e => (!showId || e.showId === showId) && (!filters?.onlyFavorites || e.isFavorite));
    const start = list.findIndex(e => e.id === filters?.afterId) + 1 || offset || 0;
    return { episodes: list.slice(start, start + 2), hasMore: list.length > start + 2, canLoadRemoteHistory: true };
  };
  sipApi.getSavedCounts = async () => ({ articles: 0, episodes: rows.filter(e => e.isFavorite).length });
  sipApi.setEpisodeFavorite = async (id, value) => {
    const index = rows.findIndex(e => e.id === id);
    rows[index] = { ...rows[index], isFavorite: value };
    return { ok: true, isFavorite: value };
  };
  activeChannel.set({ mode: "media", showId: first.showId, label: "播客" });
  streamFilter.set("bookmarked");
  await openEpisode(last.id, { episode: last, isFavorite: true, chat: [] });
  await refreshSavedCounts();
  await loadCurrentStream(false);
  expect(visibleEpisodes().map(e => e.id)).toEqual([first.id, last.id]);
  expect(canLoadRemoteHistory()).toBe(false);
  await toggleEpisodeFavorite();
  expect(visibleEpisodes().map(e => e.id)).toEqual([first.id]);
  await loadOlderEpisodes();
  expect(visibleEpisodes().map(e => e.id)).toEqual([first.id, next.id]);
  expect(requests).toEqual([[first.showId, true, 0], [first.showId, true, 1]]);
  expect(savedCounts().episodes).toBe(3);
  expect(moreEpisodes()).toBe(false);
}));

// ---- 外部变更与在途列表 ----
test("收藏页打开时重扫本地文件夹再卸载，移除失效条目且保留其他来源", isolated(async () => {
  const folder: ObsidianSource = {
    id: "vault", name: "本地笔记", folderPath: "/example/notes", vaultRoot: "/example",
    recursive: true, writebackMode: "readonly", enabled: true, fileCount: 2, unreadCount: 0, lastScanAt: 1, createdAt: 1,
  };
  const local = (id: string): RssArticle => ({
    ...makeArticle(id, 1, true), origin: "obsidian", sourceId: folder.id, sourceName: folder.name,
  });
  const regular = makeArticle("订阅", 2, true);
  let rows = [local("已移走"), local("仍在目录"), regular];
  activeChannel.set({ mode: "bookmarks", label: "收藏" });
  obsidianSources.set([folder]);
  selectedArticleId.set(regular.id);
  activeArticle.set(regular);
  sipApi.listHighlights = async () => ({ highlights: [] });
  sipApi.getSavedCounts = async () => ({ articles: rows.length, episodes: 3 });
  sipApi.listArticles = async () => ({ articles: rows.slice(), hasMore: false });
  sipApi.getArticle = async id => ({ article: rows.find(a => a.id === id)! });
  sipApi.scanObsidianSource = async id => {
    if (id !== folder.id) throw Error("扫描范围错误");
    rows = rows.slice(1);
    return { scan: { indexed: 1, removed: 1, revision: 2 }, sources: [{ ...folder, fileCount: 1 }] };
  };
  sipApi.deleteObsidianSource = async id => {
    rows = rows.filter(a => a.sourceId !== id);
    return { sources: [] };
  };
  await loadCurrentStream(false);
  expect(savedCounts().articles).toBe(3);
  expect(await rescanObsidianSource(folder.id)).toBe(1);
  expect(visibleArticles().map(a => a.id)).toEqual(["仍在目录", regular.id]);
  expect(savedCounts()).toEqual({ articles: 2, episodes: 3 });
  expect(await unmountObsidianSource(folder.id)).toBe(true);
  expect(visibleArticles().map(a => a.id)).toEqual([regular.id]);
  expect(savedCounts()).toEqual({ articles: 1, episodes: 3 });
  expect(selectedArticleId()).toBe(regular.id);
}));

test("云端同步已读和收藏后，当前文章按钮按新状态执行下一次操作", isolated(async () => {
  const stale = { ...makeArticle("云同步", 1), isRead: false };
  const synced = { ...stale, isRead: true, isBookmarked: true };
  const writes: [string, boolean][] = [];
  activeChannel.set({ mode: "personal", feedId: stale.sourceId, label: "阅读" });
  articles.set([stale]);
  selectedArticleId.set(stale.id);
  activeArticle.set(stale);
  sipApi.getSavedCounts = async () => ({ articles: Number(synced.isBookmarked), episodes: 0 });
  sipApi.listArticles = async () => ({ articles: [{ ...synced }], hasMore: false });
  sipApi.getArticle = async () => ({ article: { ...synced } });
  sipApi.setArticleBookmark = async (id, value) => {
    writes.push(["收藏 " + id, value]);
    synced.isBookmarked = value;
    return { ok: true };
  };
  sipApi.setArticleRead = async (id, value) => {
    writes.push(["已读 " + id, value]);
    synced.isRead = value;
    return { ok: true };
  };
  await reloadAfterCloudSync({ readingStateChangedLocal: true });
  expect(savedCounts().articles).toBe(1);
  for (const row of [articles()[0], activeArticle()]) {
    expect(row?.id).toBe(stale.id);
    expect(row?.isBookmarked).toBe(true);
    expect(row?.isRead).toBe(true);
  }
  await toggleArticleBookmark(activeArticle()!);
  await toggleArticleRead(activeArticle()!);
  expect(writes).toEqual([["收藏 " + stale.id, false], ["已读 " + stale.id, false]]);
  expect(savedCounts().articles).toBe(0);
}));

test("音视频收藏页刷新尚未返回时删除本地单集，旧分页不能让它重新出现", isolated(async () => {
  const deleted = { ...makeEpisode("即将删除", true), showId: "single", origin: "local" };
  const kept = makeEpisode("仍然保留", true);
  const old = gate();
  let rows = [deleted, kept];
  let capturedOldPage = false;
  activeChannel.set({ mode: "bookmarks", label: "收藏" });
  streamModality.set("media");
  episodes.set(rows.slice());
  await openEpisode(kept.id, { episode: kept, isFavorite: true, chat: [] });
  sipApi.getSavedCounts = async () => ({ articles: 1, episodes: rows.length });
  sipApi.listEpisodes = async () => {
    const page = rows.slice();
    if (page.some(e => e.id === deleted.id)) {
      capturedOldPage = true;
      await old.wait;
    }
    return { episodes: page, hasMore: false };
  };
  sipApi.deleteMediaEpisode = async id => {
    rows = rows.filter(e => e.id !== id);
    return { deleted: true, removedFile: false };
  };
  const pending = loadCurrentStream(false);
  expect(streamLoading()).toBe(true);
  expect(capturedOldPage).toBe(true);
  expect(await deleteMediaEpisodeById(deleted.id)).toBe(true);
  expect(visibleEpisodes().map(e => e.id)).toEqual([kept.id]);
  old.release();
  await pending;
  expect(visibleEpisodes().map(e => e.id)).toEqual([kept.id]);
  expect(selectedEpisodeId()).toBe(kept.id);
  expect(savedCounts()).toEqual({ articles: 1, episodes: 1 });
}));


test("X 书签状态刷新乱序返回，文件夹和总数保留最近值", isolated(async () => {
  const old = gate();
  const status = (total: number) => ({
    total, folders: [{ name: "订阅", count: total }], accounts: [],
  } as Partial<XBookmarksStatus> as XBookmarksStatus);
  sipApi.getXStatus = async () => {
    await old.wait;
    return status(8);
  };
  const first = refreshXStatus();
  sipApi.getXStatus = async () => status(7);
  await refreshXStatus();
  old.release();
  await first;
  expect(xBookmarkCount()).toBe(7);
  expect(xStatus()?.total).toBe(7);
  expect(xFolders()[0].count).toBe(7);
}));
