/**
 * [INPUT]: sipApi 提供 TED 公开目录。DiscoverPrimitives 提供栏目标题与重试按钮。
 * [OUTPUT]: createTedOverview 保存本页推荐。DiscoverTedOverview 首次显示时取六条演讲。
 * [POS]: DiscoverView 保存请求状态。切换栏目保留卡片。网络失败后只接受主动重试。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { Image, signal, Text, View } from "nsh";
import { sipApi } from "../api/client";
import { formatDuration } from "../utils/format";
import { t } from "../utils/i18n";
import { chunkRows, DiscoverNoticeBar, DiscoverSectionHeader } from "./DiscoverPrimitives";
import { Ico, Tv } from "./Icons";

const LIMIT = 6;
type OpenPreview = (feedUrl: string, title: string) => void;
type Talk = Awaited<ReturnType<typeof sipApi.tedBrowse>>["results"][number];

export function createTedOverview() {
  const talks = signal<Talk[]>([]);
  const phase = signal<"idle" | "loading" | "ready" | "failed">("idle");
  async function load(from: "idle" | "failed") {
    if (phase() !== from) return;
    phase.set("loading");
    try {
      const result = await sipApi.tedBrowse("newest", LIMIT);
      talks.set(result.results.slice(0, LIMIT));
      phase.set("ready");
    } catch {
      phase.set("failed");
    }
  }
  return { talks, phase, load };
}

export function DiscoverTedOverview(props: {
  overview: ReturnType<typeof createTedOverview>;
  onBrowse: () => void;
  onPreview: OpenPreview;
}) {
  void props.overview.load("idle");
  return (
    <If
      when={props.overview.phase() === "failed"}
      else={
        <If when={props.overview.talks().length > 0}>
          <View testID="discover-ted-overview-section" class="flex-col gap-3">
            <DiscoverSectionHeader
              title={t("discover.tedTitle")}
              subtitle={t("discover.tedSubtitle")}
              actionLabel={t("discover.tedBrowse")}
              onAction={props.onBrowse}
            />
            <View class="flex-col gap-2.5">
              <Each of={chunkRows(props.overview.talks(), 2)}>
                {(row) => (
                  <View class="flex-row gap-3">
                    <Each of={row()}>
                      {(talk) => (
                        <TalkCard talk={talk} onPreview={props.onPreview} />
                      )}
                    </Each>
                    <If when={row().length < 2}>
                      <View class="flex-1" />
                    </If>
                  </View>
                )}
              </Each>
            </View>
          </View>
        </If>
      }
    >
      <DiscoverNoticeBar
        message={() => t("discover.tedUnavailable")}
        actionLabel={() => t("command.retry")}
        actionTestID="discover-ted-retry"
        onAction={() => void props.overview.load("failed")}
      />
    </If>
  );
}

function TalkCard(props: { talk: () => Talk; onPreview: OpenPreview }) {
  const talk = props.talk;
  return (
    <View
      testID={`discover-ted-card-${talk().slug}`}
      role="button"
      accessibilityLabel={talk().title}
      style={{ cursor: "pointer" }}
      onPress={() => props.onPreview(talk().feedUrl, talk().title)}
      class="flex-1 min-w-0 rounded-xl border border-border bg-card p-3 flex-row items-center gap-3 hover:bg-accent active:opacity-80"
    >
      <If
        when={Boolean(talk().cover)}
        else={
          <View
            class="rounded-lg bg-muted items-center justify-center shrink-0"
            style={{ width: 92, height: 54 }}
          >
            <Ico icon={Tv} size={18} class="text-muted-foreground" />
          </View>
        }
      >
        <Image
          src={talk().cover!}
          style={{ width: 92, height: 54 }}
          class="rounded-lg bg-muted object-cover shrink-0"
        />
      </If>
      <View class="flex-1 min-w-0 flex-col gap-1">
        <Text class="line-clamp-2 text-[13px] font-semibold leading-[18px] text-foreground">
          {talk().title}
        </Text>
        <View class="flex-row items-center gap-1.5 min-w-0">
          <Text class="min-w-0 shrink line-clamp-1 text-[11.5px] text-muted-foreground">
            {talk().author}
          </Text>
          <If when={Boolean(talk().duration)}>
            <Text class="shrink-0 text-[11px] text-muted-foreground">
              {`· ${formatDuration(talk().duration!)}`}
            </Text>
          </If>
          <If when={talk().hasSubtitles === true}>
            <Text class="shrink-0 text-[10.5px] font-medium text-[#C82317] dark:text-[#FF7B72]">
              {t("discover.tedCaptions")}
            </Text>
          </If>
        </View>
      </View>
    </View>
  );
}
