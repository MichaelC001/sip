/**
 * [INPUT]: NSH 原生排版、阅读器的原文预处理与主题。仅使用合成文章。
 * [OUTPUT]: 同一份 HTML 同屏展示原始排版与阅读器排版。
 * [POS]: ArticleInk.test.tsx 在此检查切换外观后的排版。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import "../src/store/firstTouch";
import "../src/store/briefingVideo";
import { mount, Text, View } from "nsh";
import { Window } from "nsh/desktop";
import { TextView } from "nsh/base";
import { prepareDocumentImages } from "../src/utils/articleImages";
import { activeThemePalette } from "../src/utils/tokens";

const doc = TextView.parseHtml(
  '<p><strong><span style="color:#673bb7">「本质 AI 手机」</span></strong></p>' +
  '<p><span style="color:rgb(0, 0, 0)">第一段正文写死了黑色。切换深色模式后，文字应该保持清晰。</span></p>' +
  '<p><span style="color:#111111">第二段使用深灰，含有<strong>加粗文字</strong>。</span></p>' +
  '<p><a href="https://example.org"><span style="color:#000">查看原文</span></a>　' +
  '<mark><span style="color:#000">标记段落</span></mark></p>'
);
const sample = (original: boolean) => (
  <View class="flex-1 flex-col p-6 gap-5" style={{ backgroundColor: activeThemePalette().paper }}>
    <Text class="text-base font-bold" style={{ color: activeThemePalette().muted }}>
      {original ? "原始排版" : "修复后"}
    </Text>
    <TextView testID={original ? "raw" : "prepared"}
      document={original ? doc : prepareDocumentImages(doc, { colors: activeThemePalette() }).doc}
      class="text-foreground" selectable
      styles={{ root: { fontSize: 18, lineHeight: 33, color: activeThemePalette().ink },
        paragraph: { marginBottom: 16 } }} />
  </View>
);
mount(() => (
  <Window id="main" title="Sip" defaultSize={{ width: 840, height: 400 }}>
    <View class="flex-1 flex-row gap-px" style={{ backgroundColor: activeThemePalette().border }}>
      {sample(true)}{sample(false)}
    </View>
  </Window>
));
