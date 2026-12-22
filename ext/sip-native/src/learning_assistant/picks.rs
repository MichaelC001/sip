//! [INPUT]: recommender 返回按阅读价值排序的候选。书库提供正文和播放进度。profile 提供可核对的关注主题。
//! [OUTPUT]: 按可用时间选内容。观点对照不占推荐名额。长文只推荐切入段，带回唯一可定位的原句。
//! [POS]: 保留首选，补足不同来源。时间有限时优先能读完的条目。
//! [PROTOCOL]: Update this header on change, then check AGENTS.md
use super::{AssistantMessage, AssistantPickCard, SipState, best_markdown_link};
use crate::{ambient_brain::strip_markup_and_urls, query_dsl::estimate_reading_minutes};
use serde_json::Value;
use std::collections::HashSet;

pub(super) fn time_budget(question: &str) -> Option<i32> {
    static DURATION: std::sync::LazyLock<regex::Regex> = std::sync::LazyLock::new(|| {
        regex::Regex::new(r"(?i)([0-9]+|一|两|兩|二|三|五|十|十五|二十|三十|five|ten)\s*(?:分钟|分鐘|分間|分だけ|mins?\b|minutes?\b)").unwrap()
    });
    let lower = question.to_lowercase();
    let amount = DURATION.captures(&lower)?.get(1)?.as_str();
    let n = match amount {
        "一" => 1,
        "两" | "兩" | "二" => 2,
        "三" => 3,
        "五" | "five" => 5,
        "十" | "ten" => 10,
        "十五" => 15,
        "二十" => 20,
        "三十" => 30,
        _ => amount.parse().ok()?,
    };
    (1..=180).contains(&n).then_some(n)
}

fn active_minutes(
    card: &AssistantPickCard,
    article: impl FnOnce() -> Option<String>,
) -> Option<i32> {
    if card.is_external {
        return None;
    }
    match card.kind.as_str() {
        "media" => {
            let duration = card.duration_sec.filter(|&s| s > 0)? as f64;
            // 先还原已播放秒数，避免 55/60 的剩余比例乘回时超过 300 秒。
            let seconds = duration - duration * card.progress.clamp(0.0, 1.0);
            (seconds > 0.0).then_some((seconds / 60.0).ceil() as i32)
        }
        "article" => {
            // 摘要长度不代表阅读耗时，只用已取得的正文。
            let body = article()?;
            if body.is_empty() || body.len() > 800_000 {
                return None;
            }
            let text = strip_markup_and_urls(&body, body.len());
            // 与 articleFulltext.ts 的补抓标准一致。RSS 缺正文时会把摘要放进正文列。
            static EXCERPT: std::sync::LazyLock<regex::Regex> = std::sync::LazyLock::new(|| {
                regex::Regex::new(r"(?i)(?:\.{3}|…|\[\.{3}\]|\[…\]|\bread\s+more\b|\bcontinue\s+reading\b|\bfull\s+story\b|\bview\s+full\s+article\b|阅读原文|查看全文|展开全文|继续阅读)\s*[→»›>]*\s*$").unwrap()
            });
            let local = card.id.starts_with("obsdoc:")
                || card.id.starts_with("social:")
                || card.id.starts_with("x:");
            let web = card.id.starts_with("local:")
                || card.url.as_deref().is_some_and(|url| {
                    url.split_once("://").is_some_and(|(scheme, _)| {
                        scheme.eq_ignore_ascii_case("https") || scheme.eq_ignore_ascii_case("http")
                    })
                });
            let len = text.chars().count();
            if len <= 40 || (!local && web && (len < 240 || (len < 560 && EXCERPT.is_match(&text))))
            {
                return None;
            }
            Some(estimate_reading_minutes(&text))
        }
        _ => None,
    }
}

fn to_card(item: &Value) -> Option<AssistantPickCard> {
    let mut card: AssistantPickCard = serde_json::from_value(item.clone()).ok()?;
    card.title_zh = card.title_zh.filter(|s| !s.trim().is_empty());
    if card.id.trim().is_empty() || (card.title.trim().is_empty() && card.title_zh.is_none()) {
        return None;
    }
    card.url = card
        .url
        .filter(|s| !s.trim().is_empty())
        .or_else(|| card.action_url.clone());
    if card.is_external
        && card.action_kind.as_deref() != Some("discover_book")
        && !card
            .url
            .as_deref()
            .is_some_and(|u| u.starts_with("http://") || u.starts_with("https://"))
    {
        return None;
    }
    card.summary = strip_markup_and_urls(&card.summary, 220);
    Some(card)
}

