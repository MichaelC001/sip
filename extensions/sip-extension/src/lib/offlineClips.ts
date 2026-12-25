/**
 * [INPUT]: 剪藏快照、扩展本地存储和桌面保存回执。
 * [OUTPUT]: createOutbox 提供暂存、列举、删除、重试和同一快照合并。
 * [POS]: 后台独占写入。移植乔木剪藏 291a877f 的待发送记录和草稿锁。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import type { ClipDocument, ClipResult } from "./clipReceipt.ts";

export interface PendingClip {
  id: string;
  created: number;
  expires: number;
  page: ClipDocument;
}
type Store = {
  get: (key: string) => Promise<Record<string, unknown>>;
  set: (patch: Record<string, unknown>) => Promise<void>;
};
const KEY = "sip.pendingClips.v1";
const WEEK = 7 * 24 * 3600 * 1000;
const LIMIT = 7 * 1024 * 1024;

export function validSource(url: string): boolean {
  try {
    const u = new URL(url);
    return /^https?:$/.test(u.protocol) && !u.username && !u.password;
  } catch { return false; }
}

export function validateClip(page: ClipDocument) {
  if (!page || !validSource(page.url)) throw new Error("仅可保存不含账号密码的 HTTP 或 HTTPS 网页");
  if (!page.html?.trim() && !page.markdown?.trim()) throw new Error("请先填写正文");
  if (new TextEncoder().encode(JSON.stringify(page)).length > LIMIT)
    throw new Error("正文超过 7 MB，请精简或下载 Markdown");
}

// 与乔木剪藏 clip-preview 的 withDraftLock 相同。队列共用一个键，锁覆盖读改写。
export function createOutbox(store: Store, send: (page: ClipDocument) => Promise<ClipResult>, now = Date.now) {
  let writes: Promise<unknown> = Promise.resolve();
  async function withDraftLock<T>(work: () => Promise<T>): Promise<T> {
    if (typeof navigator !== "undefined" && navigator.locks) return navigator.locks.request(KEY, work);
    const next = writes.catch(() => {}).then(work);
    writes = next;
    return next;
  }
  async function save(items: PendingClip[]) {
    if (items.length > 30 || new TextEncoder().encode(JSON.stringify(items)).length > LIMIT)
      throw new Error("离线剪藏已满，请先发送或删除旧记录");
    try { await store.set({ [KEY]: items }); }
    catch { throw new Error("无法更新本机存储，请检查可用空间后重试"); }
  }
  async function read() {
    const raw = (await store.get(KEY))[KEY];
    if (raw === undefined) return [];
    if (!Array.isArray(raw)) throw new Error("离线列表无法读取");
    const items = (raw as PendingClip[]).filter(item => item.expires > now());
    if (items.length !== raw.length) await save(items);
    return items;
  }

  const active = new Map<string, Promise<ClipResult>>();
  const list = () => withDraftLock(read);
  const put = (page: ClipDocument) => withDraftLock(async () => {
    validateClip(page);
    const items = await read();
    const existing = items.find(item => item.page.url === page.url && item.page.markdown === page.markdown
      && item.page.html === page.html && item.page.title === page.title);
    if (existing) return existing.id;
    const id = crypto.randomUUID();
    const created = now();
    await save([{ id, created, expires: created + WEEK, page: { ...page, idempotencyKey: page.idempotencyKey || id } }, ...items]);
    return id;
  });
  const remove = (id: string, delivered = false) => withDraftLock(async () => {
    if (!delivered && active.has(id)) throw new Error("正在发送，请稍后再试");
    const items = await read();
    await save(items.filter(item => item.id !== id));
  });

  function retry(id: string) {
    const current = active.get(id);
    if (current) return current;
    const work = (async () => {
      const item = (await list()).find(row => row.id === id);
      if (!item) throw new Error("记录已发送、删除或过期");
      validateClip(item.page);
      const result = await send(item.page);
      if (result.ok && result.articleId) {
        try { await remove(id, true); }
        catch { throw new Error("Sip 已保存，但未能清除暂存。请手动删除这条记录"); }
        return result;
      }
      return { ok: false, error: result.error || "未收到文章编号，仍保留在本机" };
    })().finally(() => active.delete(id));
    active.set(id, work);
    return work;
  }
  return { list, put, retry, remove: (id: string) => remove(id) };
}
