/**
 * [INPUT]: VideoSetupDialog.tsx 独立测试窗口与真实 VideoGenSetupDialog 弹窗
 * [OUTPUT]: 验证默认直出、画幅与时长。小窗口滚动到末项。覆盖六种新拍法连续改选、保存全文、收起与重开。校验单次联网和配图授权。
 * [POS]: 守护居中讲解视频制片弹窗的核心路径与隐私边界
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { expect, open, test } from "nsh/test";
import { VIDEO_CREATIVE_STYLES } from "../src/utils/videoArtifacts";

function readJson(texts: string[], prefix: string) {
  const line = texts.find((t) => t.startsWith(prefix));
  return line ? JSON.parse(line.slice(prefix.length)) : {};
}

test("零修改默认直出使用最优默认值", async () => {
  using app = await open("./VideoSetupDialog.tsx", { locale: "zh-CN" });
  await app.setViewport(900, 820);
  await app.waitFor("id:video-setup-submit");
  await app.press("id:video-setup-submit");
  await app.waitFor("text:RUN:1");
  const out = readJson(app.texts(), "SUBMITTED:");
  expect(out.style).toBe("自动匹配");
  expect(out.ratio).toBe("9:16");
  expect(out.dur).toBe(0);
  expect(out.mode).toBe("custom");
  expect(out.research).toBe("off");
  expect(out.usePhotos).toBe(false);
});

test("切换画幅/时长/预设风格并保存偏好", async () => {
  using app = await open("./VideoSetupDialog.tsx", { locale: "zh-CN" });
  await app.setViewport(900, 820);
  await app.waitFor("id:video-setup-ratio-16:9");
  await app.press("id:video-setup-ratio-16:9");
  await app.press("id:video-setup-duration-45");
  await app.waitFor("id:video-setup-style-黏土片场");
  await app.press("id:video-setup-style-透明剖面");
  await app.press("id:video-setup-more-styles");
  await app.waitFor("id:video-setup-style-水墨长卷");
  await app.press("id:video-setup-style-水墨长卷");
  await app.press("id:video-setup-submit");
  await app.waitFor("text:RUN:1");
  const out = readJson(app.texts(), "SUBMITTED:");
  expect(out.ratio).toBe("16:9");
  expect(out.dur).toBe(45);
  expect(out.style).toBe("水墨长卷");
  const saved = readJson(app.texts(), "SAVED:");
  expect(saved.ratio).toBe("16:9");
  expect(saved.dur).toBe(45);
  expect(saved.style).toContain("水墨长卷");
});

test("更多风格收起后仍能在第二排看到当前预设，重开不撑高弹窗", async () => {
  using app = await open("./VideoSetupDialog.tsx", { locale: "zh-CN" });
  await app.setViewport(900, 820);
  await app.waitFor("id:video-setup-style-棚拍光影");
  const slot = app.layout("id:video-setup-style-棚拍光影")!;
  const more = "id:video-setup-more-styles";
  const chosen = "id:video-setup-style-背光沙画";
  await app.press(more);
  await app.press(chosen);
  await app.press(more);
  expect(app.layout(chosen)?.y).toBe(slot.y);
  expect(app.layout(chosen)?.x).toBe(slot.x);
  await app.press("id:video-setup-submit");
  await app.waitFor("text:RUN:1");
  expect(readJson(app.texts(), "SUBMITTED:").style).toBe("背光沙画");
  await app.press("id:reopen-dialog");
  await app.waitFor(chosen);
  expect(app.layout(chosen)?.y).toBe(slot.y);
  await app.press(more);
  await app.waitFor("id:video-setup-style-棚拍光影");
  expect(app.texts().filter((v) => v === "背光沙画").length).toBe(1);
  await app.press("id:video-setup-style-棚拍光影");
  await app.press(more);
  expect(app.texts().includes("背光沙画")).toBe(false);
  await app.press("id:video-setup-submit");
  await app.waitFor("text:RUN:2");
  expect(readJson(app.texts(), "SUBMITTED:").style).toBe("棚拍光影");
});

test("挑选动作风格时不制片，提交和重开保留最后选中的完整提示", async () => {
  using app = await open("./VideoSetupDialog.tsx", { locale: "zh-CN" });
  await app.setViewport(980, 720);
  const more = "id:video-setup-more-styles";
  await app.waitFor(more);
  await app.press(more);
  const chosen = VIDEO_CREATIVE_STYLES.find((s) => s.label === "错位摄影")!;
  await app.press("id:video-setup-style-木偶剧场");
  await app.press("id:video-setup-style-" + chosen.label);
  expect(app.texts().includes("IDLE")).toBe(true);
  expect(app.layout("id:video-setup-submit")?.clipped).toBe(false);
  await app.press("id:video-setup-submit");
  await app.waitFor("text:RUN:1");
  expect(readJson(app.texts(), "SUBMITTED:").style).toBe(chosen.label);
  expect(readJson(app.texts(), "SAVED:").style).toBe(chosen.id);
  await app.press("id:reopen-dialog");
  await app.waitFor("id:video-setup-style-" + chosen.label);
  expect(app.texts().filter((t) => t === chosen.label).length).toBe(1);
});

test("六种新拍法可连续选择，确认前不启动任务", async () => {
  using app = await open("./VideoSetupDialog.tsx", { locale: "zh-CN" });
  await app.setViewport(980, 720);
  const more = "id:video-setup-more-styles";
  const scroll = "id:video-setup-options";
  await app.waitFor(more);
  await app.press(more);
  const first = app.layout("id:video-setup-style-折光电影")!;
  await app.scroll(scroll, Math.max(0, first.y - app.layout(scroll)!.y - 24));
  for (const name of ["折光电影", "双色铜版", "跟随长镜", "层叠纸景", "丝网套印", "粒子造物"]) {
    const id = "id:video-setup-style-" + name;
    expect(app.layout(id)?.clipped).toBe(false);
    await app.press(id);
    expect(app.texts().includes("IDLE")).toBe(true);
    expect(app.texts().includes(VIDEO_CREATIVE_STYLES.find((s) => s.label === name)!.desc)).toBe(true);
  }
  const submit = "id:video-setup-submit";
  expect(app.layout(submit)?.clipped).toBe(false);
  await app.press(submit);
  await app.waitFor("text:RUN:1");
  expect(readJson(app.texts(), "SAVED:").style)
    .toBe(VIDEO_CREATIVE_STYLES.find((s) => s.label === "粒子造物")!.id);
});

test("小窗口滚到最后一个风格，确认按钮保持可见", async () => {
  using app = await open("./VideoSetupDialog.tsx", { locale: "zh-CN" });
  await app.setViewport(900, 620);
  await app.waitFor("id:video-setup-more-styles");
  await app.press("id:video-setup-more-styles");
  const last = VIDEO_CREATIVE_STYLES[VIDEO_CREATIVE_STYLES.length - 1];
  const choice = "id:video-setup-style-" + last.label;
  const submit = "id:video-setup-submit";
  expect(app.layout(submit)?.clipped).toBe(false);
  const scroll = "id:video-setup-options";
  const viewport = app.layout(scroll)!;
  const item = app.layout(choice)!;
  await app.scroll(scroll, Math.max(0, item.y + item.height - viewport.y - viewport.height + 12));
  expect(app.layout(choice)?.clipped).toBe(false);
  await app.press(choice);
  expect(app.texts().includes("IDLE")).toBe(true);
  expect(app.layout(submit)?.clipped).toBe(false);
  await app.press(submit);
  await app.waitFor("text:RUN:1");
  expect(readJson(app.texts(), "SAVED:").style).toBe(last.id);
});

test("自定义提示词不套用现有预设并持久化", async () => {
  using app = await open("./VideoSetupDialog.tsx", { locale: "zh-CN" });
  await app.setViewport(900, 820);
  await app.waitFor("id:video-setup-custom-style-btn");
  await app.press("id:video-setup-custom-style-btn");
  await app.waitFor("id:video-setup-custom-style-input");
  await app.type("id:video-setup-custom-style-input", "黑板粉笔手绘风，暖黄灯光");
  await app.type("id:video-setup-topic-input", "面向零基础读者");
  await app.press("id:video-setup-submit");
  await app.waitFor("text:RUN:1");
  const out = readJson(app.texts(), "SUBMITTED:");
  expect(out.style).toBe("黑板粉笔手绘风，暖黄灯光");
  expect(out.prompt).toContain("面向零基础读者");
  const saved = readJson(app.texts(), "SAVED:");
  expect(saved.style).toBe("黑板粉笔手绘风，暖黄灯光");
});

test("高级抽屉联网补充与原文配图仅本次生效且重开复位", async () => {
  using app = await open("./VideoSetupDialog.tsx", { locale: "zh-CN" });
  await app.setViewport(900, 820);
  await app.waitFor("id:video-setup-advanced-toggle");
  await app.press("id:video-setup-advanced-toggle");
  await app.waitFor("id:video-setup-research-auto");
  await app.press("id:video-setup-research-auto");
  await app.waitFor("text:请填写公开搜索关键词");
  await app.type("id:video-setup-query-input", "tide physics");
  await app.press("id:video-setup-authorize-images");
  await app.press("id:video-setup-submit");
  await app.waitFor("text:RUN:1");
  const first = readJson(app.texts(), "SUBMITTED:");
  expect(first.research).toBe("auto");
  expect(first.query).toBe("tide physics");
  expect(first.usePhotos).toBe(true);

  await app.press("id:reopen-dialog");
  await app.waitFor("id:video-setup-submit");
  await app.press("id:video-setup-submit");
  await app.waitFor("text:RUN:2");
  const second = readJson(app.texts(), "SUBMITTED:");
  expect(second.research).toBe("off");
  expect(second.query).toBe("");
  expect(second.usePhotos).toBe(false);
});