fn select(
    items: &[Value],
    limit: usize,
    budget: Option<i32>,
    excluded: &HashSet<String>,
    body: impl Fn(&str) -> Option<String>,
) -> Vec<AssistantPickCard> {
    let mut ids = HashSet::new();
    let mut titles = HashSet::new();
    let mut urls = HashSet::new();
    let mut pool: Vec<_> = items
        .iter()
        .filter_map(to_card)
        .filter(|card| {
            if excluded.contains(&card.id) {
                return false;
            }
            let title = card
                .title_zh
                .as_ref()
                .unwrap_or(&card.title)
                .trim()
                .to_lowercase();
            let url = card
                .url
                .as_deref()
                .unwrap_or("")
                .split('#')
                .next()
                .unwrap_or("")
                .trim_end_matches('/');
            if ids.contains(&card.id)
                || titles.contains(&title)
                || (!url.is_empty() && urls.contains(url))
            {
                return false;
            }
            ids.insert(card.id.clone());
            titles.insert(title);
            if !url.is_empty() {
                urls.insert(url.to_owned());
            }
            true
        })
        .collect();
    if limit == 0 || pool.is_empty() {
        return Vec::new();
    }
    if let Some(budget) = budget {
        // 只给一项。在前面的候选已合适时，避免继续读取其余文章。
        for card in &mut pool {
            card.estimated_minutes = active_minutes(card, || body(&card.id));
            if card.estimated_minutes.is_some_and(|m| m <= budget) {
                return vec![card.clone()];
            }
        }
        // 没有可确认能读完的条目时，提供可以先读的一段，不承诺读完。
        let index = pool
            .iter()
            .position(|c| !c.is_external && !c.summary.is_empty())
            .unwrap_or(0);
        let mut card = pool.remove(index);
        card.sample_only = true;
        return vec![card];
    }
    let mut selected = vec![pool.remove(0)];
    while !pool.is_empty() && selected.len() < limit {
        let new_source = |item: &AssistantPickCard| {
            selected
                .iter()
                .all(|c| c.source_id != item.source_id || c.source_name != item.source_name)
        };
        let new_kind = |item: &AssistantPickCard| selected.iter().all(|c| c.kind != item.kind);
        // 只比较前三个备选。外部发现与已订阅内容同等参与。
        let index = pool
            .iter()
            .take(3)
            .position(|c| new_source(c) && new_kind(c))
            .or_else(|| pool.iter().take(3).position(new_source))
            .unwrap_or(0);
        selected.push(pool.remove(index));
    }
    selected
}

pub(super) fn collect_recently_pushed_ids(messages: &[AssistantMessage]) -> HashSet<String> {
    messages
        .iter()
        .rev()
        .take(24)
        .flat_map(|m| &m.picks)
        .filter(|p| p.action_kind.as_deref() != Some("compare_source"))
        .map(|p| p.id.clone())
        .collect()
}

// 限时阅读只精读入选的文章，按用户主题和标题挑一句可定位的原文。
// 在全文重复、没有终止符或含链接的句子不适合直接跳转。
pub(super) fn starting_quote(html: &str, title: &str, topics: &str) -> Option<String> {
    use crate::recommend_terms::{cosine_sim, tokenize};
    if html.len() > 800_000 {
        return None;
    }
    static BLOCKS: std::sync::LazyLock<regex::Regex> =
        std::sync::LazyLock::new(|| regex::Regex::new(r"(?is)<p(?:\s[^>]*)?>(.*?)</p>").unwrap());
    let full = strip_markup_and_urls(html, html.len());
    let title_terms = tokenize(title);
    let mut best = None;
    let mut best_score = -1.0;
    for block in BLOCKS.captures_iter(html).take(120) {
        let paragraph = &block[1];
        if paragraph.contains("http")
            || paragraph.contains("<script")
            || paragraph.contains("<style")
        {
            continue;
        }
        let text = strip_markup_and_urls(paragraph, 1500);
        for part in text.split_inclusive(['。', '！', '？', '!', '?']) {
            for line in part.split_inclusive(". ") {
                let quote = line.trim();
                if !(18..=170).contains(&quote.chars().count())
                    || !quote.ends_with(['。', '！', '？', '.', '?', '!'])
                    || quote == title
                {
                    continue;
                }
                let matched = super::profile::matching_topic(topics, "", None, quote).is_some();
                let similarity = cosine_sim(&title_terms, &tokenize(quote));
                let score = similarity + if matched { 1.0 } else { 0.0 };
                if score <= best_score || full.match_indices(quote).take(2).count() != 1 {
                    continue;
                }
                best = Some(quote.to_string());
                best_score = score;
            }
        }
    }
    best
}

