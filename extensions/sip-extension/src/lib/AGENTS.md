# extensions/sip-extension/src/lib/
> L2 | Parent: ../../AGENTS.md

types.ts: 声明默认设置、正文上下文和桥接响应结构。
storage.ts: 串行合并浏览器本地设置。统一运行时消息发送。
sipBridge.ts: 配对和认证 Sip 回环服务，调用学习与剪藏接口。剪藏按文章编号打开。
domainRules.ts: 规范域名并匹配站点开关。
bilingualPage.ts: 找出可译原文，优先翻译视口内段落。校验导航和原文变化后再写回译文。
bilingualExporter.ts: 提取原文供剪藏和伴读。打印与 EPUB 可保留双语。
translationLine.ts: 逐段提交译文，保留原文和译文的对应快照。缺译保留原文并提供重试。
translationCache.ts: 按文本、语言、引擎和翻译偏好复用内存与 IndexedDB 结果。
standaloneTranslate.ts: 独立 Google 翻译客户端和响应解析。扩展运行时未接入。
inputTranslator.ts: 在可编辑字段识别三次空格。按输入语言请求翻译后替换文本。
imageOverlay.ts: 在图片旁显示后台解读结果，提供复制和保存笔记。
selectionAnchor.ts: 用原文选区钩住重复引文。把同段译文选区还原为整段原文锚点。
selectionEngineChoice.ts: 分开处理本次引擎和后续划词默认。恢复跟随网页时读取当前网页引擎。
selectionPopover.ts: 管理选区卡焦点、引擎切换、异步查询和同源保存。翻译不可用时仍可保存原文。
selectionPopoverModel.ts: 定义选区卡状态与有效译文。计算卡片位置和稳定划线编号。
selectionPopoverView.ts: 分别显示本次引擎、划词默认、实际译文来源和对比结果。重绘时保留焦点与滚动。
webHighlighter.ts: 按网页恢复并定位原文划线。重排、滚动和换页时重算可见位置。
vocabHighlighter.ts: 在原文中匹配已存词形和短语，精确读取命中位置的语境。
difficultAnnotator.ts: 按难度扫描原文并展示词汇提示。
companionSessions.ts: 按网页地址保留导读、对话与草稿。请求和笔记写回各自来源。
companionPresentation.ts: 提供伴读共用样式、文字渲染和词汇发音。
companionBrainUI.ts: 在侧栏与网页抽屉渲染当前来源的伴读会话。
companionDrawer.ts: 把伴读界面挂到页面内。会话跨抽屉开关恢复并跟随当前地址。
clipReceipt.ts: 合并来源页的剪藏请求。回执按保存编号打开，失败在原页重试。
knowledgeSpotlight.ts: 在网页内检索 Sip 知识库并展示按类型筛选的结果。
floatingPill.ts: 提供贴边阅读工具。剪藏交给来源页回执。
readability.ts: 估算阅读量，识别 PDF 与 arXiv 入口。
pdfBanner.ts: 在网页显示 PDF 导入入口，交给后台打开。
youtubeSubtitles.ts: 把 YouTube、B 站和 Netflix 的播放器事件接入双语字幕、时间轴与学习操作。
videoCaptionFormats.ts: 解析 JSON3、XML、VTT、TTML 和 B 站字幕。提供轨道选择规则。
videoSubtitleStyles.ts: 定义视频字幕浮层、平台原始字幕显隐和学习控件样式。
captionMerger.ts: 合并相邻字幕碎片，从字幕词汇里挑选练习词。
videoTranscriptPanel.ts: 展示和筛选字幕，调用播放器定位并交给原位查词。

[PROTOCOL]: Update this header on change, then check AGENTS.md
