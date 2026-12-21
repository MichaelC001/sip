/**
 * [INPUT]: appStore 提供三类来源与跳转。SubscriptionRemoveDialog 确认单条退订。
 * [OUTPUT]: DiscoverManageTab 合并筛选文件夹、订阅源和节目。零结果只提示一次。
 * [POS]: 探索发现的订阅清单。复用设置的目录编辑与退订保护。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { computed, Image, signal, Text, View } from "nsh";
import {
  subscribedShows,
  obsidianSources,
  openSettingsPage,
  personalFeeds,
  selectChannel,
} from "../store/appStore";
import { requestSubscriptionRemoval } from "./SubscriptionRemoveDialog";
import { Headphones, Trash2, Tv } from "./Icons";
import {
  DiscoverFilterInput,
  DiscoverMonogram,
  DiscoverSectionHeader,
  formatCleanHost,
} from "./DiscoverPrimitives";
import { SettingsObsidianSection } from "./SettingsObsidianPanel";
import { t } from "../utils/i18n";
import { SipEmptyState } from "./SipEmptyState";
import { SipButton } from "./SipButton";

type Kind = "all" | "rss" | "media" | "local";

export function DiscoverManageTab(props: { browse: () => void }) {
  const filterQuery = signal("");
  const kindFilter = signal<Kind>("all");

  const trimmed = computed(() => filterQuery().trim().toLowerCase());

  const filteredFeeds = computed(() => {
    const q = trimmed();
    const list = personalFeeds();
    if (!q) return list;
    return list.filter(
      (f) =>
        f.title.toLowerCase().includes(q) ||
        f.url.toLowerCase().includes(q) ||
        (f.groupName ?? "").toLowerCase().includes(q),
    );
  });

  const filteredShows = computed(() => {
    const q = trimmed();
    const list = subscribedShows();
    if (!q) return list;
    return list.filter(
      (s) =>
        s.title.toLowerCase().includes(q) ||
        (s.author ?? "").toLowerCase().includes(q) ||
        s.feedUrl.toLowerCase().includes(q),
    );
  });

  const filteredFolders = computed(() => {
    const q = trimmed();
    return !q ? obsidianSources() : obsidianSources().filter(s =>
      s.name.toLowerCase().includes(q) || s.folderPath.toLowerCase().includes(q),
    );
  });
  const hasFeeds = () => (kindFilter() === "all" || kindFilter() === "rss") && filteredFeeds().length > 0;
  const hasShows = () => (kindFilter() === "all" || kindFilter() === "media") && filteredShows().length > 0;
  const hasFolders = () => (kindFilter() === "all" || kindFilter() === "local") && filteredFolders().length > 0;
  const total = computed(() => filteredFeeds().length + filteredShows().length + filteredFolders().length);
  const filters: [Kind, Parameters<typeof t>[0], () => number][] = [
    ["all", "discover.filterAll", total],
    ["rss", "discover.filterFeeds", () => filteredFeeds().length],
    ["media", "discover.filterShows", () => filteredShows().length],
    ["local", "discover.filterLocal", () => filteredFolders().length],
  ];
  function reset() {
    filterQuery.set("");
    kindFilter.set("all");
  }

  return (
    <View class="flex-col gap-5">
      <View class="flex-row flex-wrap items-center justify-between gap-2.5">
        <View class="flex-row flex-wrap items-center gap-1">
          {filters.map(([id, key, count]) => {
            const on = () => kindFilter() === id;
            return (
              <View
                testID={`discover-manage-${id}`}
                role="button" accessibilityState={{ selected: on() }}
                accessibilityLabel={`${t(key)} ${count()}`}
                onPress={() => kindFilter.set(id)}
                style={{ cursor: "pointer", height: 32 }}
                class={`flex-row items-center gap-1.5 rounded-lg px-2.5 ${on() ? "bg-primary/10" : "hover:bg-accent active:opacity-75"}`}
              >
                <Text class={on() ? "text-[13px] font-semibold text-primary" : "text-[13px] text-foreground"}>
                  {t(key)}
                </Text>
                <Text class={on() ? "text-[12px] text-primary" : "text-[12px] text-muted-foreground"}>{count()}</Text>
              </View>
            );
          })}
        </View>
        <View class="flex-row items-center gap-1.5">
          <DiscoverFilterInput testID="discover-manage-filter" value={filterQuery}
            onChange={v => filterQuery.set(v)} placeholder={() => t("discover.filterHint")} width={226} />
          <SipButton size="sm" variant="ghost" label={() => t("discover.filterBatch")}
            onPress={() => openSettingsPage("feeds")} />
        </View>
      </View>
      <If when={!hasFeeds() && !hasShows() && !hasFolders()}>
        <SipEmptyState compact kind="compass"
          title={t(trimmed() ? "discover.filterEmpty" : "discover.manageEmpty")}
          primaryAction={trimmed() || kindFilter() !== "all"
            ? { testID: "discover-manage-reset", label: t("discover.reset"), onPress: reset }
            : { testID: "discover-manage-browse", label: t("discover.browse"), onPress: props.browse }} />
      </If>
      <If when={hasFolders()}>
        <SettingsObsidianSection compact sources={filteredFolders} />
      </If>
      <If when={hasFeeds()}>
        <View class="flex-col gap-2.5">
          <DiscoverSectionHeader title={t("discover.filterFeeds")} />
          <View class="rounded-xl border border-border bg-card overflow-hidden">
            <Each of={filteredFeeds()}>
              {(feed, idx) => (
                <View
                  class={`flex-row items-center justify-between gap-3 px-4 py-2.5 hover:bg-accent ${
                    idx() > 0 ? "border-t border-border" : ""
                  }`}
                >
                  <View
                    onPress={() =>
                      void selectChannel({
                        mode: feed().feedKind === "social" ? "social" : "personal",
                        feedId: feed().id,
                        label: feed().title,
                      })
                    }
                    role="button" accessibilityLabel={feed().title}
                    style={{ cursor: "pointer" }}
                    class="flex-1 min-w-0 flex-row items-center gap-3 overflow-hidden active:opacity-75"
                  >
                    <DiscoverMonogram
                      name={feed().title}
                      size={32}
                      tone={feed().platform === "wechat" ? "wechat" : "auto"}
                    />
                    <View class="flex-1 min-w-0 flex-col gap-0.5 overflow-hidden">
                      <View class="flex-row items-center gap-1.5 min-w-0">
                        <Text class="line-clamp-1 text-[13.5px] font-medium text-foreground shrink">
                          {feed().title}
                        </Text>
                        <If when={Boolean(feed().groupName)}>
                          <View class="rounded-md bg-muted px-1.5 py-0.5" style={{ flexShrink: 0 }}>
                            <Text class="text-[10px] text-muted-foreground">{feed().groupName}</Text>
                          </View>
                        </If>
                      </View>
                      <Text class="line-clamp-1 text-[11.5px] text-muted-foreground">
                        {formatCleanHost(feed().url)}
                      </Text>
                    </View>
                  </View>
                  <SipButton testID={`discover-remove-feed-${feed().id}`}
                    size="sm"
                    variant="ghost"
                    icon={Trash2}
                    label={() => t("discover.removeShort")}
                    onPress={() => requestSubscriptionRemoval({ kind: "feed", id: feed().id, title: feed().title })}
                  />
                </View>
              )}
            </Each>
          </View>
        </View>
      </If>
      <If when={hasShows()}>
        <View class="flex-col gap-2.5">
          <DiscoverSectionHeader title={t("discover.filterShows")} />
          <View class="rounded-xl border border-border bg-card overflow-hidden">
            <Each of={filteredShows()}>
              {(show, idx) => (
                <View
                  class={`flex-row items-center justify-between gap-3 px-4 py-2.5 hover:bg-accent ${
                    idx() > 0 ? "border-t border-border" : ""
                  }`}
                >
                  <View
                    onPress={() =>
                      void selectChannel({
                        mode: "media",
                        showId: show().id,
                        label: show().title,
                      })
                    }
                    role="button" accessibilityLabel={show().title}
                    style={{ cursor: "pointer" }}
                    class="flex-1 min-w-0 flex-row items-center gap-3 overflow-hidden active:opacity-75"
                  >
                    <If
                      when={Boolean(show().cover)}
                      else={
                        <DiscoverMonogram
                          name={show().title}
                          icon={
                            show().kind === "youtube" || show().kind === "bilibili"
                              ? Tv
                              : Headphones
                          }
                          size={32}
                          tone="neutral"
                        />
                      }
                    >
                      <Image
                        src={show().cover!}
                        class="rounded-lg bg-muted object-cover border border-border/60"
                        style={{ width: 32, height: 32, flexShrink: 0 }}
                      />
                    </If>
                    <View class="flex-1 min-w-0 flex-col gap-0.5 overflow-hidden">
                      <Text class="line-clamp-1 text-[13.5px] font-medium text-foreground">
                        {show().title}
                      </Text>
                      <Text class="line-clamp-1 text-[11.5px] text-muted-foreground">
                        {[show().author, formatCleanHost(show().feedUrl)].filter(Boolean).join(" · ")}
                      </Text>
                    </View>
                  </View>
                  <SipButton testID={`discover-remove-show-${show().id}`}
                    size="sm"
                    variant="ghost"
                    icon={Trash2}
                    label={() => t("discover.removeShort")}
                    onPress={() => requestSubscriptionRemoval({ kind: "show", id: show().id, title: show().title })}
                  />
                </View>
              )}
            </Each>
          </View>
        </View>
      </If>
    </View>
  );
}
