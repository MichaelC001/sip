/**
 * [INPUT]: dirs 定位下载目录。macos_pdf.m 和 windows_pdf 分别渲染 HTML。
 * [OUTPUT]: export_pdf_to_downloads 串行生成 A4 文件。save_annotated_pdf_to_downloads 保留 PDF.js 批注。
 * [POS]: 供 router 的 /export/pdf 与 /export/annotated-pdf 共用文件命名规则。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
use anyhow::{Result, anyhow};
use once_cell::sync::Lazy;
use serde_json::{Value, json};
use std::path::{Path, PathBuf};
use tokio::sync::Mutex;

#[cfg(target_os = "windows")]
#[path = "windows_pdf.rs"]
mod windows_pdf;

static PDF_LOCK: Lazy<Mutex<()>> = Lazy::new(|| Mutex::new(()));

#[cfg(target_os = "macos")]
unsafe extern "C" {
    fn sip_render_html_to_pdf(
        html_utf8: *const std::ffi::c_char,
        title_utf8: *const std::ffi::c_char,
        dest_path_utf8: *const std::ffi::c_char,
    ) -> *mut std::ffi::c_char;
    fn sip_free_cstr(ptr: *mut std::ffi::c_char);
}

fn sanitize_pdf_filename(raw: &str) -> String {
    let cleaned: String = raw
        .trim()
        .chars()
        .map(|c| match c {
            '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|' | '\n' | '\r' | '\t' => ' ',
            _ if c.is_control() => ' ',
            _ => c,
        })
        .collect();
    let collapsed = cleaned.split_whitespace().collect::<Vec<_>>().join(" ");
    let clipped: String = collapsed.chars().take(80).collect();
    let base = clipped.trim_matches(|c: char| c == '.' || c == ' ');
    #[cfg(target_os = "windows")]
    if windows_device_name(base) {
        return format!("_{base}");
    }
    if base.is_empty() {
        "Sip-Export".to_string()
    } else {
        base.to_string()
    }
}

#[cfg(any(target_os = "windows", test))]
fn windows_device_name(base: &str) -> bool {
    let stem = base
        .split('.')
        .next()
        .unwrap_or("")
        .trim_end()
        .to_ascii_uppercase();
    matches!(
        stem.as_str(),
        "AUX" | "CON" | "PRN" | "NUL" | "CONIN$" | "CONOUT$"
    ) || stem
        .strip_prefix("COM")
        .or_else(|| stem.strip_prefix("LPT"))
        .is_some_and(|n| {
            matches!(
                n,
                "1" | "2" | "3" | "4" | "5" | "6" | "7" | "8" | "9" | "¹" | "²" | "³"
            )
        })
}

fn unique_download_path(dir: &Path, title: &str) -> PathBuf {
    let base = sanitize_pdf_filename(title);
    let first = dir.join(format!("{base}.pdf"));
    if !first.exists() {
        return first;
    }
    for n in 2..1000 {
        let cand = dir.join(format!("{base} ({n}).pdf"));
        if !cand.exists() {
            return cand;
        }
    }
    dir.join(format!("{base}-{}.pdf", chrono::Utc::now().timestamp()))
}

fn finalize_pdf_file(temp_path: &Path, dest_path: &Path) -> Result<()> {
    let meta = std::fs::metadata(temp_path)?;
    if meta.len() == 0 {
        let _ = std::fs::remove_file(temp_path);
        return Err(anyhow!("生成的 PDF 内容为空"));
    }
    if std::fs::rename(temp_path, dest_path).is_err() {
        std::fs::copy(temp_path, dest_path)?;
        let _ = std::fs::remove_file(temp_path);
    }
    Ok(())
}

#[cfg(target_os = "macos")]
async fn render_html_to_path(title: String, html: String, dest_path: PathBuf) -> Result<()> {
    use std::ffi::{CStr, CString};

    let parent = dest_path
        .parent()
        .filter(|p| !p.as_os_str().is_empty())
        .ok_or_else(|| anyhow!("无效的导出路径"))?;
    if !parent.exists() {
        std::fs::create_dir_all(parent)?;
    }

    let temp_path = std::env::temp_dir().join(format!(
        "sip-pdf-{}-{}.pdf",
        std::process::id(),
        chrono::Utc::now().timestamp_nanos_opt().unwrap_or(1)
    ));
    let html_c = CString::new(html).map_err(|_| anyhow!("HTML 包含非法空字符"))?;
    let title_c = CString::new(title).unwrap_or_else(|_| CString::new("Sip 导出").unwrap());
    let temp_c = CString::new(temp_path.to_string_lossy().as_ref())
        .map_err(|_| anyhow!("临时路径包含非法字符"))?;

    let err_msg: Option<String> = tokio::task::spawn_blocking(move || unsafe {
        let ptr = sip_render_html_to_pdf(html_c.as_ptr(), title_c.as_ptr(), temp_c.as_ptr());
        if ptr.is_null() {
            None
        } else {
            let msg = CStr::from_ptr(ptr).to_string_lossy().into_owned();
            sip_free_cstr(ptr);
            Some(msg)
        }
    })
    .await
    .map_err(|e| anyhow!("PDF 渲染线程中断：{e}"))?;

    if let Some(msg) = err_msg {
        let _ = std::fs::remove_file(&temp_path);
        return Err(anyhow!(msg));
    }
    finalize_pdf_file(&temp_path, &dest_path)
}

#[cfg(target_os = "windows")]
async fn render_html_to_path(_title: String, html: String, dest_path: PathBuf) -> Result<()> {
    windows_pdf::render(html, dest_path).await
}

#[cfg(not(any(target_os = "macos", target_os = "windows")))]
async fn render_html_to_path(_title: String, _html: String, _dest_path: PathBuf) -> Result<()> {
    Err(anyhow!("当前平台暂不支持原生 PDF 导出"))
}

pub async fn export_pdf_to_downloads(payload: &Value) -> Result<Value> {
    let title = payload["title"]
        .as_str()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("Sip 导出")
        .to_string();
    let html = payload["html"]
        .as_str()
        .filter(|s| !s.trim().is_empty())
        .ok_or_else(|| anyhow!("缺少可导出的 HTML 内容"))?
        .to_string();

    let downloads = dirs::download_dir()
        .or_else(|| dirs::home_dir().map(|h| h.join("Downloads")))
        .ok_or_else(|| anyhow!("找不到下载文件夹"))?;

    export_in(&downloads, title, html).await
}

async fn export_in(downloads: &Path, title: String, html: String) -> Result<Value> {
    let _guard = PDF_LOCK.lock().await;
    let dest = unique_download_path(downloads, &title);
    render_html_to_path(title, html, dest.clone()).await?;
    Ok(json!({ "path": dest.to_string_lossy() }))
}

/// Save a lossless incrementally-annotated PDF copy (produced by PDF.js `saveDocument()`) into ~/Downloads.
pub fn save_annotated_pdf_to_downloads(payload: &Value) -> Result<Value> {
    use base64::Engine as _;
    let title = payload["title"]
        .as_str()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("Sip-带批注");
    let b64 = payload["base64"]
        .as_str()
        .filter(|s| !s.is_empty())
        .ok_or_else(|| anyhow!("缺少批注 PDF 数据"))?;
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(b64)
        .map_err(|e| anyhow!("PDF 数据解码失败：{e}"))?;
    if !bytes.starts_with(b"%PDF-") {
        return Err(anyhow!("无效的 PDF 文件头"));
    }
    let downloads = dirs::download_dir()
        .or_else(|| dirs::home_dir().map(|h| h.join("Downloads")))
        .ok_or_else(|| anyhow!("找不到下载文件夹"))?;
    if !downloads.exists() {
        std::fs::create_dir_all(&downloads)?;
    }
    let dest = unique_download_path(&downloads, title);
    let temp = std::env::temp_dir().join(format!(
        "sip-annot-pdf-{}-{}.pdf",
        std::process::id(),
        chrono::Utc::now().timestamp_nanos_opt().unwrap_or(1)
    ));
    std::fs::write(&temp, &bytes)?;
    finalize_pdf_file(&temp, &dest)?;
    Ok(json!({ "path": dest.to_string_lossy(), "bytes": bytes.len() }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sanitizes_pdf_filenames_safely() {
        assert_eq!(sanitize_pdf_filename("  AI / 播客: 精读? "), "AI 播客 精读");
        assert_eq!(sanitize_pdf_filename("..."), "Sip-Export");
        assert_eq!(sanitize_pdf_filename(""), "Sip-Export");
    }

    #[test]
    fn recognizes_windows_reserved_stems_even_with_extensions() {
        for name in ["cOn", "LPT1.txt", "com²", "NUL .txt", "AUX"] {
            assert!(windows_device_name(name));
        }
        for name in ["Content", "COM10", "LPT", "Computer", "AUX 文件"] {
            assert!(!windows_device_name(name));
        }
    }

    #[cfg(target_os = "windows")]
    #[tokio::test]
    #[ignore = "需要 Windows WebView2 运行时，由 Windows 构建任务显式运行"]
    async fn exports_long_a4_article_on_windows() -> Result<()> {
        use std::fs;
        let folder = tempfile::tempdir()?;
        let dir = folder.path().join("下载 Downloads");
        fs::create_dir(&dir)?;
        let first = dir.join("细品 AI 改写.pdf");
        fs::write(&first, b"existing")?;
        // 模拟含内嵌配图的长页面。超过 NavigateToString 容量后仍须导出末页。
        let html = format!(
            r#"<!doctype html><html><head><meta charset="utf-8">
            <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
            <title>细品 · The Web Component</title>
            <style>@page {{ size: A4; margin: 15.5mm; }} body {{ font: 11pt/1.7 "Microsoft YaHei", sans-serif }}
            h2 {{ break-before: page }} h1 {{ color: #174685 }}</style></head>
            <body><h1>The Web Component</h1><p>细品 · AI 改写</p>
            <p>SQLite 数据库可以在网页里运行。</p><!-- {} -->
            <h2>Page two</h2><p>第二页，中文与 English 正文。</p>
            <h2>End of article</h2><p>最后一页 · Sip A4</p></body></html>"#,
            "x".repeat(2_100_000)
        );
        let reply = export_in(&dir, "细品: AI 改写".into(), html).await?;
        let path = dir.join("细品 AI 改写 (2).pdf");
        assert_eq!(reply["path"], path.to_string_lossy().as_ref());
        assert_eq!(fs::read(&first)?, b"existing");
        let pdf = fs::read(&path)?;
        assert!(pdf.starts_with(b"%PDF-") && pdf.windows(5).any(|w| w == b"%%EOF"));
        let pages = regex::bytes::Regex::new(r"/Type\s*/Page\b")?
            .find_iter(&pdf)
            .count();
        assert_eq!(pages, 3);
        let boxes = regex::bytes::Regex::new(r"/MediaBox\s*\[\s*0\s+0\s+([\d.]+)\s+([\d.]+)\s*\]")?;
        let mut count = 0;
        for size in boxes.captures_iter(&pdf) {
            let width = std::str::from_utf8(&size[1])?.parse::<f64>()?;
            let height = std::str::from_utf8(&size[2])?.parse::<f64>()?;
            assert!(
                (width - 595.28).abs() < 2.0 && (height - 841.89).abs() < 2.0,
                "{width} x {height}"
            );
            count += 1;
        }
        assert!(count > 0);
        println!(
            "Windows WebView2 A4: {pages} pages, {} bytes, UTF-8, duplicate preserved",
            pdf.len()
        );
        if let Some(out) = std::env::var_os("SIP_PDF_TEST_OUTPUT") {
            fs::copy(path, out)?;
        }
        Ok(())
    }

    #[test]
    fn unique_path_avoids_collisions() {
        let tmp = std::env::temp_dir().join(format!("sip-pdf-uniq-{}", std::process::id()));
        let _ = std::fs::create_dir_all(&tmp);
        let first = tmp.join("Demo.pdf");
        std::fs::write(&first, b"pdf").unwrap();
        let next = unique_download_path(&tmp, "Demo");
        assert_eq!(next, tmp.join("Demo (2).pdf"));
        let _ = std::fs::remove_dir_all(&tmp);
    }
}
