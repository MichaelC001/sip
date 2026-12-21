//! [INPUT]: read-fonts 读取 OpenType 目录、cmap 与 CFF。dom_query 提取正文用字。
//! [OUTPUT]: normalize 只在打印副本上重排 Adobe Identity 的 CID 编号。同形字优先使用正文包含的编码。同步更新校验和。
//! [POS]: macOS 打印器用 CID 写正文，却按字形编号写 ToUnicode。两者一致后复制才正确。
//! [PROTOCOL]: Update this header on change, then check AGENTS.md
use read_fonts::tables::cmap::{CmapIterLimits, CmapSubtable};
use read_fonts::{FontRef, TableProvider, ps::cff::dict, tables::compute_checksum, types::Tag};
use std::{collections::HashSet, ops::Range};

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
    if head.length() < 12 || original[0] > 2 {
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

// 同一字形可以代表多个字符。Quartz 反查时倾向最小的编码。
// 只略过与正文共用字形、却不在正文里的别名。原文同时含两个字符时保留两者。
fn source_groups(
    pairs: impl Iterator<Item = (u32, u32)>,
    used: &HashSet<u32>,
    glyphs: &HashSet<u32>,
) -> Option<Vec<[u32; 3]>> {
    let mut groups: Vec<[u32; 3]> = Vec::new();
    let mut changed = false;
    for (cp, gid) in pairs {
        if glyphs.contains(&gid) && !used.contains(&cp) {
            changed = true;
            continue;
        }
        if let Some([start, end, first]) = groups.last_mut() {
            if cp == *end + 1 && gid == *first + (cp - *start) {
                *end = cp;
                continue;
            }
        }
        groups.push([cp, cp, gid]);
    }
    changed.then_some(groups)
}

// 只改格式 12 的连续区间。新表必须装得进原位，不移动其他子表。
fn prefer_source_characters(data: &mut [u8], content: &str) -> Option<()> {
    let font = FontRef::new(data).ok()?;
    let (_, record, CmapSubtable::Format12(cmap)) = font.cmap().ok()?.best_subtable()? else {
        return None;
    };
    let tables = font.table_directory();
    let entries = tables.table_records();
    let idx = entries.iter().position(|r| r.tag() == Tag::new(b"cmap"))?;
    let entry = entries[idx];
    let offset = entry.offset() as usize;
    let bounds = offset..offset.checked_add(entry.length() as usize)?;
    let start = record.subtable_offset().to_u32() as usize;
    let old_size = cmap.length() as usize;
    let checksum =
        tables.table_records_byte_range().start + idx * std::mem::size_of_val(&entry) + 4;
    // HTML 属性里的图片、行内样式和实体字面量都不参与选字。
    let used: HashSet<u32> = dom_query::Document::from(content)
        .text()
        .chars()
        .filter(|c| !c.is_control())
        .map(u32::from)
        .collect();
    let glyphs = used
        .iter()
        .filter_map(|cp| cmap.map_codepoint(*cp).map(|g| g.to_u32()))
        .collect();
    let pairs = cmap
        .iter_with_limits(CmapIterLimits::default_for_font(&font))
        .map(|(cp, g)| (cp, g.to_u32()));
    let groups = source_groups(pairs, &used, &glyphs)?;
    let new_size = 16 + groups.len() * 12;
    if groups.is_empty() || new_size > old_size {
        return None;
    }
    let table = data.get_mut(bounds)?;
    let sub = table.get_mut(start..)?.get_mut(..old_size)?;
    sub[4..8].copy_from_slice(&(new_size as u32).to_be_bytes());
    sub[12..16].copy_from_slice(&(groups.len() as u32).to_be_bytes());
    sub[16..].fill(0);
    for (field, n) in sub[16..]
        .chunks_exact_mut(4)
        .zip(groups.into_iter().flatten())
    {
        field.copy_from_slice(&n.to_be_bytes());
    }
    let sum = compute_checksum(table);
    data[checksum..checksum + 4].copy_from_slice(&sum.to_be_bytes());
    Some(())
}

pub(super) fn normalize(data: &mut [u8], content: &str) {
    if let Some(Layout {
        cff,
        checksum,
        adjustment,
        charset,
        glyphs,
    }) = layout(data)
    {
        let sequence = sequential(glyphs);
        let changed = prefer_source_characters(data, content).is_some();
        if !changed && data[charset..charset + 5] == sequence {
            return;
        }
        data[charset..charset + 5].copy_from_slice(&sequence);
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
    fn printed_aliases_preserve_the_original_when_both_appear() {
        let pairs = [
            (0, 1),
            (32, 1),
            (33, 2),
            (0x2ec5, 3),
            (0x5024, 4),
            (0x503c, 4),
            (0x89c1, 3),
        ];
        let used = HashSet::from([32, 0x5024, 0x503c, 0x89c1]);
        let glyphs = HashSet::from([1, 3, 4]);
        assert_eq!(
            source_groups(pairs.into_iter(), &used, &glyphs),
            Some(vec![
                [32, 33, 1],
                [0x5024, 0x5024, 4],
                [0x503c, 0x503c, 4],
                [0x89c1, 0x89c1, 3],
            ])
        );
    }

    #[test]
    fn unrelated_fonts_and_incomplete_tables_stay_intact() {
        for original in [crate::font_assets::wenkai_ttf_bytes(), &b"OTTO\0\0\0"[..]] {
            let mut copy = original.to_vec();
            normalize(&mut copy, "听见");
            assert_eq!(copy, original);
        }
    }
}
