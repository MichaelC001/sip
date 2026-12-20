/**
 * [INPUT]: video_captions 提供原话、逐行译文、镜内起音比例和分句规则。
 * [OUTPUT]: measured 返回共用实测切点的两组字幕。证据不足返回 None。
 * [POS]: 在按屏宽切词前保留短句。仅在停顿一一对应时将长句分给多行译文。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
use super::{
    Phrase, caption_phrases, clauses, comma, is_question, last_mark, line, phrase_run, readable,
    short, translated_sentences,
};

pub(super) fn measured(
    text: &str,
    summary: &str,
    speech: f64,
    marks: &[f64],
) -> Option<(Vec<Phrase>, Vec<Phrase>)> {
    if marks.is_empty() || !summary.contains('\n') {
        return None;
    }
    let lines = translated_sentences(summary);
    if lines.len() < 2 || !lines.iter().all(|s| short(s)) {
        return None;
    }
    let spoken = translated_sentences(text);
    let (parts, starts) = if spoken.len() == lines.len() {
        sentences(text, &spoken, &lines, speech, marks)?
    } else if spoken.len() == 1 && !short(summary) {
        let parts = caption_phrases(text, speech, marks);
        let starts = clause_starts(&parts, &lines, speech)?;
        (parts, starts)
    } else {
        return None;
    };
    let mut translation = Vec::with_capacity(lines.len());
    for (i, &at) in starts.iter().enumerate() {
        let end = starts.get(i + 1).copied().unwrap_or(1.);
        if !readable(lines[i], (end - at) * speech) {
            return None;
        }
        translation.push(line(at, lines[i]));
    }
    Some((parts, translation))
}

// 先按原话句界分，再在每句内按屏宽分。保留句间空白，SRT 拼接后仍是原稿。
fn sentences(
    mut rest: &str,
    spoken: &[&str],
    lines: &[&str],
    speech: f64,
    mut marks: &[f64],
) -> Option<(Vec<Phrase>, Vec<f64>)> {
    let mut parts = vec![];
    let mut starts = vec![];
    for (sentence, translation) in spoken.iter().zip(lines) {
        if is_question(sentence) != is_question(translation) {
            return None;
        }
        let tail = rest.trim_start().strip_prefix(*sentence)?.trim_start();
        let original = &rest[..rest.len() - tail.len()];
        let n = original.chars().filter(|c| c.is_alphanumeric()).count();
        let (ticks, remaining) = marks.split_at_checked(n)?;
        let first = if parts.is_empty() {
            0.
        } else {
            *ticks.first()?
        };
        let group = phrase_run(original, speech, ticks, first);
        starts.push(group.first()?.at);
        parts.extend(group);
        rest = tail;
        marks = remaining;
    }
    (rest.is_empty() && marks.is_empty()).then_some((parts, starts))
}

// 一句原话拆成多行译文时，译文内部的逗号也占一个停顿。
// 只有句界落在分句起音且两侧确有间隔，才让整行跟着换。
fn clause_starts(parts: &[Phrase], lines: &[&str], speech: f64) -> Option<Vec<f64>> {
    if parts.len() < lines.len()
        || lines.iter().any(|s| is_question(s))
        || is_question(&parts.last()?.original)
        || !parts[..parts.len() - 1]
            .iter()
            .all(|p| last_mark(&p.original).is_some_and(comma))
    {
        return None;
    }
    let mut starts = vec![];
    let mut index = 0;
    for text in lines {
        let at = parts.get(index)?.at;
        if index > 0 && (at - parts[index - 1].marks.last()?) * speech < 0.2 {
            return None;
        }
        starts.push(at);
        let group = clauses(text);
        if group.iter().any(|s| !s.chars().any(char::is_alphanumeric)) {
            return None;
        }
        index += group.len();
    }
    (index == parts.len()).then_some(starts)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::video_captions::cue;
    use crate::video_prompt::VideoScene;

    fn harbor() -> VideoScene {
        VideoScene {
            narration: "船驶进港口，工人们卸下货，另一班人接手。".into(),
            subtitle_secondary: "As the boat comes into port, the crew unloads 3,000 parcels.\nA different team takes over at the dock.".into(),
            start_sec: 10.,
            end_sec: 16.,
            spoken_at: vec![
                10., 10.16, 10.32, 10.48, 10.64, 11.2, 11.36, 11.52, 11.68, 11.84, 12.,
                13.1, 13.28, 13.46, 13.64, 13.82, 14.,
            ],
            ..Default::default()
        }
    }

    #[test]
    fn one_spoken_sentence_can_time_two_complete_lines() {
        let scene = harbor();
        let c = cue(&scene, true, false, true);
        assert_eq!(c.translation_starts(), Some(vec![0, 2]));
        assert_eq!(
            c.translation[0].text,
            scene.subtitle_secondary.lines().next().unwrap()
        );
        assert_eq!(
            c.translation[1].text,
            "A different team takes over at the dock."
        );
        assert!((c.start_sec + c.translation[1].at * c.speech - 13.1).abs() < 1e-8);
        assert_eq!(cue(&scene, true, false, false).parts.len(), c.parts.len());
    }

    #[test]
    fn short_question_and_answer_keep_their_own_starts_and_all_word_marks() {
        let scene = VideoScene {
            narration: "下雨呢？他们改在室内演出。".into(),
            subtitle_secondary: "What if it rains?\nThey perform indoors.".into(),
            end_sec: 4.4,
            spoken_at: vec![
                0.08, 0.24, 0.48, 1.52, 1.68, 1.84, 2., 2.16, 2.32, 2.48, 2.64,
            ],
            ..Default::default()
        };
        let c = cue(&scene, true, false, true);
        assert_eq!(c.translation_starts(), Some(vec![0, 1]));
        assert_eq!(c.parts[0].text, "下雨呢？");
        assert_eq!(c.translation[0].text, "What if it rains?");
        assert!((c.translation[1].at * c.speech - 1.52).abs() < 1e-8);
        let marks: Vec<_> = c.parts.iter().flat_map(|s| &s.marks).collect();
        assert_eq!(marks.len(), scene.spoken_at.len());
        for (tick, at) in marks.into_iter().zip(&scene.spoken_at) {
            assert!((*tick * c.speech - at).abs() < 1e-8);
        }
    }

    #[test]
    fn ambiguous_or_unreadable_breaks_fall_back_without_a_guessed_match() {
        let scene = harbor();
        let text = &scene.narration;
        let summary = &scene.subtitle_secondary;
        let mut marks: Vec<_> = scene
            .spoken_at
            .iter()
            .map(|x| (x - scene.start_sec) / 6.)
            .collect();
        assert!(measured(text, summary, 6., &[]).is_none());
        assert!(measured(text, &summary.replace("port,", "port"), 6., &marks).is_none());
        assert!(measured(text, &summary.replace('\n', " "), 6., &marks).is_none());
        assert!(measured(text, summary, 2., &marks).is_none());
        assert!(
            measured(
                "下雨呢？改在室内。",
                "Stay inside.\nIs it raining?",
                6.,
                &marks[..7]
            )
            .is_none()
        );
        marks[11] = marks[10] + 0.02;
        assert!(measured(text, summary, 6., &marks).is_none());
    }
}
