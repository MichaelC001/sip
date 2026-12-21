/**
 * [INPUT]: pdf_export 提供排版好的 HTML 和下载路径。WebView2 在独立 STA 中分页。
 * [OUTPUT]: render 将核验过的 A4 PDF 写入下载目录，遇到同名文件时拒绝覆盖。
 * [POS]: /export/pdf 的 Windows 实现。临时配置与登录窗口、个人浏览器完全隔离。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
use anyhow::{Context, Result, anyhow, ensure};
use std::{
    fs,
    io::{Read, Seek, SeekFrom},
    path::{Path, PathBuf},
    sync::mpsc::{self, Receiver, TryRecvError},
    time::{Duration, Instant},
};
use webview2_com::{
    BrowserProcessExitedEventHandler, CoreWebView2EnvironmentOptions,
    CreateCoreWebView2ControllerCompletedHandler, CreateCoreWebView2EnvironmentCompletedHandler,
    Microsoft::Web::WebView2::Win32::{
        COREWEBVIEW2_HOST_RESOURCE_ACCESS_KIND_DENY, CreateCoreWebView2EnvironmentWithOptions,
        ICoreWebView2, ICoreWebView2_3, ICoreWebView2_7, ICoreWebView2Environment,
        ICoreWebView2Environment5, ICoreWebView2Environment6, ICoreWebView2EnvironmentOptions,
    },
    NavigationCompletedEventHandler, NavigationStartingEventHandler, PrintToPdfCompletedHandler,
    take_pwstr,
};
use windows::{
    Win32::{
        Foundation::{HWND, RECT},
        System::Com::{COINIT_APARTMENTTHREADED, CoInitializeEx, CoUninitialize},
        UI::WindowsAndMessaging::{
            CreateWindowExW, DestroyWindow, DispatchMessageW, GetMessageW, KillTimer, MSG,
            SetTimer, TranslateMessage, WINDOW_EX_STYLE, WS_POPUP,
        },
    },
    core::{BOOL, HSTRING, Interface, PCWSTR, PWSTR, w},
};

const ARTICLE: &str = "https://sip-pdf.invalid/article.html";
const UPDATE_RUNTIME: &str =
    "无法启动 PDF 渲染器，请安装或更新 Microsoft Edge WebView2 运行时后重试";

pub(super) async fn render(html: String, dest: PathBuf) -> Result<()> {
    let (tx, rx) = tokio::sync::oneshot::channel();
    // COM 接口和消息循环仅驻留在此线程，不占用 UI 或复用 Tokio 的 MTA 线程。
    std::thread::Builder::new()
        .name("sip-a4-pdf".into())
        .spawn(move || {
            let _ = tx.send(export(&html, &dest));
        })?;
    rx.await.context("PDF 渲染线程中断")?
}

fn export(html: &str, dest: &Path) -> Result<()> {
    let dir = tempfile::Builder::new().prefix("sip-pdf-").tempdir()?;
    // NavigateToString 限制 2 MB。虚拟主机只映射文章目录，不向页面开放本机文件。
    let article_dir = dir.path().join("page");
    fs::create_dir(&article_dir)?;
    fs::write(article_dir.join("article.html"), html)?;
    let output = dir.path().join("result.pdf");
    unsafe { CoInitializeEx(None, COINIT_APARTMENTTHREADED).ok()? };
    let result = print_window(dir.path(), &article_dir, &output);
    unsafe { CoUninitialize() };
    result?;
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

// WebView2 回调由创建它的 STA 分发。定时器在消息队列空闲时仍能唤醒超时检查。
fn wait<T>(rx: Receiver<T>, end: Instant) -> Result<T> {
    loop {
        match rx.try_recv() {
            Ok(value) => return Ok(value),
            Err(TryRecvError::Disconnected) => return Err(anyhow!("PDF 渲染器已退出")),
            Err(TryRecvError::Empty) => {}
        }
        ensure!(
            Instant::now() < end,
            "生成 PDF 超时，请检查网络或图片加载后重试"
        );
        let mut msg = MSG::default();
        unsafe {
            ensure!(
                GetMessageW(&mut msg, None, 0, 0).0 > 0,
                "PDF 渲染窗口已关闭"
            );
            let _ = TranslateMessage(&msg);
            DispatchMessageW(&msg);
        }
    }
}

fn print_window(dir: &Path, articles: &Path, output: &Path) -> Result<()> {
    let end = Instant::now() + Duration::from_secs(45);
    unsafe {
        let hwnd = CreateWindowExW(
            WINDOW_EX_STYLE::default(),
            w!("STATIC"),
            w!("Sip A4"),
            WS_POPUP,
            0,
            0,
            794,
            1123,
            None,
            None,
            None,
            None,
        )?;
        let timer = SetTimer(None, 0, 150, None);
        let result = if timer == 0 {
            Err(anyhow!("无法启动 PDF 渲染计时器"))
        } else {
            let result = print_session(hwnd, &dir.join("profile"), articles, output, end);
            let _ = KillTimer(None, timer);
            result
        };
        let _ = DestroyWindow(hwnd);
        result
    }
}

fn print_session(
    hwnd: HWND,
    profile: &Path,
    articles: &Path,
    output: &Path,
    end: Instant,
) -> Result<()> {
    let (tx, rx) = mpsc::channel();
    let handler =
        CreateCoreWebView2EnvironmentCompletedHandler::create(Box::new(move |hr, env| {
            let _ = tx.send(hr.map(|_| env));
            Ok(())
        }));
    let options: ICoreWebView2EnvironmentOptions = CoreWebView2EnvironmentOptions::default().into();
    unsafe {
        CreateCoreWebView2EnvironmentWithOptions(
            PCWSTR::null(),
            &HSTRING::from(profile),
            &options,
            &handler,
        )
        .context(UPDATE_RUNTIME)?;
    }
    let env = wait(rx, end)?
        .context(UPDATE_RUNTIME)?
        .context(UPDATE_RUNTIME)?;
    let (tx, rx) = mpsc::channel();
    let handler =
        CreateCoreWebView2ControllerCompletedHandler::create(Box::new(move |hr, value| {
            let _ = tx.send(hr.map(|_| value));
            Ok(())
        }));
    unsafe { env.CreateCoreWebView2Controller(hwnd, &handler)? };
    let controller = wait(rx, end)?
        .context(UPDATE_RUNTIME)?
        .context(UPDATE_RUNTIME)?;

    let (tx, exited) = mpsc::channel();
    let on_exit = BrowserProcessExitedEventHandler::create(Box::new(move |_, _| {
        let _ = tx.send(());
        Ok(())
    }));
    let mut token = 0;
    let env5 = env.cast::<ICoreWebView2Environment5>();
    let listening = env5
        .as_ref()
        .is_ok_and(|v| unsafe { v.add_BrowserProcessExited(&on_exit, &mut token).is_ok() });
    let result = (|| unsafe {
        controller.SetIsVisible(false)?;
        controller.SetBounds(RECT {
            left: 0,
            top: 0,
            right: 794,
            bottom: 1123,
        })?;
        let view = controller.CoreWebView2()?;
        load_article(&view, articles, end)?;
        print_a4(&env, &view, output, end)
    })();
    unsafe {
        let _ = controller.Close();
    }
    drop(controller);
    // 最后一个控制器关闭后稍候浏览器释放配置目录，便于 TempDir 清理。
    if listening {
        let _ = wait(exited, Instant::now() + Duration::from_secs(2));
    }
    result
}

fn load_article(view: &ICoreWebView2, articles: &Path, end: Instant) -> Result<()> {
    let (tx, rx) = mpsc::channel();
    let start = NavigationStartingEventHandler::create(Box::new(move |_, args| {
        if let Some(args) = args {
            let mut uri = PWSTR::null();
            unsafe {
                args.Uri(&mut uri)?;
                args.SetCancel(take_pwstr(uri) != ARTICLE)?;
            }
        }
        Ok(())
    }));
    let loaded = NavigationCompletedEventHandler::create(Box::new(move |_, args| {
        let mut success = BOOL::default();
        let ok =
            args.is_some_and(|a| unsafe { a.IsSuccess(&mut success).is_ok() && success.as_bool() });
        let _ = tx.send(ok);
        Ok(())
    }));
    unsafe {
        let settings = view.Settings()?;
        settings.SetIsScriptEnabled(false)?;
        settings.SetAreDefaultScriptDialogsEnabled(false)?;
        settings.SetIsWebMessageEnabled(false)?;
        settings.SetAreHostObjectsAllowed(false)?;
        view.cast::<ICoreWebView2_3>()
            .context(UPDATE_RUNTIME)?
            .SetVirtualHostNameToFolderMapping(
                w!("sip-pdf.invalid"),
                &HSTRING::from(articles),
                COREWEBVIEW2_HOST_RESOURCE_ACCESS_KIND_DENY,
            )?;
        let mut token = 0;
        view.add_NavigationStarting(&start, &mut token)?;
        view.add_NavigationCompleted(&loaded, &mut token)?;
        view.Navigate(&HSTRING::from(ARTICLE))?;
    }
    ensure!(wait(rx, end)?, "无法载入待导出的文章");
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
