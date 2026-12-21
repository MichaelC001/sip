//! [INPUT]: BookDb 提供阅读偏好和受管目录。字体来自选择器或已验预览。
//! [OUTPUT]: store 按内容入库。managed_path 核实文件归属。delete 移除副本。
//! [POS]: 阅读器与字体目录共用导入流程。任何操作都不改系统字体。
//! [PROTOCOL]: Update this header on change, then check AGENTS.md
use crate::book_db::{BookDb, CustomFontEntry, sha256_bytes};
use anyhow::{Result, ensure};
use base64::{Engine as _, engine::general_purpose::STANDARD as B64};
use serde_json::{Value, json};
use std::{
    fs,
    io::Write,
    path::{Path, PathBuf},
};

const EXTENSIONS: [&str; 4] = ["ttf", "otf", "woff", "woff2"];
// 字体名称同时用作选择键。防止导入后遮住内置选项。
const RESERVED: &[&str] = &[
    "LXGW WenKai",
    "Noto Serif SC",
    "Noto Sans SC",
    "Zhuque Fangsong",
    "PingFang SC",
    "霞鹜文楷",
    "思源宋体",
    "思源黑体",
    "朱雀仿宋",
    "苹方系统",
    "微软雅黑 (系统)",
    "Charter",
    "Georgia",
    "Iowan Old Style",
    "Baskerville",
    "Helvetica Neue",
    "__follow_zh__",
    "system",
];

fn extension(path: &Path) -> &str {
    path.extension().and_then(|s| s.to_str()).unwrap_or("")
}

fn is_managed_dir(dir: &Path) -> bool {
    !dir.is_symlink() && dir.parent().is_some_and(|books| !books.is_symlink())
}

pub fn managed_path(db: &BookDb, entry: &CustomFontEntry) -> Option<PathBuf> {
    let suffix = entry.id.strip_prefix("cf-")?;
    if suffix.len() != 10 || !suffix.bytes().all(|c| c.is_ascii_hexdigit()) {
        return None;
    }
    let stored = Path::new(&entry.file_path);
    let ext = extension(stored);
    let dir = db.custom_fonts_dir();
    if !EXTENSIONS.contains(&ext) || !is_managed_dir(&dir) {
        return None;
    }
    // 只能访问由内容编号推导的文件。偏好中的路径仅用于比对。
    let expected = dir.join(format!("{}.{ext}", entry.id));
    (expected == stored && !expected.is_symlink()).then_some(expected)
}

pub fn import(db: &BookDb, file_name: &str, data: &str, apply: bool) -> Result<Value> {
    let path = Path::new(file_name);
    let name = path
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("自定义字体");
    store(
        db,
        name,
        &extension(path).to_ascii_lowercase(),
        &B64.decode(data)?,
        apply,
    )
}

pub fn store(db: &BookDb, name: &str, ext: &str, bytes: &[u8], apply: bool) -> Result<Value> {
    ensure!(
        EXTENSIONS.contains(&ext),
        "仅支持 TTF / OTF / WOFF / WOFF2 字体文件"
    );
    let dir = db.custom_fonts_dir();
    ensure!(is_managed_dir(&dir), "无法确认字体目录");
    let digest = sha256_bytes(bytes);
    let id = format!("cf-{}", &digest[..10]);
    let mut app = db.get_appearance();
    let existing = app.custom_fonts.iter().find(|f| f.id == id);
    let target = existing
        .and_then(|f| managed_path(db, f))
        .unwrap_or_else(|| dir.join(format!("{id}.{ext}")));
    let label = if let Some(font) = existing {
        font.name.clone()
    } else {
        let mut label = name.to_string();
        let mut n = 2;
        while RESERVED.contains(&label.as_str()) || app.custom_fonts.iter().any(|f| f.name == label)
        {
            label = format!("{name} ({n})");
            n += 1;
        }
        label
    };
    let entry = CustomFontEntry {
        id,
        name: label,
        file_path: target.to_string_lossy().into_owned(),
    };
    if let Some(old) = app.custom_fonts.iter_mut().find(|f| f.id == entry.id) {
        *old = entry.clone();
    } else {
        app.custom_fonts.push(entry.clone());
    }
    if apply {
        app.font_family = entry.name.clone();
    }

    let created = !target.try_exists()?;
    if created {
        let mut file = tempfile::NamedTempFile::new_in(&dir)?;
        file.write_all(bytes)?;
        file.persist_noclobber(&target)?;
    } else {
        ensure!(
            !target.is_symlink()
                && target.is_file()
                && target.metadata()?.len() == bytes.len() as u64
                && sha256_bytes(&fs::read(&target)?) == digest,
            "已有字体文件与下载内容不符"
        );
    }
    if let Err(err) = db.save_appearance(&app) {
        if created {
            let _ = fs::remove_file(&target);
        }
        return Err(err);
    }
    Ok(json!({ "appearance": app, "font": entry }))
}

