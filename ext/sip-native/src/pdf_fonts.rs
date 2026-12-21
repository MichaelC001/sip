//! [INPUT]: macOS 通过 pdf_cff 保留原文用字。font_assets 提供缓存。book_fonts 核对导入记录。exportPdfHtml 提供样式插槽。
//! [OUTPUT]: apply 将本次阅读选中的字体写入离线打印页。英文覆盖范围限于拉丁字符。
//! [POS]: 文章和四类媒体 PDF 共用。拒绝重定向到目录外的路径。页面不接触书库路径、回环令牌或远程字体地址。
//! [PROTOCOL]: Update this header on change, then check AGENTS.md
#[cfg(target_os = "macos")]
#[path = "pdf_cff.rs"]
mod cff;

use crate::{font_assets, state::SipState};
use anyhow::{Context, Result, ensure};
use base64::{Engine, engine::general_purpose::STANDARD};
use serde_json::Value;
use std::{fmt::Write, path::Path};

const SLOT: &str = "/*sip-pdf-fonts*/";
const LATIN: &str = "unicode-range:U+0000-024F,U+0300-036F,U+1E00-1EFF;";

fn quoted(family: &str) -> String {
    let mut out = String::from("\"");
    for c in family.chars() {
        if c.is_control() || matches!(c, '"' | '\\' | '<' | '>') {
            let _ = write!(out, "\\{:x} ", c as u32);
        } else {
            out.push(c);
        }
    }
    out.push('"');
    out
}

fn system_names(family: &str) -> Vec<String> {
    #[cfg(target_os = "windows")]
    match family {
        "PingFang SC" => {
            return vec![
                quoted("Segoe UI Variable Text"),
                quoted("Segoe UI"),
                quoted("Microsoft YaHei UI"),
                quoted("Microsoft YaHei"),
            ];
        }
        "Charter" | "Iowan Old Style" => {
            return vec![quoted(family), quoted("Cambria"), quoted("Georgia")];
        }
        "Baskerville" => return vec![quoted(family), quoted("Georgia")],
        "Helvetica Neue" => return vec![quoted(family), quoted("Segoe UI"), quoted("Arial")],
        _ => {}
    }
    vec![quoted(family)]
}

fn read_font(dir: &Path, file: &Path, _content: &str) -> Result<(&'static str, Vec<u8>)> {
    ensure!(
        !file.is_symlink() && !dir.is_symlink(),
        "字体文件不在 Sip 字体目录内"
    );
    let file = file
        .canonicalize()
        .context("找不到所选字体，请重新选择或导入")?;
    ensure!(
        file.parent() == Some(dir.canonicalize()?.as_path()),
        "字体文件不在 Sip 字体目录内"
    );
    let mime = match file.extension().and_then(|e| e.to_str()) {
        Some("woff2") => "font/woff2",
        Some("woff") => "font/woff",
        Some("otf") => "font/otf",
        Some("ttf") => "font/ttf",
        _ => anyhow::bail!("不支持的字体格式"),
    };
    let bytes = std::fs::read(file).context("无法读取所选字体")?;
    ensure!(
        bytes.starts_with(b"wOF2")
            || bytes.starts_with(b"wOFF")
            || bytes.starts_with(b"OTTO")
            || bytes.starts_with(&[0, 1, 0, 0]),
        "所选字体文件无效，请重新下载或导入"
    );
    #[cfg(target_os = "macos")]
    if bytes.starts_with(b"OTTO") {
        let mut copy = bytes;
        cff::normalize(&mut copy, _content);
        return Ok((mime, copy));
    }
    Ok((mime, bytes))
}

fn embed(css: &mut String, name: &str, mime: &str, bytes: &[u8], range: &str) {
    let _ = write!(
        css,
        "@font-face{{font-family:{name};src:url(\"data:{mime};base64,"
    );
    STANDARD.encode_string(bytes, css);
    let _ = writeln!(css, "\");font-display:block;{range}}}");
}

async fn face(
    state: &SipState,
    css: &mut String,
    family: &str,
    latin: bool,
    content: &str,
) -> Result<String> {
    let (name, range) = if latin {
        ("SipPrintLatin", LATIN)
    } else {
        ("SipPrintMain", "")
    };
    if matches!(family, "" | "system" | "LXGW WenKai" | "__follow_zh__") {
        embed(
            css,
            name,
            "font/ttf",
            font_assets::wenkai_ttf_bytes(),
            range,
        );
    } else if let Some(spec) = font_assets::OPTIONAL_BUILTIN_FONTS
        .iter()
        .find(|f| f.id == family)
    {
        let (path, _) = font_assets::ensure_font(&state.data_dir, &state.http(), spec.id).await?;
        let (mime, bytes) = read_font(&font_assets::builtin_dir(&state.data_dir), &path, content)?;
        embed(css, name, mime, &bytes, range);
    } else {
        // 请求仅提供名称。文件路径来自本机已导入的字体记录。
        let imported = {
            let db = state.book_db.lock();
            db.get_appearance()
                .custom_fonts
                .into_iter()
                .find(|f| f.id == family || f.name == family)
                .map(|f| {
                    let path = crate::book_fonts::managed_path(&db, &f)
                        .context("无法确认所选字体的本机文件，请重新导入")?;
                    Ok::<_, anyhow::Error>((db.custom_fonts_dir(), path))
                })
                .transpose()?
        };
        if let Some((dir, file)) = imported {
            let (mime, bytes) = read_font(&dir, &file, content)?;
            embed(css, name, mime, &bytes, range);
        } else {
            let names = system_names(family);
            if !latin {
                return Ok(names.join(","));
            }
            let sources = names
                .iter()
                .map(|s| format!("local({s})"))
                .collect::<Vec<_>>()
                .join(",");
            // 另一台电脑同步来的系统英文名可能不存在。交由正文主字体回退。
            writeln!(
                css,
                "@font-face{{font-family:SipLocalLatin;src:{sources};{range}}}"
            )?;
            return Ok("SipLocalLatin".to_owned());
        }
    }
    Ok(name.to_string())
}

