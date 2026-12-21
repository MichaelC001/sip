# ext/subcast-core/
> L2 | Parent: ../../AGENTS.md

Member list
Cargo.toml: Independent core crate (`subcast-core` 0.3.3) vendored from SubCast commit `0622138` so Sip compiles standalone without external sibling repositories. Enables only the `text` feature of OAR at a pinned Git revision.
assets/logo.png: Bundled PNG watermark used by `src/render.rs` when rendering media cards.
src/speech.rs: 系统朗读取本机音色。Windows 只显示启用的 SAPI 音色。旧音色缺失时按文本语言选择。
src/asr.rs: macOS 启动扫描避开受保护目录与指向应用容器的软链接。提供下载器环境、音频下载与本地语音识别。
src/video_download.rs: 选择有上限的 MP4。合计分轨实收字节。区分传输、合并和保存。
src/agents.rs: 本机 CLI 的检测、登录状态、模型目录、FIFO 预热连接池、进程退出归因和宿主退出时的资源清理。
src/agents/transport.rs: 将厂商参数和模型配置交给固定版本的 OAR Rust 文本客户端，处理流式回复和取消。
tests/agent_transport.rs、tests/fixtures/agent.py: 用合成 CLI 验证全部代理入口、权限、预热、换路径、异常退出和宿主退出时在途任务的清理。
src/ai.rs: 生成播客导读、问答和译文。按模型限制字幕批次并保留原编号。
src/db.rs: 以临时视图读取收藏记录并按单集去重。退订保留收藏单集和频道快照。收藏记录不可读时跳过单集清理。
src/ops.rs: 桌面端和命令行共用媒体操作。在同一写事务内核验单集、更新收藏与同步记录。
src/translate.rs: 调度免费翻译。按直连或中转的长度限制拆分长句。
src/translate_bilibili.rs: 对齐官方翻译结果。免费入口校验 JSON，2B 模型校验逐行编号。
src/translation_parts.rs: 沿句界切分长文本。按条数和字符数组批，译文齐全后还原行序。
src/llm.rs: 只限制官方三款 Index 翻译模型的输出。重试遵守同一上限，截断时返回错误。
src/: Full Rust core modules (`agents`, `ctx`, `db`, `ai`, `asr`, `cloud`, `edge_tts`, `local_tts`, `llm`, `media`, `net`, `ops`, `picks`, `render`, `settings`, `shadow`, `subs`, `sync`, `video_download`, `videoclip`, `vocab`, `youtube`, `yt_tools`) backing Sip's podcast/YouTube playback (with QuickJS-ng & Rust BgUtil PO-Token fallback), local CLI Agent ACP/RPC warm pool & ready-default provider fallback, transcripts, cloud/local shadowing scoring, AI workflows, ASR/TTS, dynamic system proxy refresh, and offline dictionary.

[PROTOCOL]: Update this header on change, then check AGENTS.md
