/**
 * [INPUT]: depends on state::SipState, book_server::allowed_proxy_referer, http_client::{client, stream_client}, social::resolve_jike_video_for_post, bilibili/ted/generic_media/media helpers, subcast_core::{db, offline, videoclip::find_ffmpeg}, dirs::download_dir, base64, reqwest, tokio
 * [OUTPUT]: exports copy_image (fetches/decodes anti-hotlink or local images to base64 data URLs <= 32 MiB), download_asset (sync image save to ~/Downloads), start_asset_download (tracked async video/audio/HLS download with cancel & byte progress), start_episode_download (offline fast-path + background podcast/Bilibili/TED/generic/YouTube export), cancel_download, and format_bytes
 * [POS]: Unified media copy & download backend behind /media/asset/copy-image, /media/asset/download, /media/episode/export-file, and /media/download/cancel
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
use crate::book_server::allowed_proxy_referer;
use crate::state::SipState;
use anyhow::{anyhow, Context, Result};
use base64::Engine;
use once_cell::sync::Lazy;
use parking_lot::Mutex;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::net::IpAddr;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};
use tokio::io::AsyncWriteExt;

const MAC_SAFARI_UA: &str = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.6 Safari/605.1.15";
const MAX_COPY_IMAGE_BYTES: usize = 32 * 1024 * 1024;
const MAX_DOWNLOAD_STEM_CHARS: usize = 60;
const PROGRESS_STEP_BYTES: u64 = 256 * 1024;
const ERR_CANCELLED: &str = "__SIP_DOWNLOAD_CANCELLED__";

static TMP_SEQ: AtomicU64 = AtomicU64::new(1);
static DOWNLOAD_CANCELS: Lazy<Mutex<HashMap<String, Arc<AtomicBool>>>> =
    Lazy::new(|| Mutex::new(HashMap::new()));

fn register_download_cancel(task_id: &str) -> Arc<AtomicBool> {
    let flag = Arc::new(AtomicBool::new(false));
    DOWNLOAD_CANCELS
        .lock()
        .insert(task_id.to_string(), Arc::clone(&flag));
    flag
}

fn remove_download_cancel(task_id: &str) {
    DOWNLOAD_CANCELS.lock().remove(task_id);
}

fn is_cancelled_err(err: &anyhow::Error) -> bool {
    err.to_string().contains(ERR_CANCELLED)
}

/// Signals an active media download task to stop promptly and clean up temp files.
pub fn cancel_download(payload: &Value) -> Result<Value> {
    let task_id = payload
        .get("taskId")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| anyhow!("缺少 taskId"))?;
    let flag = DOWNLOAD_CANCELS.lock().get(task_id).cloned();
    let cancelled = if let Some(f) = flag {
        f.store(true, Ordering::Relaxed);
        true
    } else {
        false
    };
    Ok(json!({ "ok": true, "cancelled": cancelled }))
}

/// Formats a byte count for human-readable download progress labels.
pub fn format_bytes(bytes: u64) -> String {
    const KB: f64 = 1024.0;
    const MB: f64 = 1024.0 * 1024.0;
    const GB: f64 = 1024.0 * 1024.0 * 1024.0;
    let b = bytes as f64;
    if bytes < 1024 {
        format!("{bytes} B")
    } else if b < MB {
        format!("{:.0} KB", b / KB)
    } else if b < GB {
        format!("{:.1} MB", b / MB)
    } else {
        format!("{:.2} GB", b / GB)
    }
}

fn report_stream_progress(
    state: &SipState,
    task_id: &str,
    stem: &str,
    progress: Option<f64>,
    got: u64,
    total: Option<u64>,
) {
    match (progress, total) {
        (Some(p), Some(t)) => {
            state.update_task_with_artifact(
                task_id,
                "media-download",
                "downloading",
                p.clamp(0.02, 0.99),
                format!("{stem} · {} / {}", format_bytes(got), format_bytes(t)),
                false,
                None,
                None,
            );
        }
        _ => {
            state.update_task_with_artifact(
                task_id,
                "media-download",
                "streaming",
                0.0,
                format!("{stem} · 已接收 {}", format_bytes(got)),
                false,
                None,
                None,
            );
        }
    }
}

fn temp_tag() -> String {
    let nanos = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let seq = TMP_SEQ.fetch_add(1, Ordering::Relaxed);
    format!("{}-{nanos}-{seq}", std::process::id())
}

fn downloads_dir(state: &SipState) -> PathBuf {
    dirs::download_dir().unwrap_or_else(|| state.data_dir.join("downloads"))
}

/// Unwraps a local loopback `/img-proxy` or `/media-proxy` URL back to its original public URL.
pub fn unwrap_local_proxy_url(raw: &str) -> String {
    let trimmed = raw.trim();
    let Ok(parsed) = reqwest::Url::parse(trimmed) else {
        return trimmed.to_string();
    };
    let host = parsed.host_str().unwrap_or("").to_ascii_lowercase();
    let is_loopback = host == "127.0.0.1" || host == "localhost";
    let path = parsed.path();
    let is_proxy = path == "/img-proxy"
        || path == "/media-proxy"
        || path.starts_with("/media-proxy/");
    if !is_loopback || !is_proxy {
        return trimmed.to_string();
    }
    for (k, v) in parsed.query_pairs() {
        if k == "url" {
            let candidate = v.trim();
            if candidate.starts_with("http://") || candidate.starts_with("https://") {
                return candidate.to_string();
            }
        }
    }
    trimmed.to_string()
}

/// Allows public http(s) URLs, or loopback requests strictly matching the running `book_server_port`.
/// Blocks all other loopback / link-local / unspecified addresses to prevent SSRF.
pub fn is_allowed_fetch_url(url: &str, book_server_port: u16) -> bool {
    let Ok(parsed) = reqwest::Url::parse(url.trim()) else {
        return false;
    };
    if !matches!(parsed.scheme(), "http" | "https") {
        return false;
    }
    let Some(host) = parsed.host_str() else {
        return false;
    };
    let lower = host.trim_matches(['[', ']']).to_ascii_lowercase();
    if lower == "localhost" {
        return book_server_port > 0 && parsed.port() == Some(book_server_port);
    }
    if let Ok(ip) = lower.parse::<IpAddr>() {
        return match ip {
            IpAddr::V4(v4) => {
                if v4.is_loopback() {
                    book_server_port > 0 && parsed.port() == Some(book_server_port)
                } else {
                    !v4.is_unspecified() && !v4.is_link_local() && !v4.is_multicast()
                }
            }
            IpAddr::V6(v6) => {
                // Reject IPv6 loopback (::1), unspecified, link-local, and multicast.
                !v6.is_loopback()
                    && !v6.is_unspecified()
                    && (v6.segments()[0] & 0xffc0) != 0xfe80
                    && !v6.is_multicast()
            }
        };
    }
    true
}

/// Detects canonical `(mime, ext)` using magic bytes > HTTP Content-Type > URL suffix > kind fallback.
pub fn detect_media_mime_and_ext(
    bytes: &[u8],
    content_type: Option<&str>,
    url: &str,
    kind: &str,
) -> (&'static str, &'static str) {
    // 1. Magic bytes
    if bytes.len() >= 8 && bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
        return ("image/png", "png");
    }
    if bytes.len() >= 3 && bytes.starts_with(&[0xFF, 0xD8, 0xFF]) {
        return ("image/jpeg", "jpg");
    }
    if bytes.len() >= 6 && (bytes.starts_with(b"GIF87a") || bytes.starts_with(b"GIF89a")) {
        return ("image/gif", "gif");
    }
    if bytes.len() >= 12 && &bytes[0..4] == b"RIFF" && &bytes[8..12] == b"WEBP" {
        return ("image/webp", "webp");
    }
    if bytes.len() >= 12 && &bytes[0..4] == b"RIFF" && &bytes[8..12] == b"WAVE" {
        return ("audio/wav", "wav");
    }
    if bytes.len() >= 2 && bytes.starts_with(b"BM") {
        return ("image/bmp", "bmp");
    }
    if bytes.len() >= 12 && &bytes[4..8] == b"ftyp" {
        let brand = &bytes[8..12];
        if brand == b"avif" || brand == b"avis" {
            return ("image/avif", "avif");
        }
        if brand == b"heic" || brand == b"heix" || brand == b"hevc" || brand == b"mif1" {
            return ("image/heic", "heic");
        }
        if brand == b"M4A " || brand == b"M4B " || kind == "audio" {
            return ("audio/mp4", "m4a");
        }
        return ("video/mp4", "mp4");
    }
    if bytes.len() >= 3 && bytes.starts_with(b"ID3") {
        return ("audio/mpeg", "mp3");
    }
    if bytes.len() >= 2
        && bytes[0] == 0xFF
        && (bytes[1] == 0xFB || bytes[1] == 0xF3 || bytes[1] == 0xF2)
    {
        return ("audio/mpeg", "mp3");
    }
    if bytes.len() >= 4 && bytes.starts_with(b"OggS") {
        return ("audio/ogg", "ogg");
    }
    if bytes.len() >= 4 && bytes.starts_with(&[0x1A, 0x45, 0xDF, 0xA3]) {
        return if kind == "audio" {
            ("audio/webm", "webm")
        } else {
            ("video/webm", "webm")
        };
    }

    // 2. HTTP Content-Type
    if let Some(ct_raw) = content_type {
        let ct = ct_raw
            .split(';')
            .next()
            .unwrap_or("")
            .trim()
            .to_ascii_lowercase();
        match ct.as_str() {
            "image/png" => return ("image/png", "png"),
            "image/jpeg" | "image/jpg" => return ("image/jpeg", "jpg"),
            "image/gif" => return ("image/gif", "gif"),
            "image/webp" => return ("image/webp", "webp"),
            "image/avif" => return ("image/avif", "avif"),
            "image/bmp" => return ("image/bmp", "bmp"),
            "video/mp4" => return ("video/mp4", "mp4"),
            "video/webm" => return ("video/webm", "webm"),
            "video/quicktime" => return ("video/quicktime", "mov"),
            "audio/mpeg" | "audio/mp3" => return ("audio/mpeg", "mp3"),
            "audio/mp4" | "audio/x-m4a" | "audio/m4a" => return ("audio/mp4", "m4a"),
            "audio/wav" | "audio/x-wav" => return ("audio/wav", "wav"),
            "audio/ogg" => return ("audio/ogg", "ogg"),
            "audio/aac" => return ("audio/aac", "aac"),
            "audio/flac" => return ("audio/flac", "flac"),
            "audio/webm" => return ("audio/webm", "webm"),
            _ => {}
        }
    }

    // 3. URL suffix
    let lower_path = reqwest::Url::parse(url)
        .ok()
        .map(|u| u.path().to_ascii_lowercase())
        .unwrap_or_else(|| {
            url.split(['?', '#'])
                .next()
                .unwrap_or("")
                .to_ascii_lowercase()
        });
    for (suffix, pair) in [
        (".png", ("image/png", "png")),
        (".jpeg", ("image/jpeg", "jpg")),
        (".jpg", ("image/jpeg", "jpg")),
        (".gif", ("image/gif", "gif")),
        (".webp", ("image/webp", "webp")),
        (".avif", ("image/avif", "avif")),
        (".bmp", ("image/bmp", "bmp")),
        (".mp4", ("video/mp4", "mp4")),
        (".mov", ("video/quicktime", "mov")),
        (".webm", ("video/webm", "webm")),
        (".m4a", ("audio/mp4", "m4a")),
        (".mp3", ("audio/mpeg", "mp3")),
        (".wav", ("audio/wav", "wav")),
        (".ogg", ("audio/ogg", "ogg")),
        (".aac", ("audio/aac", "aac")),
        (".flac", ("audio/flac", "flac")),
    ] {
        if lower_path.ends_with(suffix) {
            return pair;
        }
    }

    // 4. Kind fallback
    match kind {
        "video" => ("video/mp4", "mp4"),
        "audio" => ("audio/mpeg", "mp3"),
        _ => ("image/jpeg", "jpg"),
    }
}

/// Cleans an optional human title into a safe cross-platform filename stem (max 60 Unicode chars).
pub fn sanitize_download_stem(title: Option<&str>, fallback: &str) -> String {
    let raw = title.unwrap_or("").trim();
    let clean = |input: &str| -> String {
        let replaced: String = input
            .chars()
            .map(|c| {
                if c.is_control()
                    || matches!(c, '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|')
                {
                    ' '
                } else {
                    c
                }
            })
            .collect();
        let collapsed = replaced
            .split_whitespace()
            .collect::<Vec<_>>()
            .join(" ");
        let trimmed = collapsed.trim_matches(['.', ' ']);
        let truncated: String = trimmed.chars().take(MAX_DOWNLOAD_STEM_CHARS).collect();
        truncated.trim_matches(['.', ' ']).to_string()
    };
    let stem = clean(raw);
    if !stem.is_empty() {
        return stem;
    }
    let fb = clean(fallback);
    if !fb.is_empty() {
        fb
    } else {
        "sip-media".to_string()
    }
}

/// Returns a non-colliding file path (`stem.ext` -> `stem (2).ext` -> ...).
pub fn unique_download_path(dir: &Path, stem: &str, ext: &str) -> PathBuf {
    let clean_ext = ext.trim().trim_start_matches('.');
    let mut candidate = dir.join(format!("{stem}.{clean_ext}"));
    if !candidate.exists() {
        return candidate;
    }
    for n in 2..10_000 {
        let next = dir.join(format!("{stem} ({n}).{clean_ext}"));
        if !next.exists() {
            candidate = next;
            break;
        }
    }
    candidate
}

fn parse_data_url(data_url: &str) -> Result<(String, Vec<u8>)> {
    let rest = data_url
        .strip_prefix("data:")
        .ok_or_else(|| anyhow!("无效的 data URL"))?;
    let (meta, body) = rest
        .split_once(',')
        .ok_or_else(|| anyhow!("无效的 data URL 内容"))?;
    let is_b64 = meta.split(';').any(|p| p.eq_ignore_ascii_case("base64"));
    let mime = meta
        .split(';')
        .next()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("application/octet-stream")
        .to_string();
    let bytes = if is_b64 {
        base64::engine::general_purpose::STANDARD
            .decode(body.trim())
            .context("Base64 解码失败")?
    } else {
        urlencoding::decode(body)
            .map(|s| s.into_owned().into_bytes())
            .unwrap_or_else(|_| body.as_bytes().to_vec())
    };
    Ok((mime, bytes))
}

fn file_url_to_path(raw: &str) -> Option<PathBuf> {
    let trimmed = raw.trim();
    if trimmed.starts_with("file://") {
        let parsed = reqwest::Url::parse(trimmed).ok()?;
        parsed.to_file_path().ok()
    } else {
        let p = Path::new(trimmed);
        if p.is_absolute() && p.is_file() {
            Some(p.to_path_buf())
        } else {
            None
        }
    }
}

fn origin_from_referer(referer: &str) -> Option<String> {
    let parsed = reqwest::Url::parse(referer.trim()).ok()?;
    let host = parsed.host_str()?;
    Some(format!("{}://{}", parsed.scheme(), host))
}

fn resolve_referer(target_url: &str, custom_referer: Option<&str>) -> Option<String> {
    if let Some(r) = allowed_proxy_referer(target_url) {
        return Some(r.to_string());
    }
    custom_referer
        .map(str::trim)
        .filter(|s| s.starts_with("http://") || s.starts_with("https://"))
        .map(str::to_string)
}

fn looks_like_hls(url: &str, content_type: Option<&str>) -> bool {
    let lower_ct = content_type.unwrap_or("").to_ascii_lowercase();
    if lower_ct.contains("mpegurl") {
        return true;
    }
    let lower_path = reqwest::Url::parse(url)
        .ok()
        .map(|u| u.path().to_ascii_lowercase())
        .unwrap_or_else(|| {
            url.split(['?', '#'])
                .next()
                .unwrap_or("")
                .to_ascii_lowercase()
        });
    lower_path.ends_with(".m3u8")
}

/// Fetches or decodes an image and returns a normalized base64 data URL (<= 32 MiB).
pub async fn copy_image(state: &SipState, payload: &Value) -> Result<Value> {
    let raw = payload
        .get("url")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| anyhow!("缺少图片地址"))?;
    let custom_referer = payload.get("referer").and_then(Value::as_str);

    if raw.starts_with("data:") {
        let (ct, bytes) = parse_data_url(raw)?;
        if bytes.is_empty() {
            return Err(anyhow!("图片内容为空"));
        }
        if bytes.len() > MAX_COPY_IMAGE_BYTES {
            return Err(anyhow!("图片超过 32 MB，无法复制到剪贴板"));
        }
        let (mime, _) = detect_media_mime_and_ext(&bytes, Some(&ct), "", "image");
        if !mime.starts_with("image/") {
            return Err(anyhow!("该内容不是有效图片"));
        }
        let b64 = base64::engine::general_purpose::STANDARD.encode(&bytes);
        return Ok(json!({
            "dataUrl": format!("data:{mime};base64,{b64}"),
            "mime": mime,
            "bytes": bytes.len(),
        }));
    }

    if let Some(path) = file_url_to_path(raw) {
        let bytes = tokio::fs::read(&path)
            .await
            .with_context(|| format!("读取本地图片失败：{}", path.display()))?;
        if bytes.is_empty() {
            return Err(anyhow!("图片内容为空"));
        }
        if bytes.len() > MAX_COPY_IMAGE_BYTES {
            return Err(anyhow!("图片超过 32 MB，无法复制到剪贴板"));
        }
        let (mime, _) = detect_media_mime_and_ext(&bytes, None, &path.to_string_lossy(), "image");
        if !mime.starts_with("image/") {
            return Err(anyhow!("该文件不是有效图片"));
        }
        let b64 = base64::engine::general_purpose::STANDARD.encode(&bytes);
        return Ok(json!({
            "dataUrl": format!("data:{mime};base64,{b64}"),
            "mime": mime,
            "bytes": bytes.len(),
        }));
    }

    let target_url = unwrap_local_proxy_url(raw);
    if !is_allowed_fetch_url(&target_url, state.book_server.port) {
        return Err(anyhow!("不支持的图片地址"));
    }

    let http = crate::http_client::client();
    let mut req = http
        .get(&target_url)
        .header("User-Agent", MAC_SAFARI_UA)
        .header("Accept", "image/avif,image/webp,image/apng,image/*,*/*;q=0.8")
        .header("Accept-Language", "zh-CN,zh;q=0.9,en;q=0.8");
    if let Some(ref referer) = resolve_referer(&target_url, custom_referer) {
        req = req.header("Referer", referer.as_str());
        if let Some(origin) = origin_from_referer(referer) {
            req = req.header("Origin", origin);
        }
    }

    let mut resp = req.send().await.context("拉取图片失败")?;
    if !resp.status().is_success() {
        return Err(anyhow!("图片拉取失败（HTTP {}）", resp.status().as_u16()));
    }
    let content_type = resp
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .map(str::to_string);
    if let Some(cl) = resp.content_length() {
        if cl as usize > MAX_COPY_IMAGE_BYTES {
            return Err(anyhow!("图片超过 32 MB，无法复制到剪贴板"));
        }
    }

    let mut bytes = Vec::new();
    while let Some(chunk) = resp.chunk().await.context("读取图片数据失败")? {
        if bytes.len() + chunk.len() > MAX_COPY_IMAGE_BYTES {
            return Err(anyhow!("图片超过 32 MB，无法复制到剪贴板"));
        }
        bytes.extend_from_slice(&chunk);
    }
    if bytes.is_empty() {
        return Err(anyhow!("图片内容为空"));
    }

    let (mime, _) =
        detect_media_mime_and_ext(&bytes, content_type.as_deref(), &target_url, "image");
    if !mime.starts_with("image/") {
        return Err(anyhow!("目标地址返回的内容不是图片"));
    }
    let b64 = base64::engine::general_purpose::STANDARD.encode(&bytes);
    Ok(json!({
        "dataUrl": format!("data:{mime};base64,{b64}"),
        "mime": mime,
        "bytes": bytes.len(),
    }))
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
        let mut cmd = Command::new(ffmpeg);
        cmd.arg("-y").arg("-loglevel").arg("error");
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
        cmd.args(["-movflags", "+faststart"])
            .arg(tmp_path)
            .stdout(Stdio::null())
            .stderr(Stdio::piped());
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
                    if let Some(mut se) = child.stderr.take() {
                        let _ = std::io::Read::read_to_end(&mut se, &mut buf);
                    }
                    let stderr = String::from_utf8_lossy(&buf);
                    let hint = stderr.lines().last().unwrap_or("未知错误").trim().to_string();
                    return Ok(Some(hint));
                }
                Ok(None) => {
                    if last_poll.elapsed() >= Duration::from_millis(150) {
                        last_poll = Instant::now();
                        if let Ok(meta) = std::fs::metadata(tmp_path) {
                            let len = meta.len();
                            if len.saturating_sub(last_bytes) >= PROGRESS_STEP_BYTES {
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
    let ffmpeg = subcast_core::videoclip::find_ffmpeg(&state.data_dir)
        .ok_or_else(|| anyhow!("当前视频为流媒体格式，需要本机或内置 ffmpeg 才能封装为 MP4"))?;
    let use_proxy = allowed_proxy_referer(real_url).is_some() && state.book_server.port > 0;
    let input_url = if use_proxy {
        state.book_server.proxy_media_url(real_url, "playlist.m3u8")
    } else {
        real_url.to_string()
    };
    let ua = if use_proxy { None } else { Some(MAC_SAFARI_UA.to_string()) };
    let rf = if use_proxy {
        None
    } else {
        custom_referer
            .map(str::trim)
            .filter(|s| s.starts_with("http://") || s.starts_with("https://"))
            .map(str::to_string)
    };
    let tmp_path = dest_dir.join(format!(".sip-hls-{}.mp4", temp_tag()));
    let tmp_clone = tmp_path.clone();

    if let Some(tid) = task_id {
        state.update_task_with_artifact(
            tid,
            "media-download",
            "remuxing",
            0.0,
            format!("正在封装 MP4「{stem}」…"),
            false,
            None,
            None,
        );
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
                    state.update_task_with_artifact(
                        tid,
                        "media-download",
                        "remuxing",
                        0.0,
                        format!("正在封装 MP4「{stem}」· {}", format_bytes(written)),
                        false,
                        None,
                        None,
                    );
                }
            }
        }
    };
    if let Err(err) = res {
        let _ = tokio::fs::remove_file(&tmp_path).await;
        return Err(err);
    }
    let bytes = tokio::fs::metadata(&tmp_path).await?.len();
    let final_path = unique_download_path(dest_dir, stem, "mp4");
    tokio::fs::rename(&tmp_path, &final_path)
        .await
        .context("保存 MP4 文件失败")?;
    Ok((final_path, bytes))
}