pub(super) fn recommend(
    state: &SipState,
    messages: &[AssistantMessage],
    filter: &str,
    count: usize,
    budget: Option<i32>,
    seed: u64,
) -> Vec<AssistantPickCard> {
    let excluded = collect_recently_pushed_ids(messages);
    let size = if budget.is_some() { 18 } else { 12 };
    let Ok(value) =
        crate::recommender::recommend_for_you(state, size, Some(filter), &excluded, seed)
    else {
        return vec![];
    };
    let Some(items) = value["items"].as_array() else {
        return vec![];
    };
    let mut cards = select(items, count, budget, &excluded, |id| {
        state
            .rss_read()
            .get_article(id)
            .ok()
            .flatten()?
            .content_html
    });
    let topics = std::cell::LazyCell::new(|| super::profile::preferred_topics(state));
    for card in &mut cards {
        if budget.is_some() && !card.is_external && card.kind == "article" {
            let html = state
                .rss_read()
                .get_article(&card.id)
                .ok()
                .flatten()
                .and_then(|a| a.content_html);
            card.start_quote = html
                .as_deref()
                .and_then(|html| starting_quote(html, &card.title, &topics));
        }
        if card.reason_tag == "关注领域"
            && let Some(topic) = super::profile::matching_topic(
                &topics,
                &card.title,
                card.title_zh.as_deref(),
                &card.summary,
            )
        {
            card.reason_detail = format!("与你在关注领域中写下的「{topic}」相符");
        }
    }
    cards
}

pub(super) fn evidence(card: &AssistantPickCard) -> String {
    let mut facts = vec![card.reason_detail.clone()];
    if let Some(minutes) = card.estimated_minutes {
        facts.push(format!("预计剩余 {minutes} 分钟"));
    }
    if card.sample_only {
        facts.push("仅安排试读，不能保证在给定时间内看完".into());
    }
    if let Some(quote) = &card.start_quote {
        facts.push(format!("可点击定位的原句「{quote}」"));
    }
    if !card.summary.is_empty() {
        facts.push(format!("摘要摘录「{}」", card.summary));
    }
    facts
        .into_iter()
        .filter(|s| !s.is_empty())
        .collect::<Vec<_>>()
        .join(" · ")
}

