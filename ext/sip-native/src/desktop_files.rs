/**
 * [INPUT]: 旧版拖放可带 /C:/ 盘符前缀。接收应用内绝对路径、拖入的 file URL 和订阅根目录。
 * [OUTPUT]: 按系统下载位置解析导出目录。为 Kindle 列出可移动卷。提供跨平台文件名和防覆盖复制。双向转换路径与 URL，在文件管理器中定位文件，将本地文章送入系统回收站。
 * [POS]: 从文章删除路由验证文件与记录的一致性。统一桌面文件边界。只对校验过的订阅文件执行回收，失败时不调用永久删除。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
use anyhow::{Context, Result, ensure};
use std::{
    fs,
    path::{Path, PathBuf},
};

// 不扫描网络盘和系统盘。Windows 根路径需带反斜杠，避免把盘符解释为当前目录。
#[cfg(windows)]
pub(crate) fn kindle_roots() -> Vec<PathBuf> {
    use windows::Win32::{
        Storage::FileSystem::{GetDriveTypeW, GetLogicalDrives},
        System::WindowsProgramming::DRIVE_REMOVABLE,
    };
    use windows::core::HSTRING;
    let mask = unsafe { GetLogicalDrives() };
    drive_paths(mask)
        .filter(|root| unsafe { GetDriveTypeW(&HSTRING::from(root.as_path())) == DRIVE_REMOVABLE })
        .collect()
}

#[cfg(any(windows, test))]
fn drive_paths(mask: u32) -> impl Iterator<Item = PathBuf> {
    (b'A'..=b'Z')
        .filter(move |c| mask & (1u32 << (c - b'A')) != 0)
        .map(|c| PathBuf::from(format!("{}:\\", c as char)))
}

#[cfg(not(windows))]
pub(crate) fn kindle_roots() -> Vec<PathBuf> {
    #[cfg(target_os = "macos")]
    let bases = vec![PathBuf::from("/Volumes")];
    #[cfg(not(target_os = "macos"))]
    let bases = {
        let Some(user) = std::env::var_os("USER") else {
            return vec![];
        };
        if user.is_empty() || Path::new(&user).file_name() != Some(user.as_os_str()) {
            return vec![];
        }
        vec![
            Path::new("/run/media").join(&user),
            Path::new("/media").join(&user),
        ]
    };
    bases
        .into_iter()
        .filter_map(|base| fs::read_dir(base).ok())
        .flatten()
        .flatten()
        .filter(|entry| entry.file_type().is_ok_and(|t| t.is_dir()))
        .map(|entry| entry.path())
        .collect()
}

pub(crate) fn local_path(raw: &str) -> Result<PathBuf> {
    let raw = raw.trim();
    ensure!(!raw.is_empty(), "缺少本地文件路径");
    if raw
        .get(..5)
        .is_some_and(|s| s.eq_ignore_ascii_case("file:"))
    {
        return reqwest::Url::parse(raw)?
            .to_file_path()
            .ok()
            .context("无法识别本地文件地址");
    }
    // 旧版客户端将 file:///C:/... 解码为 /C:/...。只剥离盘符前多余的一层。
    #[cfg(windows)]
    let raw = match raw.as_bytes() {
        [b'/' | b'\\', drive, b':', b'/' | b'\\', ..] if drive.is_ascii_alphabetic() => &raw[1..],
        _ => raw,
    };
    // 原生路径中的 #、% 和 ? 是文件名字符。只对 URL 解码一次。
    #[cfg(windows)]
    let normalized;
    #[cfg(windows)]
    let raw = if raw.starts_with("~\\") || raw.starts_with("~/") {
        normalized = raw.replace('\\', "/");
        normalized.as_str()
    } else {
        raw
    };
    if let Some(rest) = raw.strip_prefix("~/") {
        #[cfg(windows)]
        if rest == "Downloads" || rest.starts_with("Downloads/") {
            if let Some(dir) = dirs::download_dir() {
                return Ok(dir.join(rest.strip_prefix("Downloads/").unwrap_or("")));
            }
        }
        return Ok(dirs::home_dir().context("无法定位用户文件夹")?.join(rest));
    }
    Ok(PathBuf::from(raw))
}

// 设置面板和实际保存必须指向同一位置。Windows 的下载目录可以迁移到其他卷。
pub(crate) fn export_folder(raw: &str, default_subdir: &str) -> Result<PathBuf> {
    let folder = if raw.trim().is_empty() {
        let mut path = dirs::download_dir()
            .or_else(|| dirs::home_dir().map(|home| home.join("Downloads")))
            .context("未找到下载目录，请选择保存位置")?;
        if !default_subdir.is_empty() {
            path.push(default_subdir);
        }
        path
    } else {
        local_path(raw)?
    };
    ensure!(
        folder.is_absolute(),
        "请浏览并选择保存位置，或输入完整的文件夹路径"
    );
    Ok(folder)
}

pub(crate) fn file_url(path: &Path) -> String {
    reqwest::Url::from_file_path(path)
        .map(|url| url.to_string())
        .unwrap_or_else(|_| path.to_string_lossy().into_owned())
}

pub(crate) fn safe_stem(title: &str, fallback: &str, limit: usize) -> String {
    let clean = |s: &str| {
        let value: String = s
            .chars()
            .map(|c| match c {
                '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|' => ' ',
                _ if c.is_control() => ' ',
                _ => c,
            })
            .collect();
        let value = value.split_whitespace().collect::<Vec<_>>().join(" ");
        let value = value.trim_matches(['.', ' ']);
        let end = value
            .char_indices()
            .take(limit)
            .take_while(|(i, c)| i + c.len_utf8() <= 220)
            .last()
            .map_or(0, |(i, c)| i + c.len_utf8());
        value[..end].trim_end_matches(['.', ' ']).to_owned()
    };
    let mut stem = clean(title);
    if stem.is_empty() {
        stem = clean(fallback);
    }
    if stem.is_empty() {
        stem = "Sip".into();
    }
    #[cfg(windows)]
    if windows_device_name(&stem) {
        stem.insert(0, '_');
    }
    stem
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

// 保存过程中不暴露未写完的文件。即使同时导出相同标题也不覆盖已有文件。
pub(crate) fn copy_named(src: &Path, dir: &Path, base: &str, ext: &str) -> Result<PathBuf> {
    save_named(fs::File::open(src)?, dir, base, ext)
}

pub(crate) fn save_named(
    mut source: impl std::io::Read,
    dir: &Path,
    base: &str,
    ext: &str,
) -> Result<PathBuf> {
    fs::create_dir_all(dir).context("无法创建下载文件夹")?;
    let mut staged = tempfile::NamedTempFile::new_in(dir)?;
    std::io::copy(&mut source, &mut staged)?;
    for n in 1..=10_000 {
        let name = if n == 1 {
            format!("{base}.{ext}")
        } else {
            format!("{base} ({n}).{ext}")
        };
        let target = dir.join(name);
        match staged.persist_noclobber(&target) {
            Ok(_) => return Ok(target),
            Err(e) if e.error.kind() == std::io::ErrorKind::AlreadyExists => staged = e.file,
            Err(e) => return Err(e.error.into()),
        }
    }
    anyhow::bail!("同名文件过多，请整理下载文件夹")
}

pub(crate) fn reveal(path: &Path) -> Result<()> {
    ensure!(path.is_absolute(), "请选择本机文件或目录");
    let is_file = path.is_file();
    let target = if is_file || path.is_dir() {
        path
    } else {
        path.parent()
            .filter(|p| p.is_dir())
            .context("要显示的文件夹不存在")?
    };
    #[cfg(target_os = "macos")]
    {
        let mut cmd = std::process::Command::new("/usr/bin/open");
        if is_file {
            cmd.arg("-R");
        }
        cmd.arg(target).spawn().context("无法打开访达")?;
    }
    #[cfg(windows)]
    if is_file {
        in_shell(target, |path| unsafe {
            use windows::Win32::{
                System::Com::CoTaskMemFree,
                UI::Shell::{SHOpenFolderAndSelectItems, SHParseDisplayName},
            };
            let mut id = std::ptr::null_mut();
            SHParseDisplayName(&path, None, &mut id, 0, None)?;
            let result = SHOpenFolderAndSelectItems(id, None, 0);
            CoTaskMemFree(Some(id.cast()));
            result
        })
        .context("无法在资源管理器中定位文件")?;
    } else {
        std::process::Command::new("explorer.exe")
            .arg(target)
            .spawn()
            .context("无法打开资源管理器")?;
    }
    #[cfg(not(any(target_os = "macos", windows)))]
    {
        let dir = if is_file {
            path.parent().context("缺少文件所在目录")?
        } else {
            target
        };
        std::process::Command::new("xdg-open")
            .arg(dir)
            .spawn()
            .context("无法打开文件夹")?;
    }
    Ok(())
}

// 订阅库传入的是规范化路径。Windows Shell 需要普通盘符或 UNC，不接受扩展路径前缀。
#[cfg(windows)]
fn in_shell(
    path: &Path,
    action: fn(windows::core::HSTRING) -> windows::core::Result<()>,
) -> Result<()> {
    use windows::Win32::System::Com::{COINIT_APARTMENTTHREADED, CoInitializeEx, CoUninitialize};
    let path = path.to_str().context("文件路径无法显示")?;
    let normal = if let Some(share) = path.strip_prefix(r"\\?\UNC\") {
        format!(r"\\{share}")
    } else {
        path.strip_prefix(r"\\?\").unwrap_or(path).to_owned()
    };
    // 避免与当前 UI 或异步工作线程的 COM 模型冲突。
    std::thread::Builder::new()
        .name("sip-shell-files".into())
        .spawn(move || unsafe {
            CoInitializeEx(None, COINIT_APARTMENTTHREADED).ok()?;
            let result = action(windows::core::HSTRING::from(normal.as_str()));
            CoUninitialize();
            result
        })?
        .join()
        .map_err(|_| anyhow::anyhow!("系统文件操作中断"))??;
    Ok(())
}

pub(crate) fn trash_article(path: &Path, roots: &[PathBuf]) -> Result<()> {
    let info = fs::symlink_metadata(path).context("找不到本地文章，未移除列表记录")?;
    ensure!(info.is_file(), "只支持回收普通文件");
    let absolute = path.canonicalize()?;
    let ext = absolute
        .extension()
        .and_then(|v| v.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    ensure!(
        matches!(ext.as_str(), "md" | "markdown" | "txt"),
        "只支持回收本地文章"
    );
    ensure!(
        roots.iter().any(|root| absolute.starts_with(root)),
        "文件已离开订阅目录"
    );
    recycle(&absolute)?;
    ensure!(!absolute.try_exists()?, "文件未移入回收站，已保留列表记录");
    Ok(())
}

#[cfg(target_os = "macos")]
fn recycle(path: &Path) -> Result<()> {
    ensure!(
        crate::wk_cookies::trash_file_at_path(path),
        "移入废纸篓失败，已保留列表记录"
    );
    Ok(())
}

#[cfg(windows)]
fn recycle(path: &Path) -> Result<()> {
    use windows::Win32::{
        Storage::FileSystem::GetDriveTypeW, System::WindowsProgramming::DRIVE_FIXED,
    };
    use windows::Win32::{
        System::Com::{CLSCTX_INPROC_SERVER, CoCreateInstance},
        UI::Shell::{
            FOF_ALLOWUNDO, FOF_NO_UI, FOF_WANTNUKEWARNING, FOFX_EARLYFAILURE, FOFX_RECYCLEONDELETE,
            FileOperation, IFileOperation, IShellItem, SHCreateItemFromParsingName,
        },
    };
    let drive = match path.components().next() {
        Some(std::path::Component::Prefix(p)) => match p.kind() {
            std::path::Prefix::Disk(d) | std::path::Prefix::VerbatimDisk(d) => Some(d),
            _ => None,
        },
        _ => None,
    }
    .context("网络位置不支持本机回收站，请选择「仅从列表移除」")?;
    let root = windows::core::HSTRING::from(format!("{}:\\", drive as char));
    ensure!(
        unsafe { GetDriveTypeW(&root) } == DRIVE_FIXED,
        "请只回收本地硬盘上的文章，其他位置可选择「仅从列表移除」"
    );
    in_shell(path, |path| unsafe {
        let op: IFileOperation = CoCreateInstance(&FileOperation, None, CLSCTX_INPROC_SERVER)?;
        op.SetOperationFlags(
            FOFX_RECYCLEONDELETE
                | FOF_ALLOWUNDO
                | FOF_WANTNUKEWARNING
                | FOF_NO_UI
                | FOFX_EARLYFAILURE,
        )?;
        let item: IShellItem = SHCreateItemFromParsingName(&path, None)?;
        op.DeleteItem(&item, None)?;
        op.PerformOperations()?;
        if op.GetAnyOperationsAborted()?.as_bool() {
            return Err(windows::core::Error::from_hresult(
                windows::Win32::Foundation::E_ABORT,
            ));
        }
        Ok(())
    })
    .context("无法移入回收站，已保留列表记录。也可以选择「仅从列表移除」")
}

#[cfg(not(any(target_os = "macos", windows)))]
fn recycle(path: &Path) -> Result<()> {
    let result = std::process::Command::new("gio")
        .arg("trash")
        .arg("--")
        .arg(path)
        .status()
        .context("系统回收站不可用，可选择「仅从列表移除」")?;
    ensure!(result.success(), "无法移入回收站，已保留列表记录");
    Ok(())
}

#[cfg(test)]
mod tests {
    #[test]
    fn windows_desktop_keeps_trailing_slash_for_drive_roots() {
        assert_eq!(super::drive_paths(0).count(), 0);
        assert_eq!(
            super::drive_paths(1 | 8 | (1 << 25) | (1 << 31)).collect::<Vec<_>>(),
            ["A:\\", "D:\\", "Z:\\"].map(std::path::PathBuf::from)
        );
    }
    use super::*;

    #[test]
    fn recognizes_windows_reserved_stems_even_with_extensions() {
        for name in ["cOn", "LPT1.txt", "com²", "NUL .txt", "AUX"] {
            assert!(windows_device_name(name));
        }
        for name in ["Content", "COM10", "LPT", "Computer", "AUX 文件"] {
            assert!(!windows_device_name(name));
        }
    }

    #[test]
    fn export_location_matches_the_folder_opened_from_settings() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let path = dir.path().join("新建 目录 #1");
        assert_eq!(export_folder(&file_url(&path), "Sip卡片")?, path);
        assert!(export_folder("..", "").is_err());
        #[cfg(windows)]
        {
            assert_eq!(export_folder("", "")?, local_path("~/Downloads")?);
            assert_eq!(
                export_folder("", "Sip卡片")?,
                local_path(r"~\Downloads\Sip卡片")?
            );
            assert_eq!(safe_stem("CON.", "卡片", 48), "_CON");
        }
        Ok(())
    }

    #[test]
    fn same_title_preserves_old_download() -> Result<()> {
        let tmp = tempfile::tempdir()?;
        let source = tmp.path().join("sample.avi");
        fs::write(&source, "new")?;
        let dest = tmp.path().join("Downloads");
        let first = copy_named(&source, &dest, "重复", "mp4")?;
        fs::write(&first, "old")?;
        let next = copy_named(&source, &dest, "重复", "mp4")?;
        assert_eq!(fs::read_to_string(first)?, "old");
        assert_eq!(next, dest.join("重复 (2).mp4"));
        assert_eq!(fs::read_to_string(next)?, "new");
        assert!(safe_stem(&"🎬".repeat(80), "Sip", 80).len() <= 220);
        Ok(())
    }

    #[test]
    fn file_urls_round_trip_without_decoding_raw_paths() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let path = dir.path().join("中文 #100%20 & 语音.wav");
        let url = file_url(&path);
        assert!(url.starts_with("file:///"));
        assert!(url.contains("%23") && url.contains("%2520"));
        assert_eq!(local_path(&(url + "?v=2#end"))?, path);
        assert_eq!(local_path(path.to_str().unwrap())?, path);
        Ok(())
    }

    #[test]
    fn rejects_outside_paths_and_non_articles_before_any_file_operation() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let file = dir.path().join("保留.md");
        fs::write(&file, "keep")?;
        assert!(trash_article(&file, &[dir.path().join("another")]).is_err());
        assert_eq!(fs::read_to_string(&file)?, "keep");
        let other = dir.path().join("不可删除.pdf");
        fs::write(&other, "keep")?;
        assert!(trash_article(&other, &[dir.path().canonicalize()?]).is_err());
        assert!(other.exists());
        #[cfg(unix)]
        {
            let alias = dir.path().join("链接.md");
            std::os::unix::fs::symlink(&file, &alias)?;
            assert!(trash_article(&alias, &[dir.path().canonicalize()?]).is_err());
            assert!(file.exists());
        }
        Ok(())
    }

    fn track_article(dir: &Path, file: &Path) -> Result<String> {
        use crate::{rss_db::RssArticle, state::SipState};
        let state = SipState::global()?;
        let mut db = state.rss_db.lock();
        let folder = dir.to_str().unwrap();
        let source = db.upsert_obsidian_source("回收测试", folder, folder, true, "readonly")?;
        let id = format!("test-trash-{}", source.id);
        db.upsert_articles(&[RssArticle {
            id: id.clone(),
            source_id: source.id,
            origin: "obsidian".into(),
            title: "临时文件".into(),
            ..Default::default()
        }])?;
        db.upsert_article_meta(&id, file.to_str(), None, None, None, None, None)?;
        Ok(id)
    }

    fn delete_article(id: &str, trash: bool) -> Result<serde_json::Value> {
        let payload = serde_json::json!({"id": id, "trashFile": trash});
        let reply = crate::router::dispatch("/article/delete", &payload.to_string())?;
        Ok(serde_json::from_str(&reply)?)
    }

    #[test]
    fn failed_trash_keeps_the_source_and_list_entry() -> Result<()> {
        let tmp = tempfile::tempdir()?;
        let folder = tmp.path().join("订阅");
        fs::create_dir(&folder)?;
        let doc = tmp.path().join("目录外.md");
        fs::write(&doc, "keep me")?;
        let id = track_article(&folder, &doc)?;
        let state = crate::state::SipState::global()?;
        let reason = delete_article(&id, true).unwrap_err();
        assert!(reason.to_string().contains("离开订阅目录"), "{reason}");
        assert!(state.rss_read().get_article(&id)?.is_some());
        assert_eq!(fs::read_to_string(&doc)?, "keep me");
        let reply = delete_article(&id, false)?;
        assert_eq!(reply["trashedFile"], false);
        assert!(state.rss_read().get_article(&id)?.is_none());
        assert_eq!(fs::read_to_string(&doc)?, "keep me");
        Ok(())
    }

    #[cfg(any(target_os = "linux", windows))]
    fn move_fixture_to_trash(dir: &Path, doc: &Path) -> Result<()> {
        fs::write(doc, "synthetic test")?;
        let id = track_article(dir, doc)?;
        let reply = delete_article(&id, true)?;
        assert_eq!(reply["trashedFile"], true);
        assert_eq!(reply["deleted"], true);
        assert!(!doc.try_exists()?);
        assert!(
            crate::state::SipState::global()?
                .rss_read()
                .get_article(&id)?
                .is_none()
        );
        Ok(())
    }

    #[cfg(target_os = "linux")]
    #[test]
    #[ignore = "在 Linux 构建机的临时 XDG 数据目录核对回收文件和还原信息"]
    fn linux_trash_retains_the_file_and_recovery_info() -> Result<()> {
        let root = PathBuf::from(std::env::var("RUNNER_TEMP")?).join("sip-trash-test");
        assert_eq!(
            std::env::var_os("XDG_DATA_HOME").as_deref(),
            Some(root.as_os_str())
        );
        fs::create_dir_all(&root)?;
        let dir = tempfile::tempdir_in(&root)?;
        let doc = dir.path().join("Sip 回收测试 #1.md");
        move_fixture_to_trash(dir.path(), &doc)?;
        let name = doc.file_name().unwrap();
        let saved = root.join("Trash/files").join(name);
        assert_eq!(fs::read_to_string(&saved)?, "synthetic test");
        let info = root
            .join("Trash/info")
            .join(name)
            .with_extension("md.trashinfo");
        let metadata = fs::read_to_string(info)?;
        let original = metadata
            .lines()
            .find_map(|line| line.strip_prefix("Path="))
            .unwrap();
        assert_eq!(local_path(&format!("file://{original}"))?, doc);
        fs::rename(saved, &doc)?;
        assert_eq!(fs::read_to_string(&doc)?, "synthetic test");
        Ok(())
    }

    #[cfg(windows)]
    #[test]
    fn drive_letters_and_unc_round_trip() -> Result<()> {
        assert_eq!(
            local_path("file:///D:/book%20s/a%23b.pdf")?,
            Path::new(r"D:\book s\a#b.pdf")
        );
        assert_eq!(
            local_path("file://server/share/book%20one.epub")?,
            Path::new(r"\\server\share\book one.epub")
        );
        assert_eq!(
            file_url(Path::new(r"D:\book s\a#b.pdf")),
            "file:///D:/book%20s/a%23b.pdf"
        );
        Ok(())
    }

    #[cfg(windows)]
    #[test]
    #[ignore = "在 Windows 的隔离构建机核对回收站数字"]
    fn windows_desktop_recycles_fixture() -> Result<()> {
        use windows::{
            Win32::UI::Shell::{SHQUERYRBINFO, SHQueryRecycleBinW},
            core::PCWSTR,
        };
        fn items() -> Result<i64> {
            let mut info = SHQUERYRBINFO {
                cbSize: size_of::<SHQUERYRBINFO>() as u32,
                ..Default::default()
            };
            unsafe { SHQueryRecycleBinW(PCWSTR::null(), &mut info)? };
            Ok(info.i64NumItems)
        }
        let tmp = tempfile::tempdir_in(dirs::data_local_dir().unwrap())?;
        let doc = tmp.path().join("Sip 回收测试 #1.md");
        let before = items()?;
        move_fixture_to_trash(tmp.path(), &doc)?;
        assert!(items()? > before, "回收站内未检测到样本");
        Ok(())
    }
}
