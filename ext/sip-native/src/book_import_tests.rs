//! [INPUT]: WebView2 装载随包的书页样式。独立数据库、临时文件、原生书籍服务。
//! [OUTPUT]: 验证六种版面中书页边缘可达。覆盖路径解析、格式、拖放入库与失效路径恢复。
//! [POS]: book_import 的跨平台回归测试。不接触用户的书库。
//! [PROTOCOL]: Update this header on change, then check AGENTS.md
use super::*;
#[cfg(windows)]
#[test]
fn windows_desktop_dropped_book_paths() {
    let raw = r"D:\笔记 #100%20\测试.pdf";
    assert_eq!(resolve_dropped_book_path(raw).unwrap(), Path::new(raw));
    let url = "file://localhost/D:/Book%20s/100%25%23.epub?session=1";
    assert_eq!(
        resolve_dropped_book_path(url).unwrap(),
        Path::new(r"D:\Book s\100%#.epub")
    );
}

#[cfg(not(windows))]
#[test]
fn resolve_dropped_path_handles_localhost_and_percent_encoding() {
    let p = resolve_dropped_book_path(
        "file://localhost/Users/joe/Downloads/Impro%20-%20Keith%20Johnstone.pdf",
    )
    .unwrap();
    assert_eq!(
        p.to_string_lossy(),
        "/Users/joe/Downloads/Impro - Keith Johnstone.pdf"
    );

    let p2 = resolve_dropped_book_path(
        "file:///Users/joe/Downloads/Impro%20-%20Keith%20Johnstone.epub?foo=1",
    )
    .unwrap();
    assert_eq!(
        p2.to_string_lossy(),
        "/Users/joe/Downloads/Impro - Keith Johnstone.epub"
    );
}

#[test]
fn magic_bytes_detect_pdf_and_epub_without_extension() {
    assert_eq!(detect_book_format_from_bytes(b"%PDF-1.4\n..."), Some("pdf"));
    let mut fake_epub = b"PK\x03\x04\x14\x00\x00\x00mimetypeapplication/epub+zip".to_vec();
    fake_epub.extend_from_slice(b"extra");
    assert_eq!(detect_book_format_from_bytes(&fake_epub), Some("epub"));
    assert_eq!(detect_book_format_from_bytes(b"random text"), None);
}

#[test]
fn transient_wechat_cache_forces_copy_not_link() {
    assert!(is_transient_app_cache_path(Path::new(
        "/Users/joe/Library/Containers/com.tencent.xinWeChat/Data/Library/Application Support/com.tencent.xinWeChat/2.0/Message/MessageTemp/abc/File/Impro.pdf"
    )));
    assert!(!is_transient_app_cache_path(Path::new(
        "/Users/joe/Downloads/Impro - Keith Johnstone.pdf"
    )));
}

fn distinct_epub() -> Vec<u8> {
    // 使用可打开的样书，修改 ZIP 尾注，使内容摘要区别于自动入库的内置副本。
    let mut bytes = include_bytes!("../assets/starter-books/11.epub").to_vec();
    let pos = bytes.windows(4).rposition(|v| v == b"PK\x05\x06").unwrap() + 20;
    bytes.truncate(pos);
    let comment = b"sip drag";
    bytes.extend_from_slice(&(comment.len() as u16).to_le_bytes());
    bytes.extend_from_slice(comment);
    bytes
}

fn delivered(state: &SipState, book: &BookItem) -> Result<Vec<u8>> {
    let url = state.book_server.book_url(&book.id);
    state.rt.block_on(async {
        let client = reqwest::Client::builder()
            .no_proxy()
            .timeout(std::time::Duration::from_secs(10))
            .build()?;
        Ok(client
            .get(url)
            .send()
            .await?
            .error_for_status()?
            .bytes()
            .await?
            .to_vec())
    })
}

fn drop_path(state: &SipState, path: &Path, link: bool) -> Result<BookItem> {
    let url = reqwest::Url::from_file_path(path).unwrap();
    let reply = import_book_from_path(state, url.as_str(), link)?;
    Ok(serde_json::from_value(reply["book"].clone())?)
}

