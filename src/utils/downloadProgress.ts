/**
 * [INPUT]: TaskStatus.download 提供字节、速率、已绘字幕句数和开始时刻。复用 updater 的单位格式化。
 * [OUTPUT]: formatDownloadStageLabel 分离标题、阶段、计量单位与百分比。下载与编码分别计量。
 * [POS]: 下载浮窗与任务列表共用同一展示规则。只在旧内核上解析文字。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import type { TaskStatus } from "../types";
import { t } from "./i18n";
import { formatUpdateBytes, formatUpdateSpeed } from "./updater";

export interface DownloadLabelParts {
  title: string;
  detail: string;
  determinate: boolean;
  pct: number;
}

type Status = Pick<TaskStatus, "stage" | "progress" | "message" | "download"> &
  Partial<Pick<TaskStatus, "updatedAt">>;

const transferStages = new Set(["downloading", "streaming", "video", "audio", "soundtrack", "waiting"]);
function label(stage: string): string {
  switch (stage) {
    case "connecting":
    case "starting": return t("media.dlConnect");
    case "preparing": return t("media.dlPrepare");
    case "resolving": return t("media.dlResolve");
    case "streaming": return t("media.dlStreaming");
    case "video": return t("media.dlVideo");
    case "audio": return t("media.dlAudio");
    case "soundtrack": return t("media.dlSound");
    case "merging": return t("media.dlMerge");
    case "remuxing": return t("media.dlRemux");
    case "captions": return t("media.dlCaptions");
    case "embedding": return t("media.dlEmbed");
    case "font": return t("media.dlFont");
    case "drawing": return t("media.dlDraw");
    case "burning": return t("media.dlBurn");
    case "saving": return t("media.dlSave");
    default: return t("media.dlItem");
  }
}

function size(bytes: number) {
  return bytes >= 1024 ** 3 ? (bytes / 1024 ** 3).toFixed(2) + " GB" : formatUpdateBytes(bytes);
}

export function formatDownloadStageLabel(task: Status, now = Date.now()): DownloadLabelParts {
  const { stage, progress, download } = task;
  const transfer = transferStages.has(stage);
  const known = transfer && (download ? Boolean(download.totalBytes) : stage === "downloading");
  const determinate = (known || stage === "burning") && progress > 0 && progress < 1;
  const pct = determinate ? Math.min(99, Math.floor(progress * 100 + 1e-8)) : 0;
  const fallback = label(stage);
  if (!download) {
    const raw = (task.message || "").trim();
    const last = raw.lastIndexOf(" · ");
    const suffix = last < 0 ? "" : raw.slice(last + 3).trim();
    const recognized = /^\d+(?:\.\d+)?%$/.test(suffix) || /(?:^|\s)\d+(?:\.\d+)?\s*[KMGT]?B\b/.test(suffix);
    const title = recognized ? raw.slice(0, last).trim()
      : raw.replace(/^(?:正在连接|正在封装 MP4|正在准备下载)「(.+)」…$/, "$1");
    const detail = recognized && !suffix.endsWith("%") ? suffix : fallback;
    return { title: title || t("media.dlDefault"), detail, determinate, pct };
  }
  const title = download.title.trim() || t("media.dlDefault");
  const { receivedBytes: got, totalBytes: total, speedBps: speed, height } = download;
  let detail = fallback;
  if (transfer) {
    const stalled = stage === "waiting" || (task.updatedAt && now - task.updatedAt >= 6500);
    const phase = stage === "video" && height ? height + "p" : fallback;
    const count = total ? `${size(got)} / ${size(total)}` : t("media.dlReceived", { size: size(got) });
    if (stalled) detail = [t("media.dlWait"), count].join(" · ");
    else if (total && got >= total) detail = stage === "soundtrack" ? t("media.dlMerge") : t("media.dlSave");
    else detail = [phase, count, speed && got > 0 ? formatUpdateSpeed(speed) : ""].filter(Boolean).join(" · ");
  } else if (stage === "drawing" && download.captionProgress) {
    detail += " · " + download.captionProgress.join(" / ");
  } else if (stage === "remuxing" && got > 0) {
    detail += " · " + size(got);
  }
  return { title, detail, determinate, pct };
}

export function downloadPercent(parts: DownloadLabelParts) {
  return parts.determinate ? (parts.pct < 1 ? "<1%" : parts.pct + "%") : "";
}

export function orderedDownloads(tasks: TaskStatus[]) {
  return tasks.filter(t => !t.done && t.kind === "media-download")
    .sort((a, b) => {
      const byStart = (b.download?.startedAt ?? 0) - (a.download?.startedAt ?? 0);
      return byStart || a.id.localeCompare(b.id);
    });
}
