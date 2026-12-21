//! [INPUT]: read-fonts 读取 OpenType 目录、CFF 字典与字形数。
//! [OUTPUT]: normalize 只在打印副本上重排 Adobe Identity 的 CID 编号。同步更新校验和。
//! [POS]: macOS 打印器用 CID 写正文，却按字形编号写 ToUnicode。两者一致后复制才正确。
//! [PROTOCOL]: Update this header on change, then check AGENTS.md
use read_fonts::{FontRef, TableProvider, ps::cff::dict, tables::compute_checksum, types::Tag};
use std::ops::Range;

const OT_CHECKSUM: u32 = 0xB1B0_AFBA;

struct Layout {
    cff: Range<usize>,
    checksum: usize,
    adjustment: usize,
    charset: usize,
    glyphs: u16,
}

fn layout(data: &[u8]) -> Option<Layout> {
    let font = FontRef::new(data).ok()?;
    let cff = font.cff().ok()?;
    let top = cff.top_dicts().get(0).ok()?;
    let mut identity = false;
    let mut offset = None;
    for entry in dict::entries(top, None).flatten() {
        match entry {
            dict::Entry::Ros {
                registry, ordering, ..
            } => {
                identity =
                    cff.string(registry)? == b"Adobe" && cff.string(ordering)? == b"Identity";
            }
            dict::Entry::Charset(pos) if pos > 2 => offset = Some(pos),
            _ => {}
        }
    }
    let glyphs = font.maxp().ok()?.num_glyphs();
    // 超过 256 个非零字形时，三种自定义 charset 均至少占 5 字节。
    if !identity || glyphs <= 257 {
        return None;
    }
    let dir = font.table_directory();
    let records = dir.table_records();
    let index = records.iter().position(|r| r.tag() == Tag::new(b"CFF "))?;
    let head = records.iter().find(|r| r.tag() == Tag::new(b"head"))?;
    let start = records[index].offset() as usize;
    let cff = start..start.checked_add(records[index].length() as usize)?;
    let charset = offset?;
    let original = data.get(cff.clone())?.get(charset..)?.get(..5)?;
    let adjustment = head.offset() as usize + 8;
    let checksum =
        dir.table_records_byte_range().start + index * std::mem::size_of_val(&records[index]) + 4;
    if head.length() < 12 || original[0] > 2 || original == sequential(glyphs) {
        return None;
    }
    data.get(adjustment..adjustment + 4)?;
    data.get(checksum..checksum + 4)?;
    Some(Layout {
        cff,
        checksum,
        adjustment,
        charset: start + charset,
        glyphs,
    })
}

// CFF 格式 2 只需一个连续区间。编号 0 留给 .notdef，编号 1 后还剩 glyphs - 2 个。
fn sequential(glyphs: u16) -> [u8; 5] {
    let [hi, lo] = (glyphs - 2).to_be_bytes();
    [2, 0, 1, hi, lo]
}

pub(super) fn normalize(data: &mut [u8]) {
    if let Some(Layout {
        cff,
        checksum,
        adjustment,
        charset,
        glyphs,
    }) = layout(data)
    {
        data[charset..charset + 5].copy_from_slice(&sequential(glyphs));
        let sum = compute_checksum(&data[cff]);
        data[checksum..checksum + 4].copy_from_slice(&sum.to_be_bytes());
        data[adjustment..adjustment + 4].fill(0);
        let delta = OT_CHECKSUM.wrapping_sub(compute_checksum(data));
        data[adjustment..adjustment + 4].copy_from_slice(&delta.to_be_bytes());
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use read_fonts::{FontData, ps::cff::charset::Charset, types::GlyphId};

    #[test]
    fn cid_matches_glyph_for_both_builtin_subsets() {
        for n in [10092, 16931, u16::MAX] {
            let mut bytes = vec![0; 4];
            bytes.extend(sequential(n));
            let charset = Charset::new(FontData::new(&bytes), 4, n as u32).unwrap();
            for id in [1, 200, 5527, n - 1] {
                assert_eq!(
                    charset.string_id(GlyphId::new(id as _)).unwrap().to_u16(),
                    id
                );
            }
        }
    }

    #[test]
    fn unrelated_fonts_and_incomplete_tables_stay_intact() {
        for original in [crate::font_assets::wenkai_ttf_bytes(), &b"OTTO\0\0\0"[..]] {
            let mut copy = original.to_vec();
            normalize(&mut copy);
            assert_eq!(copy, original);
        }
    }
}
