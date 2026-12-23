# extensions/sip-extension/src/entrypoints/
> L2 | Parent: ../../AGENTS.md

background.ts: 核对来源标签后按编号打开练习。分开提交批注和划线译文。在浏览器命令回调内打开 Chrome 侧栏。伴读抽屉和剪藏回执各自跟随原标签。分开处理剪藏写入和打开。
content.ts: 提取网页原文和视频上下文。为选区卡读取独立引擎。划线、伴读和剪藏回执跟随来源页。
yt-bootstrap.content.ts: 在播放器启动前向页面上下文加载字幕脚本。
popup/index.html: 工具栏挂载点。
popup/style.css: 控制弹窗宽度和操作区。
popup/main.ts: 工具栏弹窗。按屏幕倍率显示品牌标识、连接状态和阅读设置。保留打开弹窗时的标签编号供伴读和剪藏使用。
sidepanel/index.html: Chrome 侧栏挂载点。
sidepanel/style.css: 侧栏固定视口高度。
sidepanel/main.ts: Chrome 侧边栏。核对活动标签与地址后恢复网页伴读会话。

[PROTOCOL]: Update this header on change, then check AGENTS.md
