//! [INPUT]: Segment 的原文、逐词时间戳和同段译文。subexport 提供标点与缩写断句。
//! [OUTPUT]: build 清理字幕换行标记，匹配中英文停顿。原文与译文各消费一次。
//! [POS]: 下载专用的双语断句。download_captions 在此之后统一校准时间。
//! [PROTOCOL]: Update this header on change, then check AGENTS.md

use std::{borrow::Cow, sync::LazyLock};
use subcast_core::{
    model::Segment,
    subexport::{self, Cue},
};

// 翻译中残留的 </br> 会被软字幕解释成换行，却在烧录时原样印出。
// 只识别换行标记。保留比较符和字面量，中文连续书写，英文保留词距。
fn clean_breaks(text: &str) -> Cow<'_, str> {
    if !text.contains('<') {
        return Cow::Borrowed(text);
    }
    static BREAK: LazyLock<regex::Regex> =
        LazyLock::new(|| regex::Regex::new(r"(?i)(?:</?br\s*/?>)+").unwrap());
    BREAK.replace_all(text, |hit: &regex::Captures<'_>| {
        let m = hit.get(0).unwrap();
        let left = text[..m.start()].chars().next_back();
        let right = text[m.end()..].chars().next();
        match (left, right) {
            (Some(a), Some(b)) if a.is_ascii_alphanumeric() && b.is_ascii_alphanumeric() => " ",
            (Some(a), Some(b)) if a.is_ascii_punctuation() && b.is_ascii_alphanumeric() => " ",
            _ => "",
        }
    })
}

struct Cut {
    byte: usize,
    letters: usize,
    fraction: f64,
    sentence: bool,
}

fn letters(text: &str) -> impl Iterator<Item = char> + '_ {
    text.chars().filter(|c| c.is_alphanumeric())
}

// 边界只用于配对。最后从原字符串切片，保留标点、数字、缩写和空格。
fn cuts(text: &str) -> Vec<Cut> {
    let count = letters(text).count().max(1);
    let mut byte = 0;
    let mut used = 0;
    let mut cuts = Vec::new();
    let cjk = subexport::has_cjk(text);
    for part in subexport::pieces(text, cjk) {
        let Some(i) = text[byte..].find(&part) else {
            return vec![];
        };
        byte += i + part.len();
        used += letters(&part).count();
        if text[byte..].trim().is_empty() {
            break;
        }
        let last = part.trim_end_matches(['"', '”', ')', '）', '\'', ' ']);
        // pieces 的行宽上限可能在英语短语中间强制折行。先保留语意停顿，
        // 后续再按中英文共有的从句边界拆长句。
        if !cjk && count < 240 && !last.ends_with(['.', '?', '!', ',', ';', ':']) {
            continue;
        }
        cuts.push(Cut {
            byte,
            letters: used,
            fraction: used as f64 / count as f64,
            sentence: last.ends_with(['.', '?', '!', '。', '！', '？']),
        });
    }
    cuts
}

// 在保持顺序的前提下匹配停顿。语速与翻译长度有别，不按两条独立时钟重复配词。
fn pair(source: &[Cut], translation: &[Cut]) -> Vec<(usize, usize)> {
    let (m, n) = (source.len(), translation.len());
    if m == 0 || n == 0 {
        return vec![];
    }
    // 极长导入段落按相对位置线性匹配，限制配对内存且保留断句。
    if m.saturating_mul(n) > 16_384 {
        let mut j = 0;
        let mut result = Vec::new();
        for (i, a) in source.iter().enumerate() {
            while j < n && translation[j].fraction < a.fraction - 0.04 {
                j += 1;
            }
            while j + 1 < n
                && (translation[j + 1].fraction - a.fraction).abs()
                    < (translation[j].fraction - a.fraction).abs()
            {
                j += 1;
            }
            if j < n && (translation[j].fraction - a.fraction).abs() <= 0.04 {
                result.push((i, j));
                j += 1;
            }
        }
        return result;
    }
    let mut score = vec![vec![0.0_f64; n + 1]; m + 1];
    for (i, a) in source.iter().enumerate() {
        for (j, b) in translation.iter().enumerate() {
            let gap = (a.fraction - b.fraction).abs();
            let allowance = match (a.sentence, b.sentence) {
                (true, true) => 0.28,
                (false, false) => 0.16,
                _ => 0.08,
            };
            score[i + 1][j + 1] = score[i + 1][j]
                .max(score[i][j + 1])
                .max(score[i][j] + allowance - gap);
        }
    }
    let (mut i, mut j) = (m, n);
    let mut result = Vec::new();
    while i > 0 && j > 0 {
        if score[i][j] == score[i - 1][j] {
            i -= 1;
        } else if score[i][j] == score[i][j - 1] {
            j -= 1;
        } else {
            i -= 1;
            j -= 1;
            result.push((i, j));
        }
    }
    result.reverse();
    result
}

