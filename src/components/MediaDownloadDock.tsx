/**
 * [INPUT]: depends on nsh (computed, createMotion, effect, signal, Text, View), sipApi from ../api/client, activeTasks/notify/refreshActiveTasksNow/toastMessage from ../store/appStore, openActivityCenter from ../store/activity, TaskStatus from ../types, Icons (Download, Ico, X), SipSpinner, and SipTooltip
 * [OUTPUT]: exports formatDownloadStageLabel and MediaDownloadDock (zero-clutter bottom-right floating progress dock strictly mounted while media-download tasks are active, supporting determinate percent bars, animated indeterminate track for connecting/streaming/HLS remuxing, one-click cancel, and auto-avoidance of Toast/Walk/MagicClip)
 * [POS]: Global floating download progress bar mounted in SipShell so background video/audio downloads stay visible even when the sidebar is collapsed
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { computed, createMotion, effect, signal, Text, View } from "nsh";
import { sipApi } from "../api/client";
import { openActivityCenter } from "../store/activity";
import {
  activeTasks,
  notify,
  refreshActiveTasksNow,
  toastMessage,
} from "../store/appStore";
import type { TaskStatus } from "../types";
import { Download, Ico, X } from "./Icons";
import { SipSpinner } from "./SipArt";
import { SipTooltip } from "./SipTooltip";

export interface DownloadLabelParts {
  title: string;
  detail: string;
  determinate: boolean;
  pct: number;
}

/** Splits a backend `media-download` TaskStatus into crisp primary/secondary labels and determinate flag. */
export function formatDownloadStageLabel(task: Pick<TaskStatus, "stage" | "progress" | "message">): DownloadLabelParts {
  const msg = (task.message || "").trim();
  const hasDeterminate =
    task.stage === "downloading" &&
    typeof task.progress === "number" &&
    task.progress > 0.01;
  const pct = hasDeterminate ? Math.max(1, Math.min(99, Math.round(task.progress * 100))) : 0;

  if (msg.includes(" · ")) {
    const idx = msg.indexOf(" · ");
    return {
      title: msg.slice(0, idx).trim() || "媒体下载",
      detail: msg.slice(idx + 3).trim(),
      determinate: hasDeterminate,
      pct,
    };
  }

  let detail = "下载中…";
  if (task.stage === "connecting" || task.stage === "starting") detail = "正在连接…";
  else if (task.stage === "streaming") detail = "流式下载中…";
  else if (task.stage === "remuxing") detail = "正在封装 MP4…";
  else if (hasDeterminate) detail = `${pct}%`;

  const stripped = msg
    .replace(/^正在连接「(.+)」…$/, "$1")
    .replace(/^正在封装 MP4「(.+)」…$/, "$1")
    .replace(/^正在准备下载「(.+)」…$/, "$1");

  return {
    title: stripped || "媒体下载",
    detail,
    determinate: hasDeterminate,
    pct,
  };
}

