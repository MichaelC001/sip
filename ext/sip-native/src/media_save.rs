/**
 * [INPUT]: 由 transfer 保存文件，export 选择片源，progress 写入进度。depends on state::SipState, book_server::allowed_proxy_referer, http_client::{client, stream_client}, social::resolve_jike_video_for_post, bilibili/ted/generic_media/media helpers, subcast_core::{db, offline, videoclip::find_ffmpeg}, dirs::download_dir, base64, reqwest, tokio
 * [OUTPUT]: caption_preview 提供烧录字体预览。exports copy_image (fetches/decodes anti-hotlink or local images to base64 data URLs <= 32 MiB), download_asset (sync image save to ~/Downloads), start_asset_download (tracked async video/audio/HLS download with cancel & byte progress), video_download_options, start_episode_download (原文件与带字幕的后台导出), cancel_download, and format_bytes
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
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Arc;
#[path = "download_progress.rs"]
mod progress;
#[path = "media_transfer.rs"]
mod transfer;
#[path = "media_export.rs"]
mod export;
#[path = "download_font.rs"]
mod font;
pub use font::preview as caption_preview;
#[path = "download_captions.rs"]
mod captions;
pub use progress::DownloadDetails;
pub use export::{start_episode_download, video_download_options};
use progress::Report;
use transfer::{copy_local_file_to_downloads, stream_http_to_downloads};

const MAC_SAFARI_UA: &str = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.6 Safari/605.1.15";
const MAX_COPY_IMAGE_BYTES: usize = 32 * 1024 * 1024;
const MAX_DOWNLOAD_STEM_CHARS: usize = 60;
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

fn try_register_cancel(task_id: &str) -> Option<Arc<AtomicBool>> {
    let mut registry = DOWNLOAD_CANCELS.lock();
    if registry.contains_key(task_id) { return None; }
    let flag = Arc::new(AtomicBool::new(false));
    registry.insert(task_id.to_owned(), flag.clone());
    Some(flag)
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

fn temp_tag() -> String {
    let nanos = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let seq = TMP_SEQ.fetch_add(1, Ordering::Relaxed);
    format!("{}-{nanos}-{seq}", std::process::id())
}

fn downloads_dir(state: &SipState) -> PathBuf {
    #[cfg(test)]
    { state.data_dir.join("downloads") }
    #[cfg(not(test))]
    { dirs::download_dir().unwrap_or_else(|| state.data_dir.join("downloads")) }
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
        )
        .await
    } else if raw.starts_with("data:") {
        let (ct, data) = parse_data_url(raw)?;
        if data.is_empty() {
            return Err(anyhow!("文件内容为空"));
        }
        let (_, ext) = detect_media_mime_and_ext(&data, Some(&ct), "", kind);
        let tmp_path = tempfile::TempPath::try_from_path(dest_dir.join(format!(".sip-dl-{}.part", temp_tag())))?;
        tokio::fs::write(&tmp_path, &data).await?;
        if cancel.load(Ordering::Relaxed) { return Err(anyhow!(ERR_CANCELLED)); }
        let final_path = transfer::publish(tmp_path, dest_dir, stem, ext)?;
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

    Report {state, task_id:&task_id, stem:&stem}.stage("connecting");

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

#[cfg(test)]
#[path = "media_save_tests.rs"]
mod tests;