// 转写校订后词序会变化。只在全文逐字对齐、时间单调且位于本段内时采用词头。
fn word_clock(seg: &Segment) -> Vec<(usize, f64)> {
    let Some(words) = &seg.words else {
        return vec![];
    };
    if !words
        .iter()
        .flat_map(|w| letters(&w.w))
        .eq(letters(&seg.text))
    {
        return vec![];
    }
    let mut offsets = Vec::with_capacity(words.len());
    let mut prior = seg.start;
    let mut pos = 0;
    for w in words {
        if !w.s.is_finite() || w.s < prior || w.s > seg.end {
            return vec![];
        }
        let size = letters(&w.w).count();
        if size > 0 {
            offsets.push((pos, w.s));
            pos += size;
            prior = w.s;
        }
    }
    offsets
}

// 较长的中英句对再查找一处共有停顿。只在译文标点处断开，保留数字、小数与专名。
const MIN_SEC: f64 = 0.9;

fn clause_break(text: &str, zh: &str) -> Option<(usize, usize)> {
    // 单行约 60 个拉丁字符或 30 个汉字。三行以内保留完整的句子。
    let width = text
        .chars()
        .chain(zh.chars())
        .map(|c| if c.is_ascii() { 1 } else { 2 })
        .sum::<usize>();
    if !(168..=1024).contains(&width) || subexport::has_cjk(text) || !subexport::has_cjk(zh) {
        return None;
    }
    let words: Vec<_> = text
        .match_indices(' ')
        .filter_map(|(i, _)| {
            let prior = &text[..i];
            let next = text[i + 1..].split_ascii_whitespace().next()?;
            let punctuation = prior.ends_with([',', '?', '!', ';', ':']);
            let join = matches!(
                next,
                "and"
                    | "but"
                    | "so"
                    | "or"
                    | "which"
                    | "because"
                    | "who"
                    | "when"
                    | "if"
                    | "where"
                    | "that"
            );
            (punctuation || join).then_some((i, i as f64 / text.len() as f64, punctuation))
        })
        .collect();
    let mut best = None;
    let mut cost = f64::MAX;
    let n = zh.chars().count() as f64;
    for (pos, (j, c)) in zh.char_indices().enumerate() {
        if !matches!(c, '，' | '。' | '！' | '？' | '；' | '：' | '—' | '、')
            || zh[j + c.len_utf8()..].starts_with('—')
        {
            continue;
        }
        let r = (pos + 1) as f64 / n;
        if !(0.25..=0.75).contains(&r) {
            continue;
        }
        for &(i, at, mark) in &words {
            let delta = (r - at).abs();
            if delta > 0.18 || !(0.22..=0.78).contains(&at) {
                continue;
            }
            let value = delta + (at - 0.5).abs() * 0.55 + if mark { 0.0 } else { 0.04 };
            if value < cost {
                cost = value;
                best = Some((i, j + c.len_utf8()));
            }
        }
    }
    best
}

