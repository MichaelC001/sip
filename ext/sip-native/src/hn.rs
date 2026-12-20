/**
 * [INPUT]: depends on reqwest::Client, rss_db::RssArticle, social::{SocialLinkCard, SocialPostMeta, domain_from_url, plain_social_text_to_html, strip_tags_keep_breaks}
 * [OUTPUT]: exports HnMeta, HnStory, HnComment, HnBestComment, HnCommentTranslation, HnStanceShare, HnDebateSide, HnDiscussionTopic, HnMentionedResource, HnDiscussionArticle, HnDiscussionBundle, fetch_hn_topic_stories, fetch_firebase_items, select_best_comments, extract_hn_id_from_url, and story_to_article
 * [POS]: Core Hacker News domain types, scoring heuristics (Rising/Product Radar/Best Comments), and dual-track story feed fetcher (hn.qiaomu.ai cloud snapshot + local Algolia/Firebase fallback)
 * [PROTOCOL]: Update this header on change, then check GEMINI.md
 */
use crate::rss_db::RssArticle;
use crate::social::{
    domain_from_url, plain_social_text_to_html, strip_tags_keep_breaks, SocialLinkCard,
    SocialPostMeta,
};
use crate::state::SipState;
use anyhow::{anyhow, Result};
use once_cell::sync::Lazy;
use regex::Regex;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::{BTreeMap, HashSet};
use std::time::Duration;
use tokio::task::JoinSet;

pub(crate) const CLOUD_TIMEOUT_SECS: u64 = 5;
pub(crate) const LOCAL_TIMEOUT_SECS: u64 = 8;

static REASONING_RE: Lazy<Regex> = Lazy::new(|| {
    Regex::new(r"(?i)因为|所以|但是|不过|问题|经验|建议|取舍|权衡|风险|成本|实践|原因|对比|反例|性能|延迟|调试|维护|部署|however|because|trade-?off|experience|latency|debug|cost|risk|maintain|deploy|performance").unwrap()
});
static LOW_SIGNAL_RE: Lazy<Regex> = Lazy::new(|| {
    Regex::new(r"(?i)^\s*(thanks|thank you|哈哈|呵呵|lol|agree|same|\+1|this\.?|cool|nice)\b").unwrap()
});
static SUBSTANTIVE_RE: Lazy<Regex> = Lazy::new(|| {
    Regex::new(r"(?i)[。！？.!?]|因为|所以|但是|不过|如果|when|because|but|however|if").unwrap()
});
static PRODUCT_TITLE_RE: Lazy<Regex> = Lazy::new(|| {
    Regex::new(r"(?i)\b(show hn|launch hn|api|sdk|agent|browser|editor|database|devtool|developer|open source|github|tool|app)\b").unwrap()
});
static HN_ID_RE: Lazy<Regex> = Lazy::new(|| Regex::new(r"(?:id=|/items?/)(\d{5,12})").unwrap());

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HnMeta {
    pub hn_id: String,
    pub comments_url: String,
    pub domain: String,
    pub topic_id: String,
    pub topic_label: String,
    #[serde(default)]
    pub article_ready: bool,
    #[serde(default)]
    pub comments_count: usize,
    #[serde(default)]
    pub best_count: usize,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
    #[serde(default = "default_cloud_mode")]
    pub source_mode: String,
    #[serde(default)]
    pub is_self_post: bool,
}

fn default_cloud_mode() -> String {
    "cloud".to_string()
}

#[derive(Clone, Debug, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct HnStory {
    #[serde(default)]
    pub id: String,
    #[serde(default)]
    pub hn_id: Option<String>,
    #[serde(default)]
    pub title: String,
    #[serde(default)]
    pub title_zh: String,
    #[serde(default)]
    pub summary_zh: String,
    #[serde(default)]
    pub url: String,
    #[serde(default)]
    pub comments_url: String,
    #[serde(default)]
    pub domain: String,
    #[serde(default)]
    pub author: String,
    #[serde(default)]
    pub points: Option<i64>,
    #[serde(default)]
    pub comments: Option<i64>,
    #[serde(default)]
    pub published_at: Option<String>,
    #[serde(default)]
    pub published_ts: i64,
    #[serde(default)]
    pub topic_id: String,
    #[serde(default)]
    pub topic_label: String,
    #[serde(default)]
    pub story_text: String,
    #[serde(default)]
    pub reason: Option<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct HnComment {
    #[serde(default)]
    pub id: String,
    #[serde(default)]
    pub author: String,
    #[serde(default)]
    pub text_html: String,
    #[serde(default)]
    pub text_plain: String,
    #[serde(default)]
    pub url: String,
    #[serde(default)]
    pub published_at: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub parent_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reply_to: Option<String>,
    #[serde(default)]
    pub depth: u8,
    #[serde(default)]
    pub is_op: bool,
}

