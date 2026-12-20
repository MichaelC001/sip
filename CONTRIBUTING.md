# 参与 Sip / Contributing

请用中文或英文提交 Issue 和 PR。大改前先说明使用场景。请使用合成数据复现，不要附上个人书库、登录资料或完整日志。安全问题请看 [SECURITY.md](SECURITY.md)。

Use Chinese or English. Describe the user-visible change, include checks and use synthetic data. Discuss larger changes first. Submit only code and assets you have the right to contribute.

## 开发与测试

按 [README](README.md#从源码运行) 准备环境。`subcast-core` 与离线词典已内嵌在本仓库 `ext/subcast-core/` 与 `ext/sip-native/assets/dict/en.json`，无需克隆相邻 `../subcast` 目录。使用 Rust 1.99.1、NSH 0.9.0、CMake 和 Xcode 命令行工具。缺少 Rust 工具链时执行 `rustup toolchain install 1.99.1`。

```sh
export RUSTUP_TOOLCHAIN=1.99.1
export SIP_DATA_DIR="$(mktemp -d)"
export SUBCAST_DATA_DIR="$(mktemp -d)"
bash scripts/prepare.sh
nsh check
nsh test
cargo test --locked --manifest-path ext/sip-native/Cargo.toml
```

`tests/` 使用合成数据。`App.test.tsx` 还会访问在线节目搜索和 RSS。可单独运行 Rust 测试。Cohere 模型下载是手动联网测试，默认跳过。不要使用发布脚本测试本地改动。

`scripts/prepare.sh` 只在缺少快照时写入示例数据。持有授权数据时，可用 `python3 scripts/pack-hackerbooks.py /path/to/site` 将 data 和 covers 目录打包，需安装 cwebp。生成的快照留在本地。

## 本机 CLI Agent

`ext/subcast-core` 通过固定 Git 提交引入 [OAR 的 Rust 文本客户端](https://github.com/botiverse/oar-rs/tree/ee62e4fc9eb73e084a5eb2ec548a47bd35d9b8b2/src/runtimes/text)。Sip 关闭 OAR 默认功能，只启用 `text`。首次构建需要 Cargo 能访问 GitHub。更新版本时同步检查 `subcast-core`、`sip-native` 和 `sip-cli` 的 `Cargo.lock`。用 `cargo tree --locked --manifest-path ext/subcast-core/Cargo.toml -e features -i oar` 确认 OAR 仅启用了 `text`。

Sip 保留可执行文件选择、厂商参数、登录检测、模型配置与并发队列。OAR 管理子进程、协议和流式回复，不需要额外运行 OAR 服务。各厂商 CLI 仍有各自的运行环境要求。Windows 上如果自定义批处理启动脚本无法识别，请在设置里指定原生可执行文件。

在 macOS 或 Linux 上用 Python 3 模拟全部本机代理，无需安装厂商 CLI 或登录账号。测试使用临时工作目录，覆盖权限拒绝、模型选择、取消、异常退出和预热连接复用。

```sh
cargo test --locked --manifest-path ext/subcast-core/Cargo.toml --lib agents::
cargo test --locked --manifest-path ext/subcast-core/Cargo.toml --test agent_transport
cargo test --locked --manifest-path ext/sip-cli/Cargo.toml --test agent_exit
python3 scripts/test-agent-shutdown.py
```

`agent_exit` 直接运行 `sip ask`，检查退出后工作目录和系统提示文件是否清理，也验证进程断开时返回 `runtime_exited`。最后一项测试通过 NSH 运行真实的应用入口，在模拟 CLI 尚未回答模型查询时关闭应用，检查子进程和工作目录是否已清理。

桌面端收到 `quit` 事件后会停止接收新请求，通知正在进行的探测、模型查询、预热和问答释放临时文件，并在退出时限内关闭空闲连接。macOS 仅隐藏窗口时保留连接。

协议层拒绝宿主工具请求，不能限制可执行文件自身的行为。只选择可信程序。Claude Code 在一次预热进程的生命周期内保留上下文，Codex 和 ACP 每次请求分别创建临时线程和独立会话。

## 可选：重建离线资源 / Optional asset rebuild

常规构建无需 Node.js。更新离线脚本时，在独立的空父目录下准备 Sip 和下列依赖。以下命令从 Sip 根目录执行，假定已完成 `nsh check`。使用 Node.js 24、npm 和本机 Chrome。Joka 的本地目录名沿用 `joka-mobile`。

```sh
git clone https://github.com/joeseesun/qiaomu-reader.git ../qiaomu-reader
git -C ../qiaomu-reader checkout --detach 44c04ed3c501ffc5616e184530d0574174e9b4b9
(cd ../qiaomu-reader && npm ci --ignore-scripts && node patch-pdfjs.cjs)
git clone https://github.com/joeseesun/joka.git ../joka-mobile
git -C ../joka-mobile checkout --detach 197c1fc65b9122d73fca1409db4b3b77f7887150
npm install --prefix .. --no-save --no-package-lock --ignore-scripts uqr@0.1.3 playwright@1.61.1
node book-engine/build.mjs
node book-engine/build-joka.mjs
```

The reader and poster bundles are committed. Only run these commands to regenerate them. Use a fresh parent directory because npm writes dependencies to its `node_modules`. The scripts update the offline engine, Kindle converter and poster previews. Check the new files and licenses before submitting.
