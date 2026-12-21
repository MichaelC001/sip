/**
 * [INPUT]: SipShell 传入 WorkspaceCommands。i18n 提供搜索提示。commandSearch 分开调度本地和在线结果。depends on nsh primitives (computed, effect, keymap, Scroll, signal, Text, View), Dialog/Input from "nsh/base", sipApi, appStore, bookStore, hackerBooks, discoverSearch, commandCatalog, CommandSearchCanvas, PreviewDrawer, SipArt (SipSpinner), Icons, format utilities, tokens
 * [OUTPUT]: 全局查词时才加载推荐书目。仅本地模式禁用链接直达和在线补查。CommandModal 区分自动查询和手动刷新。按内容限定面板高度。dismissCommandStep 依次退出预览和搜索。
 * [POS]: 全局命令与搜索入口。优先读取本地库，异步补齐各平台结果，按键值跟随选择。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { cleanup, computed, effect, keymap, Scroll, signal, Text, View, type ViewRef } from "nsh";
import { Dialog, Input } from "nsh/base";
import { t } from "../utils/i18n";
import { sipApi } from "../api/client";
import {
  commandOpen,
  mediaShows,
  notify,
  openArticleFromCommand,
  openDiscoverBookFromCommand,
  openDiscoverPage,
  openEpisodeFromCommand,
  openHighlightFromCommand,
  openSingleUrlInReader,
  personalFeeds,
  qiaomuSources,
  selectChannel,
  sipSettings,
  subscribeSmart,
  tryPromptSocialLogin,
  updateQiaomuSourceMeta,
} from "../store/appStore";
import { createCommandSearch } from "../store/commandSearch";
import { openBookReader } from "../store/bookStore";
import type {
  BrainSearchHit,
  DiscoverPreviewTarget,
  HackerBookEntry,
  QiaomuSource,
} from "../types";
import { buildLinkDirectSpec, normDiscoverUrl } from "../utils/discoverSearch";
import { looksLikeLink } from "../utils/format";
import { SIP_ACCENT } from "../utils/tokens";
import { buildCommandCatalog, type CommandAction, type WorkspaceCommands } from "./commandCatalog";
import { type CommandNavItem, CommandSearchCanvas } from "./CommandSearchCanvas";
import { loadCatalog, matchesBookName, type Catalog } from "./hackerBooks";
import { Check, CommandIcon, Ico, Link2, Search, X } from "./Icons";
import { PreviewDrawer } from "./PreviewDrawer";
import { SipSpinner } from "./SipArt";

let activeCommandStepDismisser: (() => boolean) | null = null;

export function dismissCommandStep(): boolean {
  if (!commandOpen()) return false;
  if (activeCommandStepDismisser) return activeCommandStepDismisser();
  commandOpen.set(false);
  return true;
}

export function CommandModal(props: { workspace: WorkspaceCommands }) {
  const query = signal("");
  const localCatalogQuery = signal("");
  const previewTarget = signal<DiscoverPreviewTarget | null>(null);
  const linkSubscribing = signal(false);
  const wechatDajialaConfigured = signal(false);
  const wechatMpConfigured = signal(false);
  const hbCatalog = signal<Catalog | null>(null);
  const search = createCommandSearch();
  const {
    knowledgeHits, knowledgeTotal, rssResults, socialResults, mediaResults,
    searchingLocal, searchingSocial, searchingMedia, searchingRss, searchingDiscover,
    loadingMoreScope, deepFetchedKeys,
  } = search;
  const subscribingKey = signal<string | null>(null);
  const selectedCmdIdx = signal(0);
  const cmdNavigated = signal(false);
  const wideNavItems = signal<CommandNavItem[]>([]);
  const wideNavIdx = signal(-1);
  const commandHeight = signal(254);
  const filterHeight = signal(48);
  const resultHeight = signal(205);
  const searchPending = signal(false);
  const cmdItemRefs = new Map<string, ViewRef>();

  let searchTimer: ReturnType<typeof setTimeout> | null = null;
  let localQueryTimer: ReturnType<typeof setTimeout> | null = null;
  let socialConfigFetched = false;

  function clearTimer() {
    if (searchTimer) {
      clearTimeout(searchTimer);
      searchTimer = null;
    }
    if (localQueryTimer) {
      clearTimeout(localQueryTimer);
      localQueryTimer = null;
    }
  }

  function clearSearchResults() {
    clearTimer();
    search.reset();
    searchPending.set(false);
  }

  function closeModal() {
    clearSearchResults();
    previewTarget.set(null);
    commandOpen.set(false);
    query.set("");
    localCatalogQuery.set("");
    linkSubscribing.set(false);
    selectedCmdIdx.set(0);
    cmdNavigated.set(false);
    wideNavItems.set([]);
    wideNavIdx.set(-1);
  }

  const dismissStep = () => {
    if (previewTarget()) {
      previewTarget.set(null);
      return true;
    }
    if (linkSubscribing()) return true;
    closeModal();
    return true;
  };

  activeCommandStepDismisser = dismissStep;
  cleanup(() => {
    clearSearchResults();
    if (activeCommandStepDismisser === dismissStep) activeCommandStepDismisser = null;
  });

  effect(() => {
    if (!commandOpen()) {
      search.holdQuery.set(false);
      clearSearchResults();
      previewTarget.set(null);
      query.set("");
      localCatalogQuery.set("");
      linkSubscribing.set(false);
      subscribingKey.set(null);
      selectedCmdIdx.set(0);
      cmdNavigated.set(false);
      wideNavItems.set([]);
      wideNavIdx.set(-1);
    }
  });

  // 只执行命令或检索本机时，不加载和排序整份推荐书目。
  function prepareDiscovery() {
    if (!socialConfigFetched) {
      socialConfigFetched = true;
      void sipApi
        .getSocialConfig()
        .then((c) => {
          wechatDajialaConfigured.set(Boolean(c.wechatDajialaConfigured));
          wechatMpConfigured.set(Boolean(c.wechatMpConfigured));
        })
        .catch(() => {
          socialConfigFetched = false;
        });
    }
    if (!hbCatalog()) {
      void loadCatalog()
        .then((cat) => hbCatalog.set(cat))
        .catch(() => {});
    }
  }

  const allCommands = computed<CommandAction[]>(() => buildCommandCatalog(props.workspace));
  const isCommandOnlyMode = computed(() => query().trim().startsWith(">"));
  const isLinkMode = computed(() => {
    const raw = query().trim();
    return !search.libraryOnly() && Boolean(raw) && !raw.startsWith(">") && looksLikeLink(raw);
  });
  const isWideSearchMode = computed(
    () => Boolean(previewTarget()) || (query().trim() !== "" && !isCommandOnlyMode())
  );

  // 只测量内容。输入框保持在原位，长列表在面板内滚动。
  const panelHeight = computed(() => {
    if (previewTarget()) return 680;
    if (isLinkMode()) return 420;
    if (isWideSearchMode()) {
      const min = search.libraryOnly() ? 214 : 336;
      return Math.min(680, Math.max(min, resultHeight() + filterHeight() + 118));
    }
    return Math.min(520, Math.max(206, commandHeight() + 88));
  });

  const ESSENTIAL_COMMAND_IDS = [
    "nav-inbox",
    "nav-recommend",
    "nav-bookshelf",
    "act-activity-center",
    "act-ai-memory",
    "act-manage-subscriptions",
  ];

  const visibleCommands = computed<CommandAction[]>(() => {
    const raw = query().trim();
    const list = allCommands();
    if (!raw) {
      const byId = new Map(list.map((c) => [c.id, c]));
      const picked = ESSENTIAL_COMMAND_IDS.map((id) => byId.get(id)).filter(
        (c): c is CommandAction => Boolean(c)
      );
      return picked.length > 0 ? picked : list.slice(0, 6);
    }
    if (!raw.startsWith(">")) return [];
    const q = raw.slice(1).trim().toLowerCase();
    if (!q) return list.slice(0, 22);
    const matched = list.filter(
      (c) =>
        c.label.toLowerCase().includes(q) ||
        c.group.toLowerCase().includes(q) ||
        (c.keywords ?? "").toLowerCase().includes(q)
    );
    const strong = matched.filter((c) => {
      const lbl = c.label.toLowerCase();
      return lbl === q || lbl.startsWith(q);
    });
    return [...strong, ...matched.filter((c) => !strong.includes(c))].slice(0, 24);
  });

  const qiaomuMatches = computed<QiaomuSource[]>(() => {
    const q = localCatalogQuery().trim().toLowerCase();
    if (!q || isCommandOnlyMode() || isLinkMode()) return [];
    return qiaomuSources()
      .filter((s) => `${s.name} ${s.originalName ?? ""} ${s.divider} ${s.category}`.toLowerCase().includes(q))
      .slice(0, 24);
  });

  const bookMatches = computed<HackerBookEntry[]>(() => {
    const q = localCatalogQuery().trim().toLowerCase();
    if (!q || isCommandOnlyMode() || isLinkMode()) return [];
    const matches: HackerBookEntry[] = [];
    for (const book of hbCatalog()?.entries ?? []) {
      if (!matchesBookName(book, q)) continue;
      matches.push(book);
      if (matches.length === 24) break;
    }
    return matches;
  });

  function runUnifiedSearch(rawQ: string, manual = false) {
    const q = rawQ.trim();
    clearTimer();
    if (manual && search.holdQuery()) {
      search.holdQuery.set(false);
      return;
    }
    if (!q || q.startsWith(">") || isLinkMode()) {
      clearSearchResults();
      return;
    }
    const refresh = manual && !searchPending();
    searchPending.set(false);
    if (!search.libraryOnly()) {
      prepareDiscovery();
      localCatalogQuery.set(q);
    }
    search.searchAll(q, sipSettings().showSocial !== false, refresh);
  }

  effect(() => {
    if (!commandOpen()) return;
    const rawQ = query().trim();
    selectedCmdIdx.set(0);
    cmdNavigated.set(false);
    wideNavIdx.set(-1);
    // 在等待新词输入完成前，让旧词的所有响应和键盘目标失效。
    localCatalogQuery.set("");
    clearSearchResults();
    if (!rawQ) search.holdQuery.set(false);
    if (!rawQ || rawQ.startsWith(">") || isLinkMode()) return;
    const library = search.libraryOnly();
    searchPending.set(true);
    localQueryTimer = setTimeout(() => {
      if (library) searchPending.set(false);
      else localCatalogQuery.set(rawQ);
      search.searchLocal(rawQ);
    }, 80);
    if (!library) searchTimer = setTimeout(() => runUnifiedSearch(rawQ), 220);
  });

  effect(() => {
    if (!commandOpen() || previewTarget() || isWideSearchMode()) return;
    const list = visibleCommands();
    const cur = list[selectedCmdIdx()];
    if (cur && cmdNavigated()) {
      cmdItemRefs.get(cur.id)?.reveal({ vertical: "nearest", animated: true });
    }
  });

  effect(() => {
    if (!commandOpen() || previewTarget()) return;
    return keymap.bind(
      {
        down: () => {
          if (isWideSearchMode()) {
            const len = wideNavItems().length;
            if (len === 0) return;
            wideNavIdx.update((i) => (i < 0 ? 0 : (i + 1) % len));
            return;
          }
          const len = visibleCommands().length;
          if (len === 0) return;
          const firstMove = !cmdNavigated() && !isCommandOnlyMode();
          cmdNavigated.set(true);
          selectedCmdIdx.update(i => firstMove ? 0 : (i + 1) % len);
        },
        up: () => {
          if (isWideSearchMode()) {
            const len = wideNavItems().length;
            if (len === 0) return;
            wideNavIdx.update((i) => (i <= 0 ? len - 1 : i - 1));
            return;
          }
          const len = visibleCommands().length;
          if (len === 0) return;
          cmdNavigated.set(true);
          selectedCmdIdx.update((i) => (i - 1 + len) % len);
        },
      },
      { when: "always", repeat: true }
    );
  });

  effect(() => {
    if (!commandOpen() || previewTarget()) return;
    return keymap.bind(
      "enter",
      () => {
        handleSubmit();
      },
      { when: "notEditing" }
    );
  });

  function runCommand(cmd: CommandAction) {
    closeModal();
    cmd.run();
  }

  function handleSubmit() {
    if (!isWideSearchMode()) {
      const list = visibleCommands();
      const target = list[selectedCmdIdx()] ?? list[0];
      if (target) runCommand(target);
      return;
    }
    if (isLinkMode()) {
      const idx = wideNavIdx();
      const navList = wideNavItems();
      if (idx >= 0 && navList[idx]) {
        navList[idx]!.run();
        return;
      }
      const raw = query().trim();
      const spec = buildLinkDirectSpec(raw, sipSettings().showSocial !== false);
      if (spec.isSinglePost) {
        closeModal();
        void openSingleUrlInReader(raw);
      } else {
        previewTarget.set(spec.previewTarget);
      }
      return;
    }
    const navList = wideNavItems();
    const idx = wideNavIdx();
    if (idx >= 0 && navList[idx]) {
      navList[idx]!.run();
      return;
    }
    runUnifiedSearch(query(), true);
  }

  function handleOpenLocalHit(h: BrainSearchHit) {
    const qSnap = query().trim();
    closeModal();
    if (h.kind === "book") {
      void openBookReader(h.id);
    } else if (h.kind === "highlight") {
      void openHighlightFromCommand(h.id, qSnap);
    } else if (h.kind === "episode") {
      void openEpisodeFromCommand(h.id);
    } else {
      void openArticleFromCommand(h.id, h.sourceKind);
    }
  }

  async function handleSubscribeSource(
    opts: {
      key: string;
      kind: "media" | "rss" | "social" | "qiaomu";
      url: string;
      label: string;
      group?: string;
      qiaomuSourceId?: string;
    },
    retried = false
  ) {
    if (subscribingKey()) return;
    subscribingKey.set(opts.key);
    try {
      if (opts.kind === "qiaomu" && opts.qiaomuSourceId) {
        await updateQiaomuSourceMeta(opts.qiaomuSourceId, { subscribed: true });
      } else if (opts.kind !== "qiaomu" && opts.url) {
        await subscribeSmart(opts.url, opts.kind, opts.group, false);
      }
    } catch (e) {
      const handled = await tryPromptSocialLogin(e, {
        url: opts.url,
        label: opts.label,
        retried,
        onRetry: () => handleSubscribeSource(opts, true),
      });
      if (handled) {
        closeModal();
        return;
      }
      notify(t("command.sourceSubscribeError", { name: opts.label, error: String(e) }), "error");
    } finally {
      subscribingKey.set(null);
    }
  }

  function handleOpenSubscribedChannel(opts: {
    kind: "media" | "rss" | "social" | "qiaomu";
    url: string;
    qiaomuSourceId?: string;
    title: string;
  }) {
    closeModal();
    if (opts.kind === "qiaomu" && opts.qiaomuSourceId) {
      void selectChannel({ mode: "qiaomu", sourceId: opts.qiaomuSourceId, label: opts.title });
      return;
    }
    const k = normDiscoverUrl(opts.url);
    if (opts.kind === "media") {
      const show = mediaShows().find(
        (s) => normDiscoverUrl(s.feedUrl) === k || (s.link ? normDiscoverUrl(s.link) === k : false)
      );
      if (show) void selectChannel({ mode: "media", showId: show.id, label: show.title });
      return;
    }
    const feed = personalFeeds().find((f) => normDiscoverUrl(f.url) === k);
    if (feed) {
      void selectChannel({
        mode: feed.feedKind === "social" ? "social" : "personal",
        feedId: feed.id,
        label: feed.title,
      });
    }
  }

  async function handleLinkSubscribe(
    normalizedUrl: string,
    kind: "media" | "rss" | "social",
    retried = false
  ) {
    if (linkSubscribing() && !retried) return;
    linkSubscribing.set(true);
    try {
      await subscribeSmart(normalizedUrl, kind, undefined, true);
      closeModal();
    } catch (e) {
      const handled = await tryPromptSocialLogin(e, {
        url: normalizedUrl,
        label: normalizedUrl,
        retried,
        onRetry: () => handleLinkSubscribe(normalizedUrl, kind, true),
      });
      if (handled) {
        closeModal();
        return;
      }
      notify(t("command.subscribeError", { error: String(e) }), "error");
    } finally {
      linkSubscribing.set(false);
    }
  }

  return (
    <If when={commandOpen()}>
      <Dialog
        open={true}
        closeOnBackdropPress={false}
        closeOnEscape={false}
        onOpenChange={(e) => {
          if (!e.open) closeModal();
        }}
        animation="none"
        backdropStyle={{ backgroundColor: "rgba(20, 19, 17, 0.36)" }}
        class="flex-1 items-center pt-12 px-4 relative"
      >
        <View
          testID="command-backdrop"
          onPress={() => {
            if (!linkSubscribing()) closeModal();
          }}
          focusable={false}
          class="absolute inset-0"
        />
        <View
          onPress={() => {}}
          focusable={false}
          testID="command-surface"
          class="rounded-2xl bg-card border border-border overflow-hidden flex-col shadow-2xl"
          style={
            isWideSearchMode()
              ? { width: 920, maxWidth: "94%", height: panelHeight(), maxHeight: "86%" }
              : { width: 620, maxWidth: "92%", height: panelHeight(), maxHeight: "82%" }
          }
        >
        <View
          class="flex-1 flex-col min-h-0"
          style={{ display: previewTarget() ? "none" : "flex" }}
        >
              {/* 输入与提交 */}
              <View class="flex-row items-center gap-2.5 px-4 py-3 border-b border-border">
                <Ico
                  icon={isLinkMode() ? Link2 : Search}
                  size={16}
                  class={isLinkMode() ? SIP_ACCENT.icon : "text-muted-foreground"}
                />
                <Input
                  testID="command-input"
                  value={query()}
                  autoFocus
                  placeholder={t(search.libraryOnly() ? "command.localHint" : "command.hint")}
                  onChange={(e) => query.set(e.value)}
                  onSubmit={handleSubmit}
                  class="flex-1 text-[14px] text-foreground"
                />
                <If when={searchPending() || searchingLocal() || searchingDiscover()}>
                  <SipSpinner size={13} color={SIP_ACCENT.mark} />
                </If>
                <If when={search.ready() && !isCommandOnlyMode()}>
                  <View
                    testID="command-local-only"
                    role="checkbox"
                    accessibilityLabel={t("command.localOnly")}
                    accessibilityState={{ checked: search.localOnly() }}
                    class="flex-row items-center gap-1.5 px-2 py-1.5 rounded-lg hover:bg-muted"
                    style={{ cursor: "pointer" }}
                    onPress={() => {
                      void search.chooseLocal(!search.localOnly(), Boolean(query().trim()))
                        .catch(() => notify(t("command.prefFailure"), "error"));
                    }}
                  >
                    <View
                      class={search.localOnly()
                        ? "items-center justify-center rounded bg-primary"
                        : "rounded border border-muted-foreground"}
                      style={{ width: 13, height: 13 }}
                    >
                      <If when={search.localOnly()}><Ico icon={Check} size={10} class="text-primary-foreground" /></If>
                    </View>
                    <Text class="text-[12px] font-medium text-foreground">{t("command.localOnly")}</Text>
                  </View>
                </If>
                <If when={isWideSearchMode() && !isLinkMode()}>
                  <View
                    testID="command-submit-btn"
                    accessibilityLabel={t(search.holdQuery() ? "command.onlineSearch" : "command.runSearch")}
                    onPress={() => runUnifiedSearch(query(), true)}
                    role="button"
                    style={{ cursor: "pointer" }}
                    class="rounded-lg bg-primary px-3 py-1 hover:opacity-90 active:opacity-80"
                  >
                    <Text class="text-[12px] font-medium text-primary-foreground">{t(search.holdQuery() ? "command.onlineSearch" : "command.search")}</Text>
                  </View>
                </If>
                <View
                  testID="command-clear-btn"
                  accessibilityLabel={query().trim() !== "" ? t("common.clearSearch") : t("command.close")}
                  onPress={() => {
                    if (query().trim() !== "") {
                      query.set("");
                    } else {
                      closeModal();
                    }
                  }}
                  role="button"
                  style={{ cursor: "pointer" }}
                  class="p-1 rounded hover:bg-accent active:opacity-75"
                >
                  <Ico icon={X} size={14} class="text-muted-foreground" />
                </View>
              </View>

              {/* Body: Wide Discover-style Canvas OR Compact Command List */}
              <If
                when={isWideSearchMode()}
                else={
                  <Scroll smoothWheel class="flex-1">
                    <View class="p-2.5 gap-0.5 shrink-0" onLayout={e => commandHeight.set(Math.ceil(e.bounds.size.height))}>
                    <If when={isCommandOnlyMode()}>
                      <Text class="px-2.5 pt-1 pb-1 text-[11px] font-medium text-muted-foreground">
                        {t("command.panel")}
                      </Text>
                    </If>
                    <If
                      when={visibleCommands().length > 0}
                      else={
                        <View class="py-10 items-center">
                          <Text class="text-[13px] text-muted-foreground">{t("command.noCommands")}</Text>
                        </View>
                      }
                    >
                      <Each of={visibleCommands()} key={(c) => c.id}>
                        {(cmd, idx) => {
                          const isSel = () =>
                            idx() === selectedCmdIdx() && (isCommandOnlyMode() || cmdNavigated());
                          return (
                            <View
                              testID={cmd().id}
                              accessibilityLabel={cmd().label}
                              accessibilityState={{ selected: isSel() }}
                              ref={r => {
                                if (r) cmdItemRefs.set(cmd().id, r);
                                else cmdItemRefs.delete(cmd().id);
                              }}
                              onPress={() => runCommand(cmd())}
                              role="button"
                              style={{ cursor: "pointer" }}
                              class={
                                isSel()
                                  ? "flex-row items-center justify-between gap-2.5 rounded-xl px-3 py-2 border border-sip-dot/40 bg-sip-dot/10"
                                  : "flex-row items-center justify-between gap-2.5 rounded-xl px-3 py-2 border border-transparent hover:bg-accent active:bg-muted"
                              }
                            >
                              <View class="flex-row items-center gap-2.5 flex-1 min-w-0 overflow-hidden">
                                <Ico
                                  icon={cmd().icon}
                                  size={14}
                                  class={isSel() ? "text-sip-accent" : "text-muted-foreground"}
                                />
                                <Text class="line-clamp-1 text-[13px] text-foreground flex-1">
                                  {cmd().label}
                                </Text>
                              </View>
                              <View class="flex-row items-center gap-2" style={{ flexShrink: 0 }}>
                                <Text class="text-[11px] text-muted-foreground">{cmd().group}</Text>
                                <If when={Boolean(cmd().shortcut)}>
                                  <View class="rounded border border-border bg-secondary px-1.5 py-0.5">
                                    <Text class="text-[10px] font-mono text-muted-foreground">
                                      {cmd().shortcut}
                                    </Text>
                                  </View>
                                </If>
                              </View>
                            </View>
                          );
                        }}
                      </Each>
                    </If>
                    </View>
                  </Scroll>
                }
              >
                <CommandSearchCanvas
                  query={() => query()}
                  isLinkMode={() => isLinkMode()}
                  libraryOnly={search.libraryOnly}
                  searchingLocal={() => searchingLocal() || searchPending()}
                  waiting={searchPending}
                  onMeasureFilters={filterHeight.set}
                  onMeasureResults={resultHeight.set}
                  failedIn={search.failedIn}
                  searchingSocial={() => searchingSocial()}
                  searchingMedia={() => searchingMedia()}
                  searchingRss={() => searchingRss()}
                  loadingMoreScope={() => loadingMoreScope()}
                  deepFetchedKeys={() => deepFetchedKeys()}
                  knowledgeHits={() => knowledgeHits()}
                  knowledgeTotal={() => knowledgeTotal()}
                  mediaResults={() => mediaResults()}
                  failedSources={search.failedSources}
                  onRetry={search.retryFailed}
                  socialResults={() => socialResults()}
                  rssResults={() => rssResults()}
                  qiaomuMatches={() => qiaomuMatches()}
                  bookMatches={() => bookMatches()}
                  subscribingKey={() => subscribingKey()}
                  linkSubscribing={() => linkSubscribing()}
                  wechatDajialaConfigured={() => wechatDajialaConfigured()}
                  wechatMpConfigured={() => wechatMpConfigured()}
                  selectedKey={() => {
                    const idx = wideNavIdx();
                    return idx >= 0 ? (wideNavItems()[idx]?.key ?? null) : null;
                  }}
                  onNavItemsChange={(items) => {
                    const prevIdx = wideNavIdx();
                    const prevKey = prevIdx >= 0 ? wideNavItems()[prevIdx]?.key : null;
                    wideNavItems.set(items);
                    if (prevIdx < 0) return;
                    if (prevKey) {
                      const kept = items.findIndex((it) => it.key === prevKey);
                      if (kept >= 0) {
                        if (kept !== prevIdx) wideNavIdx.set(kept);
                        return;
                      }
                    }
                    wideNavIdx.set(items.length > 0 ? 0 : -1);
                  }}
                  onOpenLocalHit={handleOpenLocalHit}
                  onPreviewTarget={(target) => previewTarget.set(target)}
                  onSubscribeSource={(opts) => void handleSubscribeSource(opts)}
                  onOpenSubscribedChannel={handleOpenSubscribedChannel}
                  onLoadMore={(scope, pf) => {
                    void search.loadMore(scope, pf).catch(() => notify(t("command.loadError"), "error"));
                  }}
                  onOpenBookDiscover={(bq) => {
                    closeModal();
                    openDiscoverBookFromCommand(bq);
                  }}
                  onOpenFullDiscover={(q) => {
                    closeModal();
                    openDiscoverPage(undefined, undefined, q);
                  }}
                  onLinkSingleRead={(raw) => {
                    closeModal();
                    void openSingleUrlInReader(raw);
                  }}
                  onLinkSubscribe={(url, kind) => void handleLinkSubscribe(url, kind)}
                />
              </If>

              {/* 当前可用按键 */}
              <View class="flex-row items-center justify-between px-4 py-2 border-t border-border bg-muted">
                <View class="flex-row items-center gap-1.5">
                  <Ico icon={CommandIcon} size={11} class="text-muted-foreground" />
                  <Text class="text-[11px] text-muted-foreground">
                    {isWideSearchMode()
                      ? t("command.navigate")
                      : t("command.run")}
                  </Text>
                </View>
                <Text class="text-[11px] text-muted-foreground">{t("command.escape")}</Text>
              </View>
        </View>
        <If when={previewTarget()}>
          {(target) => (
            <PreviewDrawer
              target={target}
              backLabel={t("command.back")}
              embedded
              onBack={() => previewTarget.set(null)}
              onOpenContent={closeModal}
            />
          )}
        </If>
        </View>
      </Dialog>
    </If>
  );
}
