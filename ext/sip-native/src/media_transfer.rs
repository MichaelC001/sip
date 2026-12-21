//! [INPUT]: desktop_process 启动后台工具。读取已校验的媒体地址、保存目录与取消标记。
//! [OUTPUT]: 将 HTTP、HLS 和本地文件保存到无冲突路径。
//! [POS]: media_save 和 media_export 共用传输与临时文件清理。
//! [PROTOCOL]: Update this header on change, then check AGENTS.md

use super::{
    allowed_proxy_referer, detect_media_mime_and_ext, is_allowed_fetch_url, looks_like_hls,
    origin_from_referer, progress::Report, resolve_referer, temp_tag, unique_download_path,
    unwrap_local_proxy_url, SipState, ERR_CANCELLED, MAC_SAFARI_UA,
};
use anyhow::{anyhow, Context, Result};
use std::io::{Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};
use tokio::io::AsyncWriteExt;

// 同一目录内提交。并发同名下载各自保留，失败和取消由 TempPath 清理。
pub(super) fn publish(
    mut tmp: tempfile::TempPath,
    dir: &Path,
    stem: &str,
    ext: &str,
) -> Result<PathBuf> {
    for _ in 0..32 {
        let path = unique_download_path(dir, stem, ext);
        match tmp.persist_noclobber(&path) {
            Ok(()) => return Ok(path),
            Err(e) if e.error.kind() == std::io::ErrorKind::AlreadyExists => tmp = e.path,
            Err(e) => return Err(e.error).context("保存下载文件失败"),
        }
    }
    Err(anyhow!("同名文件过多，请更改文件名"))
}

pub(super) async fn cancelled(cancel: &AtomicBool) {
    while !cancel.load(Ordering::Relaxed) {
        tokio::time::sleep(Duration::from_millis(120)).await;
    }
}

fn remux_hls_to_mp4(
    ffmpeg: &Path,
    input_url: &str,
    tmp_path: &Path,
    user_agent: Option<&str>,
    referer: Option<&str>,
    cancel: &AtomicBool,
    mut on_bytes: impl FnMut(u64),
) -> Result<()> {
    let run = |transcode_audio: bool, on_b: &mut dyn FnMut(u64)| -> Result<Option<String>> {
        if cancel.load(Ordering::Relaxed) {
            let _ = std::fs::remove_file(tmp_path);
            return Err(anyhow!(ERR_CANCELLED));
        }
        let mut cmd = crate::desktop_process::command(ffmpeg);
        cmd.args(["-nostdin", "-y", "-loglevel", "error"]);
        if let Some(ua) = user_agent {
            cmd.arg("-user_agent").arg(ua);
        }
        if let Some(rf) = referer {
            cmd.arg("-headers").arg(format!("Referer: {rf}\r\n"));
        }
        cmd.arg("-i").arg(input_url);
        if transcode_audio {
            cmd.args(["-c:v", "copy", "-c:a", "aac"]);
        } else {
            cmd.args(["-c", "copy"]);
        }
        // FFmpeg 的错误流可能超过管道容量。直接写匿名文件，结束后只取尾部。
        let mut errors = tempfile::tempfile()?;
        cmd.args(["-movflags", "+faststart"])
            .arg(tmp_path)
            .stdout(Stdio::null())
            .stderr(Stdio::from(errors.try_clone()?));
        let mut child = cmd.spawn().context("无法启动 ffmpeg 封装流媒体")?;
        let mut last_bytes = 0u64;
        let mut last_poll = Instant::now();
        loop {
            if cancel.load(Ordering::Relaxed) {
                let _ = child.kill();
                let _ = child.wait();
                let _ = std::fs::remove_file(tmp_path);
                return Err(anyhow!(ERR_CANCELLED));
            }
            match child.try_wait() {
                Ok(Some(status)) => {
                    if status.success() && tmp_path.is_file() {
                        return Ok(None);
                    }
                    let mut buf = Vec::new();
                    let start = errors.metadata()?.len().saturating_sub(4096);
                    errors.seek(SeekFrom::Start(start))?;
                    errors.read_to_end(&mut buf)?;
                    let stderr = String::from_utf8_lossy(&buf);
                    let hint = stderr
                        .lines()
                        .last()
                        .unwrap_or("未知错误")
                        .trim()
                        .to_string();
                    return Ok(Some(hint));
                }
                Ok(None) => {
                    if last_poll.elapsed() >= Duration::from_millis(150) {
                        last_poll = Instant::now();
                        if let Ok(meta) = std::fs::metadata(tmp_path) {
                            let len = meta.len();
                            if len > last_bytes {
                                last_bytes = len;
                                on_b(len);
                            }
                        }
                    }
                    std::thread::sleep(Duration::from_millis(100));
                }
                Err(e) => {
                    let _ = child.kill();
                    let _ = child.wait();
                    let _ = std::fs::remove_file(tmp_path);
                    return Err(anyhow!("ffmpeg 运行异常：{e}"));
                }
            }
        }
    };

    if run(false, &mut on_bytes)?.is_none() {
        return Ok(());
    }
    let _ = std::fs::remove_file(tmp_path);
    match run(true, &mut on_bytes)? {
        None => Ok(()),
        Some(hint) => Err(anyhow!("流媒体封装失败：{hint}")),
    }
}

