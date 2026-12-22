//! [INPUT]: 本地生词卡、播放进度、未读文章和收藏时间。
//! [OUTPUT]: 创建可复习、可续播和可打开的候选，交给 Ranking。
//! [POS]: 按内容类型生成证据。候选构造不写入展示历史。
//! [PROTOCOL]: Update this header on change, then check AGENTS.md
use super::{AssistantNextStep, Ranking, days_elapsed, recency, web_url};
use crate::{
    ambient_brain::strip_markup_and_urls, reading_preferences::normalize_ts_ms, rss_db::RssArticle,
    state::SipState,
};
use std::collections::HashMap;

pub(super) fn add_vocab(state: &SipState, rank: &mut Ranking<'_>) {
    let Ok(book) = subcast_core::vocab::load_book(&state.subcast) else {
        return;
    };
    let due = subcast_core::vocab::review_queue(&book, 0, rank.now);
    let due_count = due.len();
    let queue = if due.is_empty() {
        subcast_core::vocab::review_queue(&book, 5, rank.now)
    } else {
        due
    };
    for word in queue.iter().take(80) {
        let meaning = word.meaning.trim();
        if meaning.is_empty() {
            continue;
        }
        let at = normalize_ts_ms(word.added);
        let mut step =
            AssistantNextStep::new("due_vocab", "vocab", &word.id, &word.word, at, rank.now);
        step.reason_count = due_count as i64;
        if due_count == 0 {
            step.reason_code = "new_vocab".into();
        }
        step.source_name = word
            .show_title
            .clone()
            .filter(|s| !s.trim().is_empty())
            .unwrap_or_else(|| word.episode_title.clone());
        if !word.episode_id.trim().is_empty()
            && let Some(episode) =
                subcast_core::db::get_episode_resolved(&state.subcast.db.lock(), &word.episode_id)
                    .ok()
                    .flatten()
        {
            step.revisit_kind = Some("media".into());
            step.revisit_id = Some(episode.id);
            step.revisit_timestamp_sec =
                (word.start.is_finite() && word.start > 0.0).then_some(word.start);
        }
        step.recall_prompt = non_empty(&word.sentence);
        step.recall_answer = Some(meaning.to_string());
        step.recall_answer_zh = word.sentence_zh.as_deref().and_then(non_empty);
        let score = if due_count == 0 {
            73.0
        } else {
            93.0 + (days_elapsed(rank.now, word.card.due) as f64).min(6.0)
        };
        rank.add(step, score, "");
    }
}

pub(super) fn non_empty(text: &str) -> Option<String> {
    let text = text.trim();
    (!text.is_empty()).then(|| text.to_string())
}

pub(super) fn add_media(state: &SipState, rank: &mut Ranking<'_>) {
    let Ok(episodes) = crate::episode_query::unread_recommendations(state) else {
        return;
    };
    let eligible = episodes
        .into_iter()
        .filter_map(|(episode, saved)| {
            let duration = episode.duration.filter(|d| *d > 0.0)?;
            let progress = episode.progress / duration;
            (0.04..0.92)
                .contains(&progress)
                .then_some((episode, saved, progress))
        })
        .collect::<Vec<_>>();
    let db = state.subcast.db.lock();
    let mut activity = db
        .prepare_cached("SELECT updated_at FROM sync_episodes WHERE episode_id=?1")
        .ok();
    for (episode, saved, progress) in eligible {
        let touched: i64 = activity
            .as_mut()
            .and_then(|query| query.query_row([&episode.id], |row| row.get(0)).ok())
            .unwrap_or_default();
        let at = normalize_ts_ms(touched);
        let mut step = AssistantNextStep::new(
            "unfinished_media",
            "media",
            &episode.id,
            &episode.title,
            at,
            rank.now,
        );
        step.source_id = episode.show_id;
        step.source_name = episode.show_title.unwrap_or_default();
        step.url = episode.link.as_deref().and_then(web_url);
        step.progress = progress;
        step.reason_count = (progress * 100.0).round() as i64;
        let evidence = format!("{} {}", step.title, step.source_name);
        rank.add(
            step,
            76.0 + recency(rank.now, at) + if saved { 4.0 } else { 0.0 },
            &evidence,
        );
    }
}

pub(super) fn add_article(
    rank: &mut Ranking<'_>,
    article: RssArticle,
    clip_times: &HashMap<String, i64>,
    save_times: &HashMap<String, i64>,
) {
    let at = normalize_ts_ms(
        clip_times
            .get(&article.id)
            .or_else(|| save_times.get(&article.id))
            .copied()
            .unwrap_or(article.published_ts),
    );
    let original_url = web_url(&article.link);
    let (signal, base) = if article.origin == "obsidian" && original_url.is_some() {
        ("recent_clipping", 76.0)
    } else if article.is_bookmarked {
        ("saved_unread", 75.0)
    } else {
        ("recent_highlight_match", 64.0)
    };
    let mut step = AssistantNextStep::new(
        signal,
        "article",
        &article.id,
        article.rewrite_title.as_deref().unwrap_or(&article.title),
        at,
        rank.now,
    );
    step.source_id = article.source_id;
    step.source_name = article.source_name;
    step.title_zh = article.title_zh;
    step.url = original_url;
    let excerpt = strip_markup_and_urls(&article.summary, 180);
    let evidence = format!(
        "{} {} {excerpt}",
        article.title,
        step.title_zh.as_deref().unwrap_or("")
    );
    step.source_excerpt = non_empty(&excerpt);
    rank.add(step, base + recency(rank.now, at), &evidence);
}