#[allow(clippy::too_many_arguments)]
async fn stream_http_to_downloads(
    state: &SipState,
    url: &str,
    kind: &str,
    dest_dir: &Path,
    stem: &str,
    custom_referer: Option<&str>,
    cancel: Arc<AtomicBool>,
    task_id: Option<&str>,
    mut on_progress: impl FnMut(Option<f64>, u64, Option<u64>),
) -> Result<(PathBuf, u64)> {
    if cancel.load(Ordering::Relaxed) {
        return Err(anyhow!(ERR_CANCELLED));
    }
    let real_url = unwrap_local_proxy_url(url);
    if !is_allowed_fetch_url(&real_url, state.book_server.port) {
        return Err(anyhow!("不支持的下载地址"));
    }

    if kind == "video" && looks_like_hls(&real_url, None) {
        return download_hls_asset(state, &real_url, dest_dir, stem, custom_referer, cancel, task_id).await;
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

    let mut resp = req.send().await.context("请求下载失败")?;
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
        return download_hls_asset(state, &real_url, dest_dir, stem, custom_referer, cancel, task_id).await;
    }

    let total = resp.content_length();
    let mut first_chunk: Option<Vec<u8>> = None;
    while let Some(chunk) = resp.chunk().await.context("读取下载数据失败")? {
        if cancel.load(Ordering::Relaxed) {
            return Err(anyhow!(ERR_CANCELLED));
        }
        if !chunk.is_empty() {
            first_chunk = Some(chunk.to_vec());
            break;
        }
    }
    let Some(first) = first_chunk else {
        return Err(anyhow!("下载内容为空"));
    };

    let (_, ext) = detect_media_mime_and_ext(&first, content_type.as_deref(), &real_url, kind);
    let tmp_path = dest_dir.join(format!(".sip-dl-{}.part", temp_tag()));
    let mut file = tokio::fs::File::create(&tmp_path)
        .await
        .context("创建临时下载文件失败")?;
    if let Err(e) = file.write_all(&first).await {
        let _ = tokio::fs::remove_file(&tmp_path).await;
        return Err(anyhow!("写入文件失败：{e}"));
    }
    let mut got = first.len() as u64;
    let pct0 = total.map(|t| (got as f64 / t.max(1) as f64).clamp(0.0, 0.99));
    on_progress(pct0, got, total);

    let mut last_reported = got;
    while let Some(chunk) = resp.chunk().await.context("下载中断")? {
        if cancel.load(Ordering::Relaxed) {
            drop(file);
            let _ = tokio::fs::remove_file(&tmp_path).await;
            return Err(anyhow!(ERR_CANCELLED));
        }
        if let Err(e) = file.write_all(&chunk).await {
            drop(file);
            let _ = tokio::fs::remove_file(&tmp_path).await;
            return Err(anyhow!("写入文件失败：{e}"));
        }
        got += chunk.len() as u64;
        let done_all = total.is_some_and(|t| got >= t);
        if got.saturating_sub(last_reported) >= PROGRESS_STEP_BYTES || done_all {
            last_reported = got;
            let pct = total.map(|t| (got as f64 / t.max(1) as f64).clamp(0.0, 0.99));
            on_progress(pct, got, total);
        }
    }
    if cancel.load(Ordering::Relaxed) {
        drop(file);
        let _ = tokio::fs::remove_file(&tmp_path).await;
        return Err(anyhow!(ERR_CANCELLED));
    }
    file.flush().await?;
    drop(file);

    let final_path = unique_download_path(dest_dir, stem, ext);
    if let Err(e) = tokio::fs::rename(&tmp_path, &final_path).await {
        let _ = tokio::fs::remove_file(&tmp_path).await;
        return Err(anyhow!("保存文件失败：{e}"));
    }
    Ok((final_path, got))
}

