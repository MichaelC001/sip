/**
 * [INPUT]: 由调用方指定视口、脚本权限和配置目录。默认创建独立临时资料。
 * [OUTPUT]: 在 STA 内提供限时导航、页面求值、文件夹映射和 WebView2 宿主。
 * [POS]: Windows PDF、正文读取和分镜渲染共用消息循环。回调不跨线程传递 COM 对象。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
use anyhow::{Context, Result, anyhow, ensure};
use std::{
    path::{Path, PathBuf},
    sync::mpsc::{self, Receiver, TryRecvError},
    time::{Duration, Instant},
};
use webview2_com::{
    BrowserProcessExitedEventHandler, CoreWebView2EnvironmentOptions,
    CreateCoreWebView2ControllerCompletedHandler, CreateCoreWebView2EnvironmentCompletedHandler,
    DownloadStartingEventHandler, ExecuteScriptCompletedHandler,
    Microsoft::Web::WebView2::Win32::{
        COREWEBVIEW2_HOST_RESOURCE_ACCESS_KIND_DENY, COREWEBVIEW2_PERMISSION_STATE_DENY,
        CreateCoreWebView2EnvironmentWithOptions, ICoreWebView2, ICoreWebView2_3, ICoreWebView2_4,
        ICoreWebView2_8, ICoreWebView2Environment, ICoreWebView2Environment5,
        ICoreWebView2EnvironmentOptions,
    },
    NavigationCompletedEventHandler, NavigationStartingEventHandler,
    NewWindowRequestedEventHandler, PermissionRequestedEventHandler, take_pwstr,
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

pub(crate) const UPDATE_RUNTIME: &str =
    "无法启动渲染器，请安装或更新 Microsoft Edge WebView2 运行时后重试";

pub(crate) struct Config {
    pub width: i32,
    pub height: i32,
    pub paint: bool,
    pub allow_script: bool,
    pub profile: Option<PathBuf>,
    pub arguments: Option<String>,
}

impl Config {
    pub fn isolated(width: i32, height: i32) -> Self {
        Self {
            width,
            height,
            paint: false,
            allow_script: false,
            profile: None,
            arguments: None,
        }
    }
}

pub(crate) struct Page<'a> {
    pub env: &'a ICoreWebView2Environment,
    pub view: &'a ICoreWebView2,
}

pub(crate) fn on_sta<T: Send>(
    config: Config,
    end: Instant,
    work: impl FnOnce(Page) -> Result<T> + Send,
) -> Result<T> {
    std::thread::scope(|scope| {
        std::thread::Builder::new()
            .name("sip-webview2".into())
            .spawn_scoped(scope, move || {
                let temp = if config.profile.is_none() {
                    Some(tempfile::tempdir()?)
                } else {
                    None
                };
                let path = config
                    .profile
                    .as_deref()
                    .or_else(|| temp.as_ref().map(|d| d.path()))
                    .context("缺少渲染目录")?;
                unsafe { CoInitializeEx(None, COINIT_APARTMENTTHREADED).ok()? };
                let result = window(&config, path, end, work);
                unsafe { CoUninitialize() };
                result
            })?
            .join()
            .map_err(|_| anyhow!("离屏渲染线程中断"))?
    })
}

// WebView2 回调由创建它的 STA 分发。定时器在消息队列空闲时仍能唤醒超时检查。
pub(crate) fn wait<T>(rx: Receiver<T>, end: Instant) -> Result<T> {
    loop {
        match rx.try_recv() {
            Ok(value) => return Ok(value),
            Err(TryRecvError::Disconnected) => return Err(anyhow!("WebView2已退出")),
            Err(TryRecvError::Empty) => {}
        }
        ensure!(
            Instant::now() < end,
            "载入页面超时，请检查网络或图片加载后重试"
        );
        dispatch()?;
    }
}

fn dispatch() -> Result<()> {
    let mut msg = MSG::default();
    unsafe {
        ensure!(GetMessageW(&mut msg, None, 0, 0).0 > 0, "离屏窗口已关闭");
        let _ = TranslateMessage(&msg);
        DispatchMessageW(&msg);
    }
    Ok(())
}

pub(crate) fn pump_until(deadline: Instant) -> Result<()> {
    while Instant::now() < deadline {
        dispatch()?;
    }
    Ok(())
}

fn window<T>(
    config: &Config,
    profile: &Path,
    end: Instant,
    work: impl FnOnce(Page) -> Result<T>,
) -> Result<T> {
    unsafe {
        let hwnd = CreateWindowExW(
            WINDOW_EX_STYLE::default(),
            w!("STATIC"),
            w!("Sip"),
            WS_POPUP,
            0,
            0,
            config.width,
            config.height,
            None,
            None,
            None,
            None,
        )?;
        let timer = SetTimer(None, 0, 150, None);
        let result = if timer == 0 {
            Err(anyhow!("无法启动离屏计时器"))
        } else {
            let result = session(hwnd, profile, config, end, work);
            let _ = KillTimer(None, timer);
            result
        };
        let _ = DestroyWindow(hwnd);
        result
    }
}

fn session<T>(
    hwnd: HWND,
    profile: &Path,
    config: &Config,
    end: Instant,
    work: impl FnOnce(Page) -> Result<T>,
) -> Result<T> {
    let (tx, rx) = mpsc::channel();
    let handler =
        CreateCoreWebView2EnvironmentCompletedHandler::create(Box::new(move |hr, env| {
            let _ = tx.send(hr.map(|_| env));
            Ok(())
        }));
    let options = CoreWebView2EnvironmentOptions::default();
    if let Some(args) = &config.arguments {
        unsafe {
            options.set_additional_browser_arguments(args.clone());
        }
    }
    let options: ICoreWebView2EnvironmentOptions = options.into();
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
    let listening = config.profile.is_none()
        && env5
            .as_ref()
            .is_ok_and(|v| unsafe { v.add_BrowserProcessExited(&on_exit, &mut token).is_ok() });
    let result = (|| unsafe {
        // 父窗口始终隐藏。只有逐帧合成需要浏览器保持绘制。
        controller.SetIsVisible(config.paint)?;
        controller.SetBounds(RECT {
            left: 0,
            top: 0,
            right: config.width,
            bottom: config.height,
        })?;
        let view = controller.CoreWebView2()?;
        let page = Page {
            env: &env,
            view: &view,
        };
        page.restrict(config.allow_script)?;
        work(page)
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

impl Page<'_> {
    fn restrict(&self, script: bool) -> Result<()> {
        let popup = NewWindowRequestedEventHandler::create(Box::new(|_, args| {
            if let Some(a) = args {
                unsafe {
                    a.SetHandled(true)?;
                }
            }
            Ok(())
        }));
        let download = DownloadStartingEventHandler::create(Box::new(|_, args| {
            if let Some(a) = args {
                unsafe {
                    a.SetCancel(true)?;
                }
            }
            Ok(())
        }));
        let permission = PermissionRequestedEventHandler::create(Box::new(|_, args| {
            if let Some(a) = args {
                unsafe {
                    a.SetState(COREWEBVIEW2_PERMISSION_STATE_DENY)?;
                }
            }
            Ok(())
        }));
        unsafe {
            let settings = self.view.Settings()?;
            settings.SetIsScriptEnabled(script)?;
            settings.SetAreDefaultScriptDialogsEnabled(false)?;
            settings.SetIsWebMessageEnabled(false)?;
            settings.SetAreHostObjectsAllowed(false)?;
            let mut token = 0;
            self.view.add_NewWindowRequested(&popup, &mut token)?;
            self.view.add_PermissionRequested(&permission, &mut token)?;
            self.view
                .cast::<ICoreWebView2_4>()
                .context(UPDATE_RUNTIME)?
                .add_DownloadStarting(&download, &mut token)?;
            if let Ok(audio) = self.view.cast::<ICoreWebView2_8>() {
                audio.SetIsMuted(true)?;
            }
        }
        Ok(())
    }

    pub fn load_local(&self, folder: &Path, name: &str, end: Instant) -> Result<()> {
        unsafe {
            self.view
                .cast::<ICoreWebView2_3>()
                .context(UPDATE_RUNTIME)?
                .SetVirtualHostNameToFolderMapping(
                    w!("sip-document.invalid"),
                    &HSTRING::from(folder),
                    COREWEBVIEW2_HOST_RESOURCE_ACCESS_KIND_DENY,
                )?;
        }
        let url = format!("https://sip-document.invalid/{name}");
        let allowed = url.clone();
        self.navigate(&url, move |to| to == allowed, end)
    }

    pub fn navigate(
        &self,
        url: &str,
        allowed: impl Fn(&str) -> bool + 'static,
        end: Instant,
    ) -> Result<()> {
        let (tx, rx) = mpsc::channel();
        let start = NavigationStartingEventHandler::create(Box::new(move |_, args| {
            if let Some(args) = args {
                let mut uri = PWSTR::null();
                unsafe {
                    args.Uri(&mut uri)?;
                    args.SetCancel(!allowed(&take_pwstr(uri)))?;
                }
            }
            Ok(())
        }));
        let loaded = NavigationCompletedEventHandler::create(Box::new(move |_, args| {
            let mut success = BOOL::default();
            let ok = args
                .is_some_and(|a| unsafe { a.IsSuccess(&mut success).is_ok() && success.as_bool() });
            let _ = tx.send(ok);
            Ok(())
        }));
        unsafe {
            let mut token = 0;
            self.view.add_NavigationStarting(&start, &mut token)?;
            self.view.add_NavigationCompleted(&loaded, &mut token)?;
            self.view.Navigate(&HSTRING::from(url))?;
        }
        ensure!(wait(rx, end)?, "无法载入页面");
        Ok(())
    }

    pub fn eval(&self, js: &str, end: Instant) -> Result<serde_json::Value> {
        let (tx, rx) = mpsc::channel();
        let handler = ExecuteScriptCompletedHandler::create(Box::new(move |hr, json| {
            let _ = tx.send(hr.map(|_| json));
            Ok(())
        }));
        unsafe {
            self.view.ExecuteScript(&HSTRING::from(js), &handler)?;
        }
        Ok(serde_json::from_str(&wait(rx, end)??)?)
    }
}
