//! [INPUT]: recommender 返回按阅读价值排序的候选。书库提供正文和播放进度。profile 提供关注主题。passages 提供正文原句。
//! [OUTPUT]: 限时试读按可定位的原句核对兴趣。为主动推荐和限时选读提供原始关注词。导读出处和观点对照不占推荐名额。长文只推荐切入段，带回唯一可定位的原句。
//! [POS]: 多篇选读补足不同来源。限时选读先找能读完的内容。试读优先保留可定位的原句、续读位置和明确的兴趣。
//! [PROTOCOL]: Update this header on change, then check AGENTS.md
use super::{AssistantMessage, AssistantPickCard, SipState, best_markdown_link};
use crate::{
    ambient_brain::strip_markup_and_urls, query_dsl::estimate_reading_minutes, rss_db::RssArticle,
};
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

fn active_minutes(card: &AssistantPickCard, article: Option<&str>) -> Option<i32> {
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
            let body = article?;
            if body.is_empty() || body.len() > super::passages::MAX_ARTICLE_BYTES {
                return None;
            }
            let text = strip_markup_and_urls(body, body.len());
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

fn quote_topic<'a>(card: &AssistantPickCard, topics: &'a str) -> Option<&'a str> {
    super::profile::matching_topic(topics, "", None, card.start_quote.as_deref()?)
}

// 限时只选一条。不要先按标题排重，同名的短文仍有机会入选。
fn timed_pick(
    mut pool: Vec<AssistantPickCard>,
    budget: i32,
    load: impl Fn(&str) -> Option<RssArticle>,
    topics: &str,
) -> AssistantPickCard {
    let mut preferred = None;
    let mut sample = None;
    for (index, card) in pool.iter_mut().enumerate() {
        if card.is_external {
            continue;
        }
        let article = if card.kind == "article" {
            load(&card.id)
        } else {
            None
        };
        card.estimated_minutes = active_minutes(
            card,
            article.as_ref().and_then(|a| a.content_html.as_deref()),
        );
        let fits = card.estimated_minutes.is_some_and(|m| m <= budget);
        if !fits && preferred.is_some() {
            continue;
        }
        // 书架自动生成的格式说明不能证明这本书适合试读。
        let resume = card.progress > 0.0 && card.progress < 1.0;
        let personal = matches!(
            card.reason_code.as_deref(),
            Some("liked" | "interest" | "related_saved")
        );
        if let Some(article) = article {
            // 已有可读原句后，只额外解析有明确兴趣线索的长文。最终以展示的原句核对。
            let candidate = fits
                || sample.is_none()
                || personal
                || (!topics.trim().is_empty()
                    && article.content_html.as_deref().is_some_and(|body| {
                        body.len() <= super::passages::MAX_ARTICLE_BYTES
                            && super::profile::matching_topic(topics, "", None, body).is_some()
                    }));
            if candidate {
                card.start_quote = super::passages::starting_quote(&article, topics);
            }
        }
        if fits {
            return pool.remove(index);
        }
        if resume || personal || quote_topic(card, topics).is_some() {
            preferred = Some(index);
        } else if card.start_quote.is_some() {
            sample.get_or_insert(index);
        }
    }
    let index = preferred
        .or(sample)
        .or_else(|| {
            pool.iter()
                .position(|c| !c.is_external && !c.summary.is_empty())
        })
        .unwrap_or(0);
    let mut card = pool.remove(index);
    card.sample_only = true;
    card
}

