/**
 * [INPUT]: TED 音频沿用当前资料目录中的工具。Sip 数据目录、transcription 暂停标记、Zap 现有权重和 SubCast 的音频缓存与子进程协议。
 * [OUTPUT]: 提供 Cohere 模型清单、校验下载、节目与文件转写（含双路并行失败自动退回单进程兜底）。
 * [POS]: Sip 单独保存模型选择。转写结果写入共享字幕库。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
use crate::state::SipState;
use anyhow::{Context, Result, ensure};
use sha2::{Digest, Sha256};
use std::{
    path::{Path, PathBuf},
    sync::{
        Arc,
        atomic::{AtomicBool, Ordering},
    },
};
use subcast_core::{
    asr,
    ctx::{CoreCtx, ProgressEvent, ProgressSink},
    db,
    model::{Episode, Transcript, now_ms, short_hash},
    offline, ops, transcript,
};

pub const ID: &str = "cohere-transcribe-2.0-nano";
pub const FILE: &str = "cohere-transcribe-2.0-nano-Q8_0.gguf";
const SIZE: u64 = 527797280;
const HASH: &str = "2afb16bce03e75f2c25aefc3dbc0eaba8734a98a6ddb3bba50147d6b6fcbcd89";
const SUPPORTED: bool = cfg!(all(target_os = "macos", target_arch = "aarch64"));

const RUNTIME_FILES: &[(&str, &str)] = &[
    ("libggml-base.dylib", "cb6b901263b342f9240f76f004cb4a010809bbcf4b0eecaea3b072142de3f099"),
    ("libggml.dylib", "0a795047538f24e5e4b65595fbf4832067445172eb3c97787cd1030956e1719c"),
    ("libggml-cpu.dylib", "adb23034ad451d8faff8a2628fba5a0aaf1ee636699436b8af88261af1d83053"),
    ("libggml-metal.dylib", "be7b53346d49643f406c58d893f050968f5270e79a6a245aa1c1727103c39811"),
    ("libtranscribe.dylib", "d10282ef3621b4eb210afa0548a9f5a353c0f6c4f51b9a89e59eef8c241cd6cf"),
    ("NOTICES.txt", "ad4daaeb00bcf649bdb2bed78078b0d69b639b1f1ea94e6594b32d0583746e89"),
];

static RUNTIME_LOCK: once_cell::sync::Lazy<tokio::sync::Mutex<()>> =
    once_cell::sync::Lazy::new(|| tokio::sync::Mutex::new(()));

pub fn runtime_dir(data_dir: &Path) -> PathBuf {
    data_dir.join("engines").join("cohere-macos-arm64-v0.6.0")
}

fn sha256_file_hex(path: &Path) -> Result<String> {
    let mut file = std::fs::File::open(path)?;
    let mut digest = Sha256::new();
    std::io::copy(&mut file, &mut digest)?;
    Ok(hex::encode(digest.finalize()))
}

pub async fn ensure_runtime(state: &SipState, sink: &dyn ProgressSink) -> Result<PathBuf> {
    ensure!(SUPPORTED, "此模型需要 Apple 芯片的 Mac");
    let _guard = RUNTIME_LOCK.lock().await;
    let dir = runtime_dir(&state.data_dir);
    tokio::fs::create_dir_all(&dir).await?;

    for &(file_name, expected_sha) in RUNTIME_FILES {
        let dest = dir.join(file_name);
        if dest.is_file() {
            let check_path = dest.clone();
            let valid = tokio::task::spawn_blocking(move || {
                sha256_file_hex(&check_path).is_ok_and(|h| h == expected_sha)
            })
            .await
            .unwrap_or(false);
            if valid {
                continue;
            }
        }
        sink.emit(ProgressEvent::Asr {
            episode_id: String::new(),
            stage: "runtime".into(),
            progress: 0.0,
            message: Some("正在准备 Cohere 加速组件…".into()),
            segment: None,
        });
        let mirrors = [
            format!(
                "https://cdn.jsdelivr.net/gh/joeseesun/sip@v0.3.1/ext/sip-native/assets/transcribe-macos-arm64/{file_name}"
            ),
            format!(
                "https://raw.githubusercontent.com/joeseesun/sip/v0.3.1/ext/sip-native/assets/transcribe-macos-arm64/{file_name}"
            ),
        ];
        let mut downloaded = false;
        let mut last_err = anyhow::anyhow!("下载 Cohere 运行时组件失败");
        for url in mirrors {
            let resp = match state
                .http()
                .get(&url)
                .timeout(std::time::Duration::from_secs(45))
                .send()
                .await
            {
                Ok(r) if r.status().is_success() => r,
                Ok(r) => {
                    last_err = anyhow::anyhow!("下载 {file_name} 返回 HTTP {}", r.status());
                    continue;
                }
                Err(e) => {
                    last_err = anyhow::anyhow!("下载 {file_name} 网络失败：{e}");
                    continue;
                }
            };
            let bytes = match resp.bytes().await {
                Ok(b) => b,
                Err(e) => {
                    last_err = anyhow::anyhow!("读取 {file_name} 失败：{e}");
                    continue;
                }
            };
            let mut digest = Sha256::new();
            digest.update(&bytes);
            if hex::encode(digest.finalize()) != expected_sha {
                last_err = anyhow::anyhow!("{file_name} 校验值不匹配");
                continue;
            }
            let tmp = dir.join(format!("{file_name}.{}.tmp", std::process::id()));
            tokio::fs::write(&tmp, &bytes).await?;
            tokio::fs::rename(&tmp, &dest).await?;
            downloaded = true;
            break;
        }
        ensure!(downloaded, "{last_err}");
    }
    Ok(dir)
}

fn destination(state: &SipState) -> PathBuf {
    state.data_dir.join("models").join(FILE)
}

// 文件被替换后重新校验。损坏的已有权重不再标为可用。
type Fingerprint = (PathBuf, u64, std::time::SystemTime);
static CHECKS: std::sync::Mutex<Vec<(Fingerprint, bool)>> = std::sync::Mutex::new(Vec::new());

fn fingerprint(path: &Path) -> Option<Fingerprint> {
    let meta = path.metadata().ok()?;
    if !meta.is_file() || meta.len() != SIZE {
        return None;
    }
    Some((path.to_owned(), meta.len(), meta.modified().ok()?))
}

fn checked(path: &Path) -> Option<bool> {
    let key = fingerprint(path)?;
    CHECKS
        .lock()
        .ok()?
        .iter()
        .find(|(k, _)| k == &key)
        .map(|(_, ok)| *ok)
}

fn installed(state: &SipState) -> Option<PathBuf> {
    if !SUPPORTED {
        return None;
    }
    let own = destination(state);
    let zap = dirs::data_dir().map(|d| d.join("Zap/models").join(FILE));
    [Some(own), zap]
        .into_iter()
        .flatten()
        .find(|p| fingerprint(p).is_some() && checked(p) != Some(false))
}

pub fn catalog(state: &SipState) -> Vec<asr::ModelInfo> {
    let mut models = asr::list_models(&state.subcast.data);
    if let Some(m) = models.iter_mut().find(|m| m.id == "qwen3-asr") {
        m.name = "Qwen3-ASR 0.6B（中文推荐）".into();
    }
    if SUPPORTED {
        let path = installed(state);
        let shared = path.as_ref().is_some_and(|p| p != &destination(state));
        models.insert(
            1,
            asr::ModelInfo {
                id: ID.into(),
                name: "Cohere Transcribe 2 Nano".into(),
                size_mb: 528,
                installed: path.is_some(),
                from: shared.then(|| "Zap".into()),
                note: if shared {
                    "复用 Zap 模型 · 极速 14–100× · 14 种语言 · 逐词时间轴"
                } else {
                    "极速本机识别 · 14 种语言 · 逐词时间轴"
                }
                .into(),
            },
        );
    }
    models
}

async fn verify(path: PathBuf) -> Result<PathBuf> {
    tokio::task::spawn_blocking(move || {
        if checked(&path) == Some(true) {
            return Ok(path);
        }
        let key = fingerprint(&path).context("模型文件不完整，请重新下载")?;
        let mut file = std::fs::File::open(&path)?;
        let mut digest = Sha256::new();
        let n = std::io::copy(&mut file, &mut digest)?;
        let ok = n == SIZE
            && hex::encode(digest.finalize()) == HASH
            && fingerprint(&path).as_ref() == Some(&key);
        if let Ok(mut entries) = CHECKS.lock() {
            entries.retain(|(entry, _)| entry.0 != path);
            entries.push((key, ok));
        }
        ensure!(ok, "模型文件不完整，请重新下载");
        Ok(path)
    })
    .await?
}

static DOWNLOADING: AtomicBool = AtomicBool::new(false);
pub async fn download(state: &SipState, sink: &dyn ProgressSink) -> Result<()> {
    ensure!(SUPPORTED, "此模型需要 Apple 芯片的 Mac");
    ensure!(!DOWNLOADING.swap(true, Ordering::AcqRel), "正在下载 Cohere");
    struct Guard;
    impl Drop for Guard {
        fn drop(&mut self) {
            DOWNLOADING.store(false, Ordering::Release);
        }
    }
    let _guard = Guard;
    if let Some(p) = installed(state) {
        if verify(p).await.is_ok() {
            ensure_runtime(state, sink).await?;
            return Ok(());
        }
    }
    ensure_runtime(state, sink).await?;
    download_to(&destination(state), sink, || {
        state.update_task(
            &format!("model:{ID}"),
            "model",
            "checking",
            0.99,
            "正在校验 Cohere 模型…",
            false,
            None,
        );
    })
    .await
}

#[cfg(test)]
#[test]
#[ignore = "手动联网验收，下载 528 MB 到隔离目录"]
fn clean_model_download() -> Result<()> {
    let temp = tempfile::tempdir()?;
    let dest = temp.path().join(FILE);
    let rt = tokio::runtime::Runtime::new()?;
    rt.block_on(download_to(&dest, &subcast_core::ctx::NoopSink, || {}))?;
    assert_eq!(dest.metadata()?.len(), SIZE);
    Ok(())
}

async fn download_to(dest: &Path, sink: &dyn ProgressSink, checking: impl Fn()) -> Result<()> {
    let dir = dest.parent().context("缺少模型目录")?;
    std::fs::create_dir_all(dir)?;
    let temp = tempfile::tempdir_in(dir)?;
    let pending = temp.path().join(FILE);
    let cancel = AtomicBool::new(false);
    for host in ["huggingface.co", "hf-mirror.com"] {
        let url = format!(
            "https://{host}/handy-computer/cohere-transcribe-2.0-nano-gguf/resolve/main/{FILE}"
        );
        let result = asr::download(&url, &pending, &cancel, |received, _| {
            sink.emit(ProgressEvent::ModelDownload {
                id: "Cohere".into(),
                received,
                total: Some(SIZE),
            });
        })
        .await;
        if result.is_err() && host == "huggingface.co" {
            continue;
        }
        result.context("下载 Cohere 失败，请检查网络后重试")?;
        checking();
        let checked = verify(pending).await?;
        std::fs::rename(checked, dest)?;
        break;
    }
    Ok(())
}

fn progress_stage(sink: &dyn ProgressSink, id: &str, stage: &str, p: f64, message: &str) {
    sink.emit(ProgressEvent::Asr {
        episode_id: id.into(),
        stage: stage.into(),
        progress: p,
        message: Some(message.into()),
        segment: None,
    });
}

fn progress(sink: &dyn ProgressSink, id: &str, p: f64, message: &str) {
    progress_stage(sink, id, "transcribe", p, message);
}

async fn audio(
    ctx: &CoreCtx,
    ep: &Episode,
    work: &Path,
    cancel: Arc<AtomicBool>,
    sink: &dyn ProgressSink,
) -> Result<PathBuf> {
    let id = &ep.id;
    if let Some(saved) = offline::find(&ctx.data, id).or_else(|| offline::cached(&ctx.data, id)) {
        return Ok(saved.path.into());
    }
    if let Some(vid) = ep.video_id.as_deref() {
        if crate::ted::strip_ted_video_id(vid).is_some() {
            let out = work.join("audio.m4a");
            progress_stage(sink, id, "download", 0.2, "正在获取 TED 演讲音频…");
            crate::ted::download_audio_for_asr(&ctx.data, vid, &out).await?;
            return Ok(out);
        }
        if let Some(saved) = offline::cached_video(&ctx.data, vid) {
            return Ok(saved.path.into());
        }
        let out = work.join("audio.m4a");
        if subcast_core::fastclip::download_youtube_audio(vid, &out, &cancel, |p| {
            progress_stage(sink, id, "download", p, "正在获取视频音频…")
        })
        .await
        .is_ok()
        {
            return Ok(out);
        }
        let ff = subcast_core::videoclip::find_ffmpeg(&ctx.data);
        let data = ctx.data.clone();
        let result = asr::with_ytdlp(&ctx.data, |bin| {
            let (d, dir, c, ff, v) = (data.clone(), work.to_owned(), cancel.clone(), ff.clone(), vid.to_owned());
            async move { asr::youtube_audio_with_pot(&d, &bin, ff.as_deref(), &v, &dir, c, || {}, |_| {}).await }
        })
        .await;
        if result.is_ok() || ep.audio_url.is_none() {
            return result;
        }
    }
    let url = ep.audio_url.as_deref().context("没有可用的节目音频")?;
    if ep.show_id == "single" && ep.guid.starts_with("local:") && Path::new(url).is_file() {
        return Ok(url.into());
    }
    ensure!(
        url.starts_with("http://") || url.starts_with("https://"),
        "找不到本地音频"
    );
    let out = work.join(format!("episode.{}", offline::audio_ext(url)));
    asr::download(url, &out, &cancel, |n, total| {
        let p = total.map_or(0., |size| n as f64 / size.max(1) as f64);
        progress_stage(sink, id, "download", p, "正在获取节目音频…");
    })
    .await?;
    Ok(out)
}

async fn run_cohere_worker(
    audio: &Path,
    model: &Path,
    lang: &str,
    marker: &Path,
    ctx_file: Option<&Path>,
    cancel: Arc<AtomicBool>,
    mut on_event: impl FnMut(asr::WorkerEvent),
) -> Result<asr::WorkerResult> {
    use tokio::io::{AsyncBufReadExt, BufReader};
    let me = std::env::current_exe()?;
    let mut cmd = tokio::process::Command::new(me);
    cmd.arg("--asr-worker")
        .arg(audio)
        .arg(model)
        .arg(lang)
        .arg(marker)
        .kill_on_drop(true)
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::piped());
    if let Some(cf) = ctx_file {
        cmd.env("SIP_COHERE_CTX_FILE", cf);
    }
    #[cfg(windows)]
    {
        cmd.creation_flags(0x08000000);
    }
    let mut child = cmd.spawn()?;
    let mut lines = BufReader::new(child.stdout.take().unwrap()).lines();
    let stderr = child.stderr.take().unwrap();
    let errtail = tokio::spawn(async move {
        let mut tail = Vec::new();
        let mut l = BufReader::new(stderr).lines();
        while let Ok(Some(x)) = l.next_line().await {
            tail.push(x);
            if tail.len() > 8 {
                tail.remove(0);
            }
        }
        tail.join("\n")
    });
    let mut segments = Vec::new();
    let mut final_segments = Vec::new();
    let mut language_out = lang.to_string();
    let mut error: Option<String> = None;
    loop {
        if cancel.load(Ordering::Relaxed) {
            let _ = child.kill().await;
            return Err(anyhow::anyhow!("已取消"));
        }
        tokio::select! {
            line = lines.next_line() => {
                let Some(line) = line? else { break };
                let Ok(v) = serde_json::from_str::<serde_json::Value>(&line) else { continue };
                match v["type"].as_str() {
                    Some("progress") => on_event(asr::WorkerEvent::Progress(v["p"].as_f64().unwrap_or(0.0))),
                    Some("segment") => {
                        let s = subcast_core::model::Segment {
                            speaker: None,
                            start: v["start"].as_f64().unwrap_or(0.0),
                            end: v["end"].as_f64().unwrap_or(0.0),
                            text: v["text"].as_str().unwrap_or("").trim().to_string(),
                            words: None,
                        };
                        if !s.text.is_empty() {
                            on_event(asr::WorkerEvent::Segment(s.clone()));
                            segments.push(s);
                        }
                    }
                    Some("final_segment") => {
                        let words: Option<Vec<subcast_core::model::WordTiming>> =
                            serde_json::from_value(v["words"].clone())
                                .ok()
                                .filter(|w: &Vec<subcast_core::model::WordTiming>| !w.is_empty());
                        let s = subcast_core::model::Segment {
                            speaker: None,
                            start: v["start"].as_f64().unwrap_or(0.0),
                            end: v["end"].as_f64().unwrap_or(0.0),
                            text: v["text"].as_str().unwrap_or("").trim().to_string(),
                            words,
                        };
                        if !s.text.is_empty() {
                            final_segments.push(s);
                        }
                    }
                    Some("language") => language_out = v["language"].as_str().unwrap_or(lang).to_string(),
                    Some("error") => error = v["message"].as_str().map(String::from),
                    _ => {}
                }
            }
            _ = tokio::time::sleep(std::time::Duration::from_millis(300)) => {
                if cancel.load(Ordering::Relaxed) {
                    let _ = child.kill().await;
                    return Err(anyhow::anyhow!("已取消"));
                }
            }
        }
    }
    let status = child.wait().await?;
    let tail = errtail.await.unwrap_or_default();
    if let Some(e) = error {
        return Err(anyhow::anyhow!(e));
    }
    if !status.success() {
        return Err(anyhow::anyhow!(
            "转写进程异常退出：{}",
            tail.lines().last().unwrap_or("")
        ));
    }
    Ok(asr::WorkerResult {
        language: language_out,
        segments: if !final_segments.is_empty() {
            final_segments
        } else {
            segments
        },
    })
}

fn shift_segment(mut seg: subcast_core::model::Segment, offset_sec: f64) -> subcast_core::model::Segment {
    seg.start += offset_sec;
    seg.end += offset_sec;
    if let Some(ref mut words) = seg.words {
        for w in words.iter_mut() {
            w.s += offset_sec;
            w.e += offset_sec;
        }
    }
    seg
}

fn pick_midpoint_split(samples: &[f32]) -> Option<usize> {
    let min_parallel_samples = 20 * 60 * 16_000;
    if samples.len() < min_parallel_samples {
        return None;
    }
    let mid = samples.len() / 2;
    let chunks = subcast_core::vad::split_audio_chunks(samples, 16_000, 24., 30.);
    let best = chunks
        .into_iter()
        .map(|(_, _, _, ei)| ei)
        .filter(|&ei| ei > samples.len() / 5 && ei < samples.len() * 4 / 5)
        .min_by_key(|&ei| ei.abs_diff(mid));
    best.or(Some(mid))
}

async fn recognize(
    state: &SipState,
    ep: &Episode,
    file: Option<&Path>,
    lang: &str,
    sink: &dyn ProgressSink,
) -> Result<Transcript> {
    let ctx = &state.subcast;
    let id = &ep.id;
    let model = installed(state).context("请在「设置 → 语音识别模型」下载 Cohere")?;
    ensure!(!ctx.running(id), "这一集正在转写");
    let cancel = ctx.job(id);
    let result = async {
        let model = verify(model).await?;
        let work = tempfile::tempdir()?;
        let mut src = match file {
            Some(path) => path.to_owned(),
            None => audio(ctx, ep, work.path(), cancel.clone(), sink).await?,
        };
        ensure!(!cancel.load(Ordering::Relaxed), "已停止识别");
        if src.starts_with(work.path())
            && id
                .chars()
                .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
        {
            if let Ok(cached) = offline::keep_cached(&ctx.data, id, &src) {
                src = cached.path.into();
            }
        }
        progress_stage(sink, id, "extract", 0., "正在准备 Cohere…");
        ensure_runtime(state, sink).await?;
        let asr_ctx = ops::build_asr_context(ctx, ep, lang);
        let ctx_path = work.path().join("cohere-ctx.json");
        let ctx_file = if !asr_ctx.prompt.is_empty() || !asr_ctx.hotwords.is_empty() {
            let payload = serde_json::json!({
                "prompt": asr_ctx.prompt,
                "hotwords": asr_ctx.hotwords,
            });
            if tokio::fs::write(&ctx_path, payload.to_string()).await.is_ok() {
                Some(ctx_path)
            } else {
                None
            }
        } else {
            None
        };

        if !asr::is_wav_16k_mono_pcm(&src) {
            let can_dec = asr::can_decode(&src);
            let large_file = std::fs::metadata(&src).is_ok_and(|m| m.len() >= 15 * 1024 * 1024);
            let wav = work.path().join("decoded.wav");
            if !can_dec {
                let ff = subcast_core::videoclip::ensure_ffmpeg(&ctx.data, &cancel, |_, _| {}).await?;
                asr::transcode_to_wav_16k(&ff, &src, &wav, &cancel).await?;
                src = wav;
            } else if large_file {
                if let Some(ff) = subcast_core::videoclip::find_ffmpeg(&ctx.data) {
                    if asr::transcode_to_wav_16k(&ff, &src, &wav, &cancel).await.is_ok() {
                        src = wav;
                    } else if cancel.load(Ordering::Relaxed) {
                        anyhow::bail!("已停止识别");
                    }
                }
            }
        }

        let marker = work.path().join("pause");
        progress(sink, id, 0., "Cohere 正在识别…");
        crate::transcription::attach(id, &marker);

        let parallel_split = if asr::cohere_parallelism() >= 2 && asr::is_wav_16k_mono_pcm(&src) {
            let wav_p = src.clone();
            match tokio::task::spawn_blocking(move || asr::read_wav_16k(&wav_p)).await {
                Ok(Ok(samples)) => pick_midpoint_split(&samples).map(|idx| (samples, idx)),
                _ => None,
            }
        } else {
            None
        };

        let result = if let Some((samples, split_idx)) = parallel_split {
            let total_len = samples.len().max(1) as f64;
            let w0 = split_idx as f64 / total_len;
            let w1 = 1.0 - w0;
            let split_sec = split_idx as f64 / 16_000.0;
            let part0_wav = work.path().join("cohere-part-0.wav");
            let part1_wav = work.path().join("cohere-part-1.wav");
            let (p0w, p1w) = (part0_wav.clone(), part1_wav.clone());
            tokio::task::spawn_blocking(move || -> Result<()> {
                asr::write_wav(&p0w, &samples[..split_idx])?;
                asr::write_wav(&p1w, &samples[split_idx..])?;
                Ok(())
            })
            .await??;
            let prog_state = parking_lot::Mutex::new((0.0f64, 0.0f64, 0.0f64));
            let update_prog = |part: usize, p: f64| {
                let clamped = p.clamp(0.0, 1.0);
                let mut st = prog_state.lock();
                if part == 0 {
                    st.0 = st.0.max(clamped);
                } else {
                    st.1 = st.1.max(clamped);
                }
                let combined = st.0 * w0 + st.1 * w1;
                if combined > st.2 {
                    st.2 = combined;
                    let emit_val = combined.min(1.0);
                    drop(st);
                    progress(sink, id, emit_val, "Cohere 正在并行识别…");
                }
            };
            let f0 = run_cohere_worker(
                &part0_wav,
                &model,
                lang,
                &marker,
                ctx_file.as_deref(),
                cancel.clone(),
                |ev| {
                    if let asr::WorkerEvent::Progress(p) = ev {
                        update_prog(0, p);
                    }
                },
            );
            let f1 = run_cohere_worker(
                &part1_wav,
                &model,
                lang,
                &marker,
                ctx_file.as_deref(),
                cancel.clone(),
                |ev| {
                    if let asr::WorkerEvent::Progress(p) = ev {
                        update_prog(1, p);
                    }
                },
            );
            let joined = tokio::try_join!(f0, f1);
            let _ = tokio::fs::remove_file(&part0_wav).await;
            let _ = tokio::fs::remove_file(&part1_wav).await;
            match joined {
                Ok((r0, r1)) => {
                    let mut merged = r0.segments;
                    merged.extend(r1.segments.into_iter().map(|s| shift_segment(s, split_sec)));
                    let detected_lang = if r0.language.is_empty() {
                        r1.language
                    } else {
                        r0.language
                    };
                    asr::WorkerResult {
                        language: detected_lang,
                        segments: merged,
                    }
                }
                Err(err) => {
                    if cancel.load(Ordering::Relaxed) {
                        return Err(err);
                    }
                    eprintln!(
                        "[cohere] parallel workers failed ({err:#}), retrying with single worker"
                    );
                    progress(sink, id, 0., "Cohere 切换单进程重试…");
                    run_cohere_worker(
                        &src,
                        &model,
                        lang,
                        &marker,
                        ctx_file.as_deref(),
                        cancel.clone(),
                        |event| {
                            if let asr::WorkerEvent::Progress(p) = event {
                                progress(sink, id, p, "Cohere 正在识别…");
                            }
                        },
                    )
                    .await?
                }
            }
        } else {
            run_cohere_worker(
                &src,
                &model,
                lang,
                &marker,
                ctx_file.as_deref(),
                cancel.clone(),
                |event| {
                    if let asr::WorkerEvent::Progress(p) = event {
                        progress(sink, id, p, "Cohere 正在识别…");
                    }
                },
            )
            .await?
        };
        let segments = transcript::clean(result.segments);
        ensure!(!segments.is_empty(), "没有识别出语音");
        ensure!(!cancel.load(Ordering::Relaxed), "已停止识别");
        crate::transcription::before_save(id)?;
        let transcript =
            ops::save_transcript_direct(ctx, id, "cohere", &result.language, segments)?;
        db::set_blob(
            &ctx.db.lock(),
            id,
            "asr-meta",
            &serde_json::json!({"source":"cohere","model":ID}).to_string(),
        )?;
        Ok(transcript)
    }
    .await;
    ctx.done_with(id, &cancel);
    result
}

pub async fn episode(
    state: &SipState,
    id: &str,
    lang: &str,
    skip_shared: bool,
    sink: &dyn ProgressSink,
) -> Result<Transcript> {
    let ctx = &state.subcast;
    let ep = db::get_episode_resolved(&ctx.db.lock(), id)?.context("找不到这期节目")?;
    if !skip_shared {
        if let Some(t) = ops::take_shared(ctx, &ep, None).await {
            return Ok(t);
        }
    }
    recognize(state, &ep, None, lang, sink).await
}

pub async fn file(
    state: &SipState,
    path: &Path,
    lang: &str,
    sink: &dyn ProgressSink,
) -> Result<(Episode, Transcript)> {
    let path = path.canonicalize().context("找不到文件")?;
    ensure!(path.is_file(), "请选择音视频文件");
    let guid = format!("local:{}", path.display());
    let id = short_hash(&guid, 20);
    let ctx = &state.subcast;
    let existing = db::get_episode(&ctx.db.lock(), &id)?;
    let mut ep = existing.unwrap_or_else(|| Episode {
        id,
        show_id: "single".into(),
        guid,
        title: path
            .file_stem()
            .unwrap_or_default()
            .to_string_lossy()
            .into_owned(),
        published: Some(now_ms()),
        audio_url: Some(path.to_string_lossy().into_owned()),
        ..Default::default()
    });
    db::upsert_episodes(&mut ctx.db.lock(), std::slice::from_ref(&ep))?;
    let t = recognize(state, &ep, Some(&path), lang, sink).await?;
    ep.duration = t.segments.last().map(|s| s.end);
    db::upsert_episodes(&mut ctx.db.lock(), std::slice::from_ref(&ep))?;
    Ok((ep, t))
}
