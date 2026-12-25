/**
 * [INPUT]: 合成网页、字幕、可控时钟与内存存储。
 * [OUTPUT]: 验证离线队列、回执、过期与字幕模式。
 * [POS]: 不启动浏览器。跨进程持久性由 clip_desk_e2e 验证。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import test from "node:test";
import assert from "node:assert/strict";
import { createOutbox } from "../src/lib/offlineClips.ts";
import { createClipSession, type ClipResult } from "../src/lib/clipReceipt.ts";
import { composeNote, exportTranscript, noteRows } from "../src/lib/studyNotes.ts";

const page = { url: "https://example.test/page", title: "学习笔记", markdown: "原文" };

function fixture() {
  const data: Record<string, unknown> = {};
  const state = { time: 0, full: false };
  const store = {
    async get() { return structuredClone(data); },
    async set(value: Record<string, unknown>) {
      if (state.full) throw new Error("quota");
      Object.assign(data, structuredClone(value));
    },
  };
  const keys: (string | undefined)[] = [];
  const reply = { ok: true } as ClipResult;
  const box = createOutbox(store, async doc => {
    keys.push(doc.idempotencyKey);
    return reply;
  }, () => state.time);
  return { state, box, reply, keys };
}

test("多页并行暂存，不重复保存同一快照。重试只在确认文章编号后移除", async () => {
  const { box, reply, keys } = fixture();
  const [one, two, again] = await Promise.all([box.put(page), box.put({ ...page, url: page.url + "2" }), box.put(page)]);
  assert.equal(one, again);
  assert.notEqual(two, one);
  const first = box.retry(one);
  assert.equal(first, box.retry(one));
  assert.equal((await first).ok, false);
  assert.equal((await box.list()).length, 2);
  reply.articleId = "saved";
  assert.equal((await box.retry(one)).articleId, "saved");
  assert.deepEqual(keys, [one, one]);
  await assert.rejects(box.retry(one), /已发送/);
  await box.remove(two);
  assert.deepEqual(await box.list(), []);
});

test("拒绝无来源和空正文。配额不足不丢旧稿。过期后不可重发", async () => {
  const { box, state, keys } = fixture();
  await assert.rejects(box.put({ ...page, url: "file:///bad" }), /网页/);
  await assert.rejects(box.put({ ...page, url: "https://user:pwd@example.test" }), /账号密码/);
  await assert.rejects(box.put({ ...page, markdown: " " }), /正文/);
  const id = await box.put(page);
  state.full = true;
  await assert.rejects(box.put({ ...page, title: "新稿" }), /空间/);
  assert.equal((await box.list())[0].id, id);
  state.full = false;
  state.time = 7 * 86400_000;
  await assert.rejects(box.retry(id), /过期/);
  assert.deepEqual(await box.list(), []);
  assert.deepEqual(keys, []);
});

test("断开连接仅显示暂存选项。离线重试不发送到桌面", async () => {
  const calls: string[] = [];
  let consent: (() => Promise<ClipResult>) | undefined;
  const clip = createClipSession(() => page, async command => {
    calls.push(command.type);
    return command.type === "SIP_DESK_PUT" ? { ok: true, queuedOffline: true } : { ok: false, offline: true };
  }, receipt => { consent = receipt?.run; }, () => page.url);
  await clip();
  assert.deepEqual(calls, ["SIP_CLIP_INGEST"]);
  assert.equal((await consent?.())?.queuedOffline, true);
  assert.deepEqual(calls, ["SIP_CLIP_INGEST", "SIP_DESK_PUT"]);
});

test("字幕按时间排序，保留分集和缺译原文，过滤危险链接", () => {
  const rows = noteRows([
    { start: 3601.2, end: 3602, text: "[link](javascript:x) <audio>" },
    { start: -1, end: 0, text: "skip" },
    { start: 4, end: 5, text: "Learn", zh: "学习" },
  ]);
  const url = "https://www.bilibili.com/video/BV1?p=2&t=1";
  const note = composeNote("标题", url, rows, "translated", "心得", "问题");
  assert.match(note, /0:04\].*p=2&t=4\).*学习/);
  assert.match(note, /1:00:01\].*t=3601/);
  assert.match(note, /我的理解[\s\S]*心得[\s\S]*问题/);
  assert.doesNotMatch(note, /Learn|skip|<audio>|\[link\]/);
  assert.match(exportTranscript(rows, "", "bilingual"), /Learn  \n学习/);
  assert.doesNotMatch(exportTranscript(rows, url, "original"), /学习/);
  assert.throws(() => exportTranscript(rows, "javascript:x", "original"), /来源/);
});