fn select(
    items: &[Value],
    limit: usize,
    budget: Option<i32>,
    excluded: &HashSet<String>,
    load: impl Fn(&str) -> Option<RssArticle>,
    topics: &str,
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
            if budget.is_some() {
                return true;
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
        return vec![timed_pick(pool, budget, load, topics)];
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
        .filter(|p| {
            !matches!(
                p.action_kind.as_deref(),
                Some("compare_source" | super::guided::SOURCE)
            )
        })
        .map(|p| p.id.clone())
        .collect()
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
    let topics = super::profile::preferred_topics(state);
    let load = |id: &str| state.rss_read().get_article(id).ok().flatten();
    let mut cards = select(items, count, budget, &excluded, load, &topics);
    let events = std::cell::LazyCell::new(|| {
        state
            .rss_read()
            .list_recent_behavior_events(30, 250)
            .unwrap_or_default()
    });
    for card in &mut cards {
        if budget.is_none() && !card.is_external && card.kind == "article" {
            card.start_quote =
                load(&card.id).and_then(|a| super::passages::starting_quote(&a, &topics));
        }
        // 长文的兴趣词常在正文深处，标题和摘要不含这个词。
        if matches!(card.reason_code.as_deref(), Some("fresh" | "unread"))
            && quote_topic(card, &topics).is_some()
        {
            card.reason_code = Some("interest".into());
            card.reason_tag = "关注领域".into();
        }
        if card.reason_code.as_deref() == Some("interest")
            && let Some(topic) = super::profile::matching_topic(
                &topics,
                &card.title,
                card.title_zh.as_deref(),
                &format!(
                    "{}\n{}",
                    card.start_quote.as_deref().unwrap_or(""),
                    card.summary
                ),
            )
        {
            card.reason_subject = Some(topic.to_string());
            card.reason_detail = format!("与你在关注领域中写下的「{topic}」相符");
        } else if card.reason_code.as_deref() == Some("liked")
            && let Some(quote) = &card.start_quote
            && let Some(topic) = super::passages::liked_topic(quote, &card.id, &events)
        {
            card.reason_subject = Some(topic.to_string());
            card.reason_detail = format!("你想多看「{topic}」，这段也谈到了它");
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
    fn article(body: &str) -> RssArticle {
        RssArticle {
            content_html: Some(body.to_string()),
            ..Default::default()
        }
    }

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
            "",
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
                |_| None,
                "",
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
            select(
                options,
                1,
                Some(5),
                &HashSet::new(),
                |id| match id {
                    "long" => Some(article(&"这里是很长的文章。".repeat(600))),
                    "short" => Some(article(&"这是一段话。".repeat(45))),
                    _ => None,
                },
                "",
            )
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
    fn trial_prefers_a_readable_passage_over_a_book_format_without_losing_a_resume_point() {
        let quote = "河流生态的变化，能从沿岸水鸟的种类与数量中看出来。";
        let body = format!("<p>{quote}</p>{}", "<p>这里是很长的文章。</p>".repeat(600));
        let mut shelf = item("starter", "book", "library");
        shelf["summary"] = json!("作者 · EPUB 格式电子书，随时沉浸精读");
        shelf["reasonCode"] = json!("shelf");
        let mut long = item("field", "article", "journal");
        long["summary"] = json!("");
        let pick = |items: &[Value], seen: &[&str]| {
            select(
                items,
                1,
                Some(5),
                &seen.iter().map(|s| s.to_string()).collect(),
                |id| match id {
                    "field" => Some(article(&body)),
                    "other" => Some(article(&body.replace(
                        quote,
                        "在谷仓温度一样的条件下，两种酵母的发酵时间仍然不同。",
                    ))),
                    "short" => Some(article(&"这是一段话。".repeat(45))),
                    _ => panic!("不应查询非文章正文"),
                },
                "- 河流生态",
            )
            .remove(0)
        };
        for pair in [[shelf.clone(), long.clone()], [long.clone(), shelf.clone()]] {
            let first = pick(&pair, &[]);
            assert_eq!(first.start_quote.as_deref(), Some(quote));
            assert!(first.sample_only);
            assert_eq!(pick(&pair, &["field"]).id, "starter");
        }
        let unrelated = item("other", "article", "bread");
        let matched = pick(&[unrelated, long.clone()], &[]);
        assert_eq!(matched.id, "field");
        assert_eq!(quote_topic(&matched, "- 河流生态"), Some("河流生态"));
        let mut short = item("short", "article", "notes");
        short["title"] = long["title"].clone();
        let complete = pick(&[long.clone(), short], &[]);
        assert_eq!(complete.id, "short");
        assert!(!complete.sample_only);
        shelf["progress"] = json!(0.45);
        assert_eq!(pick(&[shelf.clone(), long.clone()], &[]).id, "starter");
        shelf["progress"] = json!(0.0);
        shelf["reasonCode"] = json!("liked");
        assert_eq!(pick(&[shelf, long], &[]).id, "starter");
    }

    #[test]
    fn exact_five_minutes_left_is_not_rounded_up_to_six() {
        let mut episode = to_card(&item("episode", "media", "lab")).unwrap();
        episode.duration_sec = Some(3600);
        episode.progress = 3300.0 / 3600.0;
        assert_eq!(active_minutes(&episode, None), Some(5));
        episode.progress = 3299.0 / 3600.0;
        assert_eq!(active_minutes(&episode, None), Some(6));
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
                |_| {
                    Some(RssArticle {
                        content_html: Some(body.to_string()),
                        ..Default::default()
                    })
                },
                "",
            )
            .remove(0)
        };
        let mut local = to_card(&teaser).unwrap();
        local.id = "obsdoc:short".to_string();
        assert_eq!(
            active_minutes(&local, article.content_html.as_deref()),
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
}