#[test]
fn book_drop_all_extensions_and_special_characters() -> Result<()> {
    let temp = tempfile::tempdir()?;
    let state = crate::test_state::make_test_state(&temp.path().join("library"));
    let before = state.book_db.lock().list_books()?.len();
    let folder = temp.path().join("中文 + #100%20 O'Brien");
    std::fs::create_dir_all(&folder)?;
    for ext in [
        "EPUB", "PDF", "mobi", "azw", "azw3", "fb2", "fbz", "cbz", "md", "markdown", "txt", "html",
        "htm",
    ] {
        let name = format!("关于 #4 + 20%20 {ext}.{ext}");
        let sample = match ext {
            "EPUB" => distinct_epub(),
            "PDF" => b"%PDF-1.7\n%%EOF\n".to_vec(),
            _ => format!("测试文件 {ext}\n").into_bytes(),
        };
        let path = folder.join(&name);
        std::fs::write(&path, &sample)?;
        let item = drop_path(&state, &path, true)?;
        assert_eq!(item.format, supported_book_format(ext).unwrap());
        assert!(!item.linked_only);
        assert_ne!(Path::new(&item.file_path), path);
        let raw = import_book_from_path(&state, path.to_str().unwrap(), false)?;
        assert_eq!(raw["book"]["id"], item.id);
        std::fs::remove_file(path)?;
        assert_eq!(delivered(&state, &item)?, sample);
    }
    assert_eq!(state.book_db.lock().list_books()?.len(), before + 13);
    Ok(())
}

#[test]
fn book_drop_restores_existing_progress_and_bookmarks() -> Result<()> {
    let temp = tempfile::tempdir()?;
    let state = crate::test_state::make_test_state(&temp.path().join("library"));
    let file = temp.path().join("原件 #1.tmp");
    let pdf = b"%PDF-1.5\n%first\n%%EOF";
    std::fs::write(&file, pdf)?;
    let first = drop_path(&state, &file, true)?;
    assert!(!first.linked_only);
    assert_eq!(first.format, "pdf");
    assert!(first.file_name.ends_with(".pdf"));
    {
        let db = state.book_db.lock();
        db.update_book_progress(&first.id, "chapter-3", 0.6, 6, 10, "第三章", 90)?;
        db.add_bookmark(&crate::book_db::BookBookmark {
            id: "saved".into(),
            book_id: first.id.clone(),
            label: "保留书签".into(),
            cfi: "chapter-3".into(),
            page: 6,
            fraction: 0.6,
            chapter: "第三章".into(),
            created_at: 1,
        })?;
    }
    std::fs::remove_file(&first.file_path)?;
    let moved = temp.path().join("原件已移动.PDF");
    std::fs::rename(&file, &moved)?;
    let restored = drop_path(&state, &moved, false)?;
    assert_eq!(restored.id, first.id);
    assert_eq!(restored.last_page, 6);
    assert_eq!(restored.last_cfi, "chapter-3");
    assert_eq!(
        state.book_db.lock().list_bookmarks(&first.id)?[0].label,
        "保留书签"
    );
    assert_eq!(delivered(&state, &restored)?, pdf);
    // 同名的另一份书不得覆盖刚修复的副本。
    std::fs::write(&moved, b"%PDF-1.5\n%another\n%%EOF")?;
    let other = drop_path(&state, &moved, false)?;
    assert_ne!(other.file_path, restored.file_path);
    assert_eq!(delivered(&state, &restored)?, pdf);
    Ok(())
}

#[test]
fn book_drop_unknown_extension_and_picker_share_detection() -> Result<()> {
    let temp = tempfile::tempdir()?;
    let state = crate::test_state::make_test_state(temp.path());
    let bytes = &distinct_epub();
    let imported = import_book_base64(
        &state,
        &json!({"fileName":"下载.part","base64":B64.encode(bytes)}),
    )?;
    assert_eq!(imported["book"]["format"], "epub");
    let path = temp.path().join("没有后缀");
    std::fs::write(&path, bytes)?;
    assert_eq!(drop_path(&state, &path, false)?.id, imported["book"]["id"]);
    let path = temp.path().join("音频.mp3");
    std::fs::write(&path, b"ID3")?;
    assert!(
        drop_path(&state, &path, false)
            .unwrap_err()
            .to_string()
            .contains("暂不支持")
    );
    assert!(
        drop_path(&state, temp.path(), false)
            .unwrap_err()
            .to_string()
            .contains("文件夹")
    );
    assert!(resolve_dropped_book_path("https://example.com/book.pdf").is_err());
    assert!(
        resolve_dropped_book_path("file:///tmp/%00bad.pdf").is_err()
            || import_book_from_path(&state, "file:///tmp/%00bad.pdf", false).is_err()
    );
    assert!(is_transient_app_cache_path(Path::new(
        r"C:\Users\Joe\AppData\Local\Temp\attachment.pdf"
    )));
    Ok(())
}