fn append_pair(out: &mut Vec<Cue>, seg: &Segment, zh: &str) {
    let a = cuts(&seg.text);
    let b = cuts(zh);
    let clock = word_clock(seg);
    let at_word = |pos, fallback| {
        clock
            .binary_search_by_key(&pos, |p| p.0)
            .map(|k| clock[k].1)
            .unwrap_or(fallback)
    };
    let mut left = 0;
    let mut right = 0;
    let mut prior_letters = 0;
    let mut start = seg.start;
    let borders = pair(&a, &b)
        .into_iter()
        .map(|(i, j)| {
            let cut = &a[i];
            let at = at_word(
                cut.letters,
                seg.start + (seg.end - seg.start) * cut.fraction,
            );
            (cut.byte, b[j].byte, cut.letters, at)
        })
        .chain(std::iter::once((seg.text.len(), zh.len(), 0, seg.end)));
    for (end_a, end_b, used, end) in borders {
        if end_a < seg.text.len() && (end - start < MIN_SEC || seg.end - end < MIN_SEC) {
            continue;
        }
        let mut source = seg.text[left..end_a].trim();
        let mut translation = zh[right..end_b].trim();
        if end - start >= 2.0 * MIN_SEC
            && let Some((i, j)) = clause_break(source, translation)
        {
            let pos = prior_letters + letters(&source[..i]).count();
            let time = at_word(pos, start + (end - start) * i as f64 / source.len() as f64);
            if time - start >= MIN_SEC && end - time >= MIN_SEC {
                out.push(Cue {
                    start,
                    end: time,
                    orig: source[..i].trim().into(),
                    zh: Some(translation[..j].trim().into()),
                });
                source = source[i..].trim();
                translation = translation[j..].trim();
                start = time;
            }
        }
        out.push(Cue {
            start,
            end,
            orig: source.into(),
            zh: Some(translation.into()),
        });
        left = end_a;
        right = end_b;
        prior_letters = used;
        start = end;
    }
}

pub(super) fn build(segments: &[Segment], translations: &[Option<String>]) -> Vec<Cue> {
    let mut cues = Vec::with_capacity(segments.len());
    for (i, seg) in segments.iter().enumerate() {
        let normalized;
        let seg = match clean_breaks(&seg.text) {
            Cow::Borrowed(_) => seg,
            Cow::Owned(text) => {
                normalized = Segment {
                    text,
                    ..seg.clone()
                };
                &normalized
            }
        };
        let text = seg.text.trim();
        if text.is_empty() || !seg.start.is_finite() || !seg.end.is_finite() || seg.end <= seg.start
        {
            continue;
        }
        let zh = translations
            .get(i)
            .and_then(Option::as_deref)
            .map(clean_breaks);
        if let Some(zh) = zh
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty() && *s != text)
        {
            append_pair(&mut cues, seg, zh);
        } else {
            cues.extend(
                subexport::timed_pieces(text, subexport::has_cjk(text), seg.start, seg.end)
                    .into_iter()
                    .map(|p| Cue {
                        start: p.start,
                        end: p.end,
                        orig: p.text,
                        zh: None,
                    }),
            );
        }
    }
    cues
}

#[cfg(test)]
mod tests {
    use super::*;
    use subcast_core::model::WordTiming;

    fn segment(text: &str) -> Segment {
        Segment {
            start: 1.,
            end: 8.,
            text: text.to_owned(),
            words: None,
            speaker: None,
        }
    }

    fn word(w: &str, s: f64) -> WordTiming {
        WordTiming {
            w: w.to_string(),
            s,
            e: s + 0.3,
            score: None,
            sb: None,
            eb: None,
        }
    }

    #[test]
    fn clean_only_line_breaks_before_pairing() {
        let s = segment("We<br />know that x < y.");
        let a = build(&[s], &[Some("我</br>们知道 x < y。".into())]);
        assert_eq!(a[0].orig, "We know that x < y.");
        assert_eq!(a[0].zh.as_deref(), Some("我们知道 x < y。"));
        assert_eq!(clean_breaks("One,<br><BR/>two"), "One, two");
        assert_eq!(clean_breaks("a<break>b"), "a<break>b");
        let b = build(&[segment("<br>")], &[]);
        assert!(b.is_empty());
    }