pub(super) async fn apply(state: &SipState, html: &str, fonts: &Value) -> Result<String> {
    let Some(family) = fonts["fontFamily"].as_str() else {
        return Ok(html.into());
    };
    // 旧版 CLI 允许自带 HTML，未使用 Sip 模板时保持原样。
    let Some((head, style)) = html.split_once("<style>") else {
        return Ok(html.into());
    };
    let Some((before, after)) = style
        .split_once(SLOT)
        .filter(|(s, _)| !s.contains("</style>"))
    else {
        return Ok(html.into());
    };
    let mut css = String::with_capacity(html.len());
    css.push_str(head);
    css.push_str("<style>");
    css.push_str(before);
    let family = family.trim();
    let content = after.split_once("</style>").map_or(after, |(_, body)| body);
    let primary = face(state, &mut css, family, false, content).await?;
    let mut stack = String::new();
    if let Some(en) = fonts["englishFontFamily"]
        .as_str()
        .map(str::trim)
        .filter(|&v| !v.is_empty() && v != "__follow_zh__" && v != family)
    {
        stack = face(state, &mut css, en, true, content).await?;
        stack.push(',');
    }
    // 文章的内联样式不能盖过阅读偏好。保留代码的等宽字体。
    writeln!(
        css,
        r#"html{{font-family:{stack}{primary},"PingFang SC","Microsoft YaHei",sans-serif}}
main :not(pre,pre *,code,code *,kbd,kbd *,samp,samp *){{font-family:inherit!important}}"#
    )?;
    // WebKit 模拟粗体会把同一段文字印四次，复制时也重复。单字重字体只描一次边。
    #[cfg(target_os = "macos")]
    {
        // 等宽数字替换会让朱雀仿宋的时间戳复制成其他数字。
        css.push_str("*{font-variant-numeric:normal!important}\n");
        if primary == "SipPrintMain" {
            css.push_str("html{font-synthesis-weight:none} h1,h2,h3,h4,strong,b,.chat-role{-webkit-text-stroke:0.03em}\n");
        }
    }
    css.push_str(after);
    Ok(css)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_state::make_test_state;
    use serde_json::json;

    const DOC: &str = "<style>/*sip-pdf-fonts*/\n  </style><main>中英对照</main>";

    #[test]
    fn bundled_latin_system_and_legacy_fonts() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let state = make_test_state(dir.path());
        let render = |options: Value| state.rt.block_on(apply(&state, DOC, &options));
        assert_eq!(render(Value::Null)?, DOC);
        let raw = "<style></style><main>/*sip-pdf-fonts*/</main>";
        assert_eq!(
            state
                .rt
                .block_on(apply(&state, raw, &json!({"fontFamily":"LXGW WenKai"})))?,
            raw
        );
        let html = render(json!({"fontFamily":"LXGW WenKai","englishFontFamily":"Georgia"}))?;
        assert!(html.contains("data:font/ttf;base64,AAEA"));
        assert!(html.contains("local(\"Georgia\")"));
        assert!(html.contains(LATIN));
        #[cfg(target_os = "macos")]
        assert!(html.contains("font-variant-numeric:normal!important"));
        assert!(html.contains("font-family:SipLocalLatin,SipPrintMain,"));
        assert_eq!(html.matches("data:font").count(), 1);
        let html = render(json!({"fontFamily":"Songti SC","englishFontFamily":"__follow_zh__"}))?;
        assert!(html.contains("font-family:\"Songti SC\","));
        assert!(!html.contains("@font-face"));
        let html = render(json!({"fontFamily":"x\"</style><img src=x>\\\n"}))?;
        assert_eq!(html.matches("</style>").count(), 1);
        assert!(!html.contains("<img"));
        assert!(html.contains("\\22 \\3c "));
        Ok(())
    }

    #[test]
    fn custom_names_and_paths_only_resolve_registered_imports() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let state = make_test_state(dir.path());
        let font = font_assets::wenkai_ttf_bytes();
        let imported =
            crate::book_fonts::store(&state.book_db.lock(), "我的字体", "ttf", font, false)?;
        let entry: crate::book_db::CustomFontEntry =
            serde_json::from_value(imported["font"].clone())?;
        for name in [&entry.id, &entry.name] {
            let html = state
                .rt
                .block_on(apply(&state, DOC, &json!({"fontFamily":name})))?;
            assert!(html.contains(&STANDARD.encode(font)));
            assert!(!html.contains(&entry.file_path));
        }
        let html = state
            .rt
            .block_on(apply(&state, DOC, &json!({"fontFamily":entry.file_path})))?;
        assert!(!html.contains("data:font"));
        let rogue = dir.path().join("unregistered.ttf");
        std::fs::write(&rogue, font_assets::wenkai_ttf_bytes())?;
        let managed = state.book_db.lock().custom_fonts_dir();
        assert!(read_font(&managed, &rogue, DOC).is_err());
        #[cfg(unix)]
        {
            let alias = managed.join("alias.ttf");
            std::os::unix::fs::symlink(&entry.file_path, &alias)?;
            assert!(read_font(&managed, &alias, DOC).is_err());
        }
        Ok(())
    }
}
