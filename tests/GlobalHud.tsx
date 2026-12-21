/**
 * [INPUT]: NSH 测试剪贴板、真实剪藏动作和内存写入结果。
 * [OUTPUT]: 延迟完成网页剪藏，显示桌面和应用内两条反馈通道的状态。
 * [POS]: GlobalHud.test 模拟主窗口前后台切换。无网络抓取或个人剪藏写入。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { mount, Text, View } from "nsh";
import { Window } from "nsh/desktop";
import { sipApi } from "../src/api/client";
import { GlobalShortcutHud } from "../src/components/GlobalShortcutHud";
import { toastMessage } from "../src/store/appStore";
import { globalHudMessage } from "../src/store/globalHud";
import { triggerGlobalClipboardClip, type ClipUrlFolderResult } from "../src/utils/globalClipper";
import "../src/store/firstTouch";

sipApi.clipUrlToFolder = async url => {
  await new Promise(resolve => setTimeout(resolve, 600));
  if (url.includes("fail")) throw new Error("示例网页不可用");
  return { title: "测试文章", url, ok: true } as ClipUrlFolderResult;
};
function clip() {
  void triggerGlobalClipboardClip({
    notify: () => {}, saveSnippet: async () => {}, subscribeMediaUrl: async () => {},
  });
}

mount(() => <Window id="main" closeOnPress={false} onClosePress={() => {
  Window.get("main")?.hide();
  setTimeout(clip, 50);
}}>
  <View>
    <View testID="clip" onPress={clip}><Text>剪藏</Text></View>
    <Text>{globalHudMessage()?.title ?? "无桌面提示"}</Text>
    <Text>{toastMessage()?.text ?? "无应用提示"}</Text>
    <GlobalShortcutHud/>
  </View>
</Window>);
