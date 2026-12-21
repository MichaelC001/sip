/**
 * [INPUT]: 中文菜单断言先固定 zh-CN。depends on expect, test from "nsh/test", MenuItem from "nsh/desktop", and helpers from "../src/utils/mediaContextMenu"
 * [OUTPUT]: 验证单一视频下载项和本地导出入口。verifies resolveCleanPublicMediaUrl proxy unwrapping/filtering, buildImageContextMenu, buildVideoContextMenu, and buildEpisodeMediaContextMenu across local files, YouTube/Bilibili timestamped links, and podcast audio
 * [POS]: Unit test suite for zero-clutter native media right-click context menus
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { expect, test } from "nsh/test";
import type { MenuItem } from "nsh/desktop";
import { formatDownloadStageLabel } from "../src/components/MediaDownloadDock";
import { isDeliverableActivity } from "../src/store/activity";
import {
  buildEpisodeMediaContextMenu,
  buildImageContextMenu,
  buildVideoContextMenu,
  resolveCleanPublicMediaUrl,
} from "../src/utils/mediaContextMenu";

import { applySipUiLanguage } from "../src/utils/i18n";

applySipUiLanguage("zh-CN");

function labels(items: MenuItem[]): string[] {
  return items.map((item) => ("type" in item && item.type === "separator" ? "---" : "label" in item ? item.label ?? "" : ""));
}

test("resolveCleanPublicMediaUrl unwraps local proxy shells and blocks non-public schemes", () => {
  expect(
    resolveCleanPublicMediaUrl(
      "http://127.0.0.1:41234/img-proxy?token=abc&url=https%3A%2F%2Fpbs.twimg.com%2Fmedia%2Fdemo.jpg"
    )
  ).toBe("https://pbs.twimg.com/media/demo.jpg");

  expect(
    resolveCleanPublicMediaUrl(
      "http://localhost:41234/media-proxy/stream.mp4?token=abc&url=https%3A%2F%2Ff.video.weibocdn.com%2Fclip.mp4"
    )
  ).toBe("https://f.video.weibocdn.com/clip.mp4");

  expect(resolveCleanPublicMediaUrl("http://127.0.0.1:41234/covers/1.jpg")).toBe("");
  expect(
    resolveCleanPublicMediaUrl("jike-video://abc123", "https://web.okjike.com/originalPost/1")
  ).toBe("https://web.okjike.com/originalPost/1");
  expect(resolveCleanPublicMediaUrl("data:image/png;base64,iVBORw0")).toBe("");
  expect(resolveCleanPublicMediaUrl("file:///tmp/demo.png")).toBe("");
});

test("buildImageContextMenu separates copy/download from link/zoom/open and omits zoom in lightbox", () => {
  const inline = buildImageContextMenu({
    src: "http://127.0.0.1:41234/img-proxy?token=t&url=https%3A%2F%2Fexample.com%2Fpic.png",
    originUrl: "https://x.com/user/status/1",
    onZoom: () => {},
  });
  expect(labels(inline)).toEqual([
    "复制图片",
    "下载图片",
    "---",
    "复制图片链接",
    "查看大图",
    "在浏览器打开",
  ]);

  let copied = "";
  const lightbox = buildImageContextMenu({
    src: "http://127.0.0.1:41234/img-proxy?token=t&url=https%3A%2F%2Fexample.com%2Fpic.png",
    onCopyLink: (u) => {
      copied = u;
    },
  });
  expect(labels(lightbox)).toEqual([
    "复制图片",
    "下载图片",
    "---",
    "复制图片链接",
    "在浏览器打开",
  ]);
  const copyLinkItem = lightbox.find((i) => "label" in i && i.label === "复制图片链接");
  if (copyLinkItem && "onSelect" in copyLinkItem && copyLinkItem.onSelect) {
    copyLinkItem.onSelect();
  }
  expect(copied).toBe("https://example.com/pic.png");
});

test("buildImageContextMenu hides copy-link for local data URLs", () => {
  const items = buildImageContextMenu({
    src: "data:image/png;base64,iVBORw0",
  });
  expect(labels(items)).toEqual(["复制图片", "下载图片"]);
});

test("buildVideoContextMenu labels GIFs and falls back to origin link for jike-video://", () => {
  const gif = buildVideoContextMenu({
    url: "https://video.twimg.com/tweet_video/abc.mp4",
    isGif: true,
    originUrl: "https://x.com/user/status/2",
    onFullscreen: () => {},
  });
  expect(labels(gif)).toEqual([
    "下载 GIF",
    "---",
    "复制视频链接",
    "全屏播放",
    "在浏览器打开",
  ]);

  const jike = buildVideoContextMenu({
    url: "jike-video://post-1",
    originUrl: "https://web.okjike.com/originalPost/1",
  });
  expect(labels(jike)).toEqual([
    "下载视频…",
    "---",
    "复制原帖链接",
    "在浏览器打开",
  ]);
});

test("buildEpisodeMediaContextMenu adapts for local, YouTube, Bilibili, and podcast audio", () => {
  const local = buildEpisodeMediaContextMenu({
    episode: {
      id: "ep-local",
      title: "本地录像",
      origin: "local",
      guid: "local:/Users/me/Movies/demo.mp4",
      videoId: "local:ep-local",
      audioUrl: null,
      link: null,
    },
    localMeta: {
      managed: true,
      missing: false,
      resolvedPath: "/Users/me/Movies/demo.mp4",
      mediaKind: "video",
    },
    isMac: true,
    onRevealLocal: () => {},
  });
  expect(labels(local)).toEqual(["导出视频…", "在访达中显示文件", "复制文件路径"]);

  let ytTimed = "";
  const yt = buildEpisodeMediaContextMenu({
    episode: {
      id: "ep-yt",
      title: "YouTube Talk",
      origin: "",
      guid: "yt:dQw4w9WgXcQ",
      videoId: "dQw4w9WgXcQ",
      audioUrl: null,
      link: "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
    },
    currentTimeSec: 83.7,
    onCopyText: (t) => {
      ytTimed = t;
    },
  });
  expect(labels(yt)).toEqual([
    "下载视频…",
    "---",
    "复制当前时间点链接",
    "复制视频链接",
    "在浏览器打开",
  ]);
  const timedItem = yt.find((i) => "label" in i && i.label === "复制当前时间点链接");
  if (timedItem && "onSelect" in timedItem && timedItem.onSelect) {
    timedItem.onSelect();
  }
  expect(ytTimed).toBe("https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=83s");

  let biliTimed = "";
  const bili = buildEpisodeMediaContextMenu({
    episode: {
      id: "ep-bili",
      title: "B站视频",
      origin: "",
      guid: "bili:BV1xx411c7mD",
      videoId: "bili:BV1xx411c7mD",
      audioUrl: null,
      link: "https://www.bilibili.com/video/BV1xx411c7mD",
    },
    currentTimeSec: 45,
    onCopyText: (t) => {
      biliTimed = t;
    },
  });
  const biliTimedItem = bili.find((i) => "label" in i && i.label === "复制当前时间点链接");
  if (biliTimedItem && "onSelect" in biliTimedItem && biliTimedItem.onSelect) {
    biliTimedItem.onSelect();
  }
  expect(biliTimed).toBe("https://www.bilibili.com/video/BV1xx411c7mD?t=45");

  const podcast = buildEpisodeMediaContextMenu({
    episode: {
      id: "ep-pod",
      title: "Podcast Ep 1",
      origin: "",
      guid: "pod-1",
      videoId: null,
      audioUrl: "https://cdn.example.com/ep1.mp3",
      link: "https://podcast.example.com/ep1",
    },
  });
  expect(labels(podcast)).toEqual([
    "下载音频",
    "---",
    "复制音频链接",
    "复制节目页面链接",
    "在浏览器打开",
  ]);
});

test("media-download stays in background tasks tab and formats stage labels cleanly", () => {
  expect(
    isDeliverableActivity({
      kind: "media-download",
      artifactPath: "/Users/me/Downloads/talk.mp4",
    })
  ).toBe(false);
  expect(
    isDeliverableActivity({
      kind: "video",
      artifactPath: "/Users/me/generated.mp4",
    })
  ).toBe(true);

  expect(
    formatDownloadStageLabel({
      stage: "connecting",
      progress: 0,
      message: "正在连接「演示视频」…",
    })
  ).toEqual({
    title: "演示视频",
    detail: "正在连接…",
    determinate: false,
    pct: 0,
  });

  expect(
    formatDownloadStageLabel({
      stage: "downloading",
      progress: 0.42,
      message: "演示视频 · 12.4 MB / 29.5 MB",
    })
  ).toEqual({
    title: "演示视频",
    detail: "12.4 MB / 29.5 MB",
    determinate: true,
    pct: 42,
  });

  expect(
    formatDownloadStageLabel({
      stage: "remuxing",
      progress: 0,
      message: "正在封装 MP4「X 视频」 · 8.1 MB",
    })
  ).toEqual({
    title: "正在封装 MP4「X 视频」",
    detail: "8.1 MB",
    determinate: false,
    pct: 0,
  });
});