#[cfg(windows)]
#[test]
fn book_drop_windows_legacy_drive_and_unc_paths() -> Result<()> {
    for spelling in [
        r"/C:/笔记 #1%20.pdf",
        r"\C:\笔记 #1%20.pdf",
        r"file:///C:/%E7%AC%94%E8%AE%B0%20%231%2520.pdf",
    ] {
        assert_eq!(
            resolve_dropped_book_path(spelling)?,
            Path::new(r"C:\笔记 #1%20.pdf")
        );
    }
    assert_eq!(
        resolve_dropped_book_path("file://server/share/test%20book.epub")?,
        Path::new(r"\\server\share\test book.epub")
    );
    let temp = tempfile::tempdir()?;
    let state = crate::test_state::make_test_state(&temp.path().join("library"));
    let path = temp.path().join("磁盘 #1%20.pdf");
    let data = b"%PDF-1.7\n%%EOF\n";
    std::fs::write(&path, data)?;
    let raw = format!("/{}", path.display().to_string().replace('\\', "/"));
    let result = import_book_from_path(&state, &raw, false)?;
    let book = drop_path(&state, &path, false)?;
    assert_eq!(book.id, result["book"]["id"]);
    assert_eq!(delivered(&state, &book)?, data);
    Ok(())
}

#[test]
fn book_drop_includes_current_reader_styles() {
    assert_eq!(
        include_str!("../assets/book-engine/book-engine.css"),
        include_str!("../../../book-engine/src/book-engine.css"),
        "书架必须使用当前阅读器样式"
    );
}

#[cfg(windows)]
#[test]
#[ignore = "Windows 打包任务使用真实 WebView2 验证离线书页布局"]
fn windows_desktop_book_page_edges_are_reachable() -> Result<()> {
    use crate::windows_webview::{Config, on_sta};
    use std::time::{Duration, Instant};

    let dir = tempfile::tempdir()?;
    let html = format!(
        "<!doctype html><meta charset=utf-8><style>{}</style><div id=pages></div>",
        include_str!("../assets/book-engine/book-engine.css")
    );
    std::fs::write(dir.path().join("reader.html"), html)?;
    let end = Instant::now() + Duration::from_secs(30);
    let mut config = Config::isolated(1050, 750);
    config.allow_script = true;
    let cases = on_sta(config, end, |page| {
        page.load_local(dir.path(), "reader.html", end)?;
        page.eval(r#"(() => {
          const host = document.getElementById("pages");
          host.style.width = "960px";
          host.style.height = "700px";
          function fits(width, height, paged, count) {
            host.className = "sip-pdf-host" + (paged ? " sip-pdf-paginated" : "");
            const leaf = '<div class="sip-pdf-page-shell" style="width:' + width + 'px;height:' + height + 'px"></div>';
            host.innerHTML = paged ? '<div class="sip-pdf-spread">' + leaf.repeat(count) + '</div>' : leaf.repeat(count);
            host.scrollTo(0, 0);
            const pages = host.querySelectorAll(".sip-pdf-page-shell");
            const first = pages[0].getBoundingClientRect();
            const centered = width >= host.clientWidth || count > 1 ||
              Math.abs(first.left * 2 + first.width - host.clientWidth) <= 2;
            const vertical = !paged || height >= host.clientHeight ||
              Math.abs(first.top * 2 + first.height - host.clientHeight) <= 2;
            host.scrollTo(10000, 10000);
            const last = pages[count - 1].getBoundingClientRect();
            return first.left >= 0 && first.top >= 0 && centered && vertical &&
              last.right <= host.clientWidth + 1 && last.bottom <= host.clientHeight + 1;
          }
          return [fits(920, 1302, true, 1), fits(340, 240, true, 1), fits(1450, 1900, true, 1),
                  fits(660, 930, true, 2), fits(1260, 1600, false, 2), fits(390, 560, false, 3)];
        })()"#, end)
    })?;
    assert_eq!(cases, json!([true, true, true, true, true, true]));
    Ok(())
}