fn copy_local_file_to_downloads(src: &Path, dest_dir: &Path, stem: &str, kind: &str) -> Result<(PathBuf, u64)> {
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
    let tmp_path = dest_dir.join(format!(".sip-dl-{}.part", temp_tag()));
    let bytes = std::fs::copy(src, &tmp_path)
        .with_context(|| format!("复制文件失败：{}", src.display()))?;
    let final_path = unique_download_path(dest_dir, stem, &ext);
    if let Err(e) = std::fs::rename(&tmp_path, &final_path) {
        let _ = std::fs::remove_file(&tmp_path);
        return Err(anyhow!("保存文件失败：{e}"));
    }
    Ok((final_path, bytes))
}

/// Downloads an image asset synchronously into `~/Downloads`.
pub async fn download_asset(state: &SipState, payload: &Value) -> Result<Value> {
    let raw = payload
        .get("url")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| anyhow!("缺少下载地址"))?;
    let kind = payload
        .get("kind")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| matches!(*s, "image" | "video" | "audio"))
        .unwrap_or("image");
    let title = payload.get("title").and_then(Value::as_str);
    let custom_referer = payload
        .get("referer")
        .and_then(Value::as_str)
        .or_else(|| payload.get("originUrl").and_then(Value::as_str));

    let dest_dir = downloads_dir(state);
    tokio::fs::create_dir_all(&dest_dir)
        .await
        .with_context(|| format!("无法创建下载目录：{}", dest_dir.display()))?;

    let fallback = match kind {
        "video" => "sip-video",
        "audio" => "sip-audio",
        _ => "sip-image",
    };
    let stem = sanitize_download_stem(title, fallback);
    let cancel = Arc::new(AtomicBool::new(false));
    let (final_path, bytes) =
        execute_asset_download(state, raw, kind, &dest_dir, &stem, custom_referer, cancel, None)
            .await?;

    let file_name = final_path
        .file_name()
        .map(|s| s.to_string_lossy().to_string())
        .unwrap_or_default();
    Ok(json!({
        "ok": true,
        "path": final_path.to_string_lossy().to_string(),
        "fileName": file_name,
        "bytes": bytes,
    }))
}

