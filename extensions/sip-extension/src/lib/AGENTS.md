# extensions/sip-extension/src/lib/
> L2 | Parent: ../../AGENTS.md

voiceClient.ts: 读取模型偏好，按静音切分采样，维护字幕绝对时间并导出 SRT。
voiceSettings.ts: 展开时读取本机模型与进度。用户确认后下载。
voicePanel.ts: 选文朗读可按键停止。转写结果可以生成学习笔记。在来源页控制播放和转写。独立扩展页读取用户选取的文件。
localMic.ts: 录音结束后交给本机识别。取消或切页时释放设备。
languages.ts: 网页、侧栏和字幕共用目标语言列表。
autoTranslate.ts: 在本机按段识别页面语言。先检查站点排除，再判断自动翻译。
shortcutMap.ts: 校验物理键位和冲突。区分被覆盖的浏览器命令。
readingPreferences.ts: 呈现语言与按键二级页。收到保存回执后更新选项。
captionPosition.ts: 换句与拖动共享临时坐标。捕获拖动，保存比例坐标。按播放器和浮层尺寸限制位置。
types.ts: 声明语言规则、按键和字幕位置。定义字幕模式、译文顺序和悬停暂停。定义三种划词触发、两种悬浮球显示方式和暂停期限。 保存语音偏好。声明默认关闭的网页悬浮球、正文上下文和桥接响应。外部编号标识网页划线。
storage.ts: 校验按键、字幕位置、目标语言与旧版字幕偏好。暴露本机存储与打开标签页的接口。缺少划词偏好时只按键触发。 串行合并浏览器本地设置。忽略旧版自动保存的悬浮球默认值。统一运行时消息发送。
sipBridge.ts: 限定剪藏写入本机，标记断连结果。握手支持 scopedClipV1 才传已选范围。语音请求限回环地址，不跟随重定向。跨标签合并同题请求，取消未提交的旧请求。核对练习能力和回执编号。按旧值更新划线译文。配对和认证 Sip 回环服务，调用学习与剪藏接口。剪藏按文章编号打开。
domainRules.ts: 规范域名并匹配站点开关。
bilingualPage.ts: 找出可译原文，优先翻译视口内段落。校验导航和原文变化后再写回译文。
clipMetadata.ts: 校验文章网址和首发标记。多篇同页时排除其他署名。
bilingualExporter.ts: 标记正文范围。保留代码行。整页补全裸代码。MathML 优先保留 TeX 原式。双语朗读按段读取已有译文。提取原文供剪藏和伴读。打印与 EPUB 可保留双语。
translationLine.ts: 逐段提交译文，保留原文和译文的对应快照。缺译保留原文并提供重试。
translationCache.ts: 按文本、语言、引擎和翻译偏好复用内存与 IndexedDB 结果。
standaloneTranslate.ts: 独立 Google 翻译客户端和响应解析。扩展运行时未接入。
inputTranslator.ts: 在可编辑字段识别三次空格。按输入语言请求翻译后替换文本。
imageOverlay.ts: 在图片旁显示后台解读结果，提供复制和保存笔记。
selectionAnchor.ts: 用原文选区钩住重复引文。把同段译文选区还原为整段原文锚点。
selectionEngineChoice.ts: 对比避开本次引擎和实际来源。只有显式保存才改划词默认。
readingShortcuts.ts: 读取自定义网页按键。排除编辑区域和合成事件。只向来源页侧栏或抽屉交付一次翻译。
selectionPopover.ts: 选区卡发送选用的译文。按钮模式可跳过查询直接朗读。点击选区按钮前不查询。 长选区使用本机朗读。在当前选区交换两版译文。复制和划线共用选定结果。切换引擎后丢弃旧回执。
selectionPopoverModel.ts: 统一选区查询和可用译文。记录练习回执。计算卡片位置和稳定划线编号。
selectionPopoverView.ts: 渲染翻译与朗读按钮、侧栏追问。点引擎名展开设置。重绘保留展开状态。 区分本次译文、对比来源和划线存档。仅已存划线展示练习。重绘保留焦点与滚动。
highlightPractice.ts: 选区和已存划线共用「考考我」。同一张卡片合并重复点击，离开后丢弃迟到回执。
selectionSavedEdits.ts: 对比选择和手动改译都按已存值核对。批注独立写入，回执保留未提交的修改。练习以已保存的划线为准。
webHighlighter.ts: 恢复并定位网页原文划线。在批注卡校订译文或练习原句。重排、滚动和换页时重算可见位置。
vocabHighlighter.ts: 在原文中匹配已存词形和短语，精确读取命中位置的语境。
difficultAnnotator.ts: 按难度扫描原文并展示词汇提示。
companionStudy.ts: 按页面和有序引文组隔离追问。临时选文只留在会话。已存划线按编号回跳或交给桌面出题。
companionSessions.ts: 按网页地址保留导读、对话与草稿。请求和笔记写回各自来源。
companionPresentation.ts: 定义五栏导航、翻译和追问样式。提供原句对读、伴读与听写样式、文字渲染和词汇发音。
companionVoice.ts: 默认本机听写。显式选择浏览器模式后另行确认。临时句仅预览。最终句只回填原草稿。
companionTranslate.ts: 共用目标语言表。按来源隔离翻译、编辑和追问。只接收本轮结果。
companionBrainUI.ts: 接收选区快照，切换到翻译面板。侧栏和抽屉共用学习助理和问答框。换来源或关闭时取消听写。
companionDrawer.ts: 接收网页内的翻译快照。封闭影子树隔离听写和草稿。传递选文和定位回调。会话跨抽屉开关恢复并跟随当前地址。
clipDesk.ts: 后台按标签交接一次性预览。只向扩展页返回暂存内容。
offlineClips.ts: 锁定本机暂存读写，去重并清理过期项。重发收到文章编号后移除。
clipMarkdown.ts: 预览页用 Defuddle 将正文转为 Markdown。
clipCode.ts: 转换前保留代码语言和缩进。转换后恢复围栏。
studyNotes.ts: 按来源和字幕模式生成时间点、个人心得与摘录。
clipReceipt.ts: 明确选择暂存后写入队列。ClipDocument 携带可选的正文范围和首发时间。合并来源页的剪藏请求。回执按保存编号打开，失败在原页重试。
knowledgeSpotlight.ts: 在网页内检索 Sip 知识库并展示按类型筛选的结果。
sipMark.ts: 按显示尺寸生成同一折带 S。工具栏导出与网页入口共用。
floatingPill.ts: 常驻或靠近右侧时展开。右键调整显示、暂停或隐藏。 显示阅读入口和快捷菜单。展开隐藏选项后，按本页、此站或所有网站请求隐藏。卸载时移除监听。剪藏交给来源页回执。
readability.ts: 估算阅读量，识别 PDF 与 arXiv 入口。
pdfBanner.ts: 在网页显示 PDF 导入入口，交给后台打开。
captionInteraction.ts: 拖动保留悬停暂停归属。鼠标停留半秒暂停播放。只恢复悬停暂停的视频。
videoPlayer.ts: 定位主播放器，截取词卡画面。读取已展开的转写稿。合并已播字幕并切词。
youtubeSubtitles.ts: 跟随播放器切换，隔离整轨、已播字幕和手动导入的转写稿。目标语言变更时废弃旧字幕请求。分派视频按键。显隐、排序与切换字幕模式。仅原文时跳过翻译。校验视频与分集后提供当前字幕。本机结果优先于迟到的站点字幕。把 YouTube、B 站和 Netflix 的播放器事件接入双语字幕、时间轴与学习操作。
videoCaptionFormats.ts: 换算毫秒和时钟刻度。解析 JSON3、XML、VTT、TTML 和 B 站字幕。提供轨道选择规则。
videoSubtitleStyles.ts: 双语两行共用间距。常用工具与展开项分层换行。定义视频字幕浮层、平台原始字幕显隐和学习控件样式。
captionMerger.ts: 合并相邻字幕碎片，从字幕词汇里挑选练习词。
videoTranscriptPanel.ts: 补译保留搜索和滚动位置。只导出筛选后的字幕到学习笔记。展示和筛选字幕，调用播放器定位并交给原位查词。

[PROTOCOL]: Update this header on change, then check AGENTS.md
