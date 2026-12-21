/**
 * [INPUT]: Player.tsx 提供内存任务。activity 合并活动时间线。nsh/test 驱动真实右键菜单、键盘和下载窗口。
 * [OUTPUT]: 验证真实双语预览、上下行序、漏译提示、单一入口、画质、偏好和取消。
 * [POS]: 下载回归。场景不访问外部视频或用户下载目录。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { expect, open, test } from "nsh/test";
import { activeTasks } from "../src/store/appStore";
import { mergedActivities } from "../src/store/activity";
import { supportedChoices } from "../src/store/videoDownload";
import { downloadPercent, formatDownloadStageLabel, orderedDownloads } from "../src/utils/downloadProgress";
import type { TaskStatus, VideoDownloadChoices } from "../src/types";

test("仅提交片源支持的画质和字幕，烧录时才选字", () => {
  const choices:VideoDownloadChoices = {
    videoMaxHeight:2160, subtitleMode:"burn", subtitleContent:"bilingual", subtitleFont:"serif",
  };
  expect(supportedChoices({qualityCaps:[],hasSubtitles:false,hasTranslation:false}, choices))
    .toEqual({subtitleMode:"none", subtitleContent:"original"});
  expect(supportedChoices({qualityCaps:[480,720],hasSubtitles:true,hasTranslation:false}, choices))
    .toEqual({subtitleMode:"burn",subtitleContent:"original",subtitleFont:"serif"});
  const both = {qualityCaps:[720,2160],hasSubtitles:true,hasTranslation:true};
  expect(supportedChoices(both, choices)).toEqual(choices);
  expect(supportedChoices(both, {...choices,subtitleMode:"soft"}))
    .toEqual({videoMaxHeight:2160,subtitleMode:"soft",subtitleContent:"bilingual"});
  expect(supportedChoices(both, {subtitleMode:"burn"}).subtitleFont).toBe("sans");
});

test("真实进度不会重复、停在合并阶段或被不确定总量误导", () => {
  const old = formatDownloadStageLabel({stage:"downloading",message:"标题 · EP55 · 90%",progress:0.9});
  expect(old.title).toBe("标题 · EP55");
  expect(old.detail.includes("%")).toBe(false);
  const task:TaskStatus = {id:"a",kind:"media-download",stage:"soundtrack",done:false,progress:0.99,
    message:"a",updatedAt:8000,download:{title:"标题 · EP55",receivedBytes:99,totalBytes:100,startedAt:2000,speedBps:2048}};
  expect(formatDownloadStageLabel(task,8000).detail.includes("KB/s")).toBe(true);
  expect(formatDownloadStageLabel(task,17000).detail.includes("KB/s")).toBe(false);
  for(const stage of ["starting","merging","embedding","saving","remuxing","drawing","font"]) {
    expect(formatDownloadStageLabel({...task,stage}).determinate).toBe(false);
  }
  expect(formatDownloadStageLabel({...task,download:{...task.download!,totalBytes:undefined}}).determinate).toBe(false);
  expect(downloadPercent(formatDownloadStageLabel({...task,progress:0.001}))).toBe("<1%");
  expect(downloadPercent(formatDownloadStageLabel({...task,progress:0.999}))).toBe("99%");
  expect(downloadPercent(formatDownloadStageLabel({...task,stage:"burning",progress:0.28}))).toBe("28%");
  const drawing = formatDownloadStageLabel({...task, stage:"drawing",download:{...task.download!,captionProgress:[75,1200]}});
  expect(drawing.detail.includes("75 / 1200")).toBe(true);
  expect(downloadPercent(drawing)).toBe("");
  const before = {...task,id:"b",download:{...task.download!,startedAt:100}};
  expect(orderedDownloads([before,task]).map(t=>t.id)).toEqual(["a","b"]);
  expect(orderedDownloads([task,{...before,updatedAt:9000}]).map(t=>t.id)).toEqual(["a","b"]);
});

test("任务中心和浮窗按开始时间固定并发下载，进度和阶段更新不换行", () => {
  const previous = activeTasks();
  const task = (id:string, startedAt:number, updatedAt:number):TaskStatus => ({
    id, kind:"media-download", stage:"video", progress:0.2, message:id, done:false, updatedAt,
    download:{title:id, startedAt, receivedBytes:2, totalBytes:10},
  });
  const a = task("a", 300, 500), b = task("b", 300, 600), c = task("c", 200, 700);
  try {
    for (const rows of [[c,b,a], [{...a,stage:"merging",updatedAt:950},c,{...b,updatedAt:900}]]) {
      activeTasks.set(rows);
      const downloads = mergedActivities().filter(t=>t.kind==="media-download");
      expect(downloads.map(t=>t.id)).toEqual(["backend:a","backend:b","backend:c"]);
      expect(orderedDownloads(rows).map(t=>t.id)).toEqual(["a","b","c"]);
      expect(downloads[0].updatedAt).toBe(rows.find(t=>t.id==="a")!.updatedAt);
    }
  } finally {
    activeTasks.set(previous);
  }
});

type Player = Awaited<ReturnType<typeof open>>;
async function options(app:Player) {
  await app.waitFor("id:video-surface");
  await app.wait(355);
  await app.rightClick("id:video-surface");
  await app.wait(80);
  expect(app.menu()?.filter(item=>item.label.includes("下载")).map(item=>item.label)).toEqual(["下载视频…"]);
  await app.chooseMenuItem("下载视频…");
  await app.waitFor("id:download-auto");
  await app.wait(160);
}

test("右键菜单到下载完成前可收起、再展开、取消和恢复偏好",async()=>{
  using app=await open("./Player.tsx",{platform:"macos",locale:"zh-CN",reducedMotion:true});
  await app.setViewport(1160,740);
  await options(app);
  expect(app.shows("id:download-fonts")).toBe(false);
  await app.press("id:download-soft");
  await app.waitFor("id:download-bilingual");
  expect(app.shows("id:download-fonts")).toBe(false);
  await app.press("id:download-720");
  await app.press("id:download-bilingual");
  await app.press("id:download-burn");
  await app.waitFor("id:download-sans");
  await app.press("id:download-serif");
  await app.waitFor("id:download-type-preview");
  await app.wait(220);
  expect(app.shows("id:download-fetch-font")).toBe(false);
  await app.keyboard.press("enter");
  await app.waitFor("text:720 · burn · bilingual · serif");
  expect(app.texts().filter(t=>t==="42%").length).toBe(1);
  await app.press("id:download-collapse");
  await app.waitFor("id:download-expand");
  expect(app.shows("id:download-cancel-media-dl:v1")).toBe(false);
  await app.press("id:download-expand");
  await app.press("id:download-cancel-media-dl:v1");
  await app.waitFor("text:已取消下载");
  expect(app.shows("id:media-download-dock")).toBe(false);
  await options(app);
  await app.waitFor("id:download-serif");
  await app.keyboard.press("escape");
  expect(app.shows("id:video-download-dialog")).toBe(false);
  expect(app.shows("id:media-download-dock")).toBe(false);
},20000);

test("默认回车直接下载，Esc 与改选后取消不提交",async()=>{
  using app=await open("./Player.tsx",{platform:"macos",locale:"zh-CN"});
  await app.setViewport(920,660);
  await options(app);
  await app.press("id:download-480");
  await app.press("id:download-dismiss");
  expect(app.shows("id:media-download-dock")).toBe(false);
  await options(app);
  await app.keyboard.press("tab");
  await app.keyboard.press("enter");
  expect(app.shows("id:video-download-dialog")).toBe(false);
  expect(app.shows("id:media-download-dock")).toBe(false);
  await options(app);
  await app.keyboard.press("enter");
  await app.waitFor("text:auto · none · original");
  expect(app.shows("id:download-collapse")).toBe(true);
},15000);

test("播放器双语带入烧录，换一句跳过缺译，原文和上下行序跟随导出",async()=>{
  using app=await open("./Player.tsx",{platform:"macos",locale:"zh-CN",reducedMotion:true});
  await app.setViewport(1060,720);
  await options(app);
  await app.press("id:download-burn");
  await app.waitFor("text:双语烧录预览");
  expect(app.shows("text:中文在上")).toBe(true);
  expect(app.shows("text:下载双语视频")).toBe(true);
  expect(app.shows("id:download-caption-warning")).toBe(true);
  await app.press("id:download-wenkai");
  await app.waitFor("id:download-type-preview");
  expect(app.shows("text:00:02")).toBe(true);
  expect(app.shows("text:1 / 2")).toBe(true);
  await app.press("id:download-prev-caption");
  await app.waitFor("text:00:09");
  expect(app.shows("text:2 / 2")).toBe(true);
  await app.press("id:download-next-caption");
  await app.waitFor("text:00:02");
  await app.press("id:download-next-caption");
  await app.waitFor("text:00:09");
  await app.press("id:download-original");
  await app.waitFor("text:原文烧录预览");
  expect(app.shows("id:download-swap-order")).toBe(false);
  expect(app.shows("id:download-caption-warning")).toBe(false);
  await app.press("id:download-bilingual");
  await app.press("id:download-swap-order");
  await app.waitFor("text:英文在上");
  await app.press("id:download-soft");
  await app.waitFor("text:We follow the light.");
  expect(app.shows("text:我们追着光走。")).toBe(true);
  expect(app.layout("id:download-top-caption")!.y < app.layout("id:download-bottom-caption")!.y).toBe(true);
  await app.press("id:download-burn");
  await app.waitFor("id:download-type-preview");
  await app.keyboard.press("enter");
  await app.waitFor("text:auto · burn · bilingual · wenkai · We follow the light.");
},18000);

test("思源黑体首次需确认下载，预览就绪才允许烧录，可切换离线字库",async()=>{
  using app=await open("./Player.tsx",{platform:"macos",locale:"zh-CN"});
  await app.setViewport(920,680);
  await options(app);
  await app.press("id:download-burn");
  await app.waitFor("id:download-fetch-font");
  await app.keyboard.press("enter");
  expect(app.shows("id:media-download-dock")).toBe(false);
  expect(app.shows("id:video-download-dialog")).toBe(true);
  await app.press("id:download-wenkai");
  await app.waitFor("id:download-type-preview");
  await app.press("id:download-sans");
  await app.waitFor("id:download-fetch-font");
  await app.press("id:download-fetch-font");
  await app.press("id:download-next-caption");
  await app.press("id:download-swap-order");
  await app.waitFor("text:00:09");
  await app.waitFor("id:download-type-preview");
  await app.press("id:download-start");
  await app.waitFor("text:auto · burn · bilingual · sans · We follow the light.");
  expect(app.shows("id:video-download-dialog")).toBe(false);
},15000);