#[allow(clippy::too_many_arguments)]
async fn execute_asset_download(
    state: &SipState,
    raw: &str,
    kind: &str,
    dest_dir: &Path,
    stem: &str,
    custom_referer: Option<&str>,
    cancel: Arc<AtomicBool>,
    task_id: Option<&str>,
) -> Result<(PathBuf, u64)> {
    if raw.starts_with("jike-video://") {
        let resolved = crate::social::resolve_jike_video_for_post(state, raw, None).await?;
        if cancel.load(Ordering::Relaxed) {
            return Err(anyhow!(ERR_CANCELLED));
        }
        let url = resolved
            .get("url")
            .and_then(Value::as_str)
            .filter(|s| !s.trim().is_empty())
            .ok_or_else(|| anyhow!("未能解析即刻视频地址"))?;
        stream_http_to_downloads(
            state,
            url,
            "video",
            dest_dir,
            stem,
            custom_referer,
            cancel,
            task_id,
            |p, got, total| {
                if let Some(tid) = task_id {
                    report_stream_progress(state, tid, stem, p, got, total);
                }
            },
        )
        .await
    } else if raw.starts_with("data:") {
        let (ct, data) = parse_data_url(raw)?;
        if data.is_empty() {
            return Err(anyhow!("文件内容为空"));
        }
        let (_, ext) = detect_media_mime_and_ext(&data, Some(&ct), "", kind);
        let tmp_path = dest_dir.join(format!(".sip-dl-{}.part", temp_tag()));
        tokio::fs::write(&tmp_path, &data).await?;
        let final_path = unique_download_path(dest_dir, stem, ext);
        tokio::fs::rename(&tmp_path, &final_path).await?;
        Ok((final_path, data.len() as u64))
    } else if let Some(local_path) = file_url_to_path(raw) {
        copy_local_file_to_downloads(&local_path, dest_dir, stem, kind)
    } else {
        stream_http_to_downloads(
            state,
            raw,
            kind,
            dest_dir,
            stem,
            custom_referer,
            cancel,
            task_id,
            |p, got, total| {
                if let Some(tid) = task_id {
                    report_stream_progress(state, tid, stem, p, got, total);
                }
            },
        )
        .await
    }
}