async fn download_hls_asset(
    state: &SipState,
    real_url: &str,
    dest_dir: &Path,
    stem: &str,
    custom_referer: Option<&str>,
    cancel: Arc<AtomicBool>,
    task_id: Option<&str>,
) -> Result<(PathBuf, u64)> {
    let ffmpeg = subcast_core::videoclip::find_ffmpeg(&state.subcast.data)
        .or_else(|| subcast_core::videoclip::find_ffmpeg(&state.data_dir))
        .ok_or_else(|| anyhow!("当前视频为流媒体格式，需要本机或内置 ffmpeg 才能封装为 MP4"))?;
    let use_proxy = allowed_proxy_referer(real_url).is_some() && state.book_server.port > 0;
    let input_url = if use_proxy {
        state.book_server.proxy_media_url(real_url, "playlist.m3u8")
    } else {
        real_url.to_string()
    };
    let ua = if use_proxy {
        None
    } else {
        Some(MAC_SAFARI_UA.to_string())
    };
    let rf = if use_proxy {
        None
    } else {
        custom_referer
            .map(str::trim)
            .filter(|s| s.starts_with("http://") || s.starts_with("https://"))
            .map(str::to_string)
    };
    let tmp_path =
        tempfile::TempPath::try_from_path(dest_dir.join(format!(".sip-hls-{}.mp4", temp_tag())))?;
    let tmp_clone = tmp_path.to_path_buf();
    let stopped = cancel.clone();

    if let Some(tid) = task_id {
        Report {
            state,
            task_id: tid,
            stem,
        }
        .bytes("remuxing", 0, None);
    }

    let (btx, mut brx) = tokio::sync::mpsc::unbounded_channel::<u64>();
    let mut handle = tokio::task::spawn_blocking(move || {
        remux_hls_to_mp4(
            &ffmpeg,
            &input_url,
            &tmp_clone,
            ua.as_deref(),
            rf.as_deref(),
            &cancel,
            move |len| {
                let _ = btx.send(len);
            },
        )
    });

    let res = loop {
        tokio::select! {
            r = &mut handle => break r.context("流媒体封装任务中断")?,
            Some(written) = brx.recv() => {
                if let Some(tid) = task_id {
                    Report {state, task_id:tid, stem}.bytes("remuxing", written,None);
                }
            }
        }
    };
    res?;
    if stopped.load(Ordering::Relaxed) {
        return Err(anyhow!(ERR_CANCELLED));
    }
    let bytes = tokio::fs::metadata(&tmp_path).await?.len();
    if bytes == 0 {
        return Err(anyhow!("下载内容为空"));
    }
    Ok((publish(tmp_path, dest_dir, stem, "mp4")?, bytes))
}