pub fn delete(db: &BookDb, id: &str) -> Result<Value> {
    let mut app = db.get_appearance();
    if let Some(index) = app.custom_fonts.iter().position(|f| f.id == id) {
        let entry = app.custom_fonts.remove(index);
        if !app.custom_fonts.iter().any(|f| f.name == entry.name) {
            if app.font_family == entry.name {
                app.font_family = "LXGW WenKai".to_string();
            }
            if app.english_font_family == entry.name {
                app.english_font_family.clear();
            }
        }
        db.save_appearance(&app)?;
        if let Some(file) = managed_path(db, &entry) {
            let _ = fs::remove_file(file);
        }
    }
    Ok(json!({ "appearance": app }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn import_and_delete_never_use_a_path_from_preferences() -> Result<()> {
        let temp = tempfile::tempdir()?;
        let db = BookDb::open(&temp.path().join("books.db"), temp.path())?;
        let bytes = b"test font";
        let id = format!("cf-{}", &sha256_bytes(bytes)[..10]);
        let outside = temp.path().join("original.otf");
        let mut app = db.get_appearance();
        app.custom_fonts.push(CustomFontEntry {
            id: id.clone(),
            name: "已有名称".to_owned(),
            file_path: outside.to_string_lossy().into_owned(),
        });
        db.save_appearance(&app)?;
        let added = store(&db, "新名称", "otf", bytes, false)?;
        assert_eq!(added["font"]["name"], "已有名称");
        assert!(!outside.exists());
        let owned = db.custom_fonts_dir().join(format!("{id}.otf"));
        assert_eq!(fs::read(&owned)?, bytes);
        fs::write(&outside, b"original")?;
        db.save_appearance(&app)?;
        assert!(managed_path(&db, &app.custom_fonts[0]).is_none());
        delete(&db, &id)?;
        assert_eq!(fs::read(&outside)?, b"original");
        assert!(db.get_appearance().custom_fonts.is_empty());
        Ok(())
    }

    #[test]
    fn reserved_names_and_failed_removal_protect_the_previous_file() -> Result<()> {
        let temp = tempfile::tempdir()?;
        let db_path = temp.path().join("books.db");
        let db = BookDb::open(&db_path, temp.path())?;
        let added = import(&db, "LXGW WenKai.ttf", &B64.encode(b"font"), true)?;
        assert_eq!(added["font"]["name"], "LXGW WenKai (2)");
        let id = added["font"]["id"].as_str().unwrap();
        let path = added["font"]["filePath"].as_str().unwrap();
        let connection = rusqlite::Connection::open(db_path)?;
        connection.execute_batch("CREATE TRIGGER fail_save BEFORE UPDATE ON book_kv BEGIN SELECT RAISE(FAIL, 'test failure'); END;")?;
        assert!(delete(&db, id).is_err());
        assert_eq!(fs::read(path)?, b"font");
        assert_eq!(db.get_appearance().custom_fonts.len(), 1);
        connection.execute_batch("DROP TRIGGER fail_save;")?;
        assert_eq!(delete(&db, id)?["appearance"]["fontFamily"], "LXGW WenKai");
        assert!(!Path::new(path).exists());
        Ok(())
    }
}