#[derive(Clone, Debug, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct HnBestComment {
    #[serde(default)]
    pub id: String,
    #[serde(default)]
    pub author: String,
    #[serde(default)]
    pub text_html: String,
    #[serde(default)]
    pub text_plain: String,
    #[serde(default)]
    pub url: String,
    #[serde(default)]
    pub published_at: Option<String>,
    #[serde(default)]
    pub score: i32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub parent_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reply_to: Option<String>,
    #[serde(default)]
    pub depth: u8,
    #[serde(default)]
    pub is_op: bool,
}

#[derive(Clone, Debug, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct HnCommentTranslation {
    #[serde(default)]
    pub id: String,
    #[serde(default)]
    pub text_zh: String,
    #[serde(default)]
    pub status: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model: Option<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct HnDiscussionQuote {
    #[serde(default)]
    pub author: String,
    #[serde(default)]
    pub point: String,
    #[serde(default)]
    pub quote: String,
}

#[derive(Clone, Debug, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct HnDiscussionSection {
    #[serde(default)]
    pub heading: String,
    #[serde(default)]
    pub body: String,
}

#[derive(Clone, Debug, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct HnStanceShare {
    #[serde(default)]
    pub label: String,
    #[serde(default)]
    pub pct: u8,
    #[serde(default)]
    pub tone: String,
}

