# Sip 浏览器扩展

在网页上看双语、划线和写批注。点「考考我」，立刻在 Sip 练习刚读到的原句。剪藏后可回到 Sip 精读。

## 安装与连接

1. **Chrome**：解压 `sip-extension-<版本>-chrome.zip`。打开 `chrome://extensions`，开启「开发者模式」，点击「加载已解压的扩展程序」，选择包含 `manifest.json` 的目录。从源码构建时选择 `.output/chrome-mv3/`。
2. **Safari（macOS）**：解压已公证的 `SipExtension.zip`。将 `Sip Extension.app` 拖入「应用程序」并打开。在「Safari → 设置 → 扩展」启用「Sip · 细品」，并允许它访问要阅读的网站。伴读在网页内打开抽屉，Chrome 则使用侧边栏。
3. **连接桌面端**：启动 Sip，在浏览器工具栏打开扩展并点击「连接本机 Sip」。如果自动连接失败，在 Sip「设置 → 外部连接」点击「复制连接码」，再在扩展弹窗中选择「连接码」，粘贴后点击「绑定」。安装或更新后，刷新已经打开的阅读页。

扩展版本来自本目录的 `package.json`，当前为 **0.3.5**。Sip 桌面版本独立编号。本源码的桌面桥接协议为 **4**，请配合含本次改动的本地构建或后续桌面版本。已发布的 **0.5.1** 缺少这组接口。要使用按编号打开的剪藏回执，请使用包含协议 4 的 Sip 桌面构建。扩展与 Sip 通过本机回环 HTTP 连接，默认地址为 `127.0.0.1:41937`。关闭 Sip 后，查词和翻译不会自动改用浏览器内的外部服务。连接时，翻译和 AI 使用 Sip 中选定的服务。

## 阅读与保存

| 默认快捷键 | 操作 |
| --- | --- |
| `Alt+T` | 开关网页双语翻译 |
| `Alt+B` | 打开伴读 |
| `Alt+H` | 开关生词本高亮 |
| `Alt+S` | 剪藏当前网页 |
| `Cmd/Ctrl+Shift+K` | 在网页内检索 Sip 知识库 |
| `Shift` | 鼠标停在正文时，只翻译所在段落 |
| `Alt+Enter` | 用键盘选中文字后打开选区卡，Tab 切换操作 |
| `C` | 复制卡片中的当前结果。在译文选区卡中复制所选文字 |
| `H` | 保存原句和选定译文，或保存整段双语 |
| `Shift+Tab` → `Enter` | 保存后焦点在批注框时，用这条划线在 Sip 出题 |
| `Esc` | 关闭选区卡。编辑批注时先保留未保存的草稿 |

macOS 的 `Alt` 是 `Option`。在浏览器处于前台时使用快捷键。Chrome 的前四项可在 `chrome://extensions/shortcuts` 查看和改键，知识库命令也可在这里另外分配组合键。还可以用扩展弹窗或网页工具菜单进入这些功能。

- **双语**：可切换双语和仅译文。仅译文模式会保留未译成功的原文，可点击「重试本段」。按住 `Option/Alt` 移至英文单词可以查词。
- **划词引擎**　选区卡默认使用工具栏的「翻译引擎」。在卡片里切换引擎只试译当前选区。点击「设为默认」后，后续划词沿用所选引擎，包括刷新网页之后。「跟随网页」会恢复工具栏的设置。译文会标明实际返回结果的服务。
- **对比译文**　选中一句话，点「对比」。扩展优先避开这次选择的服务和实际返回译文的服务。点「用这版」交换两版译文，按 `C` 复制或按 `H` 划线。交换不重新请求翻译，也不改下次的默认引擎。
- **改译和补译**　打开已保存的网页划线，点「改译」或「补上译文」，用自己的话写一版。按 `Cmd/Ctrl+Enter` 保存，或按 `Esc` 取消。已有批注和未提交的批注草稿分开保留。也可以选中同一句重新翻译，在划线卡点「更新划线译文」。助理下次出这道题时，「看译文提示」使用更新后的译文。改译需要支持 `highlightTranslation` 的新版桌面端。
- **考考我**　按 `H` 保存后，点「定位原文」旁的「考考我」。重开网页后，也可点击已有划线，在批注卡里点「考考我」。不必先剪藏整篇。Sip 会用这条划线出题，练习时可看已保存的译文提示。想用新改的译文或批注，请先保存。连接中断时，保留卡片里的草稿，打开 Sip 后再点一次即可。桌面端需要支持 `highlightPractice`。
- **翻译中断时**　如果 Sip 还连着，可以在选区卡重试翻译，或先保存原文。对比结果会标明实际返回译文的引擎。重复保存同一处原文会保留已有的译文和批注。
- **笔记**：选中原文后可划线和批注。只读译文时，选中同一段内的一部分，卡片会显示所选文字。点击「保存整段双语」保存整段原文及已有译文，刷新网页后可回看。跨段或过长的译文可以复制，也可以展开原文后选取较短的摘录。
- **剪藏**：保存当前页面提取的原文，保留正文链接。出现回执后，点击「在 Sip 中读」打开已保存文章。
- **换书库复习**　桌面端允许剪藏文件夹写回时，Markdown 文件会保留原句、批注和译文。把文件加入新书库，学习助理也能用你改过的译文出提示。
- **伴读**：Chrome 的 `Option+B` 打开侧栏。Safari 或侧栏无法打开时，在触发快捷键的网页打开抽屉。侧栏在网页间切换时保留各自的草稿和回答。浏览器重启后须开始新会话。

