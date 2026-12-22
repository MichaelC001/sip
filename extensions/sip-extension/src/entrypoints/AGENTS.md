# extensions/sip-extension/src/entrypoints/
> L2 | Parent: ../../AGENTS.md

background.ts: 分派浏览器命令和扩展消息。调用 Sip 桌面桥接，分开处理剪藏写入和打开。
content.ts: 提取网页原文和视频上下文。鼠标或 Alt+Enter 打开选区卡。划线、伴读和剪藏回执跟随来源页。
yt-bootstrap.content.ts: 在播放器启动前向页面上下文加载字幕脚本。
popup/index.html: 工具栏挂载点。
popup/style.css: 控制弹窗宽度和操作区。
popup/main.ts: 工具栏弹窗。展示连接状态、阅读设置和当前来源页操作。
sidepanel/index.html: Chrome 侧栏挂载点。
sidepanel/style.css: 侧栏固定视口高度。
sidepanel/main.ts: Chrome 侧边栏。核对活动标签与地址后恢复网页伴读会话。

[PROTOCOL]: Update this header on change, then check AGENTS.md