#[derive(Clone, Debug, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct HnDebateSide {
    #[serde(default)]
    pub stance: String,
    #[serde(default)]
    pub summary: String,
    #[serde(default)]
    pub authors: Vec<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct HnDiscussionTopic {
    #[serde(default)]
    pub heading: String,
    #[serde(default)]
    pub summary: String,
    #[serde(default)]
    pub authors: Vec<String>,
    #[serde(default)]
    pub sides: Vec<HnDebateSide>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub op_note: Option<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct HnMentionedResource {
    #[serde(default)]
    pub name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub url: Option<String>,
    #[serde(default)]
    pub why: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub author: Option<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct HnDiscussionArticle {
    #[serde(default)]
    pub story_id: String,
    #[serde(default)]
    pub status: String,
    #[serde(default)]
    pub title: String,
    #[serde(default)]
    pub lead: String,
    #[serde(default)]
    pub sections: Vec<HnDiscussionSection>,
    #[serde(default)]
    pub highlights: Vec<String>,
    #[serde(default)]
    pub comment_quotes: Vec<HnDiscussionQuote>,
    #[serde(default)]
    pub disagreements: Vec<String>,
    #[serde(default)]
    pub takeaways: Vec<String>,
    #[serde(default)]
    pub schema_version: u8,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub mood: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub verdict: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub fact_check: Option<String>,
    #[serde(default)]
    pub stances: Vec<HnStanceShare>,
    #[serde(default)]
    pub topics: Vec<HnDiscussionTopic>,
    #[serde(default)]
    pub resources: Vec<HnMentionedResource>,
    #[serde(default)]
    pub follow_ups: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub body_md: Option<String>,
    #[serde(default)]
    pub mentioned_authors: Vec<String>,
    #[serde(default)]
    pub source_comment_count: usize,
    #[serde(default)]
    pub model: String,
    #[serde(default)]
    pub updated_at: String,
    #[serde(default)]
    pub signature: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HnDiscussionBundle {
    pub hn_id: String,
    pub story: HnStory,
    pub comments: Vec<HnComment>,
    pub translations: BTreeMap<String, HnCommentTranslation>,
    pub best_comments: Vec<HnBestComment>,
    pub article: Option<HnDiscussionArticle>,
    pub comments_status: String,
    pub source_mode: String,
    pub fetched_at: i64,
}

#[derive(Clone, Debug, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub(crate) struct CloudDiscussionMeta {
    #[serde(default)]
    pub article_ready: bool,
    #[serde(default)]
    pub comments_count: usize,
    #[serde(default)]
    pub best_count: usize,
}

pub fn topic_meta(topic: &str) -> (&'static str, &'static str, &'static str) {
    match topic.trim() {
        "rising" => ("rising", "升温榜", "https://news.ycombinator.com/"),
        "productRadar" | "productradar" => {
            ("productRadar", "产品雷达", "https://news.ycombinator.com/show")
        }
        "active" => ("active", "热议讨论", "https://news.ycombinator.com/active"),
        "show" => ("show", "Show HN", "https://news.ycombinator.com/show"),
        "launches" => ("launches", "Launch HN", "https://news.ycombinator.com/launches"),
        "claude" => ("claude", "Claude", "https://news.ycombinator.com/"),
        "gpt" => ("gpt", "GPT", "https://news.ycombinator.com/"),
        "skill" => ("skill", "Skill / MCP", "https://news.ycombinator.com/"),
        "ask" => ("ask", "Ask HN", "https://news.ycombinator.com/ask"),
        "best" => ("best", "Hacker News Best", "https://news.ycombinator.com/best"),
        _ => ("frontpage", "Hacker News 热门", "https://news.ycombinator.com/"),
    }
}

pub fn extract_hn_id_from_url(raw: &str) -> Option<String> {
    let t = raw.trim();
    if t.len() >= 5 && t.chars().all(|c| c.is_ascii_digit()) {
        return Some(t.to_string());
    }
    HN_ID_RE
        .captures(t)
        .and_then(|c| c.get(1))
        .map(|m| m.as_str().to_string())
}

pub(crate) fn clean_hn_origin(raw: &str) -> String {
    let t = raw.trim().trim_end_matches('/');
    if t.is_empty() {
        "https://hn.qiaomu.ai".to_string()
    } else {
        t.to_string()
    }
}

pub(crate) fn parse_ts_ms(iso: Option<&str>) -> i64 {
    iso.and_then(|s| chrono::DateTime::parse_from_rfc3339(s).ok())
        .map(|dt| dt.timestamp_millis())
        .unwrap_or_else(|| chrono::Utc::now().timestamp_millis())
}

fn age_hours_from_ms(ts_ms: i64) -> f64 {
    let now = chrono::Utc::now().timestamp_millis();
    if ts_ms <= 0 || ts_ms > now {
        return 1.0;
    }
    ((now - ts_ms) as f64 / 3_600_000.0).max(1.0)
}

pub fn heat_score(points: i64, comments: i64, age_hours: f64) -> f64 {
    (points as f64) * 1.15 + (comments as f64) * 2.4 - age_hours.max(1.0) * 1.6
}

pub fn product_score(story: &HnStory) -> f64 {
    let lower = story.title.to_ascii_lowercase();
    let launch_boost = if story.topic_id == "launches" || lower.starts_with("launch hn") {
        55.0
    } else {
        0.0
    };
    let show_boost = if story.topic_id == "show" || lower.starts_with("show hn") {
        45.0
    } else {
        0.0
    };
    heat_score(
        story.points.unwrap_or(0),
        story.comments.unwrap_or(0),
        age_hours_from_ms(story.published_ts),
    ) + launch_boost
        + show_boost
}

fn score_comment(comment: &HnComment, translations: &BTreeMap<String, HnCommentTranslation>) -> i32 {
    let text = translations
        .get(&comment.id)
        .map(|t| t.text_zh.trim())
        .filter(|s| !s.is_empty())
        .unwrap_or(comment.text_plain.trim());
    let len = text.chars().count() as i32;
    if len < 18 {
        return 0;
    }
    let has_link = text.contains("http") || text.contains("www.");
    let low_signal = LOW_SIGNAL_RE.is_match(text);
    let fb = if low_signal && len < 80 {
        0
    } else {
        let mut s = (len / 22).min(28);
        if REASONING_RE.is_match(text) {
            s += 8;
        }
        if SUBSTANTIVE_RE.is_match(text) {
            s += 4;
        }
        if has_link {
            s += 3;
        }
        if len > 1200 {
            s -= 6;
        }
        if low_signal {
            s -= 10;
        }
        s.max(0)
    };
    let mut primary = if len >= 80 { (len / 18).min(60) } else { 0 };
    if text.contains('?') || text.contains('？') {
        primary += 4;
    }
    if REASONING_RE.is_match(text) {
        primary += 12;
    }
    if has_link {
        primary += 3;
    }
    if len > 900 {
        primary -= 8;
    }
    if low_signal {
        primary -= 10;
    }
    fb.max(primary.max(0))
}

pub fn select_best_comments(
    comments: &[HnComment],
    translations: &BTreeMap<String, HnCommentTranslation>,
    limit: usize,
) -> Vec<HnBestComment> {
    let mut scored: Vec<HnBestComment> = comments
        .iter()
        .filter_map(|c| {
            let score = score_comment(c, translations);
            (score > 0).then(|| HnBestComment {
                id: c.id.clone(),
                author: c.author.clone(),
                text_html: c.text_html.clone(),
                text_plain: c.text_plain.clone(),
                url: c.url.clone(),
                published_at: c.published_at.clone(),
                score,
                parent_id: c.parent_id.clone(),
                reply_to: c.reply_to.clone(),
                depth: c.depth,
                is_op: c.is_op,
            })
        })
        .collect();
    scored.sort_by(|a, b| {
        b.score
            .cmp(&a.score)
            .then_with(|| a.published_at.cmp(&b.published_at))
    });
    scored.truncate(limit);
    scored
}

pub(crate) fn story_to_article(
    feed_id: &str,
    story: &HnStory,
    meta_hint: Option<&CloudDiscussionMeta>,
    source_mode: &str,
) -> RssArticle {
    let hn_id = story
        .hn_id
        .as_deref()
        .filter(|s| !s.is_empty())
        .unwrap_or(story.id.as_str())
        .to_string();
    let comments_url = if story.comments_url.trim().is_empty() {
        format!("https://news.ycombinator.com/item?id={hn_id}")
    } else {
        story.comments_url.clone()
    };
    let ext_url = if story.url.trim().is_empty() {
        comments_url.clone()
    } else {
        story.url.clone()
    };
    let is_self_post = ext_url == comments_url || ext_url.contains("news.ycombinator.com/item");
    let dom = if story.domain.trim().is_empty() {
        domain_from_url(&ext_url)
    } else {
        story.domain.clone()
    };
    let points = story.points.unwrap_or(0);
    let comments = story.comments.unwrap_or(0);
    let author = if story.author.trim().is_empty() {
        "hn".to_string()
    } else {
        story.author.clone()
    };
    let title_zh = (!story.title_zh.trim().is_empty()).then(|| story.title_zh.trim().to_string());
    let clean_summary_zh = story.summary_zh.trim();
    let has_real_summary_zh = !clean_summary_zh.is_empty()
        && !clean_summary_zh.contains("中文翻译暂未准备");
    let summary = if has_real_summary_zh {
        clean_summary_zh.to_string()
    } else if !story.story_text.trim().is_empty() {
        story.story_text.chars().take(240).collect()
    } else {
        String::new()
    };
    let card = SocialLinkCard {
        url: ext_url.clone(),
        title: story.title.clone(),
        description: format!("{dom} · {points}▲ · {comments} 评论"),
        thumb: None,
        domain: dom.clone(),
    };
    let hn_card = SocialLinkCard {
        url: comments_url.clone(),
        title: format!("Hacker News 原讨论（{comments} 条评论）"),
        description: String::new(),
        thumb: None,
        domain: "news.ycombinator.com".to_string(),
    };
    let links = if !is_self_post {
        vec![card.clone(), hn_card]
    } else {
        vec![card.clone()]
    };
    let hn_meta = HnMeta {
        hn_id: hn_id.clone(),
        comments_url: comments_url.clone(),
        domain: dom,
        topic_id: story.topic_id.clone(),
        topic_label: story.topic_label.clone(),
        article_ready: meta_hint.is_some_and(|m| m.article_ready),
        comments_count: meta_hint
            .map(|m| m.comments_count)
            .filter(|&n| n > 0)
            .unwrap_or_else(|| comments.max(0) as usize),
        best_count: meta_hint.map(|m| m.best_count).unwrap_or(0),
        reason: story.reason.clone(),
        source_mode: source_mode.to_string(),
        is_self_post,
    };
    let meta = SocialPostMeta {
        platform: "hn".to_string(),
        author,
        handle: format!("hn:{}", story.author),
        avatar: None,
        images: Vec::new(),
        video: None,
        quoted: None,
        link_card: Some(card),
        links,
        repost_by: None,
        likes: points,
        reposts: 0,
        replies: comments,
        is_repost: false,
        hn: Some(hn_meta),
        ..Default::default()
    };
    let content_html = (is_self_post && !story.story_text.trim().is_empty())
        .then(|| plain_social_text_to_html(&story.story_text));
    let ts = if story.published_ts > 0 {
        story.published_ts
    } else {
        parse_ts_ms(story.published_at.as_deref())
    };
    let source_name = if story.topic_label.trim().is_empty() {
        "Hacker News".to_string()
    } else {
        story.topic_label.clone()
    };

    RssArticle {
        id: format!("{feed_id}:hn:{hn_id}"),
        source_id: feed_id.to_string(),
        source_name,
        origin: "social".to_string(),
        title: story.title.clone(),
        title_zh,
        summary,
        link: ext_url,
        image: None,
        audio_url: None,
        video_url: None,
        published: story.published_at.clone(),
        published_ts: ts,
        content_html,
        rewrite_title: None,
        rewrite_body: None,
        translation_md: None,
        is_read: false,
        is_bookmarked: false,
        has_rewrite: false,
        has_translation: false,
        local_path: None,
        labels: vec!["Hacker News".to_string()],
        doc_note: None,
        triage_status: String::new(),
        reading_minutes: 1,
        highlight_count: 0,
        social_meta_json: serde_json::to_string(&meta).ok(),
    }
}

pub(crate) async fn fetch_firebase_items(http: &reqwest::Client, ids: &[u64]) -> Vec<Value> {
    let mut results: Vec<(usize, Value)> = Vec::with_capacity(ids.len());
    for (chunk_idx, chunk) in ids.chunks(8).enumerate() {
        let mut set = JoinSet::new();
        for (offset, &id) in chunk.iter().enumerate() {
            let client = http.clone();
            let pos = chunk_idx * 8 + offset;
            set.spawn(async move {
                let url = format!("https://hacker-news.firebaseio.com/v0/item/{id}.json");
                let val = client
                    .get(&url)
                    .timeout(Duration::from_secs(LOCAL_TIMEOUT_SECS))
                    .send()
                    .await
                    .ok()?
                    .json::<Value>()
                    .await
                    .ok()?;
                Some((pos, val))
            });
        }
        while let Some(res) = set.join_next().await {
            if let Ok(Some(pair)) = res {
                results.push(pair);
            }
        }
    }
    results.sort_by_key(|(pos, _)| *pos);
    results.into_iter().map(|(_, v)| v).collect()
}

async fn fetch_cloud_stories(
    state: &SipState,
    origin: &str,
    topic: &str,
) -> Result<(Vec<HnStory>, BTreeMap<String, CloudDiscussionMeta>)> {
    let (canonical, label, _) = topic_meta(topic);
    if canonical == "rising" || canonical == "productRadar" {
        let v: Value = state
            .http()
            .get(format!("{origin}/api/insights"))
            .timeout(Duration::from_secs(CLOUD_TIMEOUT_SECS))
            .send()
            .await?
            .error_for_status()?
            .json()
            .await?;
        let key = if canonical == "rising" { "rising" } else { "productRadar" };
        let items = v
            .pointer(&format!("/insights/{key}"))
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default();
        if items.is_empty() {
            return Err(anyhow!("cloud insights empty"));
        }
        let disc_map: BTreeMap<String, CloudDiscussionMeta> = v
            .get("discussions")
            .and_then(|d| serde_json::from_value(d.clone()).ok())
            .unwrap_or_default();
        let stories = items
            .into_iter()
            .filter_map(|item| {
                let mut s: HnStory = serde_json::from_value(item).ok()?;
                let id = s.hn_id.clone().unwrap_or_else(|| s.id.clone());
                if id.is_empty() {
                    return None;
                }
                if s.comments_url.is_empty() {
                    s.comments_url = format!("https://news.ycombinator.com/item?id={id}");
                }
                s.published_ts = parse_ts_ms(s.published_at.as_deref());
                s.topic_id = canonical.to_string();
                s.topic_label = label.to_string();
                Some(s)
            })
            .collect();
        return Ok((stories, disc_map));
    }

    let url = format!("{origin}/api/stories?topic={canonical}&pointsSort=desc&limit=30");
    let v: Value = state
        .http()
        .get(&url)
        .timeout(Duration::from_secs(CLOUD_TIMEOUT_SECS))
        .send()
        .await?
        .error_for_status()?
        .json()
        .await?;
    let raw_stories = v.get("stories").and_then(Value::as_array).cloned().unwrap_or_default();
    if raw_stories.is_empty() {
        return Err(anyhow!("cloud stories empty"));
    }
    let tr_map = v.get("translations").and_then(Value::as_object);
    let disc_map: BTreeMap<String, CloudDiscussionMeta> = v
        .get("discussions")
        .and_then(|d| serde_json::from_value(d.clone()).ok())
        .unwrap_or_default();
    let stories = raw_stories
        .into_iter()
        .filter_map(|item| {
            let mut s: HnStory = serde_json::from_value(item).ok()?;
            if let Some(tr) = tr_map.and_then(|m| m.get(&s.id)) {
                if let Some(tzh) = tr.get("titleZh").and_then(Value::as_str) {
                    s.title_zh = tzh.to_string();
                }
                if let Some(szh) = tr.get("summaryZh").and_then(Value::as_str) {
                    s.summary_zh = szh.to_string();
                }
            }
            s.published_ts = parse_ts_ms(s.published_at.as_deref());
            if s.topic_id.is_empty() {
                s.topic_id = canonical.to_string();
            }
            if s.topic_label.is_empty() {
                s.topic_label = label.to_string();
            }
            Some(s)
        })
        .collect();
    Ok((stories, disc_map))
}

async fn fetch_algolia_search(state: &SipState, url: &str, topic_id: &str, label: &str) -> Result<Vec<HnStory>> {
    let v: Value = state
        .http()
        .get(url)
        .timeout(Duration::from_secs(LOCAL_TIMEOUT_SECS))
        .send()
        .await?
        .error_for_status()?
        .json()
        .await?;
    let hits = v.get("hits").and_then(Value::as_array).cloned().unwrap_or_default();
    Ok(hits
        .into_iter()
        .filter_map(|h| {
            let oid = h.get("objectID").and_then(Value::as_str)?.trim().to_string();
            let title = h.get("title").and_then(Value::as_str)?.trim().to_string();
            if oid.is_empty() || title.is_empty() {
                return None;
            }
            let comments_url = format!("https://news.ycombinator.com/item?id={oid}");
            let ext_url = h
                .get("url")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .unwrap_or(&comments_url)
                .to_string();
            let ts_sec = h.get("created_at_i").and_then(Value::as_i64).unwrap_or(0);
            Some(HnStory {
                id: oid.clone(),
                hn_id: Some(oid),
                title,
                url: ext_url.clone(),
                comments_url,
                domain: domain_from_url(&ext_url),
                author: h.get("author").and_then(Value::as_str).unwrap_or("hn").to_string(),
                points: h.get("points").and_then(Value::as_i64),
                comments: h.get("num_comments").and_then(Value::as_i64),
                published_at: h.get("created_at").and_then(Value::as_str).map(String::from),
                published_ts: ts_sec * 1000,
                topic_id: topic_id.to_string(),
                topic_label: label.to_string(),
                story_text: strip_tags_keep_breaks(h.get("story_text").and_then(Value::as_str).unwrap_or("")),
                ..Default::default()
            })
        })
        .collect())
}

async fn fetch_firebase_stories(state: &SipState, kind: &str, topic_id: &str, label: &str) -> Result<Vec<HnStory>> {
    let endpoint = match kind {
        "show" => "showstories",
        "ask" => "askstories",
        "best" => "beststories",
        "launches" => "newstories",
        _ => "topstories",
    };
    let ids: Vec<u64> = state
        .http()
        .get(format!("https://hacker-news.firebaseio.com/v0/{endpoint}.json"))
        .timeout(Duration::from_secs(LOCAL_TIMEOUT_SECS))
        .send()
        .await?
        .error_for_status()?
        .json()
        .await?;
    let limit = if kind == "launches" { 60 } else { 25 };
    let items = fetch_firebase_items(&state.http(), &ids[..ids.len().min(limit)]).await;
    Ok(items
        .into_iter()
        .filter_map(|item| {
            if item.get("deleted").and_then(Value::as_bool) == Some(true)
                || item.get("dead").and_then(Value::as_bool) == Some(true)
            {
                return None;
            }
            let oid = item.get("id").and_then(Value::as_u64)?.to_string();
            let title = item.get("title").and_then(Value::as_str)?.trim().to_string();
            if title.is_empty() || (kind == "launches" && !title.to_ascii_lowercase().starts_with("launch hn")) {
                return None;
            }
            let comments_url = format!("https://news.ycombinator.com/item?id={oid}");
            let ext_url = item
                .get("url")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .unwrap_or(&comments_url)
                .to_string();
            let ts_sec = item.get("time").and_then(Value::as_i64).unwrap_or(0);
            Some(HnStory {
                id: oid.clone(),
                hn_id: Some(oid),
                title,
                url: ext_url.clone(),
                comments_url,
                domain: domain_from_url(&ext_url),
                author: item.get("by").and_then(Value::as_str).unwrap_or("hn").to_string(),
                points: item.get("score").and_then(Value::as_i64),
                comments: item.get("descendants").and_then(Value::as_i64),
                published_at: chrono::DateTime::from_timestamp(ts_sec, 0).map(|d| d.to_rfc3339()),
                published_ts: ts_sec * 1000,
                topic_id: topic_id.to_string(),
                topic_label: label.to_string(),
                story_text: strip_tags_keep_breaks(item.get("text").and_then(Value::as_str).unwrap_or("")),
                ..Default::default()
            })
        })
        .collect())
}

async fn fetch_local_stories(state: &SipState, topic: &str) -> Result<Vec<HnStory>> {
    let (canonical, label, _) = topic_meta(topic);
    if canonical == "rising" {
        let mut combined = fetch_algolia_search(
            state,
            "https://hn.algolia.com/api/v1/search?tags=front_page&hitsPerPage=30",
            "rising",
            label,
        )
        .await
        .unwrap_or_default();
        if combined.is_empty() {
            combined = fetch_firebase_stories(state, "frontpage", "rising", label)
                .await
                .unwrap_or_default();
        }
        combined.sort_by(|a, b| {
            let sa = heat_score(a.points.unwrap_or(0), a.comments.unwrap_or(0), age_hours_from_ms(a.published_ts));
            let sb = heat_score(b.points.unwrap_or(0), b.comments.unwrap_or(0), age_hours_from_ms(b.published_ts));
            sb.partial_cmp(&sa).unwrap_or(std::cmp::Ordering::Equal)
        });
        for s in &mut combined {
            let c = s.comments.unwrap_or(0);
            s.reason = Some(if c >= 40 {
                format!("{c} 条讨论正在升温")
            } else {
                format!("{}▲ · {c} 评论", s.points.unwrap_or(0))
            });
        }
        combined.truncate(15);
        return Ok(combined);
    }

    if canonical == "productRadar" {
        let show = fetch_algolia_search(
            state,
            "https://hn.algolia.com/api/v1/search?tags=show_hn&hitsPerPage=20",
            "productRadar",
            label,
        )
        .await
        .unwrap_or_default();
        let front = fetch_algolia_search(
            state,
            "https://hn.algolia.com/api/v1/search?tags=front_page&hitsPerPage=25",
            "productRadar",
            label,
        )
        .await
        .unwrap_or_default();
        let mut seen = HashSet::new();
        let mut pool = Vec::new();
        for mut s in show {
            if seen.insert(s.id.clone()) {
                s.reason = Some("开发者作品".into());
                pool.push(s);
            }
        }
        for mut s in front {
            if PRODUCT_TITLE_RE.is_match(&s.title) && seen.insert(s.id.clone()) {
                s.reason = Some(if s.title.to_ascii_lowercase().starts_with("launch hn") {
                    "新产品发布".into()
                } else {
                    s.domain.clone()
                });
                pool.push(s);
            }
        }
        pool.sort_by(|a, b| product_score(b).partial_cmp(&product_score(a)).unwrap_or(std::cmp::Ordering::Equal));
        pool.truncate(15);
        return Ok(pool);
    }

    let algolia_url = match canonical {
        "show" => "https://hn.algolia.com/api/v1/search?tags=show_hn&hitsPerPage=30".to_string(),
        "ask" => "https://hn.algolia.com/api/v1/search?tags=ask_hn&hitsPerPage=30".to_string(),
        "best" => "https://hn.algolia.com/api/v1/search?tags=story&numericFilters=points%3E150&hitsPerPage=30".to_string(),
        "active" => "https://hn.algolia.com/api/v1/search?tags=story&numericFilters=num_comments%3E30&hitsPerPage=30".to_string(),
        "launches" => format!("https://hn.algolia.com/api/v1/search_by_date?query={}&tags=story&hitsPerPage=25", urlencoding::encode("Launch HN")),
        "claude" => format!("https://hn.algolia.com/api/v1/search_by_date?query={}&tags=story&hitsPerPage=25", urlencoding::encode("Claude Anthropic")),
        "gpt" => format!("https://hn.algolia.com/api/v1/search_by_date?query={}&tags=story&hitsPerPage=25", urlencoding::encode("GPT OpenAI LLM")),
        "skill" => format!("https://hn.algolia.com/api/v1/search_by_date?query={}&tags=story&hitsPerPage=25", urlencoding::encode("MCP Agent Skill")),
        _ => "https://hn.algolia.com/api/v1/search?tags=front_page&hitsPerPage=30".to_string(),
    };
    if let Ok(list) = fetch_algolia_search(state, &algolia_url, canonical, label).await {
        if !list.is_empty() {
            return Ok(list);
        }
    }
    fetch_firebase_stories(state, canonical, canonical, label).await
}

pub async fn fetch_hn_topic_stories(
    state: &SipState,
    feed_id: &str,
    topic: &str,
) -> Result<(String, Option<String>, String, Vec<RssArticle>, String)> {
    let settings = state.rss_db.lock().get_sip_settings();
    let origin = clean_hn_origin(&settings.hn_origin);
    let local_only = settings.hn_source_mode == "local";
    let (canonical, label, site_url) = topic_meta(topic);

    if !local_only {
        if let Ok((stories, disc_map)) = fetch_cloud_stories(state, &origin, canonical).await {
            if !stories.is_empty() {
                let articles = stories
                    .iter()
                    .map(|s| {
                        let key = s.hn_id.as_deref().unwrap_or(&s.id);
                        story_to_article(feed_id, s, disc_map.get(key).or_else(|| disc_map.get(&s.id)), "cloud")
                    })
                    .collect();
                return Ok((label.to_string(), None, site_url.to_string(), articles, "cloud".to_string()));
            }
        }
    }

    let stories = fetch_local_stories(state, canonical).await?;
    let articles = stories
        .iter()
        .map(|s| story_to_article(feed_id, s, None, "local"))
        .collect();
    Ok((label.to_string(), None, site_url.to_string(), articles, "local".to_string()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn best_comments_filters_low_signal_and_ranks_reasoning() {
        let comments = vec![
            HnComment { id: "1".into(), author: "a".into(), text_plain: "Thanks!".into(), ..Default::default() },
            HnComment {
                id: "2".into(),
                author: "b".into(),
                text_plain: "In our production deployment, latency dropped because we traded memory for cache locality. See https://example.com/bench for the numbers and trade-offs.".into(),
                ..Default::default()
            },
            HnComment { id: "3".into(), author: "c".into(), text_plain: "Agree, cool project!".into(), ..Default::default() },
        ];
        let best = select_best_comments(&comments, &BTreeMap::new(), 4);
        assert_eq!(best.len(), 1);
        assert_eq!(best[0].id, "2");
        assert!(best[0].score > 10);
    }

    #[test]
    fn rising_and_product_scores_rank_expected_items() {
        let s1 = HnStory {
            title: "Show HN: Local Rust Vector DB".into(),
            topic_id: "show".into(),
            points: Some(80),
            comments: Some(30),
            published_ts: chrono::Utc::now().timestamp_millis() - 3_600_000,
            ..Default::default()
        };
        let s2 = HnStory {
            title: "Old static blog post".into(),
            topic_id: "frontpage".into(),
            points: Some(80),
            comments: Some(5),
            published_ts: chrono::Utc::now().timestamp_millis() - 20 * 3_600_000,
            ..Default::default()
        };
        assert!(product_score(&s1) > product_score(&s2));
        assert!(heat_score(80, 30, 1.0) > heat_score(80, 5, 20.0));
    }

    #[test]
    fn extracts_hn_ids_from_urls_and_digits() {
        assert_eq!(extract_hn_id_from_url("https://news.ycombinator.com/item?id=43219876"), Some("43219876".into()));
        assert_eq!(extract_hn_id_from_url("43219876"), Some("43219876".into()));
        assert_eq!(extract_hn_id_from_url("https://example.com/"), None);
    }
}
