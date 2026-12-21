/**
 * [INPUT]: ReadingType 和 SystemFontModal 使用合成本机字体、导入字体和独立设置。
 * [OUTPUT]: 复现常用字体丢失、移除失败、重选和导入副本清理。显示下载完成状态与保存快照。
 * [POS]: FontManager.test.tsx 的独立窗口。拦截文件删除、联网与偏好写入。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { mount, signal, Text, View } from "nsh";
import { Window } from "nsh/desktop";
import "../src/store/firstTouch";
import "../src/store/briefingVideo";
import { sipApi } from "../src/api/client";
import { ReadingType } from "../src/components/ReadingType";
import { SystemFontModal } from "../src/components/FontPicker";
import { companionPrefs, sipSettings, unifiedSettings, updateSipTypography } from "../src/store/appStore";
import { bookAppearance } from "../src/store/bookStore";
import { builtinFontCached, registeredCustomFamilies, systemFonts, systemFontsLoaded } from "../src/utils/fonts";
import { applySipUiLanguage } from "../src/utils/i18n";
import type { UnifiedSettings } from "../src/types";

applySipUiLanguage("zh-CN");
const data: UnifiedSettings = {
  sip: { ...sipSettings(), fontFamily: "Songti SC", englishFontFamily: "样本字体", fontSize: 19 },
  subcast: { sipPinnedFonts: ["Songti SC", "Missing"], sipReadFont: "样本字体", sipChatFont: "Georgia" },
  providers: [], asrPresets: [], ttsPresets: [], localModels: [],
};
const saved = signal(data);
const fail = signal(false);
const deletes = signal(0);
const previews = signal(0);
unifiedSettings.set(data);
systemFonts.set([{ id: "song", family: "Songti SC", label: "宋体-简", source: "system", supportsCjk: true, webServable: false }]);
systemFontsLoaded.set(true);
bookAppearance.update((a) => ({
  ...a, fontFamily: "样本字体",
  customFonts: [{ id: "demo", name: "样本字体", filePath: "demo.otf" }],
}));
registeredCustomFamilies.set({ demo: "Georgia", "样本字体": "Georgia" });

sipApi.saveSettings = async (patch) => {
  if (fail()) throw new Error("offline");
  const next = { ...saved(), ...patch };
  if (patch.sip?.fontFamily === "PingFang SC") resolveDownload?.();
  saved.set(next);
  return next;
};
sipApi.deleteBookFont = async (id) => {
  deletes.update((n) => n + 1);
  if (id !== "demo" || fail()) throw new Error("offline");
  return { appearance: { ...bookAppearance(), fontFamily: "LXGW WenKai", customFonts: [] } };
};
let resolveDownload: (() => void) | undefined;
sipApi.ensureBuiltinFont = async (id) => {
  await new Promise<void>((resolve) => { resolveDownload = resolve; });
  return { id, cached: true, url: "" };
};
sipApi.previewCatalogFont = async () => {
  previews.update((n) => n + 1);
  throw new Error("offline");
};

mount(() => (
  <Window id="main" title="Sip" defaultSize={{ width: 980, height: 760 }}>
    <View class="flex-1 flex-row justify-center py-5 gap-8 bg-sidebar">
      <ReadingType title="文章阅读排版" hint="仅作用于正文" type={sipSettings} spacing={companionPrefs}
        onType={updateSipTypography} onSpacing={() => {}} english={sipSettings} onEnglish={updateSipTypography}
        reset={() => {}} />
      <View class="gap-3">
        <View testID="toggle-failure" role="button" onPress={() => fail.set(!fail())}><Text>模拟失败</Text></View>
        <Text>{`saved:${saved().sip.fontFamily}:${saved().sip.fontSize}:${String(saved().subcast.sipPinnedFonts)}`}</Text>
        <Text>{`other:${saved().sip.englishFontFamily}:${saved().subcast.sipReadFont}:${saved().subcast.sipChatFont}`}</Text>
        <Text>{`book:${bookAppearance().fontFamily}:${Object.keys(registeredCustomFamilies()).length}`}</Text>
        <Text>{`deletes:${deletes()}`}</Text>
        <Text>{`previews:${previews()}`}</Text>
        <Text>{`cached:${!!builtinFontCached()["Noto Serif SC"]}`}</Text>
      </View>
    </View>
    <SystemFontModal />
  </Window>
));