/// Starts a tracked, cancellable background download for video/audio assets into `~/Downloads`.
pub fn start_asset_download(state: &Arc<SipState>, payload: &Value) -> Result<Value> {
    let raw = payload
        .get("url")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| anyhow!("缺少下载地址"))?
        .to_string();
    let kind = payload
        .get("kind")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| matches!(*s, "image" | "video" | "audio"))
        .unwrap_or("video")
        .to_string();
    let title = payload.get("title").and_then(Value::as_str);
    let custom_referer = payload
        .get("referer")
        .and_then(Value::as_str)
        .or_else(|| payload.get("originUrl").and_then(Value::as_str))
        .map(str::to_string);

    let dest_dir = downloads_dir(state);
    std::fs::create_dir_all(&dest_dir)
        .with_context(|| format!("无法创建下载目录：{}", dest_dir.display()))?;

    let fallback = if kind == "audio" { "sip-audio" } else { "sip-video" };
    let stem = sanitize_download_stem(title, fallback);
    let task_id = format!("media-dl:asset:{}", temp_tag());
    let cancel = register_download_cancel(&task_id);

    state.update_task_with_artifact(
        &task_id,
        "media-download",
        "connecting",
        0.0,
        format!("正在连接「{stem}」…"),
        false,
        None,
        None,
    );

    let st = Arc::clone(state);
    let tid = task_id.clone();
    let stem_clone = stem.clone();
    state.rt.spawn(async move {
        let res = execute_asset_download(
            &st,
            &raw,
            &kind,
            &dest_dir,
            &stem_clone,
            custom_referer.as_deref(),
            cancel,
            Some(&tid),
        )
        .await;
        remove_download_cancel(&tid);
        finalize_download_task(&st, &tid, res);
    });

    Ok(json!({
        "ok": true,
        "taskId": task_id,
        "started": true,
        "title": stem,
    }))
}

