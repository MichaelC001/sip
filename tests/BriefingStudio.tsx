/**
 * [INPUT]: 同一份日报和两个本地样例版本。挂载真实制片页和放映室。
 * [OUTPUT]: 回显制片请求、调用次数和日报长期偏好。
 * [POS]: 模拟提交成功和失败。拦截进度与活动写入。隔离新建和重绘请求。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { mount, signal, Text, View } from "nsh";
import { Window } from "nsh/desktop";
import { sipApi } from "../src/api/client";
import { BriefingVideoSetupDialog } from "../src/components/BriefingVideoSetupDialog";
import { BriefingVideoStudioDialog } from "../src/components/BriefingVideoStudioDialog";
// 和 Sip 主窗口一样预载首访模块，避免 macOS 测试分包反向加载入口。
import "../src/store/firstTouch";
import {
  briefingVideoByDate, briefingVideoPrefs, openBriefingVideoSetup, openBriefingVideoStudio,
} from "../src/store/briefingVideo";
import type { BriefingVideoVariant, DailyBriefingPayload } from "../src/types";

const issue: DailyBriefingPayload = {
  date: "2026-05-10", weekday: "日", issueNumber: 9, headline: "潮汐的另一面",
  subhead: "", scannedCount: 2, generatedByAi: false, profileSummary: "", briefs: [],
  deepReads: ["tide", "wind"].map((id) => ({
    id, title: id, sourceId: "sea", sourceName: "海洋日志", tag: "观察",
    slotNote: "", minutes: 2, hook: "", why: "", isRead: false, publishedTs: 0,
  })),
};
const edition: BriefingVideoVariant = {
  key: "all", jobId: "vid-original", title: "海洋日报", format: "full_edition",
  aspectRatio: "16:9", width: 1920, height: 1080, durationSec: 32, fps: 24,
  mp4Path: "", mp4Url: "", posterPath: "", posterUrl: "", kitPath: "",
  hasAudio: true, bilingual: true, productionMode: "studio", createdAt: 0,
  briefingFingerprint: "tide", selectedItemIds: ["tide", "wind"],
  scenes: [], social: {}, referenceList: "",
};
const single: BriefingVideoVariant = {
  ...edition, key: "single", jobId: "vid-wind", format: "fast_vertical",
  aspectRatio: "3:4", width: 1080, height: 1440, singleItemId: "wind", selectedItemIds: ["wind"],
};
const count = signal(0);
const submitted = signal("");
briefingVideoByDate.set({
  [issue.date]: {
    date: issue.date, variants: [edition, single], briefingFingerprint: "tide",
    activeJob: null, isStale: false,
  },
});
sipApi.startBriefingVideo = async (params) => {
  submitted.set(JSON.stringify(params));
  count.update((v) => v + 1);
  if (params.reuseAction?.creativeHint === "模拟离线") throw new Error("模型不可用");
  return { jobId: "vid-test", date: issue.date };
};
sipApi.getChatVideoStatus = () => new Promise(() => {});
sipApi.upsertActivityHistory = async () => ({ ok: true });

function BriefingStudio() {
  return (
    <Window id="main" title="日报放映室测试" defaultSize={{ width: 1100, height: 820 }}>
      <View class="flex-1">
        <View role="button" testID="open-edition" onPress={() => openBriefingVideoStudio(edition.key)}>
          <Text>打开日报</Text>
        </View>
        <View role="button" testID="create-issue" onPress={() => openBriefingVideoSetup()}>
          <Text>制作整期</Text>
        </View>
        <View role="button" testID="create-single" onPress={() => openBriefingVideoSetup("wind")}>
          <Text>制作单篇</Text>
        </View>
        <Text>{`RUN:${count()}`}</Text>
        <Text>{`PREF:${briefingVideoPrefs().visualStyle}`}</Text>
        <Text>{`SUBMITTED:${submitted()}`}</Text>
        <BriefingVideoSetupDialog briefing={() => issue} />
        <BriefingVideoStudioDialog briefing={() => issue} onOpenArticleInPlace={() => {}} />
      </View>
    </Window>
  );
}

openBriefingVideoStudio(edition.key);
mount(() => <BriefingStudio />);