    #[test]
    fn align_words_only_when_source_is_unchanged() {
        let mut s = segment("Go home. Stay safe.");
        s.words = Some(vec![
            word("Go", 1.),
            word("home", 2.),
            word("Stay", 3.2),
            word("safe", 4.0),
        ]);
        let zh = [Some("回家。注意安全。".to_string())];
        let a = build(&[s.clone()], &zh);
        assert_eq!(a.len(), 2);
        assert_eq!((a[0].end, a[1].start), (3.2, 3.2));
        assert_eq!(a[1].zh.as_deref(), Some("注意安全。"));
        s.words.as_mut().unwrap()[2].s = 1.1;
        assert!(word_clock(&s).is_empty());
        s.words.as_mut().unwrap()[2].s = 3.2;
        s.text = "Go home. Be safe.".into();
        let b = build(&[s], &zh);
        assert_eq!(b.len(), 2);
        assert_ne!(b[1].start, 3.2);
        assert_eq!(b[0].end, b[1].start);
    }

    #[test]
    fn bounded_alignment_preserves_paragraphs_and_rejects_empty_tail() {
        let mut long = segment(&"Go now. ".repeat(150));
        long.end = 301.;
        let a = build(&[long], &[Some("出发。".repeat(150))]);
        assert_eq!(a.len(), 150);
        assert!(
            a.iter()
                .all(|c| c.orig == "Go now." && c.zh.as_deref() == Some("出发。"))
        );
        let mut s = segment("Yes. No.");
        s.words = Some(vec![word("Yes", 1.), word("No", s.end)]);
        let b = build(&[s], &[Some("是。否。".to_string())]);
        assert_eq!(b.len(), 1);
        assert_eq!(b[0].orig, "Yes. No.");
    }

    #[test]
    fn one_translation_is_not_repeated_across_short_utterances() {
        let src = "Yes. We should go. We can start today.";
        let zh = "是的，我们应该出发了。今天就能开始。";
        let a = build(&[segment(src)], &[Some(zh.into())]);
        assert_eq!(a.len(), 2);
        assert_eq!(a[0].orig, "Yes. We should go.");
        assert_eq!(a[1].orig, "We can start today.");
        assert_eq!(a[0].zh.as_deref(), Some("是的，我们应该出发了。"));
        assert_eq!(a[1].zh.as_deref(), Some("今天就能开始。"));
        let single = build(
            &[segment("Ready? Can we start now?")],
            &[Some("准备好出发了吗？".into())],
        );
        assert_eq!(single.len(), 1);
        assert_eq!(single[0].orig, "Ready? Can we start now?");
    }

    #[test]
    fn keep_both_texts_and_punctuation_across_long_clauses() {
        let text = "We left the little village with the first train of the morning and we arrived in the north by the time the sun had set";
        let zh = "我们坐清晨第一班火车离开了那座小村庄，太阳下山的时候已经抵达北方";
        let a = build(&[segment(text)], &[Some(zh.into())]);
        assert_eq!(a.len(), 2);
        assert_eq!(a[0].end, a[1].start);
        assert!(a[1].orig.starts_with("and "));
        assert_eq!(format!("{} {}", a[0].orig, a[1].orig), text);
        assert_eq!(
            a.iter()
                .map(|c| c.zh.as_deref().unwrap())
                .collect::<String>(),
            zh
        );
        let orig = "Dr. Ng measured 3.14 and then stopped.";
        let src = segment(orig);
        let b = build(&[src.clone(), src], &[Some(orig.into()), None]);
        assert_eq!(b.len(), 2);
        assert!(b.iter().all(|cue| cue.zh.is_none() && cue.orig == orig));
    }
}
