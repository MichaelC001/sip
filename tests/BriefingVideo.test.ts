/**
 * [INPUT]: briefingVideo 的偏好、预制规则及 BriefingStudio 测试窗口。
 * [OUTPUT]: 验证整期、单篇和重绘的确认与撤销。重绘传递完整折光提示。检查每日偏好、预制上限及进度文案。
 * [POS]: Unit and regression test suite for 今日细品 video edition orchestration
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { expect, open, test } from "nsh/test";
import {
  DEFAULT_BRIEFING_VIDEO_PREFS,
  formatShortDuration,
  parseBriefingVideoPrefs,
  shouldAutoPrebuildToday,
  videoStageShortLabel,
} from "../src/store/briefingVideo";
import { VIDEO_CREATIVE_STYLES } from "../src/utils/videoArtifacts";
import type { StartBriefingVideoParams } from "../src/types";

function request(texts: string[]): StartBriefingVideoParams {
  const text = texts.find((t) => t.startsWith("SUBMITTED:"))!;
  return JSON.parse(text.slice("SUBMITTED:".length));
}

test("日报新建能直接选讲解画风，开始制片才提交，保留每日预制偏好", async () => {
  using app = await open("./BriefingStudio.tsx", { locale: "zh-CN" });
  await app.setViewport(980, 720);
  await app.waitFor("id:briefing-video-studio-close");
  await app.press("id:briefing-video-studio-close");
  await app.press("id:create-issue");
  const choice = "id:briefing-create-style";
  await app.waitFor(choice);
  expect(app.layout(choice)?.clipped).toBe(false);
  await app.press(choice);
  await app.press("text:黏土片场");
  await app.press(choice);
  await app.scroll(choice + "-items", 278);
  expect(app.layout("text:低多边形")?.clipped).toBe(false);
  await app.press("text:低多边形");
  await app.press("text:90s 横屏早报");
  expect(app.texts().includes("低多边形")).toBe(true);
  expect(app.texts().some(t => t.includes("本次自由定制"))).toBe(true);
  expect(app.texts().includes("RUN:0")).toBe(true);
  await app.press("id:briefing-video-start-btn");
  await app.waitFor("text:RUN:1");
  const job = request(app.texts());
  expect(job.creativeHint).toBe(VIDEO_CREATIVE_STYLES.find(s => s.label === "低多边形")!.id);
  expect(job.visualStyle).toBe(undefined);
  expect(job.reuseAction).toBe(undefined);
  expect(job.aspectRatio).toBe("16:9");
  expect(job.selectedItemIds).toEqual(["tide", "wind"]);
  expect(app.texts().includes("PREF:editorial_paper")).toBe(true);
});

test("日报新建取消后不携带草稿，单篇选用另一种日报预设也不影响默认", async () => {
  using app = await open("./BriefingStudio.tsx", { locale: "zh-CN" });
  await app.setViewport(1100, 820);
  await app.waitFor("id:briefing-video-studio-close");
  await app.press("id:briefing-video-studio-close");
  await app.press("id:create-issue");
  const choice = "id:briefing-create-style";
  await app.waitFor(choice);
  await app.press(choice);
  await app.press("text:黏土片场");
  await app.press("text:取消");
  await app.press("id:create-single");
  await app.waitFor(choice);
  expect(app.texts().includes("RUN:0")).toBe(true);
  expect(app.texts().includes("暖纸杂志")).toBe(true);
  expect(app.texts().includes("黏土片场")).toBe(false);
  await app.press(choice);
  await app.press("text:现代速报");
  await app.press("id:briefing-video-start-btn");
  await app.waitFor("text:RUN:1");
  const job = request(app.texts());
  expect(job.visualStyle).toBe("modern_news");
  expect(job.creativeHint).toBe(undefined);
  expect(job.singleItemId).toBe("wind");
  expect(job.selectedItemIds).toEqual(["wind"]);
  expect(app.texts().includes("PREF:editorial_paper")).toBe(true);
});

test("日报新建能选到菜单最后一项，更改自动预制默认值不覆盖本次选择", async () => {
  using app = await open("./BriefingStudio.tsx", { locale: "zh-CN" });
  await app.setViewport(980, 720);
  await app.waitFor("id:briefing-video-studio-close");
  await app.press("id:briefing-video-studio-close");
  await app.press("id:create-single");
  const choice = "id:briefing-create-style";
  await app.waitFor(choice);
  await app.press(choice);
  await app.scroll(choice + "-items", 1600);
  const last = VIDEO_CREATIVE_STYLES[VIDEO_CREATIVE_STYLES.length - 1]!;
  expect(app.layout("text:" + last.label)?.clipped).toBe(false);
  await app.press("text:" + last.label);
  await app.press("id:briefing-video-defaults");
  if (app.layout("id:briefing-default-editorial_ink")?.clipped) {
    await app.scroll("id:briefing-setup-options", 160);
  }
  await app.press("id:briefing-default-editorial_ink");
  expect(app.accessibility("id:briefing-default-editorial_ink")?.selected).toBe(true);
  expect(app.texts().includes("RUN:0")).toBe(true);
  expect(app.layout("id:briefing-video-start-btn")?.clipped).toBe(false);
  await app.press("id:briefing-video-start-btn");
  await app.waitFor("text:RUN:1");
  const job = request(app.texts());
  expect(job.creativeHint).toBe(last.id);
  expect(job.visualStyle).toBe(undefined);
  expect(job.singleItemId).toBe("wind");
  expect(app.texts().includes("PREF:editorial_ink")).toBe(true);
});

test("日报换风格只展开选项，选定和取消都不提交", async () => {
  using app = await open("./BriefingStudio.tsx", { locale: "zh-CN" });
  await app.setViewport(1100, 820);
  await app.waitFor("text:换风格重绘");
  await app.press("text:换风格重绘");
  expect(app.texts().includes("RUN:0")).toBe(true);
  await app.waitFor("text:开始重绘");
  const confirm = "id:briefing-restyle-confirm";
  expect(app.accessibility(confirm)?.disabled).toBe(true);
  expect(app.texts().includes(`共 ${VIDEO_CREATIVE_STYLES.length + 3} 种`)).toBe(true);
  await app.press("text:黏土片场");
  expect(app.accessibility(confirm)?.disabled).toBe(false);
  expect(app.accessibility("id:briefing-restyle-黏土片场")?.selected).toBe(true);
  const last = "id:briefing-restyle-" + VIDEO_CREATIVE_STYLES[VIDEO_CREATIVE_STYLES.length - 1]!.label;
  await app.scroll("id:briefing-restyle-choices", 600);
  await app.press(last);
  expect(app.accessibility(last)?.selected).toBe(true);
  expect(app.layout(confirm)?.clipped).toBe(false);
  expect(app.texts().includes("RUN:0")).toBe(true);
  await app.press("text:取消");
  await app.waitFor("text:换风格重绘");
  expect(app.texts().includes("RUN:0")).toBe(true);
  expect(app.texts().includes("PREF:editorial_paper")).toBe(true);
});

test("日报换风格在确认时只提交选定版本和完整提示", async () => {
  using app = await open("./BriefingStudio.tsx", { locale: "zh-CN" });
  await app.setViewport(1100, 820);
  await app.waitFor("text:换风格重绘");
  await app.press("text:换风格重绘");
  await app.press("id:briefing-restyle-暖纸杂志");
  await app.scroll("id:briefing-restyle-choices", 260);
  expect(app.layout("id:briefing-restyle-折光电影")?.clipped).toBe(false);
  expect(app.layout("id:briefing-restyle-粒子造物")?.clipped).toBe(false);
  await app.press("id:briefing-restyle-粒子造物");
  await app.press("id:briefing-restyle-折光电影");
  expect(app.accessibility("id:briefing-restyle-折光电影")?.selected).toBe(true);
  expect(app.texts().includes("RUN:0")).toBe(true);
  await app.press("id:briefing-restyle-confirm");
  await app.waitFor("text:RUN:1");
  const job = request(app.texts());
  expect(job.visualStyle).toBe(undefined);
  expect(job.date).toBe("2026-05-10");
  expect(job.format).toBe("full_edition");
  expect(job.selectedItemIds).toEqual(["tide", "wind"]);
  expect(job.reuseAction).toEqual({
    mode: "restyle", sourceJobId: "vid-original",
    creativeHint: VIDEO_CREATIVE_STYLES.find((s) => s.label === "折光电影")!.id,
  });
  expect(app.texts().includes("PREF:editorial_paper")).toBe(true);
});

test("日报换风格切换单篇或标签时丢弃草稿，单篇原有风格按次生效", async () => {
  using app = await open("./BriefingStudio.tsx", { locale: "zh-CN" });
  await app.setViewport(1100, 820);
  await app.waitFor("id:briefing-restyle-open");
  await app.press("id:briefing-restyle-open");
  await app.press("id:briefing-restyle-黏土片场");
  await app.press("text:单篇");
  await app.waitFor("id:briefing-restyle-open");
  await app.press("id:briefing-restyle-open");
  expect(app.texts().includes("请选择风格或手写提示")).toBe(true);
  await app.press("id:briefing-restyle-现代速报");
  await app.press("text:转发与发布");
  await app.press("text:分镜与微调");
  await app.waitFor("id:briefing-restyle-open");
  await app.press("id:briefing-restyle-open");
  expect(app.texts().includes("RUN:0")).toBe(true);
  expect(app.texts().includes("请选择风格或手写提示")).toBe(true);
  await app.press("id:briefing-restyle-深墨影院");
  await app.press("id:briefing-restyle-confirm");
  await app.waitFor("text:RUN:1");
  const job = request(app.texts());
  expect(job.visualStyle).toBe("editorial_ink");
  expect(job.aspectRatio).toBe("3:4");
  expect(job.singleItemId).toBe("wind");
  expect(job.selectedItemIds).toEqual(["wind"]);
  expect(job.reuseAction).toEqual({ mode: "restyle", sourceJobId: "vid-wind" });
  expect(app.texts().includes("PREF:editorial_paper")).toBe(true);
});

test("日报换风格可手写提示，关闭放映室后不带入上次草稿", async () => {
  using app = await open("./BriefingStudio.tsx", { locale: "zh-CN" });
  await app.setViewport(1100, 820);
  await app.waitFor("id:briefing-restyle-open");
  await app.press("id:briefing-restyle-open");
  await app.press("id:briefing-restyle-edit");
  await app.type("id:briefing-restyle-input", "不要沿用这句");
  await app.press("id:briefing-video-studio-close");
  await app.waitFor("id:open-edition");
  await app.press("id:open-edition");
  await app.waitFor("id:briefing-restyle-open");
  await app.press("id:briefing-restyle-open");
  await app.press("id:briefing-restyle-edit");
  expect(app.accessibility("id:briefing-restyle-confirm")?.disabled).toBe(true);
  await app.type("id:briefing-restyle-input", "  跟着潮水进入海湾  ");
  await app.press("id:briefing-restyle-edit");
  await app.press("id:briefing-restyle-edit");
  expect(app.texts().includes("RUN:0")).toBe(true);
  await app.press("id:briefing-restyle-confirm");
  await app.waitFor("text:RUN:1");
  expect(request(app.texts()).reuseAction?.creativeHint).toBe("跟着潮水进入海湾");
});

test("日报换风格在小窗口能确认新预设，已有任务时不重复提交", async () => {
  using app = await open("./BriefingStudio.tsx", { locale: "zh-CN" });
  await app.setViewport(980, 720);
  const openPanel = "id:briefing-restyle-open";
  const comic = "id:briefing-restyle-破格漫画";
  const confirm = "id:briefing-restyle-confirm";
  await app.waitFor(openPanel);
  await app.press(openPanel);
  await app.press("id:briefing-restyle-刺绣定格");
  expect(app.texts().includes("RUN:0")).toBe(true);
  expect(app.layout(comic)?.clipped).toBe(false);
  expect(app.layout(confirm)?.clipped).toBe(false);
  await app.press(comic);
  expect(app.accessibility("id:briefing-restyle-刺绣定格")?.selected).toBe(false);
  expect(app.texts().includes("RUN:0")).toBe(true);
  await app.press(confirm);
  await app.waitFor("text:RUN:1");
  expect(request(app.texts()).reuseAction?.creativeHint)
    .toBe(VIDEO_CREATIVE_STYLES.find((s) => s.label === "破格漫画")!.id);
  await app.press("id:open-edition");
  await app.waitFor(openPanel);
  await app.press(openPanel);
  await app.press(comic);
  expect(app.accessibility(confirm)?.disabled).toBe(true);
  expect(app.texts().includes("RUN:1")).toBe(true);
});

test("日报换风格拒绝空白，提交失败保留草稿并允许改选", async () => {
  using app = await open("./BriefingStudio.tsx", { locale: "zh-CN" });
  await app.setViewport(1100, 820);
  await app.waitFor("id:briefing-restyle-open");
  await app.press("id:briefing-restyle-open");
  await app.press("id:briefing-restyle-edit");
  const input = "id:briefing-restyle-input";
  const confirm = "id:briefing-restyle-confirm";
  await app.type(input, "   ");
  expect(app.accessibility(confirm)?.disabled).toBe(true);
  await app.type(input, "模拟离线");
  await app.press(confirm);
  await app.waitFor("text:RUN:1");
  await app.waitUntil(() => app.accessibility(confirm)?.disabled === false);
  expect(request(app.texts()).reuseAction?.creativeHint).toBe("模拟离线");
  await app.type(input, "后重试");
  await app.press(confirm);
  await app.waitFor("text:RUN:2");
  expect(request(app.texts()).reuseAction?.creativeHint).toBe("模拟离线后重试");
  expect(app.texts().includes("PREF:editorial_paper")).toBe(true);
});

test("parseBriefingVideoPrefs handles null, invalid JSON, and partial overrides", () => {
  expect(parseBriefingVideoPrefs(null)).toEqual(DEFAULT_BRIEFING_VIDEO_PREFS);
  expect(parseBriefingVideoPrefs("{broken")).toEqual(DEFAULT_BRIEFING_VIDEO_PREFS);

  const custom = parseBriefingVideoPrefs(
    JSON.stringify({
      format: "full_edition",
      aspectRatio: "16:9",
      visualStyle: "editorial_ink",
      useSourceImages: false,
      autoPrebuildDaily: true,
      brandOutro: {
        enabled: true,
        hostName: "乔木",
        slogan: "每天细品世界",
        showSipColophon: false,
      },
    })
  );
  expect(custom.format).toBe("full_edition");
  expect(custom.aspectRatio).toBe("16:9");
  expect(custom.visualStyle).toBe("editorial_ink");
  expect(custom.useSourceImages).toBe(false);
  expect(custom.enableKeyArt).toBe(true);
  expect(custom.autoPrebuildDaily).toBe(true);
  expect(custom.brandOutro).toEqual({
    enabled: true,
    hostName: "乔木",
    slogan: "每天细品世界",
    showSipColophon: false,
  });
});

test("shouldAutoPrebuildToday enforces L2 opt-in, AI-curated gate, and once-per-day cap", () => {
  const base = {
    date: "2026-12-18",
    generatedByAi: true,
    autoPrebuildEnabled: true,
    lastAutoDate: null as string | null,
    hasExistingVariant: false,
    hasActiveJob: false,
  };
  expect(shouldAutoPrebuildToday(base)).toBe(true);
  expect(shouldAutoPrebuildToday({ ...base, autoPrebuildEnabled: false })).toBe(false);
  expect(shouldAutoPrebuildToday({ ...base, generatedByAi: false })).toBe(false);
  expect(shouldAutoPrebuildToday({ ...base, lastAutoDate: "2026-12-18" })).toBe(false);
  expect(shouldAutoPrebuildToday({ ...base, lastAutoDate: "2026-12-17" })).toBe(true);
  expect(shouldAutoPrebuildToday({ ...base, hasExistingVariant: true })).toBe(false);
  expect(shouldAutoPrebuildToday({ ...base, hasActiveJob: true })).toBe(false);
});

test("formatShortDuration and videoStageShortLabel produce concise labels", () => {
  expect(formatShortDuration(0)).toBe("0:00");
  expect(formatShortDuration(74.6)).toBe("1:15");
  expect(formatShortDuration(185)).toBe("3:05");
  expect(formatShortDuration(-5)).toBe("0:00");

  expect(videoStageShortLabel("director")).toBe("编导中");
  expect(videoStageShortLabel("keyart")).toBe("补画中");
  expect(videoStageShortLabel("tts")).toBe("配音中");
  expect(videoStageShortLabel("rendering")).toBe("渲染中");
  expect(videoStageShortLabel("review")).toBe("质检中");
  expect(videoStageShortLabel("unknown")).toBe("制片中");
});