扩展在获得站点访问权限的普通 HTTP 和 HTTPS 网页运行。浏览器内部页面和内置 PDF 阅读器无法使用网页内工具。正文由当前已加载的页面提取。

## 源码构建与测试

在 `extensions/sip-extension/` 使用 Node.js 24 和 npm。

```sh
npm ci
npm test
npm run typecheck
npm run build
```

`npm test` 运行 `tests/*.node.ts`。两种构建均核对 manifest 版本、快捷键和入口。单独打包 Chrome 时运行 `npm run package:chrome`，生成 `.output/sip-extension-<版本>-chrome.zip`。Safari 的网页产物在 `.output/safari-mv2/`，由下文的宿主工程嵌入。

使用已安装 Playwright 的同一 Python 解释器安装测试 Chromium 并运行浏览器回归。

```sh
python3 -m playwright install chromium
npm run build:chrome
python3 tests/reading_e2e.py --extension .output/chrome-mv3 --evidence "$(mktemp -d)"
python3 tests/selection_keyboard_e2e.py --extension .output/chrome-mv3 --evidence "$(mktemp -d)"
python3 tests/selection_recovery_e2e.py --extension .output/chrome-mv3 --evidence "$(mktemp -d)"
python3 tests/selection_practice_e2e.py --extension .output/chrome-mv3 --evidence "$(mktemp -d)"
python3 tests/selection_engine_e2e.py --extension .output/chrome-mv3 --evidence "$(mktemp -d)"
```

浏览器回归使用临时配置和合成回环服务，覆盖划线恢复、译文摘录、单段翻译、缺译重试、动态换段、连接重试、剪藏回执、离线保存、换译、补译、旧卡片冲突和对比的实际来源。指定练习另核对同句不同位置、双语摘录、改译、旧版、迟到回复和重试。截图写入 `--evidence` 指定的目录。

在 macOS 上可用 `python3 tests/command_shortcuts_macos.py --extension .output/chrome-mv3` 验证原生快捷键。测试需要发送键盘事件的权限，只向临时 Chromium 进程发送按键。它验证 `Option+S` 剪藏回执、`Option+B` 打开侧栏，以及切换标签后仍在来源页回退到抽屉。Playwright 的页面按键适合测试网页交互，浏览器扩展命令由本测试的原生按键触发。

如需实测桌面写入，先构建 Chrome 版。然后在仓库根目录运行以下命令。

```sh
SIP_EXT_EVIDENCE="$(mktemp -d)" SIP_MV3_E2E_PYTHON="$(command -v python3)" \
  cargo test --manifest-path ext/sip-native/Cargo.toml --locked --lib -- \
  --exact browser_reading::integration::extension_clip_roundtrip --nocapture
```

测试使用临时书库和 Chromium 配置，模拟选文翻译。两次剪藏后核对 SQLite、Markdown 和待打开的第二处引文。桌面端运行 `nsh test tests/PassageFocus.test.tsx`，验证对应位置实际进入视窗。

## Safari 宿主

在装有完整 Xcode 的 Mac 上运行 `npm run package:safari`。默认仅生成未签名的通用应用，路径为 `safari-app/build/Build/Products/Release/Sip Extension.app`。

脚本先构建 MV2，再使用仓库内的 Xcode 工程。工程通过相对路径读取网页产物。构建后会逐文件比对应用内的扩展资源。增删顶层产物时，请同步检查 Xcode 的 Copy Bundle Resources。

原有脚本 `scripts/package-safari.sh` 支持以下显式参数。后两项需通过本机环境提供 `SIGN_IDENTITY` 和 `NOTARY_PROFILE`。

| 参数 | 行为 |
| --- | --- |
| 不带参数或 `--build-only` | 只构建并核对未签名应用 |
| `--notarize` | 签名、向 Apple 提交公证、装订和验证，输出 `safari-app/build/SipExtension.zip` |
| `--install` | 完成上述公证步骤后替换本机的 Sip Extension 应用。旧应用备份到构建目录 |

通过 npm 传参时，在脚本名和参数之间加上 `--`。只分发公证后重新生成的 `SipExtension.zip`。`SipExtension-notary.zip` 仅供提交公证。

保留源码、锁文件和 Xcode 工程。不要提交 `node_modules/`、`.wxt/`、`.output/`、`safari-app/build/` 和 `safari-app/DerivedData/`。