pub(super) fn fallback(picks: &[AssistantPickCard]) -> String {
    picks
        .iter()
        .enumerate()
        .map(|(i, p)| {
            let title = p.title_zh.as_deref().unwrap_or(&p.title);
            let link = best_markdown_link(
                &p.kind,
                &p.id,
                p.url.as_deref(),
                p.is_external,
                p.action_kind.as_deref(),
                title,
            );
            let prompt = match p.action_kind.as_deref() {
                Some("preview_rss") => "看看这个订阅源",
                Some("preview_media") => "听听这个节目",
                Some("discover_book") => "翻翻这本书",
                _ if i > 0 => "换个角度",
                _ if p.kind == "media" => "先听这期",
                _ => "先看这篇",
            };
            let label = title.replace('[', "［").replace(']', "］");
            let why = if !p.reason_detail.is_empty() {
                &p.reason_detail
            } else {
                &p.summary
            };
            if why.is_empty() {
                format!("{prompt} [{label}]({link})")
            } else {
                format!("{prompt} [{label}]({link})。{why}")
            }
        })
        .collect::<Vec<_>>()
        .join("\n\n")
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    fn item(id: &str, kind: &str, source: &str) -> Value {
        json!({"id":id,"title":id,"kind":kind,"sourceId":source,"sourceName":source,"reasonDetail":"延续你的收藏","summary":"<p>来自正文</p>"})
    }
    #[test]
    fn rank_first_then_vary_source_without_starving_one_format() {
        let first = item("bookmarked", "article", "one");
        let second = item("same-source", "article", "one");
        let other = item("different", "article", "two");
        let external = json!({"id":"news","kind":"article","title":"news","sourceId":"n","sourceName":"n","actionUrl":"https://example.org","isExternal":true});
        let cards = select(
            &[first.clone(), second, other, external],
            2,
            None,
            &HashSet::new(),
            |_| panic!("unexpected article read"),
        );
        assert_eq!(cards[0].id, "bookmarked");
        assert_eq!(cards[1].id, "different");
        assert_eq!(cards[0].summary, "来自正文");
        assert!(fallback(&cards[..1]).contains("延续你的收藏"));
        assert!(!fallback(&cards[..1]).contains("两条"));
        assert!(
            select(
                &[first],
                2,
                None,
                &HashSet::from(["bookmarked".into()]),
                |_| None
            )
            .is_empty()
        );
    }
    #[test]
    fn respects_a_real_time_budget_and_does_not_infer_from_an_excerpt() {
        for q in [
            "只有五分钟",
            "我有5分鐘",
            "5 分だけ",
            "five minutes",
            "5 mins",
        ] {
            assert_eq!(time_budget(q), Some(5));
        }
        assert_eq!(time_budget("推荐一篇有关时间的文献"), None);
        let long = item("long", "article", "journal");
        let mut audio = item("episode", "media", "lab");
        audio["durationSec"] = json!(1800);
        audio["progress"] = json!(0.9);
        let short = item("short", "article", "blog");
        let select_for = |options: &[Value]| {
            select(options, 1, Some(5), &HashSet::new(), |id| match id {
                "long" => Some("这里是很长的文章。".repeat(600)),
                "short" => Some("这是一段话。".repeat(45)),
                _ => None,
            })
        };
        let picks = select_for(&[long.clone(), audio, short.clone()]);
        assert_eq!(picks[0].id, "episode");
        assert_eq!(picks[0].estimated_minutes, Some(3));
        let picks = select_for(&[long.clone(), short]);
        assert_eq!(picks[0].id, "short");
        assert!(!picks[0].sample_only);
        let picks = select_for(&[long, item("no-body", "article", "feed")]);
        assert!(picks[0].sample_only);
    }
    #[test]
    fn exact_five_minutes_left_is_not_rounded_up_to_six() {
        let mut episode = to_card(&item("episode", "media", "lab")).unwrap();
        episode.duration_sec = Some(3600);
        episode.progress = 3300.0 / 3600.0;
        assert_eq!(active_minutes(&episode, || None), Some(5));
        episode.progress = 3299.0 / 3600.0;
        assert_eq!(active_minutes(&episode, || None), Some(6));
    }

    #[test]
    fn feed_description_is_a_sample_until_the_full_article_is_available() {
        // 走真实订阅解析。未提供正文时，description 也会出现在 content_html 中。
        let xml = r#"<rss version="2.0"><channel><title>Field notes</title>
            <item><title>River restoration</title><link>https://example.org/river</link>
            <description>A river restored after decades of damage is slowly bringing back native plants.</description>
            </item></channel></rss>"#;
        let (_, _, articles) =
            crate::rss_api::parse_feed_xml("field", "https://example.org/rss", "Field notes", xml)
                .unwrap();
        let article = &articles[0];
        let mut teaser = item(&article.id, "article", "field");
        teaser["url"] = json!(article.link);
        teaser["summary"] = json!(article.summary);
        assert_eq!(
            article.content_html.as_deref(),
            Some(article.summary.as_str())
        );
        let pick = |body: &str| {
            select(
                std::slice::from_ref(&teaser),
                1,
                Some(5),
                &HashSet::new(),
                |_| Some(body.to_string()),
            )
            .remove(0)
        };
        let mut local = to_card(&teaser).unwrap();
        local.id = "obsdoc:short".to_string();
        assert_eq!(
            active_minutes(&local, || article.content_html.clone()),
            Some(1)
        );
        let sample = pick(article.content_html.as_deref().unwrap());
        assert!(sample.sample_only);
        assert_eq!(sample.estimated_minutes, None);
        let paragraph = "河流周围的植物群落发生了改变。".repeat(20);
        for tail in ["…", "继续阅读", "Read more →", "View full article"] {
            let sample = pick(&format!("<p>{paragraph}</p><a>{tail}</a>"));
            assert!(sample.sample_only);
            assert_eq!(sample.estimated_minutes, None);
        }
        let complete = pick(&format!("<p>{paragraph}</p>"));
        assert!(!complete.sample_only);
        assert_eq!(complete.estimated_minutes, Some(1));
    }

    #[test]
    fn short_read_finds_a_unique_sentence_about_the_readers_interest() {
        let target = "河流生态的变化，能从沿岸水鸟的种类与数量中看出来。";
        let repeat = "沿着小径走到底，能看见浅滩上还有许多水鸟。";
        let html = format!(
            "<p>{repeat}</p><p>{repeat}</p><p>清晨的雾气散开后，对岸的芦苇露出了轮廓。{target}</p>"
        );
        assert_eq!(
            starting_quote(&html, "湿地笔记", "- 河流生态").as_deref(),
            Some(target)
        );
        assert_eq!(
            starting_quote(&format!("<p>{repeat}</p><p>{repeat}</p>"), "水鸟", ""),
            None
        );
        let english = "Retrieval practice beats repeated reading.";
        let html = format!("<p>We recorded three groups in May. <em>{english}</em></p>");
        assert_eq!(
            starting_quote(&html, "Learning", "- retrieval practice").as_deref(),
            Some(english)
        );
        assert_eq!(starting_quote("<p>图 2</p>", "正文", ""), None);
    }
}
