# Sip 扩展和乔木剪藏的能力对照

对照 Sip 扩展 0.4.1 和乔木剪藏本机测试版 1.20.0。后者的构建记录指向 `291a877f`，含未提交修改。下表以该提交为源码依据。测试包的清单和后台脚本另行核对。仓库主干 `5585594c` 的 package.json 仍为 1.19.6。

结论只针对浏览器内能完成的操作。两款扩展可以把内容交给同一个 Sip 桌面端。桌面端能做的事，不自动算入浏览器扩展。

| 场景 | Sip 扩展 | 乔木剪藏的额外能力 | 对照源码（Sip / 乔木剪藏） |
| --- | --- | --- | --- |
| 保存网页正文 | **已覆盖常用流程**。圈定正文、标题、链接、署名与首发时间，交给桌面转成 Markdown。回执按文章编号打开。 | 先生成 Markdown，根据网址选择模板，预览、编辑再发送。 | [正文](src/lib/bilingualExporter.ts)、[提交](src/lib/sipBridge.ts) / `src/utils/reader-source-draft.ts` |
| 划线和学习 | **已覆盖划线、颜色、批注、定位**。支持在原页改译、对读和指定原句练习。 | 把已有标注和编辑后的 Markdown 一起发给 Sip。可把心得、时间点和附件追加到 Obsidian 日记。 | [标注](src/lib/webHighlighter.ts)、[伴读](src/lib/companionStudy.ts) / `src/sip/clip-to-sip.ts`、`src/utils/learning-record.ts` |
| 断网后继续 | **部分覆盖**。同页合并连续点击，打开失败只重试打开。关闭来源页后没有持久待发送正文。 | 保存一份待重试的网页剪藏。X 书签另有离线队列。 | [回执](src/lib/clipReceipt.ts) / `src/sip/clip-to-sip.ts`、`src/x-bookmarks/sip-client.ts` |
| 视频、播客与字幕 | **部分覆盖**。网页双语字幕、搜索、时间戳跳转、复制含已有译文的文稿、本机识别、导出 SRT。 | 独立学习播放器。按原文、译文、双语三种模式生成带时间戳的 Markdown 笔记。 | [文稿](src/lib/videoTranscriptPanel.ts)、[语音](src/lib/voicePanel.ts) / `src/utils/media-study-player.ts`、`src/utils/transcript-export.ts` |
| 模板和笔记库 | **缺少扩展内选库与模板**。Sip 桌面负责目标文件夹和 Markdown 写回。 | 自定义模板、属性和多库目录，直接写入 Obsidian，或同时送到 Sip。 | [剪藏请求](src/lib/clipReceipt.ts) / `src/managers/template-manager.ts`、`src/utils/obsidian-note-creator.ts`、`src/managers/x-bookmarks-settings.ts` |
| X 书签 | **缺少浏览器收藏时同步**。普通网页剪藏可单独使用。 | 在 X 点书签后同步到配对的 Sip。 | [后台](src/entrypoints/background.ts) / `src/x-bookmarks/content.ts`、`src/x-bookmarks/background-handler.ts` |
| 长文写作和发布草稿 | **缺少独立写作编辑器和平台草稿入口**。可导出双语 EPUB 或打印 PDF。 | 编辑 Markdown 和图片，将草稿交给 X、知乎、小红书、微博等平台。 | [导出](src/lib/bilingualExporter.ts) / `src/write/markdown-io.ts`、`src/publish-bridge/protocol.ts` |

## 建议先补的三件事

1. **关闭网页后仍能重试剪藏**。先征得同意再在本机保留正文。显示来源、清除入口和到期时间。恢复连接时按原请求去重。
2. **剪藏前可看一眼正文**。保留一键剪藏。需要时展开预览，检查标题、正文边界、图片、代码、公式和标注。
3. **从字幕生成学习笔记**。把原文、译文、时间点和个人批注放在一起，点时间点回到对应位置。

## 验证范围

本次在 Chromium 运行合成网页、模拟回环服务和浏览器存储测试。覆盖划词、批注、出题、双语摘录、剪藏正文请求和回执重试。没有在同一批真实网站上对两款扩展进行盲测，也没有用真实账号提交草稿。仓库的 [183 页剪藏评测](tests/clip-benchmark/README.md) 比较的是 Sip 的不同提取方案和 Webxtract，没有乔木剪藏组。不能用那份数据证明两款扩展的正文提取质量相同。

[PROTOCOL]: Update this header on change, then check AGENTS.md