#[allow(clippy::too_many_arguments)]
pub(super) async fn stream_http_to_downloads(
    state: &SipState,
    url: &str,
    kind: &str,
    dest_dir: &Path,
    stem: &str,
    custom_referer: Option<&str>,
    cancel: Arc<AtomicBool>,
    task_id: Option<&str>,
) -> Result<(PathBuf, u64)> {
    if cancel.load(Ordering::Relaxed) {
        return Err(anyhow!(ERR_CANCELLED));
    }
    let real_url = unwrap_local_proxy_url(url);
    if !is_allowed_fetch_url(&real_url, state.book_server.port) {
        return Err(anyhow!("不支持的下载地址"));
    }

    if kind == "video" && looks_like_hls(&real_url, None) {
        return download_hls_asset(
            state,
            &real_url,
            dest_dir,
            stem,
            custom_referer,
            cancel.clone(),
            task_id,
        )
        .await;
    }

    let http = crate::http_client::stream_client();
    let mut req = http
        .get(&real_url)
        .header("User-Agent", MAC_SAFARI_UA)
        .header("Accept", "*/*")
        .header("Accept-Language", "zh-CN,zh;q=0.9,en;q=0.8");
    if let Some(ref referer) = resolve_referer(&real_url, custom_referer) {
        req = req.header("Referer", referer.as_str());
        if let Some(origin) = origin_from_referer(referer) {
            req = req.header("Origin", origin);
        }
    }

    let stop = cancelled(&cancel);
    tokio::pin!(stop);
    let mut resp = tokio::select! {
        response=req.send()=>response.context("请求下载失败")?,
        _=&mut stop=>return Err(anyhow!(ERR_CANCELLED)),
    };
    if cancel.load(Ordering::Relaxed) {
        return Err(anyhow!(ERR_CANCELLED));
    }
    if !resp.status().is_success() {
        return Err(anyhow!("下载失败（HTTP {}）", resp.status().as_u16()));
    }
    let content_type = resp
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .map(str::to_string);
    if kind == "video" && looks_like_hls(&real_url, content_type.as_deref()) {
        drop(resp);
        return download_hls_asset(
            state,
            &real_url,
            dest_dir,
            stem,
            custom_referer,
            cancel.clone(),
            task_id,
        )
        .await;
    }

    let total = resp.content_length().filter(|&size| size > 0);
    let report = task_id.map(|id| Report {
        state,
        task_id: id,
        stem,
    });
    let tmp = tempfile::Builder::new()
        .prefix(".sip-dl-")
        .suffix(".part")
        .tempfile_in(dest_dir)?;
    let (file, tmp) = tmp.into_parts();
    let mut file = tokio::fs::File::from_std(file);
    let mut got = 0;
    let mut last = Instant::now();
    let mut extension = None;
    loop {
        let next = tokio::select! {
            response=resp.chunk()=>response.context("下载中断")?,
            _=&mut stop=>return Err(anyhow!(ERR_CANCELLED)),
        };
        let Some(chunk) = next else {
            break;
        };
        if cancel.load(Ordering::Relaxed) {
            return Err(anyhow!(ERR_CANCELLED));
        }
        if chunk.is_empty() {
            continue;
        }
        if got == 0 {
            // 登录页和限流响应也会返回 200。不可让 URL 的 .mp4 后缀盖过错误类型。
            if content_type.as_deref().is_some_and(|value| {
                let mime = value
                    .split(';')
                    .next()
                    .unwrap_or("")
                    .trim()
                    .to_ascii_lowercase();
                matches!(
                    mime.as_str(),
                    "text/html" | "application/xhtml+xml" | "application/json"
                ) || mime.ends_with("+json")
            }) {
                return Err(anyhow!("来源未返回可下载的媒体文件"));
            }
            extension =
                Some(detect_media_mime_and_ext(&chunk, content_type.as_deref(), &real_url, kind).1);
        }
        file.write_all(&chunk).await.context("写入下载文件失败")?;
        let initial = got == 0;
        got += chunk.len() as u64;
        if initial || last.elapsed() >= Duration::from_millis(200) {
            if let Some(r) = report {
                r.bytes(kind, got, total);
            }
            last = Instant::now();
        }
    }
    let ext = extension.ok_or_else(|| anyhow!("下载内容为空"))?;
    if total.is_some_and(|t| t != got) {
        return Err(anyhow!("下载不完整，请重试"));
    }
    if let Some(r) = report {
        r.stage("saving");
    }
    file.flush().await?;
    drop(file);
    if cancel.load(Ordering::Relaxed) {
        return Err(anyhow!(ERR_CANCELLED));
    }
    Ok((publish(tmp, dest_dir, stem, ext)?, got))
}

pub(super) fn copy_local_file_to_downloads(
    src: &Path,
    dest_dir: &Path,
    stem: &str,
    kind: &str,
) -> Result<(PathBuf, u64)> {
    let ext = src
        .extension()
        .and_then(|e| e.to_str())
        .map(|s| s.to_ascii_lowercase())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| match kind {
            "video" => "mp4".to_string(),
            "audio" => "mp3".to_string(),
            _ => "jpg".to_string(),
        });
    let tmp_path =
        tempfile::TempPath::try_from_path(dest_dir.join(format!(".sip-dl-{}.part", temp_tag())))?;
    let bytes = std::fs::copy(src, &tmp_path)
        .with_context(|| format!("复制文件失败：{}", src.display()))?;
    Ok((publish(tmp_path, dest_dir, stem, &ext)?, bytes))
}
