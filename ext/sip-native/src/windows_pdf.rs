/**
 * [INPUT]: pdf_export 提供排版好的 HTML 和下载路径。windows_webview 提供隔离的 STA。
 * [OUTPUT]: 打印前确认内嵌字体已载入。render 将核验过的 A4 PDF 写入下载目录，遇到同名文件时拒绝覆盖。
 * [POS]: /export/pdf 的 Windows 实现。临时配置与登录窗口、个人浏览器完全隔离。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
use crate::windows_webview::{Config, UPDATE_RUNTIME, on_sta, wait};
use anyhow::{Context, Result, ensure};
use std::{
    fs,
    io::{Read, Seek, SeekFrom},
    path::{Path, PathBuf},
    sync::mpsc,
    time::{Duration, Instant},
};
use webview2_com::{
    Microsoft::Web::WebView2::Win32::{
        ICoreWebView2, ICoreWebView2_7, ICoreWebView2Environment, ICoreWebView2Environment6,
    },
    PrintToPdfCompletedHandler,
};
use windows::core::{HSTRING, Interface};

pub(super) async fn render(html: String, dest: PathBuf) -> Result<()> {
    tokio::task::spawn_blocking(move || export(&html, &dest))
        .await
        .context("PDF 渲染线程中断")?
}

fn export(html: &str, dest: &Path) -> Result<()> {
    let dir = tempfile::Builder::new().prefix("sip-pdf-").tempdir()?;
    // NavigateToString 限制 2 MB。虚拟主机只映射文章目录，不向页面开放本机文件。
    let article_dir = dir.path().join("page");
    fs::create_dir(&article_dir)?;
    fs::write(article_dir.join("article.html"), html)?;
    let output = dir.path().join("result.pdf");
    let end = Instant::now() + Duration::from_secs(45);
    on_sta(Config::isolated(794, 1123), end, |page| {
        page.load_local(&article_dir, "article.html", end)?;
        if html.contains("font-family:SipPrint") {
            // 页面禁用脚本。宿主只读检查字体状态，不把文章内容拼进脚本。
            let check = "(()=>{void document.body.offsetHeight;const f=document.fonts;return Array.from(f).some(x=>x.family.startsWith('SipPrint')&&x.status==='error')?'error':f.status})()";
            loop {
                let status = page.eval(check, end)?;
                match status.as_str() {
                    Some("loaded") => break,
                    Some("loading") if Instant::now() < end => {
                        std::thread::sleep(Duration::from_millis(16))
                    }
                    _ => anyhow::bail!("无法载入所选字体，请重新选择或导入字体"),
                }
            }
        }
        print_a4(page.env, page.view, &output, end)
    })?;
    publish_pdf(&output, dest)
}

fn publish_pdf(source: &Path, dest: &Path) -> Result<()> {
    let mut file = fs::File::open(source).context("未生成 PDF 文件")?;
    let mut header = [0; 5];
    let mut tail = [0; 32];
    ensure!(
        file.read_exact(&mut header).is_ok()
            && &header == b"%PDF-"
            && file.seek(SeekFrom::End(-(tail.len() as i64))).is_ok()
            && file.read_exact(&mut tail).is_ok()
            && tail.windows(5).any(|s| s == b"%%EOF"),
        "生成的 PDF 不完整，请重新导出"
    );
    // 下载目录可以重定向到其他盘。先在目标盘完成复制，再一次性提交文件名。
    let parent = dest.parent().context("无效的下载路径")?;
    fs::create_dir_all(parent).context("无法创建下载文件夹")?;
    let mut staged = tempfile::NamedTempFile::new_in(parent).context("无法写入下载文件夹")?;
    file.rewind()?;
    std::io::copy(&mut file, &mut staged).context("无法保存 PDF，请检查磁盘空间")?;
    staged
        .persist_noclobber(dest)
        .context("无法保存 PDF，请检查文件名和目录权限")?;
    Ok(())
}

fn print_a4(
    env: &ICoreWebView2Environment,
    view: &ICoreWebView2,
    output: &Path,
    end: Instant,
) -> Result<()> {
    let (tx, rx) = mpsc::channel();
    let handler = PrintToPdfCompletedHandler::create(Box::new(move |hr, ok| {
        let _ = tx.send(hr.map(|_| ok));
        Ok(())
    }));
    unsafe {
        let settings = env
            .cast::<ICoreWebView2Environment6>()
            .context(UPDATE_RUNTIME)?
            .CreatePrintSettings()?;
        // WebView2 的纸张单位是英寸。与 HTML 的 @page 保持同一组尺寸和边距。
        settings.SetPageWidth(210.0 / 25.4)?;
        settings.SetPageHeight(297.0 / 25.4)?;
        let margin = 15.5 / 25.4;
        settings.SetMarginTop(margin)?;
        settings.SetMarginRight(margin)?;
        settings.SetMarginBottom(margin)?;
        settings.SetMarginLeft(margin)?;
        settings.SetShouldPrintBackgrounds(true)?;
        settings.SetShouldPrintHeaderAndFooter(false)?;
        view.cast::<ICoreWebView2_7>()
            .context(UPDATE_RUNTIME)?
            .PrintToPdf(&HSTRING::from(output), &settings, &handler)
            .context("未能启动 A4 PDF 导出")?;
    }
    ensure!(
        wait(rx, end)?.context("写入 PDF 失败")?,
        "未能生成 A4 PDF，请重试"
    );
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rejects_partial_files_and_never_overwrites_output() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let path = dir.path().join("tmp.pdf");
        let dest = dir.path().join("article.pdf");
        fs::write(&path, b"%PDF-1.7\ntruncated")?;
        assert!(publish_pdf(&path, &dest).is_err());
        assert!(!dest.exists());
        fs::write(&dest, b"original")?;
        fs::write(&path, b"%PDF-1.7\n...........................\n%%EOF\n")?;
        assert!(publish_pdf(&path, &dest).is_err());
        assert_eq!(fs::read(dest)?, b"original");
        Ok(())
    }
}