fn finalize_download_task(state: &SipState, task_id: &str, res: Result<(PathBuf, u64)>) {
    match res {
        Ok((final_path, _bytes)) => {
            let file_name = final_path
                .file_name()
                .map(|s| s.to_string_lossy().to_string())
                .unwrap_or_default();
            let path_str = final_path.to_string_lossy().to_string();
            state.update_task_with_artifact(
                task_id,
                "media-download",
                "done",
                1.0,
                format!("已保存：{file_name}"),
                true,
                None,
                Some(path_str),
            );
        }
        Err(err) if is_cancelled_err(&err) => {
            state.update_task_with_artifact(
                task_id,
                "media-download",
                "stopped",
                0.0,
                "已取消下载",
                true,
                None,
                None,
            );
        }
        Err(err) => {
            let msg = format!("下载失败：{err}");
            state.update_task_with_artifact(
                task_id,
                "media-download",
                "error",
                0.0,
                msg.clone(),
                true,
                Some(msg),
                None,
            );
        }
    }
}

/// Exports a MediaWorkspace episode (audio or video) to `~/Downloads`.
/// Returns immediately with `{ done: true, path, fileName }` if cached offline,
/// or spawns a tracked background task reporting progress to `TaskStatus` and `activity_history`.
pub fn start_episode_download(state: &Arc<SipState>, payload: &Value) -> Result<Value> {
    let raw_id = payload
        .get("episodeId")
        .or_else(|| payload.get("id"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| anyhow!("缺少单集 ID"))?;
    let ep_id = crate::media::resolve_episode_id(state, raw_id)?;
    let ep = {
        let conn = state.subcast.db.lock();
        subcast_core::db::get_episode_resolved(&conn, &ep_id)?
    }
    .ok_or_else(|| anyhow!("未找到该单集"))?;

    let is_video = ep.video_id.as_deref().is_some_and(|v| !v.trim().is_empty());
    let stem = sanitize_download_stem(Some(&ep.title), if is_video { "sip-video" } else { "sip-audio" });
    let dest_dir = downloads_dir(state);
    std::fs::create_dir_all(&dest_dir)
        .with_context(|| format!("无法创建下载目录：{}", dest_dir.display()))?;

    // Fast path: already cached offline in SubCast store.
    if let Some(saved) = subcast_core::offline::find(&state.subcast.data, &ep.id) {
        let (final_path, _bytes) = copy_local_file_to_downloads(
            Path::new(&saved.path),
            &dest_dir,
            &stem,
            if is_video { "video" } else { "audio" },
        )?;
        let file_name = final_path
            .file_name()
            .map(|s| s.to_string_lossy().to_string())
            .unwrap_or_default();
        return Ok(json!({
            "done": true,
            "path": final_path.to_string_lossy().to_string(),
            "fileName": file_name,
        }));
    }

    let task_id = format!("media-dl:{}", ep.id);
    {
        let tasks = state.tasks.lock();
        if tasks.get(&task_id).is_some_and(|t| !t.done) {
            return Ok(json!({
                "taskId": task_id,
                "alreadyRunning": true,
            }));
        }
    }

    let cancel = register_download_cancel(&task_id);
    state.update_task_with_artifact(
        &task_id,
        "media-download",
        "connecting",
        0.0,
        format!("正在连接「{stem}」…"),
        false,
        None,
        None,
    );

    let st = Arc::clone(state);
    let tid = task_id.clone();
    state.rt.spawn(async move {
        let res = run_episode_download_job(&st, &ep, &dest_dir, &stem, &tid, cancel).await;
        remove_download_cancel(&tid);
        finalize_download_task(&st, &tid, res);
    });

    Ok(json!({
        "taskId": task_id,
        "started": true,
    }))
}

async fn run_episode_download_job(
    state: &SipState,
    ep: &subcast_core::model::Episode,
    dest_dir: &Path,
    stem: &str,
    task_id: &str,
    cancel: Arc<AtomicBool>,
) -> Result<(PathBuf, u64)> {
    // 1. Podcast / direct audio episode
    if ep.video_id.as_deref().is_none_or(|v| v.trim().is_empty()) {
        let audio_url = ep
            .audio_url
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .ok_or_else(|| anyhow!("该单集没有可下载的音频地址"))?;
        return stream_http_to_downloads(
            state,
            audio_url,
            "audio",
            dest_dir,
            stem,
            ep.link.as_deref(),
            cancel,
            Some(task_id),
            |p, got, total| report_stream_progress(state, task_id, stem, p, got, total),
        )
        .await;
    }

    let vid = ep.video_id.as_deref().unwrap_or("").trim();

    // 2. Bilibili video
    if crate::bilibili::strip_bili_video_id(vid).is_some() {
        let resolved = crate::bilibili::resolve_video_stream(state, vid).await?;
        let url = resolved
            .get("url")
            .and_then(Value::as_str)
            .filter(|s| !s.trim().is_empty())
            .ok_or_else(|| anyhow!("未能解析该 B 站视频播放流"))?;
        return stream_http_to_downloads(
            state,
            url,
            "video",
            dest_dir,
            stem,
            Some("https://www.bilibili.com/"),
            cancel,
            Some(task_id),
            |p, got, total| report_stream_progress(state, task_id, stem, p, got, total),
        )
        .await;
    }

    // 3. TED video
    if crate::ted::strip_ted_video_id(vid).is_some() {
        let resolved = crate::ted::resolve_video_stream(state, vid, Some("mp4")).await?;
        let url = resolved
            .get("url")
            .and_then(Value::as_str)
            .filter(|s| !s.trim().is_empty())
            .ok_or_else(|| anyhow!("未能解析该 TED 视频地址"))?;
        return stream_http_to_downloads(
            state,
            url,
            "video",
            dest_dir,
            stem,
            Some("https://www.ted.com/"),
            cancel,
            Some(task_id),
            |p, got, total| report_stream_progress(state, task_id, stem, p, got, total),
        )
        .await;
    }

    // 4. Generic yt-dlp web video
    if let Some(gen_ep_id) = crate::generic_media::strip_generic_video_id(vid) {
        let cached = state
            .subcast
            .data
            .join("generic-cache")
            .join(format!("{gen_ep_id}.mp4"));
        if cached.is_file() {
            return copy_local_file_to_downloads(&cached, dest_dir, stem, "video");
        }
        let resolved = crate::generic_media::resolve_generic_stream(state, vid, false).await?;
        let url = resolved
            .get("url")
            .and_then(Value::as_str)
            .filter(|s| !s.trim().is_empty())
            .ok_or_else(|| anyhow!("未能解析该视频下载地址"))?;
        if let Some(local_path) = file_url_to_path(url) {
            return copy_local_file_to_downloads(&local_path, dest_dir, stem, "video");
        }
        return stream_http_to_downloads(
            state,
            url,
            "video",
            dest_dir,
            stem,
            ep.link.as_deref(),
            cancel,
            Some(task_id),
            |p, got, total| report_stream_progress(state, task_id, stem, p, got, total),
        )
        .await;
    }

    // 5. YouTube video (reuses SubCast yt-dlp + ffmpeg offline cache pipeline)
    let cancel_check = Arc::clone(&cancel);
    let saved = subcast_core::offline::download(&state.subcast.data, ep, cancel, |prog| {
        if let Some(p) = prog {
            state.update_task_with_artifact(
                task_id,
                "media-download",
                "downloading",
                p.clamp(0.02, 0.99),
                format!("{stem} · {}%", (p.clamp(0.0, 1.0) * 100.0).round() as i32),
                false,
                None,
                None,
            );
        }
    })
    .await;
    match saved {
        Ok(s) => {
            if cancel_check.load(Ordering::Relaxed) {
                return Err(anyhow!(ERR_CANCELLED));
            }
            copy_local_file_to_downloads(Path::new(&s.path), dest_dir, stem, "video")
        }
        Err(err) => {
            if cancel_check.load(Ordering::Relaxed) {
                Err(anyhow!(ERR_CANCELLED))
            } else {
                Err(err)
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn unwraps_local_proxy_urls_only() {
        let proxied_img = "http://127.0.0.1:41234/img-proxy?token=abc&url=https%3A%2F%2Fpbs.twimg.com%2Fmedia%2F1.jpg";
        assert_eq!(
            unwrap_local_proxy_url(proxied_img),
            "https://pbs.twimg.com/media/1.jpg"
        );
        let proxied_media = "http://localhost:41234/media-proxy/stream.mp4?token=xyz&url=https%3A%2F%2Ff.video.weibocdn.com%2Fo0%2Fa.mp4";
        assert_eq!(
            unwrap_local_proxy_url(proxied_media),
            "https://f.video.weibocdn.com/o0/a.mp4"
        );
        let public = "https://example.com/pic.png?w=100";
        assert_eq!(unwrap_local_proxy_url(public), public);
        let other_local = "http://127.0.0.1:9999/secret?url=https%3A%2F%2Fexample.com%2Fa.png";
        assert_eq!(unwrap_local_proxy_url(other_local), other_local);
    }

    #[test]
    fn allowlist_blocks_ssrf_and_allows_book_server_port() {
        assert!(is_allowed_fetch_url("https://pbs.twimg.com/media/a.jpg", 45678));
        assert!(is_allowed_fetch_url("http://127.0.0.1:45678/covers/1.jpg", 45678));
        assert!(is_allowed_fetch_url("http://localhost:45678/ai-image/x.png", 45678));
        assert!(!is_allowed_fetch_url("http://127.0.0.1:9999/admin", 45678));
        assert!(!is_allowed_fetch_url("http://localhost:8080/internal", 45678));
        assert!(!is_allowed_fetch_url("http://[::1]:45678/x", 45678));
        assert!(!is_allowed_fetch_url("http://169.254.169.254/latest/meta-data", 45678));
        assert!(!is_allowed_fetch_url("http://0.0.0.0:80/foo", 45678));
        assert!(!is_allowed_fetch_url("file:///etc/passwd", 45678));
    }

    #[test]
    fn detects_mime_and_ext_from_magic_ct_url_and_kind() {
        assert_eq!(
            detect_media_mime_and_ext(b"\x89PNG\r\n\x1a\nxxxx", None, "", "image"),
            ("image/png", "png")
        );
        assert_eq!(
            detect_media_mime_and_ext(&[0xFF, 0xD8, 0xFF, 0xE0], None, "", "image"),
            ("image/jpeg", "jpg")
        );
        assert_eq!(
            detect_media_mime_and_ext(b"GIF89a1234", None, "", "image"),
            ("image/gif", "gif")
        );
        assert_eq!(
            detect_media_mime_and_ext(b"RIFF1234WEBP", None, "", "image"),
            ("image/webp", "webp")
        );
        assert_eq!(
            detect_media_mime_and_ext(b"\x00\x00\x00\x20ftypisom\x00\x00", None, "", "video"),
            ("video/mp4", "mp4")
        );
        assert_eq!(
            detect_media_mime_and_ext(b"\x00\x00\x00\x20ftypM4A \x00\x00", None, "", "audio"),
            ("audio/mp4", "m4a")
        );
        assert_eq!(
            detect_media_mime_and_ext(b"ID3\x04\x00\x00", None, "", "audio"),
            ("audio/mpeg", "mp3")
        );
        assert_eq!(
            detect_media_mime_and_ext(&[0x1A, 0x45, 0xDF, 0xA3, 0x01], None, "", "video"),
            ("video/webm", "webm")
        );
        assert_eq!(
            detect_media_mime_and_ext(b"unknown", Some("image/webp; charset=utf-8"), "", "image"),
            ("image/webp", "webp")
        );
        assert_eq!(
            detect_media_mime_and_ext(b"unknown", None, "https://cdn.example.com/a/b.png?v=1", "image"),
            ("image/png", "png")
        );
        assert_eq!(
            detect_media_mime_and_ext(b"unknown", None, "https://cdn.example.com/stream", "audio"),
            ("audio/mpeg", "mp3")
        );
    }

    #[test]
    fn sanitizes_filename_stems_and_deduplicates_paths() {
        assert_eq!(
            sanitize_download_stem(Some("  AI/Agent: 未来已来?*  "), "fallback"),
            "AI Agent 未来已来"
        );
        let long_zh = "这是一段非常非常长的中文标题".repeat(6);
        let stem = sanitize_download_stem(Some(&long_zh), "fallback");
        assert!(stem.chars().count() <= MAX_DOWNLOAD_STEM_CHARS);
        assert_eq!(sanitize_download_stem(Some("...///..."), "sip-image"), "sip-image");

        let tmp = tempfile::tempdir().unwrap();
        let p1 = unique_download_path(tmp.path(), "demo", "png");
        assert_eq!(p1.file_name().unwrap(), "demo.png");
        std::fs::write(&p1, b"1").unwrap();
        let p2 = unique_download_path(tmp.path(), "demo", "png");
        assert_eq!(p2.file_name().unwrap(), "demo (2).png");
        std::fs::write(&p2, b"2").unwrap();
        let p3 = unique_download_path(tmp.path(), "demo", "png");
        assert_eq!(p3.file_name().unwrap(), "demo (3).png");
    }

    #[test]
    fn parses_data_url_image_bytes() {
        let png = b"\x89PNG\r\n\x1a\n\x00\x00\x00\x00";
        let b64 = base64::engine::general_purpose::STANDARD.encode(png);
        let (mime, bytes) = parse_data_url(&format!("data:image/png;base64,{b64}")).unwrap();
        assert_eq!(mime, "image/png");
        assert_eq!(bytes, png);
    }

    #[test]
    fn formats_bytes_and_cancels_registered_download() {
        assert_eq!(format_bytes(512), "512 B");
        assert_eq!(format_bytes(4096), "4 KB");
        assert_eq!(format_bytes(12_800_000), "12.2 MB");
        assert_eq!(format_bytes(1_342_177_280), "1.25 GB");

        let flag = register_download_cancel("media-dl:test-cancel-1");
        assert!(!flag.load(Ordering::Relaxed));
        let res = cancel_download(&json!({ "taskId": "media-dl:test-cancel-1" })).unwrap();
        assert_eq!(res["cancelled"], true);
        assert!(flag.load(Ordering::Relaxed));
        remove_download_cancel("media-dl:test-cancel-1");
        let missing = cancel_download(&json!({ "taskId": "media-dl:test-cancel-1" })).unwrap();
        assert_eq!(missing["cancelled"], false);
    }
}
