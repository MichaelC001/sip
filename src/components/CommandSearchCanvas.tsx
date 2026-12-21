/**
 * [INPUT]: i18n 提供分类和恢复操作。CommandModal 提供查询与分批结果。commandSources 生成稳定的预览目标。
 * [OUTPUT]: 账号检索先展示费用。文案跟随当前语言。本地模式隐藏在线入口与分类。CommandSearchCanvas 显示分区、范围与空状态。CommandNavItem 向键盘提供同一批可见行。
 * [POS]: 向面板报告可见结果高度。保留当前范围。新词重置滚动和展开状态。关窗由 CommandModal 决定。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { computed, effect, Image, Scroll, type ScrollRef, signal, Text, untracked, View } from "nsh";
import { sipSettings } from "../store/appStore";
import { t } from "../utils/i18n";
import { SIP_ACCENT } from "../utils/tokens";
import type {
  BrainSearchHit,
  DiscoverPreviewTarget,
  DiscoveryItem,
  HackerBookEntry,
  MediaSearchResult,
  QiaomuSource,
  SocialSearchPerson,
} from "../types";
import {
  buildLinkDirectSpec,
  type CommandSearchScope,
  countSocialByPlatform,
  isPersonSearchIntent,
  commandSources,
  type CommandSource,
} from "../utils/discoverSearch";
import { platformBadgeMeta } from "../utils/socialMeta";
import {
  BooksGrid,
  LinkDirectView,
  LocalHitsGrid,
  MediaList,
  type OpenSubscribedArgs,
  QiaomuGrid,
  RssGrid,
  SocialGrid,
  type SubscribeSourceArgs,
} from "./CommandSearchCards";
import { Compass, Ico, MessageCircle, Plus, Search } from "./Icons";
import { sipApi } from "../api/client";
import { notify, personalFeeds } from "../store/appStore";
import type { WechatSearchAccount } from "../types";
import { SipSpinner } from "./SipArt";
import { SipButton } from "./SipButton";

export interface CommandNavItem {
  key: string;
  run: () => void;
}

export interface CommandSearchCanvasProps {
  query: () => string;
  isLinkMode: () => boolean;
  libraryOnly: () => boolean;
  searchingLocal: () => boolean;
  searchingSocial: () => boolean;
  searchingMedia: () => boolean;
  searchingRss: () => boolean;
  loadingMoreScope: () => string | null;
  deepFetchedKeys: () => Record<string, boolean>;
  knowledgeHits: () => BrainSearchHit[];
  knowledgeTotal: () => number;
  mediaResults: () => MediaSearchResult[];
  failedSources: () => string;
  failedIn: (scope: CommandSearchScope) => boolean;
  waiting: () => boolean;
  onMeasureFilters: (height: number) => void;
  onMeasureResults: (height: number) => void;
  onRetry: () => void;
  socialResults: () => SocialSearchPerson[];
  rssResults: () => DiscoveryItem[];
  qiaomuMatches: () => QiaomuSource[];
  bookMatches: () => HackerBookEntry[];
  subscribingKey: () => string | null;
  linkSubscribing?: () => boolean;
  wechatDajialaConfigured?: () => boolean;
  wechatMpConfigured?: () => boolean;
  selectedKey?: () => string | null;
  onNavItemsChange?: (items: CommandNavItem[]) => void;
  onOpenLocalHit: (hit: BrainSearchHit) => void;
  onPreviewTarget: (target: DiscoverPreviewTarget) => void;
  onSubscribeSource: (opts: SubscribeSourceArgs) => void;
  onOpenSubscribedChannel: (opts: OpenSubscribedArgs) => void;
  onLoadMore: (scope: CommandSearchScope, socialPlatform: string) => void;
  onOpenBookDiscover: (bookQuery: string) => void;
  onOpenFullDiscover: (q: string) => void;
  onLinkSingleRead: (raw: string) => void;
  onLinkSubscribe: (normalizedUrl: string, kind: "media" | "rss" | "social") => void;
}

type AllSectionKey = "social" | "media" | "local" | "qiaomu" | "rss" | "books";

export function CommandSearchCanvas(props: CommandSearchCanvasProps) {
  const selectedScope = signal<CommandSearchScope>("all");
  const activeScope = () => props.libraryOnly() ? "local" : selectedScope();
  const activeSocialPlatform = signal<string>("all");
  const allExpanded = signal<Record<string, boolean>>({});
  const scopeVisibleLimit = signal<number>(10);
  const wechatSearching = signal(false);
  const wechatResults = signal<WechatSearchAccount[]>([]);
  const wechatSubBusy = signal<string | null>(null);

  let results: ScrollRef | null = null;
  function scrollToFirst() {
    results?.scrollTo({ y: 0, animated: false });
  }

  let prevQuery = "";
  let wasLocal = props.libraryOnly();
  effect(() => {
    const q = props.query().trim();
    const local = props.libraryOnly();
    if (q !== prevQuery || local !== wasLocal) {
      if (local !== wasLocal) selectedScope.set("all");
      wasLocal = local;
      wechatResults.set([]);
      prevQuery = q;
      if (!q || props.isLinkMode()) {
        selectedScope.set("all");
        activeSocialPlatform.set("all");
      }
      scrollToFirst();
      allExpanded.set({});
      scopeVisibleLimit.set(10);
    }
  });

  const trimmedQ = () => props.query().trim();
  const socialVisible = () => sipSettings().showSocial !== false;
  const linkSpec = computed(() => buildLinkDirectSpec(trimmedQ(), socialVisible()));
  const rssCombinedTotal = () => props.qiaomuMatches().length + props.rssResults().length;

  const hasAnyResults = () =>
    props.knowledgeHits().length > 0 ||
    props.mediaResults().length > 0 ||
    (socialVisible() && props.socialResults().length > 0) ||
    props.qiaomuMatches().length > 0 ||
    props.rssResults().length > 0 ||
    props.bookMatches().length > 0;

  const platformCounts = computed(() => {
    const list = countSocialByPlatform(props.socialResults());
    const pf = activeSocialPlatform();
    if (pf !== "all" && !list.some(it => it.platform === pf)) list.push({ platform: pf, count: 0 });
    return list;
  });
  const filteredSocialResults = computed(() => {
    const pf = activeSocialPlatform();
    const list = props.socialResults();
    if (pf === "all") return list;
    return list.filter((p) => p.platform.toLowerCase() === pf);
  });

  const overview = () => activeScope() === "all";
  const sections = computed<AllSectionKey[]>(() => {
    const scope = activeScope();
    if (scope === "rss") return ["qiaomu", "rss"];
    if (scope !== "all") return [scope];
    return socialVisible() && isPersonSearchIntent(trimmedQ(), props.socialResults())
      ? ["social", "media", "local", "qiaomu", "rss", "books"]
      : ["local", "media", "social", "qiaomu", "rss", "books"];
  });
  const sectionLabels = computed<Record<AllSectionKey, string>>(() => ({
    local: t("command.local"), media: t("command.sectionMedia"), social: t("command.sectionAccounts"),
    qiaomu: t("command.sectionQiaomu"), rss: t("command.sectionRSS"), books: t("command.sectionBooks"),
  }));
  function count(key: AllSectionKey) {
    switch (key) {
      case "local": return props.knowledgeHits().length;
      case "media": return props.mediaResults().length;
      case "social": return socialVisible() ? filteredSocialResults().length : 0;
      case "qiaomu": return props.qiaomuMatches().length;
      case "rss": return props.rssResults().length;
      case "books": return props.bookMatches().length;
    }
  }
  function loading(key: AllSectionKey) {
    switch (key) {
      case "local": return props.searchingLocal();
      case "media": return props.searchingMedia();
      case "social": return socialVisible() && props.searchingSocial();
      case "rss": return props.searchingRss();
      default: return false;
    }
  }
  const scopeTotal = () => sections().reduce((sum, key) => sum + count(key), 0);
  const scopeBusy = () => props.waiting() || sections().some(loading);
  const showEmpty = () => !scopeBusy() && scopeTotal() === 0 && !props.failedIn(activeScope());
  const deepKey = () => {
    const scope = activeScope();
    if (scope === "social") return `social:${activeSocialPlatform()}`;
    if (scope === "local" || scope === "rss") return scope;
    return "";
  };
  const defaultCap = (key: AllSectionKey) => key === "social" ? 6 : 4;
  function sectionCap(key: AllSectionKey) {
    if (overview()) return allExpanded()[key] ? 10 : defaultCap(key);
    // 精选和 RSS 共用一个分页额度。鼠标和键盘都只读取这个窗口。
    if (key === "rss") return Math.max(0, scopeVisibleLimit() - count("qiaomu"));
    return scopeVisibleLimit();
  }
  const visible = {
    local: computed(() => props.knowledgeHits().slice(0, sectionCap("local"))),
    media: computed(() => props.mediaResults().slice(0, sectionCap("media"))),
    social: computed(() => socialVisible() ? filteredSocialResults().slice(0, sectionCap("social")) : []),
    qiaomu: computed(() => props.qiaomuMatches().slice(0, sectionCap("qiaomu"))),
    rss: computed(() => props.rssResults().slice(0, sectionCap("rss"))),
    books: computed(() => props.bookMatches().slice(0, sectionCap("books"))),
  };

  const navItems = computed<CommandNavItem[]>(() => {
    if (props.isLinkMode()) {
      const spec = linkSpec();
      const raw = trimmedQ();
      const items: CommandNavItem[] = [];
      if (spec.isSinglePost) {
        items.push({ key: "link:single", run: () => props.onLinkSingleRead(raw) });
      }
      items.push({ key: "link:preview", run: () => props.onPreviewTarget(spec.previewTarget) });
      items.push({
        key: "link:subscribe",
        run: () => props.onLinkSubscribe(spec.normalizedUrl, spec.kind),
      });
      return items;
    }

    const pushLocal = (out: CommandNavItem[], list: BrainSearchHit[]) => {
      for (const h of list) {
        out.push({ key: `local:${h.kind}:${h.id}`, run: () => props.onOpenLocalHit(h) });
      }
    };
    const pushSources = (out: CommandNavItem[], list: CommandSource[]) => {
      for (const { key, preview } of list) {
        out.push({ key, run: () => props.onPreviewTarget(preview) });
      }
    };
    const pushBooks = (out: CommandNavItem[], list: HackerBookEntry[]) => {
      for (const b of list) {
        out.push({
          key: `book:${b.id}`,
          run: () => props.onOpenBookDiscover(b.tz || b.t),
        });
      }
    };

    const out: CommandNavItem[] = [];
    for (const key of sections()) {
      switch (key) {
        case "local": pushLocal(out, visible.local()); break;
        case "media": pushSources(out, visible.media().map(commandSources.media)); break;
        case "social": pushSources(out, visible.social().map(commandSources.social)); break;
        case "qiaomu": pushSources(out, visible.qiaomu().map(commandSources.qiaomu)); break;
        case "rss": pushSources(out, visible.rss().map(commandSources.rss)); break;
        case "books": pushBooks(out, visible.books()); break;
      }
    }
    return out;
  });

  effect(() => {
    const items = navItems();
    // 仅依赖候选集。方向键移动不应重新创建整份索引。
    untracked(() => props.onNavItemsChange?.(items));
  });

  function switchScope(next: CommandSearchScope) {
    scrollToFirst();
    selectedScope.set(next);
    scopeVisibleLimit.set(10);
    if (next !== "social") activeSocialPlatform.set("all");
  }

  function switchSocialPlatform(pf: string) {
    scrollToFirst();
    activeSocialPlatform.set(pf);
    scopeVisibleLimit.set(10);
  }

  function toggleSectionExpand(key: AllSectionKey) {
    allExpanded.set({ ...allExpanded(), [key]: true });
  }

  function ScopePill(p: {
    id: string;
    label: string;
    active: () => boolean;
    onPress: () => void;
  }) {
    return (
      <View
        testID={p.id}
        accessibilityLabel={p.label}
        accessibilityState={{ selected: p.active() }}
        onPress={p.onPress}
        role="button"
        style={{ cursor: "pointer", flexShrink: 0 }}
        class={
          p.active()
            ? "flex-row items-center gap-1.5 rounded-full bg-foreground px-3 py-1 active:opacity-80"
            : "flex-row items-center gap-1.5 rounded-full border border-border bg-card px-3 py-1 hover:bg-accent active:opacity-75"
        }
      >
        <Text
          class={
            p.active()
              ? "text-[12px] font-medium text-background"
              : "text-[12px] font-medium text-muted-foreground"
          }
        >
          {p.label}
        </Text>
      </View>
    );
  }

  function SectionHeader(p: {
    title: () => string;
    loading?: () => boolean;
    loadingLabel?: string;
    viewAllId?: string;
    totalCount?: () => number;
    onViewAll?: () => void;
  }) {
    return (
      <View class="flex-row items-center justify-between gap-2">
        <View class="flex-row items-center gap-2 min-w-0 flex-1">
          <Text class="text-[13px] font-semibold text-foreground">{p.title()}</Text>
          <If when={Boolean(p.loading?.())}>
            <View class="flex-row items-center gap-1.5">
              <SipSpinner size={11} color={SIP_ACCENT.mark} />
              <Text class="text-[11px] text-muted-foreground">
                {p.loadingLabel || t("command.searching")}
              </Text>
            </View>
          </If>
        </View>
        <View class="flex-row items-center gap-2" style={{ flexShrink: 0 }}>
          <If when={Boolean(p.onViewAll && (p.totalCount?.() ?? 0) > 0)}>
            <View
              testID={p.viewAllId}
              onPress={p.onViewAll}
              role="button"
              style={{ cursor: "pointer" }}
              class="rounded-md px-2 py-0.5 hover:bg-accent active:opacity-75"
            >
              <Text class="text-[11.5px] font-medium text-muted-foreground">
                {t("command.allResults", { n: p.totalCount?.() ?? 0 })}
              </Text>
            </View>
          </If>
        </View>
      </View>
    );
  }

  function SectionFooter(p: {
    sectionKey: AllSectionKey;
    defaultCap: number;
    total: () => number;
    targetScope: CommandSearchScope;
  }) {
    const expanded = () => Boolean(allExpanded()[p.sectionKey]);
    return (
      <If when={p.total() > p.defaultCap}>
        <View class="flex-row items-center justify-start pt-0.5">
          <If
            when={!expanded()}
            else={
              <If when={p.total() > 10}>
                <SipButton
                  size="xs"
                  variant="secondary"
                  label={t("command.viewCount", { n: p.total() })}
                  testID={`cmd-section-more-scope-${p.sectionKey}`}
                  onPress={() => switchScope(p.targetScope)}
                />
              </If>
            }
          >
            <SipButton
              size="xs"
              variant="secondary"
              label={t("command.expand", { n: Math.min(10, p.total()), total: p.total() })}
              testID={`cmd-section-expand-${p.sectionKey}`}
              onPress={() => toggleSectionExpand(p.sectionKey)}
            />
          </If>
        </View>
      </If>
    );
  }

  function SingleScopeFooter() {
    const hasMoreLocal = () => scopeTotal() > scopeVisibleLimit();
    const canSearchRemote = () => {
      const key = deepKey();
      if (!key || scopeBusy() || props.failedIn(activeScope()) || props.deepFetchedKeys()[key]) return false;
      return activeScope() !== "local" || props.knowledgeTotal() > props.knowledgeHits().length;
    };
    return (
      <If when={hasMoreLocal() || canSearchRemote()}>
        <View class="flex-row items-center gap-2.5 pt-1">
          <If when={hasMoreLocal()}>
            <SipButton
              size="xs"
              variant="secondary"
              label={t("command.expand", { n: Math.min(scopeVisibleLimit() + 10, scopeTotal()), total: scopeTotal() })}
              testID="cmd-scope-expand-more"
              onPress={() => scopeVisibleLimit.set(scopeVisibleLimit() + 10)}
            />
          </If>
          <If when={canSearchRemote()}>
            <SipButton
              size="xs"
              variant="secondary"
              icon={Search}
              label={t("command.more")}
              loading={() => props.loadingMoreScope() === deepKey()}
              disabled={() => Boolean(props.loadingMoreScope() && props.loadingMoreScope() !== deepKey())}
              loadingLabel={t("command.morePending")}
              testID="cmd-scope-search-more"
              onPress={() => props.onLoadMore(activeScope(), activeSocialPlatform())}
            />
          </If>
        </View>
      </If>
    );
  }

  function renderGrid(key: AllSectionKey) {
    const actions = {
      subscribingKey: props.subscribingKey,
      onPreviewTarget: props.onPreviewTarget,
      onSubscribeSource: props.onSubscribeSource,
      onOpenSubscribedChannel: props.onOpenSubscribedChannel,
      selectedKey: props.selectedKey,
    };
    switch (key) {
      case "local": return <LocalHitsGrid items={visible.local} onOpenLocalHit={props.onOpenLocalHit} selectedKey={props.selectedKey} />;
      case "media": return <MediaList items={visible.media} {...actions} />;
      case "social": return <SocialGrid items={visible.social} {...actions} />;
      case "qiaomu": return <QiaomuGrid items={visible.qiaomu} {...actions} />;
      case "rss": return <RssGrid items={visible.rss} {...actions} />;
      case "books": return <BooksGrid items={visible.books} onOpenBookDiscover={props.onOpenBookDiscover} selectedKey={props.selectedKey} />;
    }
  }

  function renderSection(key: AllSectionKey) {
    const target = key === "qiaomu" ? "rss" : key;
    const title = () => {
      const total = count(key);
      if (!total) return sectionLabels()[key];
      const extra = key === "local" && props.knowledgeTotal() > total ? ` / ${props.knowledgeTotal()}` : "";
      return t("command.heading", { label: sectionLabels()[key], n: `${total}${extra}` });
    };
    return (
      <If when={visible[key]().length > 0 || loading(key)}>
        <View class="flex-col gap-2.5">
          <SectionHeader
            title={title}
            loading={() => loading(key)}
            viewAllId={`cmd-section-view-all-${key}`}
            totalCount={() => overview() && count(key) > defaultCap(key) ? count(key) : 0}
            onViewAll={() => switchScope(target)}
          />
          <If when={visible[key]().length > 0}>{renderGrid(key)}</If>
          <If when={overview()}>
            <SectionFooter sectionKey={key} defaultCap={defaultCap(key)} total={() => count(key)} targetScope={target} />
          </If>
        </View>
      </If>
    );
  }

  return (
    <View class="flex-1 flex-col min-h-0">
      <View class="shrink-0" onLayout={e => props.onMeasureFilters(Math.ceil(e.bounds.size.height))}>
      <If when={!props.isLinkMode() && !props.libraryOnly()}>
        <View class="flex-col gap-2 px-5 py-2.5 border-b border-border bg-background/95">
          <View class="flex-row items-center gap-1.5 flex-wrap">
            <ScopePill id="cmd-scope-all" label={t("stream.all")} active={overview} onPress={() => switchScope("all")} />
            <ScopePill id="cmd-scope-local" label={`${t("command.local")} (${count("local")})`}
              active={() => activeScope() === "local"} onPress={() => switchScope("local")} />
            <ScopePill id="cmd-scope-media" label={`${t("command.media")} (${count("media")})`}
              active={() => activeScope() === "media"} onPress={() => switchScope("media")} />
            <If when={socialVisible()}>
              <ScopePill id="cmd-scope-social" label={`${t("command.social")} (${props.socialResults().length})`}
                active={() => activeScope() === "social"} onPress={() => switchScope("social")} />
            </If>
            <ScopePill id="cmd-scope-rss" label={`${t("command.rss")} (${rssCombinedTotal()})`}
              active={() => activeScope() === "rss"} onPress={() => switchScope("rss")} />
            <ScopePill id="cmd-scope-books" label={`${t("command.books")} (${count("books")})`}
              active={() => activeScope() === "books"} onPress={() => switchScope("books")} />
          </View>

          <If when={activeScope() === "social" && socialVisible() && platformCounts().length > 0}>
            <View class="flex-row items-center gap-1.5 flex-wrap">
              <ScopePill
                id="cmd-social-pf-all"
                label={`${t("command.platforms")} (${props.socialResults().length})`}
                active={() => activeSocialPlatform() === "all"}
                onPress={() => switchSocialPlatform("all")}
              />
              <Each of={platformCounts()} key={(it) => it.platform}>
                {(it) => {
                  const badge = platformBadgeMeta(it().platform);
                  return (
                    <ScopePill
                      id={`cmd-social-pf-${it().platform}`}
                      label={`${badge.label} (${it().count})`}
                      active={() => activeSocialPlatform() === it().platform}
                      onPress={() => switchSocialPlatform(it().platform)}
                    />
                  );
                }}
              </Each>
            </View>
          </If>
        </View>
      </If>

      <If when={!props.isLinkMode() && Boolean(props.failedSources())}>
        <View testID="cmd-source-error" class="mx-5 mt-3 flex-row items-center gap-3 rounded-lg bg-muted px-3 py-2">
          <Text class="text-[12px] text-muted-foreground flex-1 min-w-0">
            {t("command.sourceFailure", { sources: props.failedSources() })}
          </Text>
          <SipButton
            testID="cmd-retry-sources"
            size="xs"
            variant="secondary"
            label={t("command.retry")}
            onPress={props.onRetry}
          />
        </View>
      </If>
      </View>
      <Scroll ref={r => { results = r; }} testID="cmd-results-scroll" smoothWheel class="flex-1" contentClass="px-5 py-4 gap-6">
        <If
          when={!props.isLinkMode()}
          else={
            <LinkDirectView
              trimmedQuery={trimmedQ}
              linkSpec={linkSpec}
              subscribing={props.linkSubscribing}
              selectedKey={props.selectedKey}
              onLinkSingleRead={props.onLinkSingleRead}
              onPreviewTarget={props.onPreviewTarget}
              onLinkSubscribe={props.onLinkSubscribe}
            />
          }
        >
          <View class="flex-col gap-6 shrink-0" onLayout={e => props.onMeasureResults(Math.ceil(e.bounds.size.height))}>
            <Each of={sections()} key={(key) => key}>
              {(key) => renderSection(key())}
            </Each>
            <If when={!overview() && scopeTotal() > 0}>
              <SingleScopeFooter />
            </If>
            <If when={showEmpty()}>
              <View testID="cmd-empty" class="py-10 items-center px-6 gap-3">
                <Text class="text-[13px] text-muted-foreground text-center line-clamp-2">
                  {props.libraryOnly() ? t("command.noLocal") : overview()
                    ? t("command.noResults", { query: trimmedQ() }) : t("command.emptyScope")}
                </Text>
                <If when={!overview() && !props.libraryOnly()}>
                  <If when={activeScope() === "social" && activeSocialPlatform() !== "all" && props.socialResults().length > 0}
                    else={<SipButton testID="cmd-empty-all" size="sm" variant="secondary"
                      label={hasAnyResults() ? t("command.allScope") : t("command.searchAll")} onPress={() => switchScope("all")} />}>
                    <SipButton testID="cmd-empty-platform" size="sm" variant="secondary"
                      label={t("command.viewPlatforms")} onPress={() => switchSocialPlatform("all")} />
                  </If>
                </If>
              </View>
            </If>

            <If when={!props.libraryOnly()}>
            {/* On-demand WeChat Official Account bar (free via MP searchbiz or capped top-5 via Dajiala; never auto-fires on keystroke) */}
            <If when={(Boolean(props.wechatMpConfigured?.()) || Boolean(props.wechatDajialaConfigured?.())) && trimmedQ().length >= 2}>
              <View class="flex-col gap-2.5 rounded-xl border border-border bg-card px-4 py-3">
                <View class="flex-row items-center justify-between gap-3">
                  <View class="flex-row items-center gap-2 flex-1 min-w-0">
                    <Ico icon={MessageCircle} size={14} class="text-emerald-600 dark:text-emerald-400" />
                    <Text class="line-clamp-1 text-[12px] text-muted-foreground">
                      {t(props.wechatMpConfigured?.() ? "command.mpFree" : "command.mpPaid")}
                    </Text>
                  </View>
                  <View class="flex-row items-center gap-2" style={{ flexShrink: 0 }}>
                    <SipButton
                      testID="cmd-wechat-remote-search"
                      size="xs"
                      variant="primary"
                      icon={Search}
                      label={() => t(props.wechatMpConfigured?.() ? "command.mpFreeButton" : "command.mpPaidButton")}
                      loadingLabel={t("command.searching")}
                      loading={() => wechatSearching()}
                      onPress={() => {
                        const q = trimmedQ();
                        if (!q || wechatSearching()) return;
                        wechatSearching.set(true);
                        void sipApi
                          .searchWechatAccounts(q, 5)
                          .then((res) => {
                            if (trimmedQ() !== q) return;
                            wechatResults.set(res.accounts);
                            if (res.accounts.length === 0) {
                              notify(t("command.mpEmpty", { q }), "error");
                            }
                          })
                          .catch((e) => {
                            if (trimmedQ() === q) notify(t("command.mpFailure", { error: String(e) }), "error");
                          })
                          .finally(() => wechatSearching.set(false));
                      }}
                    />
                  </View>
                </View>

                <If when={wechatResults().length > 0}>
                  <View class="flex-col gap-1.5 pt-1 border-t border-border">
                    <Each of={wechatResults().slice(0, 5)} key={(a) => a.biz}>
                      {(acc) => (
                        <View class="flex-row items-center justify-between gap-2.5 py-1.5">
                          <View class="flex-row items-center gap-2.5 flex-1 min-w-0">
                            <If
                              when={Boolean(acc().avatar)}
                              else={
                                <View
                                  class="items-center justify-center rounded-full bg-emerald-500/12"
                                  style={{ width: 32, height: 32, flexShrink: 0 }}
                                >
                                  <Ico icon={MessageCircle} size={14} class="text-emerald-600 dark:text-emerald-400" />
                                </View>
                              }
                            >
                              <Image
                                src={acc().avatar!}
                                class="rounded-full object-cover"
                                style={{ width: 32, height: 32, flexShrink: 0 }}
                              />
                            </If>
                            <View class="flex-col flex-1 min-w-0 gap-0.5">
                              <Text class="text-[12.5px] font-medium text-foreground line-clamp-1">
                                {acc().name}
                              </Text>
                              <If when={Boolean(acc().intro)}>
                                <Text class="text-[11px] text-muted-foreground line-clamp-1">
                                  {acc().intro}
                                </Text>
                              </If>
                              <Text class="text-[10.5px] text-muted-foreground/80 line-clamp-1">
                                {[acc().wxid ? t("command.mpId", { id: acc().wxid ?? "" }) : "", acc().ownerName]
                                  .filter(Boolean)
                                  .join(" · ") || acc().ghid || acc().biz}
                              </Text>
                            </View>
                          </View>
                          <SipButton
                            size="xs"
                            variant="primary"
                            icon={Plus}
                            label={t("command.subscribe")}
                            loadingLabel={t("command.subscribing")}
                            loading={() => wechatSubBusy() === `biz:${acc().biz}`}
                            onPress={() => {
                              const k = `biz:${acc().biz}`;
                              if (wechatSubBusy()) return;
                              wechatSubBusy.set(k);
                              void sipApi
                                .subscribeWechatByName({
                                  name: acc().name,
                                  biz: acc().biz,
                                  ghid: acc().ghid,
                                  avatar: acc().avatar,
                                  group: "微信公众号",
                                })
                                .then((res) => {
                                  personalFeeds.set(res.personalFeeds);
                                  notify(t("command.mpAdded", { name: res.feed.title, n: res.count }));
                                })
                                .catch((e) => notify(t("command.subscribeError", { error: String(e) }), "error"))
                                .finally(() => wechatSubBusy.set(null));
                            }}
                          />
                        </View>
                      )}
                    </Each>
                  </View>
                </If>
              </View>
            </If>

            {/* Subtle footer link to full Discover */}
            <View
              testID="cmd-search-discover"
              onPress={() => props.onOpenFullDiscover(trimmedQ())}
              role="button"
              style={{ cursor: "pointer" }}
              class="flex-row items-center justify-between rounded-xl border border-border bg-muted/60 px-4 py-2.5 hover:bg-accent active:opacity-80"
            >
              <View class="flex-row items-center gap-2 flex-1 min-w-0">
                <Ico icon={Compass} size={14} class="text-muted-foreground" />
                <Text class="line-clamp-1 text-[12px] text-muted-foreground">
                  {t("command.discoverHint")}
                </Text>
              </View>
              <Text class="text-[12px] font-medium text-foreground" style={{ flexShrink: 0 }}>
                {t("command.discover")}
              </Text>
            </View>
            </If>
          </View>
        </If>
      </Scroll>
    </View>
  );
}
