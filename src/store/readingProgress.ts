/**
 * [INPUT]: NSH Storage 提供设备上的阅读显示偏好。appStore 提供失败通知。
 * [OUTPUT]: readingProgressMode 供各阅读器订阅。setReadingProgressMode 立即切换，依次保存。
 * [POS]: 设置页是唯一写入口。该偏好不读写文档位置与已读状态。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { signal, Storage } from "nsh";
import { t } from "../utils/i18n";
import { notify } from "./appStore";

export type ReadingProgressMode = "footer" | "scroll" | "hidden";
const key = "sip.reading.progress";
const mode = signal<ReadingProgressMode>("footer");
export const readingProgressMode = () => mode();

let revision = 0;
let saved: ReadingProgressMode = "footer";
let writing = Storage.getItem(key).then(raw => {
  if (raw === "scroll" || raw === "hidden") saved = raw;
  if (!revision) mode.set(saved);
}).catch(() => {});

export function setReadingProgressMode(next: ReadingProgressMode) {
  const id = ++revision;
  mode.set(next);
  writing = writing.then(async () => {
    try {
      await Storage.setItem(key, next);
      saved = next;
    } catch {
      if (id !== revision) return;
      mode.set(saved);
      notify(t("readingProgress.saveError"), "error");
    }
  });
  return writing;
}
