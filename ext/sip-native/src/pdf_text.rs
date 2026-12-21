//! [INPUT]: 仅接收 Sip 的 macOS 打印临时文件。dom_query 读取正文。lopdf 读取 ToUnicode。
//! [OUTPUT]: corrected 只给原文确证的康熙部首补回汉字。仅有确切匹配时返回增量副本。
//! [POS]: 位于系统打印与下载暂存之间。保留字体与绘制指令。不读取用户的批注 PDF。
//! [PROTOCOL]: Update this header on change, then check AGENTS.md
use lopdf::{Document, IncrementalDocument};
use std::{collections::HashSet, fmt::Write, path::Path, sync::LazyLock};
use unicode_normalization::UnicodeNormalization;

// Quartz 将「用」等汉字和部首共用的字形反查成 U+2F64。
// 只识别当前打印器的 bfrange。连续的部首并不对应连续的汉字。
fn restored_table(source: &str, used: &HashSet<char>) -> Option<Vec<u8>> {
    static RANGE: LazyLock<regex::Regex> = LazyLock::new(|| {
        regex::Regex::new(r"(?mi)^<([0-9a-f]{2,4})><([0-9a-f]{2,4})><(2f[0-9a-f]{2})>$").unwrap()
    });
    let fixed = RANGE.replace_all(source, |cap: &regex::Captures| {
        let parse = |i: usize| u32::from_str_radix(&cap[i], 16).unwrap();
        let (from, to, first) = (parse(1), parse(2), parse(3));
        if from > to || first + (to - from) > 0x2fd5 {
            return cap[0].to_owned();
        }
        let mut changed = false;
        let mut text = String::new();
        for n in first..=first + (to - from) {
            let alias = char::from_u32(n).unwrap();
            let normal = std::iter::once(alias).nfkc().next().unwrap();
            let cp = if used.contains(&normal) && !used.contains(&alias) {
                changed = true;
                normal
            } else {
                alias
            };
            let _ = write!(text, "<{:04x}>", cp as u32);
        }
        if !changed {
            return cap[0].to_owned();
        }
        if to > from {
            text = format!("[{text}]");
        }
        format!("<{}><{}>{text}", &cap[1], &cap[2])
    });
    (fixed != source).then(|| fixed.into_owned().into_bytes())
}

pub(super) fn corrected(path: &Path, html: &str) -> Option<IncrementalDocument> {
    let (_, body) = html.split_once("<body>")?;
    // 巨幅配图不应为可选的检索修正再占用数倍文件大小的内存。
    if path.metadata().ok()?.len() > 32 * 1024 * 1024 {
        return None;
    }
    let bytes = std::fs::read(path).ok()?;
    static SYSTEM: LazyLock<regex::bytes::Regex> =
        LazyLock::new(|| regex::bytes::Regex::new(r"PingFang|STSongti|STHeiti").unwrap());
    if !SYSTEM.is_match(&bytes) {
        return None;
    }
    let doc = Document::load_mem(&bytes).ok()?;
    let used = dom_query::Document::from(body).text().chars().collect();
    let mut changes = Vec::new();
    for object in doc.objects.values() {
        let Ok(font) = object.as_dict() else { continue };
        if !font.has_type(b"Font")
            || !font
                .get(b"BaseFont")
                .and_then(|v| v.as_name())
                .is_ok_and(|name| SYSTEM.is_match(name))
        {
            continue;
        }
        let Ok(id) = font.get(b"ToUnicode").and_then(|obj| obj.as_reference()) else {
            continue;
        };
        let stream = doc.get_object(id).ok()?.as_stream().ok()?;
        let raw = stream.get_plain_content_with_limit(1024 * 1024).ok()?;
        let Ok(text) = std::str::from_utf8(&raw) else {
            continue;
        };
        if let Some(data) = restored_table(text, &used) {
            changes.push((id, data));
        }
    }
    if changes.is_empty() {
        return None;
    }
    let mut output = IncrementalDocument::create_from(bytes, doc);
    for (id, data) in changes {
        output.opt_clone_object_to_new_document(id).ok()?;
        let stream = output
            .new_document
            .get_object_mut(id)
            .ok()?
            .as_stream_mut()
            .ok()?;
        stream.set_plain_content(data);
        stream.compress().ok()?;
    }
    Some(output)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn macos_copy_uses_only_characters_present_in_text() {
        let mapping = "<21><21><2f64>\n<22><22><2f12>\n<23><23><2460>\n";
        let used = "用力①⼒".chars().collect();
        let fixed = restored_table(mapping, &used).unwrap();
        assert_eq!(fixed, b"<21><21><7528>\n<22><22><2f12>\n<23><23><2460>\n");
        assert!(restored_table(mapping, &"⽤⼒".chars().collect()).is_none());
        assert!(restored_table(std::str::from_utf8(&fixed).unwrap(), &used).is_none());
    }

    #[test]
    fn consecutive_radicals_keep_their_individual_codes() {
        let range = "<0021><0023><2F00>";
        let used = "一丨丶".chars().collect();
        assert_eq!(
            restored_table(range, &used).unwrap(),
            b"<0021><0023>[<4e00><4e28><4e36>]"
        );
        for other in [
            "<24><20><2f00>",
            "<01><ff><2f00>",
            "<21><22><2fd5>",
            "<21><2f00>",
        ] {
            assert!(restored_table(other, &used).is_none());
        }
    }
}
