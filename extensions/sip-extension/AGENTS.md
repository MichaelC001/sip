# extensions/sip-extension/
> L2 | Parent: ../AGENTS.md

README.md: 安装 Chrome 扩展或 Safari 宿主，连接桌面端，验证阅读流程。
package.json: 声明扩展版本以及 Chrome、Safari 和 Node 测试入口。
package-lock.json: 锁定 npm ci 的依赖版本和完整性摘要。
tsconfig.json: 继承 WXT 类型，允许运行时导入 TypeScript 测试依赖。
wxt.config.ts: 按浏览器声明权限和命令。只在 Chrome 声明侧边栏。
src/entrypoints/: [浏览器入口](src/entrypoints/AGENTS.md)。连接网页、工具栏、原生侧边栏和后台。
src/lib/: [扩展业务模块](src/lib/AGENTS.md)。负责正文、学习交互和本机桥接。
public/icon/: 为 Chrome 和 Safari 提供安装与工具栏图标。
public/yt-hook.js: 从网页播放器向隔离内容脚本转发字幕数据。
scripts/check-manifest.mjs: 核对浏览器产物和 Safari 宿主内资源的 manifest。
scripts/package-chrome.mjs: 按固定顺序和时间戳打包 Chrome ZIP。
scripts/package-safari.sh: 构建 Safari 宿主，比对 WXT 产物与内嵌资源。显式选项启用公证或安装。
scripts/sip-ext-app.entitlements: Safari 宿主签名权限。
scripts/sip-ext-appex.entitlements: Safari 扩展签名权限。
safari-app/: [原生宿主](safari-app/AGENTS.md)。 Safari 宿主和扩展的 Xcode 工程。扩展按相对路径读取 WXT 产物。
tests/core.node.ts: 覆盖连接码、翻译、字幕、划词和域名规则。
tests/passage.node.ts: 验证重复引文定位、路径大小写、保留原文链接和正文清理。
tests/companion.node.ts: 驱动侧栏和伴读按钮。验证跨页草稿、迟到应答、重试和笔记回链。
tests/clipReceipt.node.ts: 验证并发剪藏、原页重试和按已有编号打开。
tests/companionShortcut.node.ts: 验证侧栏在命令回调内接收标签。覆盖 Safari 抽屉和失效标签。
tests/command_shortcuts_macos.py: 只向临时 Chromium 发送原生按键。核对伴读侧栏、原页回退与剪藏回执。
tests/selection_keyboard_e2e.py: 用窄窗核验选文键盘焦点、批注草稿与滚动。
tests/selection_recovery_e2e.py: 用实际 MV3 和回环夹具验证翻译断网、重连、原文保存和对比来源。
tests/selectionEngine.node.ts: 验证划词默认、异步写入与全局设置恢复。
tests/selection_engine_e2e.py: 用实际 MV3 验证划词默认跨刷新、跟随网页、对比与写入失败。
tests/desktop_e2e.py: 让真实 MV3 经临时 Rust 服务写入，交由桌面测试核对书库、原文与阅读位置。
tests/reading_e2e.py: 用隔离 Chromium 和回环测试服务运行真实 MV3 并保存截图。

[PROTOCOL]: Update this header on change, then check AGENTS.md
