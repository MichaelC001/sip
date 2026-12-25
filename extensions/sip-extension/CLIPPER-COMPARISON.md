# Sip 扩展和乔木剪藏的能力对照

对照 Sip 扩展 0.4.2 和乔木剪藏本机测试版 1.20.0。后者的构建记录指向 `291a877f`，含未提交修改。下表以该提交为源码依据。测试包的清单和后台脚本另行核对。仓库主干 `5585594c` 的 package.json 仍为 1.19.6。

结论只针对浏览器内能完成的操作。两款扩展可以把内容交给同一个 Sip 桌面端。桌面端能做的事，不自动算入浏览器扩展。

| 场景 | Sip 扩展 | 乔木剪藏的额外能力 | 对照源码（Sip / 乔木剪藏） |
| --- | --- | --- | --- |
| 保存网页正文 | **已覆盖常用流程**。圈定正文、标题、链接、署名与首发时间，支持一键保存和预览 Markdown 后编辑再保存。回执按文章编号打开。 | 按网址选择模板并填充属性。 | [正文](src/lib/bilingualExporter.ts)、[提交](src/lib/sipBridge.ts) / `src/utils/reader-source-draft.ts` |
| 划线和学习 | **已覆盖划线、颜色、批注、定位**。支持在原页改译、对读和指定原句练习。 | 把已有标注和编辑后的 Markdown 一起发给 Sip。可把心得、时间点和附件追加到 Obsidian 日记。 | [标注](src/lib/webHighlighter.ts)、[伴读](src/lib/companionStudy.ts) / `src/sip/clip-to-sip.ts`、`src/utils/learning-record.ts` |
| 断网后继续 | **已覆盖网页暂存**。手动暂存多篇。重启后可重试，收到文章编号才移除。 | 保存一份待重试的网页剪藏。X 书签另有离线队列。 | [队列](src/lib/offlineClips.ts) / `src/sip/clip-to-sip.ts`、`src/x-bookmarks/sip-client.ts` |
| 视频、播客与字幕 | **部分覆盖**。网页双语字幕、搜索、时间戳跳转、复制含已有译文的文稿、本机识别、导出 SRT。可按筛选结果生成三种语言模式的 Markdown 学习笔记。 | 独立学习播放器。 | [文稿](src/lib/videoTranscriptPanel.ts)、[语音](src/lib/voicePanel.ts) / `src/utils/media-study-player.ts`、`src/utils/transcript-export.ts` |
| 模板和笔记库 | **缺少扩展内选库与模板**。Sip 桌面负责目标文件夹和 Markdown 写回。 | 自定义模板、属性和多库目录，直接写入 Obsidian，或同时送到 Sip。 | [剪藏请求](src/lib/clipReceipt.ts) / `src/managers/template-manager.ts`、`src/utils/obsidian-note-creator.ts`、`src/managers/x-bookmarks-settings.ts` |
| X 书签 | **缺少浏览器收藏时同步**。普通网页剪藏可单独使用。 | 在 X 点书签后同步到配对的 Sip。 | [后台](src/entrypoints/background.ts) / `src/x-bookmarks/content.ts`、`src/x-bookmarks/background-handler.ts` |
| 长文写作和发布草稿 | **缺少独立写作编辑器和平台草稿入口**。可导出双语 EPUB 或打印 PDF。 | 编辑 Markdown 和图片，将草稿交给 X、知乎、小红书、微博等平台。 | [导出](src/lib/bilingualExporter.ts) / `src/write/markdown-io.ts`、`src/publish-bridge/protocol.ts` |

## 0.4.2 的复用范围

1. [预览转换](src/lib/clipMarkdown.ts) 使用乔木剪藏的 Defuddle 转换顺序。移植 code-preservation.ts 的[代码围栏保护](src/lib/clipCode.ts)。正文边界仍由 Sip 确定。独立扩展页使用 Marked 和 DOMPurify 预览。
2. [离线列表](src/lib/offlineClips.ts) 沿用 clip-preview 的草稿锁和 clip-to-sip 的回执判定思路。改为多条本机快照。收到编号后才移除。未引入 X 的自动同步。
3. [字幕笔记](src/lib/studyNotes.ts) 移植 learning-record 和 transcript-export 的时间点和三种语言模式。复用 Sip 的字幕、转写和伴读服务。仅使用可见字幕或弹窗打开时的整条轨道。

## 验证范围

本次在 Chromium 运行合成网页、模拟回环服务和浏览器存储测试。以临时桌面库复核预览改稿、离线重发和同视频多份笔记。覆盖划词、批注、出题、双语摘录、剪藏正文请求和回执重试。没有在同一批真实网站上对两款扩展进行盲测，也没有用真实账号提交草稿。仓库的 [183 页剪藏评测](tests/clip-benchmark/README.md) 比较的是 Sip 的不同提取方案和 Webxtract，没有乔木剪藏组。不能用那份数据证明两款扩展的正文提取质量相同。

[PROTOCOL]: Update this header on change, then check AGENTS.md
