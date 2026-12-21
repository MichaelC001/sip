/**
 * [INPUT]: i18n 提供操作和类型标签。commandSources 生成预览和订阅共用的来源标识。depends on nsh primitives (Image, Text, View), appStore (mediaShows, personalFeeds), discoverSearch (isDiscoverSubscribed, normDiscoverUrl, socialTrustTag, LinkDirectSpec), socialMeta (platformBadgeMeta), SipButton, Icons, types
 * [OUTPUT]: 本地命中突出关键词。单条命中占满可用宽度。选中条目自动滚入视口，无需转移输入焦点。exports LinkDirectView, LocalHitsGrid, MediaList, SocialGrid, QiaomuGrid, RssGrid, BooksGrid card renderers (with zero-jitter selectedKey keyboard highlight ring) for CommandSearchCanvas
 * [POS]: Pure presentation card grids extracted from CommandSearchCanvas to keep file sizes modular
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { computed, effect, Image, Text, View, type ViewRef } from "nsh";
import { t } from "../utils/i18n";
import { mediaShows, personalFeeds } from "../store/appStore";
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
  isDiscoverSubscribed,
  commandSources,
  type CommandSource,
  socialTrustTag,
} from "../utils/discoverSearch";
import { platformBadgeMeta } from "../utils/socialMeta";
import { SIP_ACCENT } from "../utils/tokens";
import { SipSpinner } from "./SipArt";
import {
  BookOpen,
  Eye,
  FileText,
  FolderSync,
  Globe,
  Headphones,
  Highlighter,
  Ico,
  Mail,
  MessageCircle,
  Plus,
  Rss,
  Tv,
} from "./Icons";
import { SipButton } from "./SipButton";

export interface SubscribeSourceArgs {
  key: string;
  kind: "media" | "rss" | "social" | "qiaomu";
  url: string;
  label: string;
  group?: string;
  qiaomuSourceId?: string;
}

export interface OpenSubscribedArgs {
  kind: "media" | "rss" | "social" | "qiaomu";
  url: string;
  qiaomuSourceId?: string;
  title: string;
}

interface SourceHandlers {
  subscribingKey: () => string | null;
  onPreviewTarget: (target: DiscoverPreviewTarget) => void;
  onSubscribeSource: (opts: SubscribeSourceArgs) => void;
  onOpenSubscribedChannel: (opts: OpenSubscribedArgs) => void;
  selectedKey?: () => string | null;
}

function selectionRef(selected: () => boolean) {
  let row: ViewRef | null = null;
  function reveal() {
    if (selected()) row?.reveal({ vertical: "nearest", animated: false });
  }
  effect(reveal);
  return (ref: ViewRef | null) => {
    row = ref;
    if (ref) reveal();
  };
}

function SourceActions(props: {
  source: () => CommandSource;
  subscribed: () => boolean;
  actions: SourceHandlers;
}) {
  function activate() {
    const { key, preview: target } = props.source();
    const url = target.kind === "qiaomu" ? target.siteUrl ?? ""
      : target.kind === "rss" ? target.url : target.input;
    const common = {
      kind: target.kind, url,
      qiaomuSourceId: target.kind === "qiaomu" ? target.sourceId : undefined,
    };
    if (props.subscribed()) {
      props.actions.onOpenSubscribedChannel({ ...common, title: target.title });
    } else {
      props.actions.onSubscribeSource({
        ...common, key, label: target.title,
        group: target.kind === "rss" ? target.subtitle : undefined,
      });
    }
  }
  return (
    <View class="flex-row items-center gap-1.5" style={{ flexShrink: 0 }}>
      <SipButton
        testID={`cmd-discover-preview-${props.source().testSuffix}`}
        size="xs"
        variant="secondary"
        icon={props.source().preview.kind === "media" ? Eye : undefined}
        label={t("command.preview")}
        onPress={() => props.actions.onPreviewTarget(props.source().preview)}
      />
      <SipButton
        testID={`cmd-discover-sub-${props.source().testSuffix}`}
        size="xs"
        variant="primary"
        icon={Plus}
        label={t("command.subscribe")}
        loading={() => props.actions.subscribingKey() === props.source().key}
        loadingLabel={t("command.subscribing")}
        done={props.subscribed}
        doneLabel={t("discover.tabSubscribed")}
        onPress={activate}
      />
    </View>
  );
}

function chunkRows<T>(list: T[], cols: number): T[][] {
  const rows: T[][] = [];
  for (let i = 0; i < list.length; i += cols) {
    rows.push(list.slice(i, i + cols));
  }
  return rows;
}

function hitMeta(h: BrainSearchHit): { icon: string; badge: string } {
  switch (h.kind) {
    case "episode":
      return { icon: h.sourceKind === "youtube" ? Tv : Headphones, badge: t("command.episode") };
    case "highlight":
      return { icon: Highlighter, badge: t("command.quote") };
    case "book":
      return { icon: BookOpen, badge: t("command.book") };
    case "obsidian":
      return { icon: FolderSync, badge: t("discover.filterLocal") };
    default:
      return { icon: FileText, badge: t("stream.modalityArticle") };
  }
}

function dividerIcon(div: string): string {
  switch (div) {
    case "微信公众号":
      return MessageCircle;
    case "播客":
      return Headphones;
    case "Newsletter":
      return Mail;
    default:
      return Globe;
  }
}

export function LinkDirectView(props: {
  trimmedQuery: () => string;
  linkSpec: () => {
    normalizedUrl: string;
    kind: "media" | "rss" | "social";
    isSinglePost: boolean;
    previewTarget: DiscoverPreviewTarget;
    singleLabel: string;
    previewLabel: string;
    subscribeLabel: string;
  };
  onLinkSingleRead: (raw: string) => void;
  onPreviewTarget: (target: DiscoverPreviewTarget) => void;
  onLinkSubscribe: (normalizedUrl: string, kind: "media" | "rss" | "social") => void;
  subscribing?: () => boolean;
  selectedKey?: () => string | null;
}) {
  const isBusy = () => Boolean(props.subscribing?.());
  const isSel = (k: string) => props.selectedKey?.() === k;
  return (
    <View class="flex-col gap-3">
      <Text class="text-[12px] font-semibold text-muted-foreground">{t("command.linkActions")}</Text>
      <If when={props.linkSpec().isSinglePost}>
        <View
          testID="cmd-link-single"
          accessibilityState={{ selected: isSel("link:single") }}
          onPress={() => props.onLinkSingleRead(props.trimmedQuery())}
          role="button"
          style={{ cursor: "pointer" }}
          class={
            isSel("link:single")
              ? "flex-row items-center justify-between gap-3 rounded-xl border border-sip-dot/30 bg-accent px-4 py-3 active:opacity-80"
              : "flex-row items-center justify-between gap-3 rounded-xl border border-border bg-card px-4 py-3 hover:bg-accent active:opacity-80"
          }
        >
          <View class="flex-row items-center gap-3 flex-1 min-w-0">
            <View class="w-9 h-9 rounded-lg bg-sip-dot/12 items-center justify-center">
              <Ico icon={BookOpen} size={16} class={SIP_ACCENT.icon} />
            </View>
            <View class="flex-1 min-w-0 flex-col gap-0.5">
              <Text class="line-clamp-1 text-[13.5px] font-semibold text-foreground">
                {props.linkSpec().singleLabel}
              </Text>
              <Text class="line-clamp-1 text-[11.5px] text-muted-foreground">
                {t("command.readNow")}
              </Text>
            </View>
          </View>
          <Text class={`text-[11px] font-medium ${SIP_ACCENT.text}`}>{t("command.readAction")}</Text>
        </View>
      </If>

      <View
        testID="cmd-link-preview"
        accessibilityState={{ selected: isSel("link:preview") }}
        onPress={() => props.onPreviewTarget(props.linkSpec().previewTarget)}
        role="button"
        style={{ cursor: "pointer" }}
        class={
          isSel("link:preview")
            ? "flex-row items-center justify-between gap-3 rounded-xl border border-sip-dot/30 bg-accent px-4 py-3 active:opacity-80"
            : "flex-row items-center justify-between gap-3 rounded-xl border border-border bg-card px-4 py-3 hover:bg-accent active:opacity-80"
        }
      >
        <View class="flex-row items-center gap-3 flex-1 min-w-0">
          <View class="w-9 h-9 rounded-lg bg-muted items-center justify-center">
            <Ico icon={Eye} size={16} class="text-muted-foreground" />
          </View>
          <View class="flex-1 min-w-0 flex-col gap-0.5">
            <Text class="line-clamp-1 text-[13.5px] font-semibold text-foreground">
              {props.linkSpec().previewLabel}
            </Text>
            <Text class="line-clamp-1 text-[11.5px] text-muted-foreground">
              {props.linkSpec().normalizedUrl}
            </Text>
          </View>
        </View>
        <Text class="text-[11px] font-medium text-muted-foreground">{t("command.previewAction")}</Text>
      </View>

      <View
        testID="cmd-link-subscribe"
        accessibilityState={{ selected: isSel("link:subscribe") }}
        onPress={() => {
          if (isBusy()) return;
          props.onLinkSubscribe(props.linkSpec().normalizedUrl, props.linkSpec().kind);
        }}
        role="button"
        style={{ cursor: isBusy() ? "not-allowed" : "pointer" }}
        class={`flex-row items-center justify-between gap-3 rounded-xl border ${
          isSel("link:subscribe") ? "border-sip-dot bg-accent" : "border-border bg-card"
        } px-4 py-3 ${
          isBusy() ? "opacity-75" : "hover:bg-accent active:opacity-80"
        }`}
      >
        <View class="flex-row items-center gap-3 flex-1 min-w-0">
          <View class="w-9 h-9 rounded-lg bg-muted items-center justify-center">
            <If
              when={isBusy()}
              else={<Ico icon={Plus} size={16} class="text-foreground" />}
            >
              <SipSpinner size={15} color={SIP_ACCENT.mark} />
            </If>
          </View>
          <View class="flex-1 min-w-0 flex-col gap-0.5">
            <Text class="line-clamp-1 text-[13.5px] font-semibold text-foreground">
              {props.linkSpec().subscribeLabel}
            </Text>
            <Text class="line-clamp-1 text-[11.5px] text-muted-foreground">
              {t("command.openFeed")}
            </Text>
          </View>
        </View>
        <Text class="text-[11px] font-medium text-foreground">
          {t(isBusy() ? "command.subscribing" : "command.subscribe")}
        </Text>
      </View>
    </View>
  );
}

function HitLine(props: { text: string; terms: string[]; title?: boolean }) {
  const fragments = computed(() => {
    const text = props.text;
    const lower = text.toLowerCase();
    for (const term of props.terms ?? []) {
      if (!term.trim()) continue;
      const index = lower.indexOf(term.toLowerCase());
      if (index < 0 || lower.length !== text.length) continue;
      return [text.slice(0, index), text.slice(index, index + term.length), text.slice(index + term.length)];
    }
    return [text, "", ""];
  });
  return (
    <Text class={props.title ? "line-clamp-1 text-[14px] font-semibold text-foreground flex-1" : "line-clamp-1 text-[12.5px] text-muted-foreground"}>
      {fragments()[0]}<Text class="text-sip-accent font-semibold">{fragments()[1]}</Text>{fragments()[2]}
    </Text>
  );
}

export function LocalHitsGrid(props: {
  items: () => BrainSearchHit[];
  onOpenLocalHit: (hit: BrainSearchHit) => void;
  selectedKey?: () => string | null;
}) {
  return (
    <View class="flex-col gap-2.5">
      <Each of={chunkRows(props.items(), 2)}>
        {(row) => (
          <View class="flex-row gap-3">
            <Each of={row()}>
              {(h) => {
                const meta = computed(() => hitMeta(h()));
                const navKey = () => `local:${h().kind}:${h().id}`;
                const isSel = () => props.selectedKey?.() === navKey();
                const reveal = selectionRef(isSel);
                return (
                  <View
                    ref={reveal}
                    accessibilityState={{ selected: isSel() }}
                    accessibilityLabel={`${meta().badge} · ${h().title || h().snippet}`}
                    testID={`cmd-hit-${h().kind}-${h().id}`}
                    onPress={() => props.onOpenLocalHit(h())}
                    role="button"
                    style={{ cursor: "pointer" }}
                    class={
                      isSel()
                        ? "flex-1 min-w-0 flex-row items-start gap-2.5 rounded-xl border border-sip-dot/30 bg-sip-dot/[0.08] px-3.5 py-2.5 active:opacity-80"
                        : "flex-1 min-w-0 flex-row items-start gap-2.5 rounded-xl border border-border bg-card px-3.5 py-2.5 hover:bg-accent active:opacity-80"
                    }
                  >
                    <View class="items-center justify-center mt-0.5" style={{ flexShrink: 0 }}>
                      <Ico icon={meta().icon} size={17} class="text-muted-foreground" />
                    </View>
                    <View class="flex-1 min-w-0 flex-col gap-0.5">
                      <View class="flex-row items-center gap-1.5">
                        <HitLine title text={h().title || h().snippet} terms={h().matchedTerms} />
                        <View class="rounded bg-muted px-1.5 py-0.5" style={{ flexShrink: 0 }}>
                          <Text class="text-[11px] font-medium text-muted-foreground">
                            {meta().badge}
                          </Text>
                        </View>
                      </View>
                      <If when={Boolean(h().subtitle)}>
                        <Text class="line-clamp-1 text-[12px] text-muted-foreground">
                          {h().subtitle}
                        </Text>
                      </If>
                      <If when={Boolean(h().title && h().snippet) && h().snippet !== h().title}>
                        <HitLine text={h().snippet} terms={h().matchedTerms} />
                      </If>
                    </View>
                  </View>
                );
              }}
            </Each>
          </View>
        )}
      </Each>
    </View>
  );
}

export function MediaList(props: SourceHandlers & { items: () => MediaSearchResult[] }) {
  return (
    <View class="flex-col gap-2">
      <Each of={props.items()}>
        {(r) => {
          const sub = () =>
            isDiscoverSubscribed(r().feedUrl, "media", mediaShows(), personalFeeds());
          const source = computed(() => commandSources.media(r()));
          const isSel = () => props.selectedKey?.() === source().key;
          const reveal = selectionRef(isSel);
          return (
            <View
              ref={reveal}
              testID={`cmd-card-${source().testSuffix}`}
              accessibilityState={{ selected: isSel() }}
              class={
                isSel()
                  ? "flex-row items-center justify-between gap-3 rounded-xl border border-sip-dot/30 bg-accent px-3.5 py-2.5"
                  : "flex-row items-center justify-between gap-3 rounded-xl border border-border bg-card px-3.5 py-2.5 hover:bg-accent"
              }
            >
              <View
                onPress={() => props.onPreviewTarget(source().preview)}
                role="button"
                style={{ cursor: "pointer" }}
                class="flex-1 min-w-0 flex-row items-center gap-3 overflow-hidden active:opacity-75"
              >
                <If
                  when={r().cover}
                  else={
                    <View class="w-11 h-11 rounded-lg bg-muted items-center justify-center border border-border" style={{ flexShrink: 0 }}>
                      <Ico
                        icon={r().isVideo ? Tv : Headphones}
                        size={17}
                        class="text-muted-foreground"
                      />
                    </View>
                  }
                >
                  {(img) => (
                    <Image
                      src={img()}
                      class="rounded-lg border border-black/5 bg-muted"
                      style={{ width: 44, height: 44, flexShrink: 0 }}
                    />
                  )}
                </If>
                <View class="flex-1 min-w-0 flex-col gap-0.5">
                  <View class="flex-row items-center gap-1.5">
                    <Text class="line-clamp-1 text-[13.5px] font-semibold text-foreground">
                      {r().title}
                    </Text>
                    <Text class="text-[11px] text-muted-foreground" style={{ flexShrink: 0 }}>
                      · {t(r().isVideo ? "command.video" : "command.podcastType")}
                    </Text>
                  </View>
                  <Text class="line-clamp-1 text-[12px] text-muted-foreground">
                    {r().author || t(r().isVideo ? "command.video" : "command.podcastType")}
                    <If when={Boolean(r().episodes)}>
                      {` · ${t("command.episodeCount", { n: r().episodes ?? 0 })}`}
                    </If>
                  </Text>
                </View>
              </View>
              <SourceActions source={source} subscribed={sub} actions={props} />
            </View>
          );
        }}
      </Each>
    </View>
  );
}

export function SocialGrid(props: SourceHandlers & { items: () => SocialSearchPerson[] }) {
  return (
    <View class="flex-col gap-2.5">
      <Each of={chunkRows(props.items(), 2)}>
        {(row) => (
          <View class="flex-row gap-3">
            <Each of={row()}>
              {(p) => {
                const sub = () =>
                  isDiscoverSubscribed(p().inputUrl, "social", mediaShows(), personalFeeds());
                const badge = platformBadgeMeta(p().platform);
                const trust = socialTrustTag(p());
                const source = computed(() => commandSources.social(p()));
                const isSel = () => props.selectedKey?.() === source().key;
                const reveal = selectionRef(isSel);
                return (
                  <View
                    ref={reveal}
                    testID={`cmd-card-${source().testSuffix}`}
                    accessibilityState={{ selected: isSel() }}
                    class={
                      isSel()
                        ? "flex-1 min-w-0 flex-row items-center justify-between gap-2.5 rounded-xl border border-sip-dot/30 bg-accent px-3.5 py-2.5"
                        : "flex-1 min-w-0 flex-row items-center justify-between gap-2.5 rounded-xl border border-border bg-card px-3.5 py-2.5 hover:bg-accent"
                    }
                  >
                    <View
                      onPress={() => props.onPreviewTarget(source().preview)}
                      role="button"
                      style={{ cursor: "pointer" }}
                      class="flex-1 min-w-0 flex-row items-center gap-2.5 overflow-hidden active:opacity-75"
                    >
                      <If
                        when={p().avatar}
                        else={
                          <View class="w-9 h-9 rounded-full bg-muted items-center justify-center border border-border" style={{ flexShrink: 0 }}>
                            <Text class="text-[12.5px] font-semibold text-sip-accent">
                              {p().name.slice(0, 1).toUpperCase()}
                            </Text>
                          </View>
                        }
                      >
                        {(av) => (
                          <Image
                            src={av()}
                            class="rounded-full bg-muted"
                            style={{ width: 36, height: 36, flexShrink: 0 }}
                          />
                        )}
                      </If>
                      <View class="flex-1 min-w-0 flex-col gap-0.5 overflow-hidden">
                        <View class="flex-row items-center gap-1.5">
                          <Text class="line-clamp-1 text-[13.5px] font-semibold text-foreground">
                            {p().name}
                          </Text>
                          <View class={`rounded px-1.5 py-0.5 ${badge.pillClass}`} style={{ flexShrink: 0 }}>
                            <Text class={`text-[10px] font-medium ${badge.textClass}`}>
                              {badge.label}
                            </Text>
                          </View>
                          <If when={trust !== null}>
                            <View
                              class={
                                trust?.tone === "curated"
                                  ? "rounded bg-[#FFF3E6] dark:bg-[#322315] px-1.5 py-0.5"
                                  : trust?.tone === "verified"
                                    ? "rounded bg-[#EBF5FF] dark:bg-[#17283D] px-1.5 py-0.5"
                                    : "rounded bg-muted px-1.5 py-0.5"
                              }
                              style={{ flexShrink: 0 }}
                            >
                              <Text
                                class={
                                  trust?.tone === "curated"
                                    ? "text-[10px] font-medium text-[#C85A11] dark:text-[#FDBA74]"
                                    : trust?.tone === "verified"
                                      ? "text-[10px] font-medium text-[#1D4ED8] dark:text-[#93C5FD]"
                                      : "text-[10px] font-medium text-muted-foreground"
                                }
                              >
                                {trust?.label ?? ""}
                              </Text>
                            </View>
                          </If>
                        </View>
                        <Text class="line-clamp-1 text-[11.5px] text-muted-foreground">
                          {[p().handle, p().followers].filter(Boolean).join(" · ")}
                        </Text>
                        <If when={p().bio !== ""}>
                          <Text class="line-clamp-1 text-[11.5px] text-muted-foreground">
                            {p().bio}
                          </Text>
                        </If>
                      </View>
                    </View>
                    <SourceActions source={source} subscribed={sub} actions={props} />
                  </View>
                );
              }}
            </Each>
            <If when={row().length < 2}>
              <View class="flex-1" />
            </If>
          </View>
        )}
      </Each>
    </View>
  );
}

export function QiaomuGrid(props: SourceHandlers & { items: () => QiaomuSource[] }) {
  return (
    <View class="flex-col gap-2.5">
      <Each of={chunkRows(props.items(), 2)}>
        {(row) => (
          <View class="flex-row gap-3">
            <Each of={row()}>
              {(src) => {
                const sub = () => src().subscribed !== false;
                const source = computed(() => commandSources.qiaomu(src()));
                const isSel = () => props.selectedKey?.() === source().key;
                const reveal = selectionRef(isSel);
                return (
                  <View
                    ref={reveal}
                    testID={`cmd-card-${source().testSuffix}`}
                    accessibilityState={{ selected: isSel() }}
                    class={
                      isSel()
                        ? "flex-1 min-w-0 flex-row items-center justify-between gap-2.5 rounded-xl border border-sip-dot/30 bg-accent px-3.5 py-2.5"
                        : "flex-1 min-w-0 flex-row items-center justify-between gap-2.5 rounded-xl border border-border bg-card px-3.5 py-2.5 hover:bg-accent"
                    }
                  >
                    <View
                      onPress={() => props.onPreviewTarget(source().preview)}
                      role="button"
                      style={{ cursor: "pointer" }}
                      class="flex-1 min-w-0 flex-row items-center gap-2.5 overflow-hidden active:opacity-75"
                    >
                      <View class="w-8 h-8 rounded-lg bg-muted items-center justify-center" style={{ flexShrink: 0 }}>
                        <Ico icon={dividerIcon(src().divider)} size={14} class="text-sip-accent" />
                      </View>
                      <View class="flex-1 min-w-0 flex-col gap-0.5">
                        <Text class="line-clamp-1 text-[13.5px] font-semibold text-foreground">
                          {src().name}
                        </Text>
                        <Text class="line-clamp-2 text-[11.5px] leading-[16px] text-muted-foreground">
                          {src().description?.trim()
                            ? `${src().divider} · ${src().description!.trim()}`
                            : t("command.featuredGroup", { name: src().divider })}
                        </Text>
                      </View>
                    </View>
                    <SourceActions source={source} subscribed={sub} actions={props} />
                  </View>
                );
              }}
            </Each>
            <If when={row().length < 2}>
              <View class="flex-1" />
            </If>
          </View>
        )}
      </Each>
    </View>
  );
}

export function RssGrid(props: SourceHandlers & { items: () => DiscoveryItem[] }) {
  return (
    <View class="flex-col gap-2.5">
      <Each of={chunkRows(props.items(), 2)}>
        {(row) => (
          <View class="flex-row gap-3">
            <Each of={row()}>
              {(item) => {
                const sub = () =>
                  isDiscoverSubscribed(item().url, "rss", mediaShows(), personalFeeds());
                const source = computed(() => commandSources.rss(item()));
                const isSel = () => props.selectedKey?.() === source().key;
                const reveal = selectionRef(isSel);
                return (
                  <View
                    ref={reveal}
                    testID={`cmd-card-${source().testSuffix}`}
                    accessibilityState={{ selected: isSel() }}
                    class={
                      isSel()
                        ? "flex-1 min-w-0 flex-row items-center justify-between gap-2.5 rounded-xl border border-sip-dot/30 bg-accent px-3.5 py-2.5"
                        : "flex-1 min-w-0 flex-row items-center justify-between gap-2.5 rounded-xl border border-border bg-card px-3.5 py-2.5 hover:bg-accent"
                    }
                  >
                    <View
                      onPress={() => props.onPreviewTarget(source().preview)}
                      role="button"
                      style={{ cursor: "pointer" }}
                      class="flex-1 min-w-0 flex-col gap-0.5 overflow-hidden active:opacity-75"
                    >
                      <View class="flex-row items-center gap-1.5">
                        <Ico icon={Rss} size={13} class="text-muted-foreground" />
                        <Text class="line-clamp-1 text-[13.5px] font-semibold text-foreground flex-1">
                          {item().name}
                        </Text>
                      </View>
                      <Text class="line-clamp-1 text-[11.5px] text-muted-foreground">
                        {[item().subtitle, item().description].filter(Boolean).join(" · ")}
                      </Text>
                    </View>
                    <SourceActions source={source} subscribed={sub} actions={props} />
                  </View>
                );
              }}
            </Each>
            <If when={row().length < 2}>
              <View class="flex-1" />
            </If>
          </View>
        )}
      </Each>
    </View>
  );
}

export function BooksGrid(props: {
  items: () => HackerBookEntry[];
  onOpenBookDiscover: (bookQuery: string) => void;
  selectedKey?: () => string | null;
}) {
  return (
    <View class="flex-col gap-2.5">
      <Each of={chunkRows(props.items(), 2)}>
        {(row) => (
          <View class="flex-row gap-3">
            <Each of={row()}>
              {(b) => {
                const title = b().tz ? `${b().tz} · ${b().t}` : b().t;
                const navKey = () => `book:${b().id}`;
                const isSel = () => props.selectedKey?.() === navKey();
                const meta = [(b().a || []).slice(0, 2).join(", "), b().y ? String(b().y) : ""]
                  .filter(Boolean)
                  .join(" · ");
                const reveal = selectionRef(isSel);
                return (
                  <View
                    ref={reveal}
                    accessibilityState={{ selected: isSel() }}
                    class={
                      isSel()
                        ? "flex-1 min-w-0 flex-row items-center justify-between gap-2.5 rounded-xl border border-sip-dot/30 bg-accent px-3.5 py-2.5"
                        : "flex-1 min-w-0 flex-row items-center justify-between gap-2.5 rounded-xl border border-border bg-card px-3.5 py-2.5 hover:bg-accent"
                    }
                  >
                    <View
                      onPress={() => props.onOpenBookDiscover(b().tz || b().t)}
                      role="button"
                      style={{ cursor: "pointer" }}
                      class="flex-1 min-w-0 flex-col gap-0.5 overflow-hidden active:opacity-75"
                    >
                      <Text class="line-clamp-1 text-[13.5px] font-semibold text-foreground">
                        {title}
                      </Text>
                      <If when={Boolean(meta)}>
                        <Text class="line-clamp-1 text-[11.5px] text-muted-foreground">
                          {meta}
                        </Text>
                      </If>
                    </View>
                    <SipButton
                      size="xs"
                      variant="secondary"
                      label={t("command.view")}
                      onPress={() => props.onOpenBookDiscover(b().tz || b().t)}
                    />
                  </View>
                );
              }}
            </Each>
            <If when={row().length < 2}>
              <View class="flex-1" />
            </If>
          </View>
        )}
      </Each>
    </View>
  );
}