export function MediaDownloadDock(props: {
  walking: () => boolean;
  magicClipVisible?: () => boolean;
}) {
  const cancellingIds = signal<Record<string, boolean>>({});
  const shimmerPos = signal(0);

  const downloads = computed(() =>
    activeTasks().filter((t) => !t.done && t.kind === "media-download")
  );
  const visible = computed(() => downloads().slice(0, 3));
  const extraCount = computed(() => Math.max(0, downloads().length - visible().length));

  const hasIndeterminate = computed(() =>
    visible().some((t) => !formatDownloadStageLabel(t).determinate)
  );

  // Run lightweight sliding shimmer strictly while at least one visible download is indeterminate.
  effect(() => {
    if (!hasIndeterminate()) return;
    let dir = 1;
    const timer = setInterval(() => {
      shimmerPos.update((cur) => {
        const next = cur + dir * 6;
        if (next >= 65) {
          dir = -1;
          return 65;
        }
        if (next <= 0) {
          dir = 1;
          return 0;
        }
        return next;
      });
    }, 60);
    return () => clearInterval(timer);
  });

  const bottomOffset = () => {
    let base = props.walking() ? 98 : 20;
    if (toastMessage()) base += 54;
    if (props.magicClipVisible?.()) base += 60;
    return base;
  };

  async function handleCancel(taskId: string) {
    if (cancellingIds()[taskId]) return;
    cancellingIds.update((m) => ({ ...m, [taskId]: true }));
    try {
      await sipApi.cancelMediaDownload(taskId);
      await refreshActiveTasksNow();
    } catch (e) {
      notify(`取消下载失败：${String(e)}`, "error");
    } finally {
      cancellingIds.update((m) => {
        const next = { ...m };
        delete next[taskId];
        return next;
      });
    }
  }

  return (
    <If when={downloads().length > 0}>
      {(() => {
        const motion = createMotion({ enter: "fadeInUp", duration: 200 });
        return (
          <View
            testID="media-download-dock"
            class="rounded-2xl border border-border bg-popover px-3.5 py-2.5 gap-2 shadow-xl"
            style={[
              motion.style,
              {
                position: "absolute",
                right: 20,
                bottom: bottomOffset(),
                width: 312,
              },
            ]}
          >
            <If when={downloads().length > 1}>
              <View class="flex-row items-center justify-between pb-1 border-b border-border/60">
                <Text class="text-[11px] font-medium text-muted-foreground">
                  {`正在下载 ${downloads().length} 个文件`}
                </Text>
                <View
                  role="button"
                  onPress={() => openActivityCenter("tasks")}
                  style={{ cursor: "pointer" }}
                  class="rounded px-1.5 py-0.5 hover:bg-accent active:opacity-75"
                >
                  <Text class="text-[11px] text-sip-accent">查看全部</Text>
                </View>
              </View>
            </If>

            <Each of={visible()}>
              {(task) => {
                const parts = () => formatDownloadStageLabel(task());
                const isCancelling = () => Boolean(cancellingIds()[task().id]);
                return (
                  <View class="gap-1.5">
                    <View class="flex-row items-center gap-2">
                      <View
                        style={{ width: 16, height: 16, flexShrink: 0 }}
                        class="items-center justify-center"
                      >
                        <If
                          when={parts().determinate}
                          else={<SipSpinner size={12} />}
                        >
                          <Ico icon={Download} size={13} class="text-sip-accent" />
                        </If>
                      </View>
                      <View class="flex-1 min-w-0">
                        <Text class="line-clamp-1 text-[12px] font-medium text-foreground">
                          {parts().title}
                        </Text>
                      </View>
                      <If when={parts().determinate}>
                        <Text
                          class="text-[11px] font-mono text-sip-accent"
                          style={{ flexShrink: 0, fontVariant: ["tabular-nums"] }}
                        >
                          {`${parts().pct}%`}
                        </Text>
                      </If>
                      <View
                        role="button"
                        accessibilityLabel="取消下载"
                        tooltip={<SipTooltip label={isCancelling() ? "正在取消…" : "取消下载"} placement="top" />}
                        onPress={() => void handleCancel(task().id)}
                        style={{
                          width: 22,
                          height: 22,
                          flexShrink: 0,
                          cursor: isCancelling() ? "default" : "pointer",
                        }}
                        class={
                          isCancelling()
                            ? "rounded-md items-center justify-center opacity-45"
                            : "rounded-md items-center justify-center hover:bg-accent active:opacity-75"
                        }
                      >
                        <Ico icon={X} size={12.5} class="text-muted-foreground" />
                      </View>
                    </View>

                    <Text class="line-clamp-1 text-[11px] text-muted-foreground pl-6">
                      {isCancelling() ? "正在取消并清理临时文件…" : parts().detail}
                    </Text>

                    <View
                      class="w-full rounded-full bg-border overflow-hidden relative"
                      style={{ height: 3 }}
                    >
                      <If
                        when={parts().determinate}
                        else={
                          <View
                            class="h-full rounded-full bg-sip-dot/75"
                            style={{
                              position: "absolute",
                              top: 0,
                              width: "35%",
                              left: `${shimmerPos()}%`,
                            }}
                          />
                        }
                      >
                        <View
                          class="h-full rounded-full bg-sip-dot"
                          style={{ width: `${Math.max(3, parts().pct)}%` }}
                        />
                      </If>
                    </View>
                  </View>
                );
              }}
            </Each>

            <If when={extraCount() > 0}>
              <Text class="text-[10.5px] text-muted-foreground text-right">
                {`另有 ${extraCount()} 个下载在后台排队`}
              </Text>
            </If>
          </View>
        );
      })()}
    </If>
  );
}
