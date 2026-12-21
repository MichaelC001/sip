/**
 * [INPUT]: appStore 推送后台任务。downloadProgress 生成阶段、速率和真实比例。sipApi 请求取消。
 * [OUTPUT]: MediaDownloadDock 提供实时进度、收起、查看全部与取消。保留旧的格式化入口。
 * [POS]: SipShell 右下角。与任务中心共用状态。未知总量时隐藏进度条，保留行高。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { computed, createMotion, effect, reduceMotion, signal, Text, untracked, View } from "nsh";
import { sipApi } from "../api/client";
import { openActivityCenter } from "../store/activity";
import { activeTasks, notify, refreshActiveTasksNow, toastMessage } from "../store/appStore";
import { downloadPercent, formatDownloadStageLabel, orderedDownloads } from "../utils/downloadProgress";
import { t } from "../utils/i18n";
import { ChevronUp, Download, Ico, Minus, X } from "./Icons";
import { SipSpinner } from "./SipArt";
import { SipTooltip } from "./SipTooltip";

export { formatDownloadStageLabel, type DownloadLabelParts } from "../utils/downloadProgress";

function DockAction(props: {
  id: string;
  icon: string;
  label: () => string;
  press: () => void;
  disabled?: () => boolean;
}) {
  return (
    <View
      testID={props.id}
      role="button"
      accessibilityLabel={props.label()}
      accessibilityState={{ disabled: Boolean(props.disabled?.()) }}
      tooltip={<SipTooltip label={props.label} placement="top" />}
      onPress={() => { if (!props.disabled?.()) props.press(); }}
      class="rounded-md items-center justify-center hover:bg-accent active:opacity-75"
      style={{ width: 25, height: 25, flexShrink: 0, cursor: props.disabled?.() ? "default" : "pointer" }}
    >
      <Ico icon={props.icon} size={14} class="text-muted-foreground" />
    </View>
  );
}

export function MediaDownloadDock(props: {
  walking: () => boolean;
  magicClipVisible?: () => boolean;
}) {
  const cancelling = signal<Record<string, boolean>>({});
  const downloads = computed(() => orderedDownloads(activeTasks()));
  const visible = computed(() => downloads().slice(0, 3));
  const multiple = () => downloads().length > 1;
  const count = () => t("media.dlCount", { count: downloads().length });
  const first = computed(() => {
    const task = downloads()[0];
    return task ? formatDownloadStageLabel(task) : null;
  });
  const compactLabel = () => {
    if (multiple()) return count();
    const item = first();
    return item ? downloadPercent(item) || item.detail : "";
  };

  effect(() => {
    const rows = downloads();
    const pending = untracked(cancelling);
    const stale = Object.keys(pending).filter(id => !rows.some(t => t.id === id));
    if (stale.length > 0) {
      const next = { ...pending };
      for (const id of stale) delete next[id];
      cancelling.set(next);
    }
  });

  const bottom = () =>
    (props.walking() ? 98 : 20) + (toastMessage() ? 54 : 0) + (props.magicClipVisible?.() ? 60 : 0);

  async function cancel(taskId: string) {
    if (cancelling()[taskId]) return;
    cancelling.update(m => ({ ...m, [taskId]: true }));
    try {
      const result = await sipApi.cancelMediaDownload(taskId);
      if (!result.cancelled) cancelling.update(m => ({ ...m, [taskId]: false }));
      await refreshActiveTasksNow();
    } catch {
      cancelling.update(m => ({ ...m, [taskId]: false }));
      notify(t("media.dlCancelError"), "error");
    }
  }

  return (
    <If when={downloads().length > 0}>
      {() => {
        const compact = signal(false);
        const minimize = () => (
          <DockAction id="download-collapse" icon={Minus}
            label={() => t("media.dlMinimize")} press={() => compact.set(true)} />
        );
        const motion = createMotion({ enter: "fadeInUp", duration: reduceMotion() ? 0 : 145 });
        return (
          <View
            testID="media-download-dock"
            class="rounded-2xl border border-border bg-popover shadow-lg"
            style={[motion.style, {
              position: "absolute", right: 18, bottom: bottom(),
              width: compact() ? "auto" : 346, maxWidth: "92%",
            }]}
          >
            <If when={!compact()} else={
              <View role="button" testID="download-expand"
                accessibilityLabel={t("media.dlExpand") + " " + compactLabel()}
                onPress={() => compact.set(false)}
                class="rounded-2xl flex-row items-center px-3 gap-2 hover:bg-accent"
                style={{ maxWidth: 242, height: 34, cursor: "pointer" }}>
                <Ico icon={Download} size={14} class="text-sip-accent" />
                <Text class="text-[12px] font-medium text-foreground line-clamp-1 shrink"
                  style={{ fontVariant: ["tabular-nums"] }}>{compactLabel()}</Text>
                <Ico icon={ChevronUp} size={13} class="text-muted-foreground" />
              </View>
            }>
              <View class="pl-3.5 pr-2.5 pt-2 pb-3 gap-2">
                <If when={multiple()}>
                  <View class="flex-row items-center gap-1 border-b border-border/60 pb-1">
                    <Text class="text-[12px] font-medium text-foreground flex-1">{count()}</Text>
                    <View role="button" onPress={() => openActivityCenter("tasks")} style={{ cursor: "pointer" }}
                      class="rounded px-1.5 py-1 hover:bg-accent">
                      <Text class="text-[11.5px] text-sip-accent">{t("media.dlDetails")}</Text>
                    </View>
                    {minimize()}
                  </View>
                </If>
                <Each of={visible()} key={row => row.id}>
                  {(task) => {
                    const parts = computed(() => formatDownloadStageLabel(task()));
                    const stopping = () => Boolean(cancelling()[task().id]);
                    const showBar = () => !stopping() && parts().determinate;
                    const detail = () => stopping() ? t("media.dlCancelling") : parts().detail;
                    return (
                      <View class="gap-0.5">
                        <View class="flex-row items-center">
                          <View
                            role="button"
                            testID={"download-details-" + task().id}
                            accessibilityLabel={parts().title + " · " + t("media.dlDetails")}
                            tooltip={<SipTooltip label={() => parts().title} placement="top" />}
                            onPress={() => openActivityCenter("tasks")}
                            style={{ cursor: "pointer", height: 26 }}
                            class="flex-1 min-w-0 flex-row items-center gap-2 pr-2"
                          >
                            <View class="items-center justify-center" style={{ width: 16, flexShrink: 0 }}>
                              <If when={showBar() || reduceMotion()} else={<SipSpinner size={13} />}>
                                <Ico icon={Download} size={14} class="text-sip-accent" />
                              </If>
                            </View>
                            <Text class="flex-1 min-w-0 line-clamp-1 text-[12.5px] font-medium text-foreground">
                              {parts().title}
                            </Text>
                          </View>
                          <If when={showBar()}>
                            <Text testID={"download-pct-" + task().id}
                              class="text-[12px] font-semibold text-sip-accent pr-1"
                              style={{ flexShrink: 0, fontVariant: ["tabular-nums"] }}>
                              {downloadPercent(parts())}
                            </Text>
                          </If>
                          <If when={!multiple()}>{minimize()}</If>
                          <DockAction id={"download-cancel-" + task().id} icon={X}
                            label={() => stopping() ? t("media.dlCancelling") : t("media.dlCancel")}
                            disabled={stopping} press={() => void cancel(task().id)} />
                        </View>
                        <Text testID={"download-detail-" + task().id}
                          class="text-[11.5px] text-muted-foreground leading-[17px] line-clamp-1 pl-6 pr-1"
                          style={{ fontVariant: ["tabular-nums"] }}>{detail()}</Text>
                        <If when={showBar()} else={<View class="h-1 mt-1.5" />}>
                          <View role="progressbar" accessibilityLabel={parts().title + " · " + detail()}
                            accessibilityValue={{ min: 0, max: 100, now: task().progress * 100 }}
                            class="rounded-full bg-border overflow-hidden mt-1.5 mr-1"
                            style={{ height: 4 }}>
                            <View testID={"download-track-" + task().id}
                              class="h-full w-full rounded-full bg-sip-dot"
                              style={{
                                clipPath: `inset(0 ${(1 - task().progress) * 100}% 0 0 round 2px)`,
                                transitionProperty: reduceMotion() ? "none" : "clip-path",
                                transitionDuration: 240,
                              }} />
                          </View>
                        </If>
                      </View>
                    );
                  }}
                </Each>
                <If when={downloads().length > visible().length}>
                  <Text class="text-[11px] text-muted-foreground text-right pr-1">
                    {t("media.dlOther", { count: downloads().length - visible().length })}
                  </Text>
                </If>
              </View>
            </If>
          </View>
        );
      }}
    </If>
  );
}
