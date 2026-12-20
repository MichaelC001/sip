/**
 * [INPUT]: depends on hn::{HnBestComment, HnComment, HnCommentTranslation, HnDebateSide, HnDiscussionArticle, HnDiscussionBundle, HnDiscussionQuote, HnDiscussionSection, HnDiscussionTopic, HnMentionedResource, HnStanceShare, HnStory, CloudDiscussionMeta, ...}, readability::text_looks_like_binary_garbage, rss_db::HnDiscussionRow, social::{domain_from_url, strip_tags_keep_breaks}, walk_translation::{has_cjk_chars, translate_lines_batch}, and subcast_core::{llm, ops, settings, ctx::NoopSink}
 * [OUTPUT]: exports get_hn_discussion, generate_hn_discussion_summary (V2 stratified sampling + streaming sink), translate_hn_comments, and clip_hn_item
 * [POS]: Discussion & comment subsystem for Hacker News in ext/sip-native (cloud snapshot + Algolia/Firebase 2-tier stratified local fallback + SQLite cache + V2 editorial AI discussion summary & batch comment translation)
 * [PROTOCOL]: Update this header on change, then check GEMINI.md
 */
use crate::hn::{
    clean_hn_origin, fetch_firebase_items, parse_ts_ms, select_best_comments, story_to_article,
    CloudDiscussionMeta, HnBestComment, HnComment, HnCommentTranslation,
    HnDiscussionArticle, HnDiscussionBundle, HnDiscussionQuote, HnDiscussionSection,
    HnDiscussionTopic, HnMentionedResource, HnStanceShare, HnStory, CLOUD_TIMEOUT_SECS,
    LOCAL_TIMEOUT_SECS,
};
use crate::readability::text_looks_like_binary_garbage;
use crate::rss_db::HnDiscussionRow;
use crate::social::{domain_from_url, strip_tags_keep_breaks};
use crate::state::SipState;
use crate::walk_translation::{has_cjk_chars, translate_lines_batch};
use anyhow::{anyhow, Result};
use once_cell::sync::Lazy;
use regex::Regex;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::collections::{BTreeMap, HashMap, HashSet};
use std::time::Duration;
use subcast_core::{ctx::NoopSink, llm, ops, settings};

const CACHE_TTL_SECS: i64 = 15 * 60;
const MAX_COMMENTS: usize = 36;
const MAX_TOP_LEVEL_COMMENTS: usize = 22;
const MAX_DEEP_OP_RESCUE: usize = 4;
const DISCUSSION_ARTICLE_VERSION: u32 = 4;

static LOW_SIGNAL_COMMENT_RE: Lazy<Regex> = Lazy::new(|| {
    Regex::new(r"(?i)^\s*(?:thanks?(?:\s+you)?|lol|lmao|agree[d]?|same|\+1|this\.?|cool|nice|great|yep|indeed|haha|true)[!.\s]*$").unwrap()
});
static REASONING_HINT_RE: Lazy<Regex> = Lazy::new(|| {
    Regex::new(r"(?i)\b(?:however|because|actually|trade-?off|benchmark|latency|wrong|incorrect|misleading|cost|alternative|instead|experience|production|issue|bug)\b").unwrap()
});
static HREF_RE: Lazy<Regex> = Lazy::new(|| {
    Regex::new(r#"(?i)href=["'](https?://[^"'<>]+)["']"#).unwrap()
});

fn is_low_signal_comment(plain: &str) -> bool {
    let trimmed = plain.trim();
    if trimmed.is_empty() {
        return true;
    }
    if trimmed.chars().count() < 16 {
        return true;
    }
    LOW_SIGNAL_COMMENT_RE.is_match(trimmed)
}

fn reply_signal_score(plain: &str, is_op: bool) -> i32 {
    let mut s = (plain.chars().count() as i32).min(600) / 10;
    if is_op {
        s += 1000;
    }
    if REASONING_HINT_RE.is_match(plain) {
        s += 30;
    }
    if plain.contains("http://") || plain.contains("https://") {
        s += 15;
    }
    s
}

fn parse_algolia_comment_node(
    c: &Value,
    story_author: &str,
    parent_id: Option<String>,
    reply_to: Option<String>,
    depth: u8,
) -> Option<HnComment> {
    let cid = c
        .get("id")
        .and_then(|v| v.as_u64().map(|n| n.to_string()).or_else(|| v.as_str().map(String::from)))
        .unwrap_or_default();
    let text_html = c.get("text").and_then(Value::as_str).unwrap_or("").trim().to_string();
    let text_plain = strip_tags_keep_breaks(&text_html);
    if cid.is_empty() || text_plain.trim().is_empty() {
        return None;
    }
    let author = c.get("author").and_then(Value::as_str).unwrap_or("anon").to_string();
    let is_op = !story_author.trim().is_empty() && author.eq_ignore_ascii_case(story_author.trim());
    Some(HnComment {
        id: cid.clone(),
        author,
        text_html,
        text_plain,
        url: format!("https://news.ycombinator.com/item?id={cid}"),
        published_at: c.get("created_at").and_then(Value::as_str).map(String::from),
        parent_id,
        reply_to,
        depth,
        is_op,
    })
}

fn rescue_deep_op_replies(
    children: &[Value],
    story_author: &str,
    parent_id: &str,
    parent_author: &str,
    depth: u8,
    seen: &mut HashSet<String>,
    out: &mut Vec<HnComment>,
    rescued: &mut usize,
) {
    if *rescued >= MAX_DEEP_OP_RESCUE || depth > 5 {
        return;
    }
    for c in children {
        if *rescued >= MAX_DEEP_OP_RESCUE {
            return;
        }
        let author = c.get("author").and_then(Value::as_str).unwrap_or("");
        let cid = c
            .get("id")
            .and_then(|v| v.as_u64().map(|n| n.to_string()).or_else(|| v.as_str().map(String::from)))
            .unwrap_or_default();
        if depth >= 2
            && !story_author.trim().is_empty()
            && author.eq_ignore_ascii_case(story_author.trim())
            && !cid.is_empty()
            && !seen.contains(&cid)
        {
            if let Some(parsed) = parse_algolia_comment_node(
                c,
                story_author,
                Some(parent_id.to_string()),
                Some(parent_author.to_string()),
                2,
            ) {
                if seen.insert(parsed.id.clone()) {
                    out.push(parsed);
                    *rescued += 1;
                }
            }
        }
        if let Some(sub) = c.get("children").and_then(Value::as_array) {
            rescue_deep_op_replies(
                sub,
                story_author,
                if cid.is_empty() { parent_id } else { &cid },
                if author.is_empty() { parent_author } else { author },
                depth + 1,
                seen,
                out,
                rescued,
            );
        }
    }
}

/// Breadth-first 2-tier stratified sampling:
/// Pass 1: up to 22 substantive top-level comments (always keeps OP).
/// Pass 2: up to 2 highest-signal direct replies per top-level thread (prioritizing OP).
/// Pass 3: rescue up to 4 deep OP replies missed by the top two passes.
fn sample_algolia_comments(children: &[Value], story_author: &str, out: &mut Vec<HnComment>) {
    let mut seen: HashSet<String> = out.iter().map(|c| c.id.clone()).collect();
    let mut top_nodes: Vec<(&Value, HnComment)> = Vec::new();

    // Pass 1: breadth across top-level threads
    for c in children {
        if top_nodes.len() >= MAX_TOP_LEVEL_COMMENTS {
            break;
        }
        let Some(parsed) = parse_algolia_comment_node(c, story_author, None, None, 0) else {
            continue;
        };
        if !parsed.is_op && is_low_signal_comment(&parsed.text_plain) {
            continue;
        }
        if seen.insert(parsed.id.clone()) {
            top_nodes.push((c, parsed));
        }
    }
    for (_, comment) in &top_nodes {
        out.push(comment.clone());
    }

    // Pass 2: up to 2 highest-signal direct replies per top-level comment
    for (node, parent) in &top_nodes {
        if out.len() >= MAX_COMMENTS {
            break;
        }
        let Some(sub) = node.get("children").and_then(Value::as_array) else {
            continue;
        };
        let mut candidates: Vec<(i32, HnComment)> = sub
            .iter()
            .filter_map(|child| {
                let parsed = parse_algolia_comment_node(
                    child,
                    story_author,
                    Some(parent.id.clone()),
                    Some(parent.author.clone()),
                    1,
                )?;
                if !parsed.is_op && is_low_signal_comment(&parsed.text_plain) {
                    return None;
                }
                let score = reply_signal_score(&parsed.text_plain, parsed.is_op);
                Some((score, parsed))
            })
            .collect();
        candidates.sort_by(|a, b| b.0.cmp(&a.0));
        for (_, reply) in candidates.into_iter().take(2) {
            if out.len() >= MAX_COMMENTS {
                break;
            }
            if seen.insert(reply.id.clone()) {
                out.push(reply);
            }
        }
    }

    // Pass 3: rescue deep OP replies (up to MAX_DEEP_OP_RESCUE)
    if !story_author.trim().is_empty() {
        let mut rescued = 0usize;
        for (node, parent) in &top_nodes {
            if rescued >= MAX_DEEP_OP_RESCUE {
                break;
            }
            if let Some(sub) = node.get("children").and_then(Value::as_array) {
                rescue_deep_op_replies(
                    sub,
                    story_author,
                    &parent.id,
                    &parent.author,
                    1,
                    &mut seen,
                    out,
                    &mut rescued,
                );
            }
        }
    }
}

pub(crate) fn extract_comment_links(html: &str) -> Vec<String> {
    let mut out = Vec::new();
    let mut seen = HashSet::new();
    for cap in HREF_RE.captures_iter(html) {
        let raw = cap.get(1).map(|m| m.as_str()).unwrap_or("").trim();
        let url = raw
            .replace("&amp;", "&")
            .replace("&#x2F;", "/")
            .replace("&#x27;", "'");
        if url.is_empty() || url.contains("news.ycombinator.com") {
            continue;
        }
        if seen.insert(url.clone()) {
            out.push(url);
            if out.len() >= 3 {
                break;
            }
        }
    }
    out
}

fn detect_story_archetype(story: &HnStory, has_video: bool) -> &'static str {
    if has_video {
        return "video";
    }
    let lower = story.title.trim().to_ascii_lowercase();
    if lower.starts_with("show hn")
        || lower.starts_with("launch hn")
        || matches!(story.topic_id.as_str(), "show" | "launches")
    {
        return "show";
    }
    if lower.starts_with("ask hn") || story.topic_id == "ask" {
        return "ask";
    }
    "news"
}

fn load_story_body_excerpt(
    state: &SipState,
    story: &HnStory,
    article_id: Option<&str>,
) -> Option<String> {
    let self_text = story.story_text.trim();
    if self_text.chars().count() >= 40 && !text_looks_like_binary_garbage(self_text) {
        return Some(self_text.chars().take(1200).collect());
    }
    let aid = article_id.map(str::trim).filter(|s| !s.is_empty())?;
    let art = state.rss_db.lock().get_article(aid).ok().flatten()?;
    let html = art.content_html.as_deref()?;
    if text_looks_like_binary_garbage(html) {
        return None;
    }
    let plain = strip_tags_keep_breaks(html);
    let trimmed = plain.trim();
    if trimmed.chars().count() < 60 || text_looks_like_binary_garbage(trimmed) {
        return None;
    }
    Some(trimmed.chars().take(1200).collect())
}

async fn fetch_cloud_discussion(
    state: &SipState,
    origin: &str,
    hn_id: &str,
) -> Result<HnDiscussionBundle> {
    let url = format!("{origin}/api/stories/{hn_id}/comments");
    let v: Value = state
        .http()
        .get(&url)
        .timeout(Duration::from_secs(CLOUD_TIMEOUT_SECS))
        .send()
        .await?
        .error_for_status()?
        .json()
        .await?;

    let mut story: HnStory = serde_json::from_value(v.get("story").cloned().unwrap_or(Value::Null))
        .unwrap_or_default();
    if story.id.is_empty() {
        story.id = hn_id.to_string();
    }
    if story.hn_id.is_none() {
        story.hn_id = Some(hn_id.to_string());
    }
    story.published_ts = parse_ts_ms(story.published_at.as_deref());

    let mut comments: Vec<HnComment> =
        serde_json::from_value(v.get("comments").cloned().unwrap_or_else(|| json!([])))
            .unwrap_or_default();
    comments.truncate(MAX_COMMENTS);
    let story_author = story.author.trim().to_string();
    if !story_author.is_empty() {
        for c in &mut comments {
            if !c.is_op && c.author.eq_ignore_ascii_case(&story_author) {
                c.is_op = true;
            }
        }
    }

    let mut translations: BTreeMap<String, HnCommentTranslation> =
        serde_json::from_value(v.get("translations").cloned().unwrap_or_else(|| json!({})))
            .unwrap_or_default();
    for (k, tr) in &mut translations {
        if tr.id.is_empty() {
            tr.id = k.clone();
        }
    }

    let mut best_comments: Vec<HnBestComment> =
        serde_json::from_value(v.get("bestComments").cloned().unwrap_or_else(|| json!([])))
            .unwrap_or_default();
    if best_comments.is_empty() && !comments.is_empty() {
        best_comments = select_best_comments(&comments, &translations, 4);
    }

    let article: Option<HnDiscussionArticle> = v
        .get("article")
        .filter(|a| !a.is_null())
        .and_then(|a| serde_json::from_value(a.clone()).ok());

    let comments_status = v
        .get("commentsStatus")
        .and_then(Value::as_str)
        .unwrap_or(if comments.is_empty() { "empty" } else { "ready" })
        .to_string();

    Ok(HnDiscussionBundle {
        hn_id: hn_id.to_string(),
        story,
        comments,
        translations,
        best_comments,
        article,
        comments_status,
        source_mode: "cloud".to_string(),
        fetched_at: chrono::Utc::now().timestamp(),
    })
}

async fn fetch_local_discussion(
    state: &SipState,
    hn_id: &str,
    hint: Option<HnStory>,
) -> Result<HnDiscussionBundle> {
    let mut story = hint.unwrap_or_default();
    let mut comments = Vec::new();

    if let Ok(resp) = state
        .http()
        .get(format!("https://hn.algolia.com/api/v1/items/{hn_id}"))
        .timeout(Duration::from_secs(LOCAL_TIMEOUT_SECS))
        .send()
        .await
    {
        if resp.status().is_success() {
            if let Ok(v) = resp.json::<Value>().await {
                if story.title.is_empty() {
                    story.title = v.get("title").and_then(Value::as_str).unwrap_or("").to_string();
                }
                if story.author.is_empty() {
                    story.author = v.get("author").and_then(Value::as_str).unwrap_or("hn").to_string();
                }
                if story.url.is_empty() {
                    story.url = v
                        .get("url")
                        .and_then(Value::as_str)
                        .filter(|s| !s.is_empty())
                        .map(String::from)
                        .unwrap_or_else(|| format!("https://news.ycombinator.com/item?id={hn_id}"));
                }
                if story.comments_url.is_empty() {
                    story.comments_url = format!("https://news.ycombinator.com/item?id={hn_id}");
                }
                if story.domain.is_empty() {
                    story.domain = domain_from_url(&story.url);
                }
                if story.points.is_none() {
                    story.points = v.get("points").and_then(Value::as_i64);
                }
                if story.story_text.is_empty() {
                    story.story_text = strip_tags_keep_breaks(v.get("text").and_then(Value::as_str).unwrap_or(""));
                }
                if story.published_at.is_none() {
                    story.published_at = v.get("created_at").and_then(Value::as_str).map(String::from);
                    story.published_ts = parse_ts_ms(story.published_at.as_deref());
                }
                if let Some(children) = v.get("children").and_then(Value::as_array) {
                    sample_algolia_comments(children, &story.author, &mut comments);
                }
            }
        }
    }

    if comments.is_empty() {
        if let Ok(resp) = state
            .http()
            .get(format!("https://hacker-news.firebaseio.com/v0/item/{hn_id}.json"))
            .timeout(Duration::from_secs(LOCAL_TIMEOUT_SECS))
            .send()
            .await
        {
            if let Ok(item) = resp.json::<Value>().await {
                if story.title.is_empty() {
                    story.title = item.get("title").and_then(Value::as_str).unwrap_or("").to_string();
                }
                if story.url.is_empty() {
                    story.url = item
                        .get("url")
                        .and_then(Value::as_str)
                        .filter(|s| !s.is_empty())
                        .map(String::from)
                        .unwrap_or_else(|| format!("https://news.ycombinator.com/item?id={hn_id}"));
                }
                story.comments_url = format!("https://news.ycombinator.com/item?id={hn_id}");
                story.domain = domain_from_url(&story.url);
                if story.points.is_none() {
                    story.points = item.get("score").and_then(Value::as_i64);
                }
                if story.comments.is_none() {
                    story.comments = item.get("descendants").and_then(Value::as_i64);
                }
                let kids: Vec<u64> = item
                    .get("kids")
                    .and_then(Value::as_array)
                    .map(|a| a.iter().filter_map(Value::as_u64).take(MAX_TOP_LEVEL_COMMENTS).collect())
                    .unwrap_or_default();
                let mut child_requests: Vec<(u64, String, String)> = Vec::new();
                let mut substantive_parents = 0usize;
                let story_author = story.author.clone();
                for kv in fetch_firebase_items(&state.http(), &kids).await {
                    if kv.get("deleted").and_then(Value::as_bool) == Some(true)
                        || kv.get("dead").and_then(Value::as_bool) == Some(true)
                    {
                        continue;
                    }
                    let html = kv.get("text").and_then(Value::as_str).unwrap_or("").trim().to_string();
                    let plain = strip_tags_keep_breaks(&html);
                    if plain.trim().is_empty() {
                        continue;
                    }
                    let Some(cid_num) = kv.get("id").and_then(Value::as_u64) else {
                        continue;
                    };
                    let author = kv.get("by").and_then(Value::as_str).unwrap_or("anon").to_string();
                    let is_op = !story_author.trim().is_empty()
                        && author.eq_ignore_ascii_case(story_author.trim());
                    if !is_op && is_low_signal_comment(&plain) {
                        continue;
                    }
                    let cid = cid_num.to_string();
                    let ts = kv.get("time").and_then(Value::as_i64).unwrap_or(0);
                    comments.push(HnComment {
                        id: cid.clone(),
                        author: author.clone(),
                        text_html: html,
                        text_plain: plain,
                        url: format!("https://news.ycombinator.com/item?id={cid}"),
                        published_at: chrono::DateTime::from_timestamp(ts, 0).map(|d| d.to_rfc3339()),
                        parent_id: None,
                        reply_to: None,
                        depth: 0,
                        is_op,
                    });
                    if substantive_parents < 8 && child_requests.len() < 14 {
                        if let Some(sub_kids) = kv.get("kids").and_then(Value::as_array) {
                            for sk in sub_kids.iter().filter_map(Value::as_u64).take(2) {
                                if child_requests.len() >= 14 {
                                    break;
                                }
                                child_requests.push((sk, cid.clone(), author.clone()));
                            }
                            substantive_parents += 1;
                        }
                    }
                }
                if !child_requests.is_empty() && comments.len() < MAX_COMMENTS {
                    let sub_ids: Vec<u64> = child_requests.iter().map(|(id, _, _)| *id).collect();
                    let parent_map: HashMap<u64, (String, String)> = child_requests
                        .into_iter()
                        .map(|(id, pid, pauth)| (id, (pid, pauth)))
                        .collect();
                    for kv in fetch_firebase_items(&state.http(), &sub_ids).await {
                        if comments.len() >= MAX_COMMENTS {
                            break;
                        }
                        if kv.get("deleted").and_then(Value::as_bool) == Some(true)
                            || kv.get("dead").and_then(Value::as_bool) == Some(true)
                        {
                            continue;
                        }
                        let Some(cid_num) = kv.get("id").and_then(Value::as_u64) else {
                            continue;
                        };
                        let html = kv.get("text").and_then(Value::as_str).unwrap_or("").trim().to_string();
                        let plain = strip_tags_keep_breaks(&html);
                        let author = kv.get("by").and_then(Value::as_str).unwrap_or("anon").to_string();
                        let is_op = !story_author.trim().is_empty()
                            && author.eq_ignore_ascii_case(story_author.trim());
                        if !is_op && is_low_signal_comment(&plain) {
                            continue;
                        }
                        let (pid, pauth) = parent_map.get(&cid_num).cloned().unwrap_or_default();
                        let cid = cid_num.to_string();
                        let ts = kv.get("time").and_then(Value::as_i64).unwrap_or(0);
                        comments.push(HnComment {
                            id: cid.clone(),
                            author,
                            text_html: html,
                            text_plain: plain,
                            url: format!("https://news.ycombinator.com/item?id={cid}"),
                            published_at: chrono::DateTime::from_timestamp(ts, 0).map(|d| d.to_rfc3339()),
                            parent_id: (!pid.is_empty()).then_some(pid),
                            reply_to: (!pauth.is_empty()).then_some(pauth),
                            depth: 1,
                            is_op,
                        });
                    }
                }
            }
        }
    }

    if story.id.is_empty() {
        story.id = hn_id.to_string();
    }
    story.hn_id = Some(hn_id.to_string());
    let translations = BTreeMap::new();
    let best_comments = select_best_comments(&comments, &translations, 4);
    Ok(HnDiscussionBundle {
        hn_id: hn_id.to_string(),
        story,
        comments: comments.clone(),
        translations,
        best_comments,
        article: None,
        comments_status: if comments.is_empty() { "empty" } else { "ready" }.to_string(),
        source_mode: "local".to_string(),
        fetched_at: chrono::Utc::now().timestamp(),
    })
}

fn bundle_from_row(row: HnDiscussionRow) -> Option<HnDiscussionBundle> {
    let story: HnStory = serde_json::from_str(&row.story_json).ok()?;
    Some(HnDiscussionBundle {
        hn_id: row.hn_id,
        story,
        comments: serde_json::from_str(&row.comments_json).unwrap_or_default(),
        translations: serde_json::from_str(&row.translations_json).unwrap_or_default(),
        best_comments: serde_json::from_str(&row.best_comments_json).unwrap_or_default(),
        article: row.article_json.as_deref().and_then(|s| serde_json::from_str(s).ok()),
        comments_status: row.comments_status,
        source_mode: row.source_mode,
        fetched_at: row.fetched_at,
    })
}

fn save_bundle(state: &SipState, bundle: &HnDiscussionBundle) {
    let row = HnDiscussionRow {
        hn_id: bundle.hn_id.clone(),
        story_json: serde_json::to_string(&bundle.story).unwrap_or_else(|_| "{}".into()),
        comments_json: serde_json::to_string(&bundle.comments).unwrap_or_else(|_| "[]".into()),
        translations_json: serde_json::to_string(&bundle.translations).unwrap_or_else(|_| "{}".into()),
        best_comments_json: serde_json::to_string(&bundle.best_comments).unwrap_or_else(|_| "[]".into()),
        article_json: bundle.article.as_ref().and_then(|a| serde_json::to_string(a).ok()),
        comments_status: bundle.comments_status.clone(),
        source_mode: bundle.source_mode.clone(),
        fetched_at: bundle.fetched_at,
    };
    let _ = state.rss_db.lock().upsert_hn_discussion(&row);
}

static MENTIONED_AUTHOR_RE: Lazy<Regex> = Lazy::new(|| {
    Regex::new(r"@([A-Za-z0-9_-]{1,32})").unwrap()
});

fn extract_verified_mentioned_authors(
    body_md: &str,
    known_authors: &HashMap<String, String>,
    fallback_ids: &[String],
    comments: &[HnComment],
) -> Vec<String> {
    let mut out = Vec::new();
    let mut seen = HashSet::new();
    for cap in MENTIONED_AUTHOR_RE.captures_iter(body_md) {
        let key = cap.get(1).map(|m| m.as_str()).unwrap_or("").to_ascii_lowercase();
        if let Some(canonical) = known_authors.get(&key) {
            if seen.insert(canonical.clone()) {
                out.push(canonical.clone());
                if out.len() >= 8 {
                    return out;
                }
            }
        }
    }
    if out.is_empty() {
        let best_set: HashSet<&str> = fallback_ids.iter().map(String::as_str).collect();
        for c in comments {
            if best_set.contains(c.id.as_str()) && seen.insert(c.author.clone()) {
                out.push(c.author.clone());
                if out.len() >= 3 {
                    break;
                }
            }
        }
    }
    out
}

fn is_article_ready(a: &HnDiscussionArticle) -> bool {
    (a.status == "generated" || a.status == "cached")
        && (a.body_md.as_deref().is_some_and(|s| !s.trim().is_empty())
            || !a.lead.trim().is_empty()
            || a.verdict.as_deref().is_some_and(|s| !s.trim().is_empty())
            || !a.highlights.is_empty()
            || !a.topics.is_empty())
}

fn merge_cloud_with_local_discussion(
    mut cloud: HnDiscussionBundle,
    local: HnDiscussionBundle,
) -> HnDiscussionBundle {
    if cloud.story.title.trim().is_empty() && !local.story.title.trim().is_empty() {
        cloud.story.title = local.story.title;
    }
    if cloud.story.url.trim().is_empty() && !local.story.url.trim().is_empty() {
        cloud.story.url = local.story.url;
    }
    if cloud.story.comments_url.trim().is_empty() && !local.story.comments_url.trim().is_empty() {
        cloud.story.comments_url = local.story.comments_url;
    }
    if cloud.story.domain.trim().is_empty() && !local.story.domain.trim().is_empty() {
        cloud.story.domain = local.story.domain;
    }
    if cloud.story.author.trim().is_empty() && !local.story.author.trim().is_empty() {
        cloud.story.author = local.story.author;
    }
    if cloud.story.story_text.trim().is_empty() && !local.story.story_text.trim().is_empty() {
        cloud.story.story_text = local.story.story_text;
    }
    if cloud.story.points.is_none() {
        cloud.story.points = local.story.points;
    }
    if cloud.story.comments.is_none() {
        cloud.story.comments = local.story.comments;
    }
    if cloud.story.published_at.is_none() {
        cloud.story.published_at = local.story.published_at;
    }
    if cloud.story.published_ts == 0 && local.story.published_ts > 0 {
        cloud.story.published_ts = local.story.published_ts;
    }
    if !local.comments.is_empty() {
        cloud.comments = local.comments;
        cloud.best_comments = select_best_comments(&cloud.comments, &cloud.translations, 4);
        cloud.comments_status = "ready".to_string();
        cloud.source_mode = "hybrid".to_string();
    }
    cloud.fetched_at = cloud.fetched_at.max(local.fetched_at);
    cloud
}

pub async fn get_hn_discussion(
    state: &SipState,
    hn_id: &str,
    hint: Option<HnStory>,
    force_refresh: bool,
) -> Result<HnDiscussionBundle> {
    let now = chrono::Utc::now().timestamp();
    let existing = {
        let db = state.rss_db.lock();
        db.get_hn_discussion(hn_id).ok().flatten().and_then(bundle_from_row)
    };
    if !force_refresh {
        if let Some(ref cached) = existing {
            if now - cached.fetched_at < CACHE_TTL_SECS && !cached.comments.is_empty() {
                return Ok(cached.clone());
            }
        }
    }

    let settings = state.rss_db.lock().get_sip_settings();
    let origin = clean_hn_origin(&settings.hn_origin);
    let mut bundle = if settings.hn_source_mode != "local" {
        match fetch_cloud_discussion(state, &origin, hn_id).await {
            Ok(cloud) if !cloud.comments.is_empty() => cloud,
            Ok(cloud) => match fetch_local_discussion(state, hn_id, Some(cloud.story.clone())).await {
                Ok(local) => merge_cloud_with_local_discussion(cloud, local),
                Err(_) => cloud,
            },
            Err(_) => fetch_local_discussion(state, hn_id, hint).await?,
        }
    } else {
        fetch_local_discussion(state, hn_id, hint).await?
    };

    if let Some(prev) = existing {
        for (cid, tr) in prev.translations {
            bundle.translations.entry(cid).or_insert(tr);
        }
        if bundle.article.as_ref().is_none_or(|a| !is_article_ready(a)) {
            if let Some(prev_art) = prev.article.filter(is_article_ready) {
                bundle.article = Some(prev_art);
            }
        }
        if bundle.best_comments.is_empty() && !bundle.comments.is_empty() {
            bundle.best_comments = select_best_comments(&bundle.comments, &bundle.translations, 4);
        }
    }

    save_bundle(state, &bundle);
    Ok(bundle)
}

fn make_signature(story: &HnStory, comments: &[HnComment], has_video_transcript: bool) -> String {
    let material = json!({
        "version": DISCUSSION_ARTICLE_VERSION,
        "id": story.id,
        "title": story.title,
        "hasVideoTranscript": has_video_transcript,
        "comments": comments.iter().map(|c| json!([c.id, c.text_plain.len(), c.text_plain.chars().take(120).collect::<String>()])).collect::<Vec<_>>(),
    });
    let mut hasher = Sha256::new();
    hasher.update(material.to_string().as_bytes());
    hex::encode(hasher.finalize())[..20].to_string()
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct YoutubeVideoSummary {
    pub video_id: String,
    pub title: String,
    pub author: String,
    #[serde(default)]
    pub duration: Option<f64>,
    #[serde(default)]
    pub has_captions: bool,
    pub lead: String,
    #[serde(default)]
    pub highlights: Vec<String>,
    #[serde(default)]
    pub sections: Vec<HnDiscussionSection>,
    #[serde(default)]
    pub takeaways: Vec<String>,
    #[serde(default)]
    pub model: String,
    #[serde(default)]
    pub updated_at: String,
}

fn resolve_summary_provider(state: &SipState) -> Result<settings::ResolvedProvider> {
    settings::resolve_guide_provider(&state.subcast, None, None)
        .ok()
        .filter(settings::provider_ready)
        .or_else(|| {
            settings::resolve_chat_provider(&state.subcast, None, None)
                .ok()
                .filter(settings::provider_ready)
        })
        .or_else(|| {
            settings::resolve_translate_provider(&state.subcast, None, None)
                .filter(settings::provider_ready)
        })
        .ok_or_else(|| anyhow!("请先在「设置 → AI 模型」中配置模型，再生成中文总结"))
}

async fn load_youtube_transcript_text(
    state: &SipState,
    url: &str,
    article_id: Option<&str>,
) -> Result<(String, String, Option<f64>, String, bool)> {
    if let Some(aid) = article_id.filter(|s| !s.trim().is_empty()) {
        let cached_art = state.resolve_article_or_cache(aid, None).ok().flatten();
        if let Some(art) = cached_art {
            if let Some(html) = art.content_html.as_deref() {
                if html.contains("视频字幕全文") || html.contains("YouTube 视频") {
                    let plain = strip_tags_keep_breaks(html);
                    if plain.chars().count() >= 160 {
                        let has_captions = html.contains("视频字幕全文");
                        let author = art
                            .social_meta_json
                            .as_deref()
                            .and_then(|s| serde_json::from_str::<Value>(s).ok())
                            .and_then(|v| v.get("author").and_then(Value::as_str).map(String::from))
                            .unwrap_or_default();
                        return Ok((art.title, author, None, plain, has_captions));
                    }
                }
            }
        }
    }

    let extracted = crate::readability::fetch_and_extract_article(state, url, false).await?;
    if let Some(aid) = article_id.filter(|s| !s.trim().is_empty()) {
        let _ = state.rss_db.lock().update_article_versions(
            aid,
            Some(&extracted.content_html),
            None,
            None,
            None,
        );
        state.update_preview_article_html(aid, &extracted.content_html);
    }
    let has_captions = extracted.engine == "youtube-captions";
    let video_id = subcast_core::feeds::youtube_video_id(url);
    let duration = if let Some(vid) = video_id {
        subcast_core::youtube::video_info(&vid)
            .await
            .ok()
            .and_then(|i| i.duration)
    } else {
        None
    };
    Ok((
        extracted.title,
        extracted.byline.unwrap_or_default(),
        duration,
        extracted.text_content,
        has_captions,
    ))
}

pub async fn summarize_youtube_url(
    state: &SipState,
    url: &str,
    article_id: Option<&str>,
    force: bool,
    cache_only: bool,
) -> Result<Option<YoutubeVideoSummary>> {
    let video_id = subcast_core::feeds::youtube_video_id(url)
        .ok_or_else(|| anyhow!("不是有效的 YouTube 视频链接"))?;

    if !force {
        let cached = state.rss_db.lock().get_youtube_summary(&video_id)?;
        if let Some(raw) = cached {
            if let Ok(parsed) = serde_json::from_str::<YoutubeVideoSummary>(&raw) {
                if !parsed.lead.trim().is_empty() || !parsed.highlights.is_empty() {
                    return Ok(Some(parsed));
                }
            }
        }
    }

    if cache_only {
        return Ok(None);
    }

    let (title, author, duration, transcript, has_captions) =
        load_youtube_transcript_text(state, url, article_id).await?;
    let trimmed_transcript: String = transcript.chars().take(14_000).collect();
    if trimmed_transcript.trim().len() < 40 {
        return Err(anyhow!("该视频字幕内容过短，暂无法生成可靠总结"));
    }

    let provider = resolve_summary_provider(state)?;
    let system_prompt = if has_captions {
        "你是中文技术媒体编辑。请根据提供的 YouTube 视频字幕，提炼一篇结构清晰、准确克制的中文速读总结。严格基于字幕内容，不要编造字幕中未提及的事实或数字。只返回 JSON。"
    } else {
        "你是中文技术媒体编辑。该视频暂无公开字幕，请仅根据提供的视频简介，提炼一篇准确克制的中文速读说明，明确说明素材来自视频简介，不要编造未提及的内容。只返回 JSON。"
    };
    let user_payload = json!({
        "schema": "Return {\"title\":\"中文标题\",\"lead\":\"90字内核心主旨\",\"highlights\":[\"3-5条视频核心要点\"],\"sections\":[{\"heading\":\"小标题\",\"body\":\"130字内分节提炼\"}],\"takeaways\":[\"2-4条启发与结论\"]}",
        "sourceType": if has_captions { "youtube-captions" } else { "youtube-description" },
        "video": {
            "id": video_id,
            "title": title,
            "author": author,
            "durationSeconds": duration,
        },
        "transcript": trimmed_transcript,
    });

    let raw = ops::llm_chat(
        &state.subcast,
        &format!("yt-summary-{video_id}"),
        &provider.provider,
        system_prompt,
        &[llm::Message {
            role: "user".into(),
            content: user_payload.to_string(),
        }],
        Some(2000),
        Some(true),
        Some(false),
        &NoopSink,
    )
    .await?;

    let parsed = extract_json_object(&raw)?;
    let summary_title = parsed
        .get("title")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(title.as_str())
        .to_string();
    let summary = YoutubeVideoSummary {
        video_id: video_id.clone(),
        title: summary_title,
        author,
        duration,
        has_captions,
        lead: parsed.get("lead").and_then(Value::as_str).unwrap_or("").trim().to_string(),
        highlights: parsed
            .get("highlights")
            .and_then(|v| serde_json::from_value::<Vec<String>>(v.clone()).ok())
            .unwrap_or_default()
            .into_iter()
            .filter(|s| !s.trim().is_empty())
            .take(5)
            .collect(),
        sections: parsed
            .get("sections")
            .and_then(|v| serde_json::from_value::<Vec<HnDiscussionSection>>(v.clone()).ok())
            .unwrap_or_default()
            .into_iter()
            .filter(|s| !s.heading.trim().is_empty() && !s.body.trim().is_empty())
            .take(5)
            .collect(),
        takeaways: parsed
            .get("takeaways")
            .and_then(|v| serde_json::from_value::<Vec<String>>(v.clone()).ok())
            .unwrap_or_default()
            .into_iter()
            .filter(|s| !s.trim().is_empty())
            .take(4)
            .collect(),
        model: provider.provider.model.clone(),
        updated_at: chrono::Utc::now().to_rfc3339(),
    };
    let summary_json = serde_json::to_string(&summary)?;
    let now = chrono::Utc::now().timestamp();
    state
        .rss_db
        .lock()
        .upsert_youtube_summary(&video_id, &summary_json, now)?;
    Ok(Some(summary))
}

fn extract_json_object(raw: &str) -> Result<Value> {
    let trimmed = raw.trim();
    if let Ok(v) = serde_json::from_str::<Value>(trimmed) {
        return Ok(v);
    }
    let start = trimmed.find('{').ok_or_else(|| anyhow!("模型返回未包含 JSON 对象"))?;
    let end = trimmed.rfind('}').ok_or_else(|| anyhow!("模型返回 JSON 不完整"))?;
    Ok(serde_json::from_str::<Value>(&trimmed[start..=end])?)
}

fn normalize_known_authors(
    authors: Vec<String>,
    known: &HashMap<String, String>,
    limit: usize,
) -> Vec<String> {
    let mut out = Vec::new();
    let mut seen = HashSet::new();
    for raw in authors {
        let key = raw.trim().trim_start_matches('@').to_ascii_lowercase();
        if let Some(canonical) = known.get(&key) {
            if seen.insert(canonical.clone()) {
                out.push(canonical.clone());
                if out.len() >= limit {
                    break;
                }
            }
        }
    }
    out
}

fn normalize_stances(raw: Vec<HnStanceShare>) -> Vec<HnStanceShare> {
    let mut items: Vec<HnStanceShare> = raw
        .into_iter()
        .filter_map(|mut s| {
            let label = s.label.trim().to_string();
            if label.is_empty() || s.pct == 0 {
                return None;
            }
            s.label = label;
            s.tone = match s.tone.trim().to_ascii_lowercase().as_str() {
                "support" | "skeptical" | "insight" | "neutral" => s.tone.trim().to_ascii_lowercase(),
                _ => "neutral".to_string(),
            };
            Some(s)
        })
        .take(4)
        .collect();
    let total: u32 = items.iter().map(|s| s.pct as u32).sum();
    if total == 0 {
        return Vec::new();
    }
    if total != 100 {
        let mut assigned = 0i32;
        let last_idx = items.len().saturating_sub(1);
        for (i, s) in items.iter_mut().enumerate() {
            if i == last_idx {
                s.pct = (100 - assigned).clamp(1, 100) as u8;
            } else {
                let scaled = ((s.pct as f64) * 100.0 / (total as f64)).round() as i32;
                let clamped = scaled.clamp(1, 99);
                s.pct = clamped as u8;
                assigned += clamped;
            }
        }
    }
    items
}

pub async fn generate_hn_discussion_summary(
    state: &SipState,
    hn_id: &str,
    force: bool,
    article_id: Option<&str>,
    stream_key: Option<&str>,
) -> Result<HnDiscussionBundle> {
    let mut bundle = get_hn_discussion(state, hn_id, None, false).await?;
    let is_youtube = subcast_core::feeds::youtube_video_id(&bundle.story.url).is_some();
    let video_transcript: Option<(String, bool)> = if is_youtube {
        load_youtube_transcript_text(state, &bundle.story.url, article_id)
            .await
            .ok()
            .and_then(|(_, _, _, text, has_caps)| {
                let clipped: String = text.chars().take(9_000).collect();
                (clipped.trim().len() >= 40).then_some((clipped, has_caps))
            })
    } else {
        None
    };

    let sig = make_signature(&bundle.story, &bundle.comments, video_transcript.is_some());
    if !force {
        if let Some(ref existing) = bundle.article {
            if is_article_ready(existing) && existing.signature == sig {
                return Ok(bundle);
            }
        }
    }
    if bundle.comments.is_empty() && video_transcript.is_none() {
        return Err(anyhow!("当前帖子暂无可用评论或视频字幕，无法生成讨论速读"));
    }

    let provider = resolve_summary_provider(state)?;
    let story_excerpt = if video_transcript.is_none() {
        load_story_body_excerpt(state, &bundle.story, article_id)
    } else {
        None
    };
    let archetype = detect_story_archetype(&bundle.story, video_transcript.is_some());

    let best_list = select_best_comments(&bundle.comments, &bundle.translations, 6);
    let best_id_vec: Vec<String> = best_list.iter().map(|b| b.id.clone()).collect();
    let best_ids: HashSet<String> = best_id_vec.iter().cloned().collect();
    let known_authors: HashMap<String, String> = bundle
        .comments
        .iter()
        .map(|c| (c.author.to_ascii_lowercase(), c.author.clone()))
        .collect();

    let comments_payload: Vec<Value> = bundle
        .comments
        .iter()
        .take(MAX_COMMENTS)
        .map(|c| {
            let text = bundle
                .translations
                .get(&c.id)
                .map(|t| t.text_zh.as_str())
                .filter(|s| !s.trim().is_empty())
                .unwrap_or(c.text_plain.as_str());
            let links = extract_comment_links(&c.text_html);
            json!({
                "id": c.id,
                "author": c.author,
                "isOp": c.is_op,
                "replyTo": c.reply_to,
                "depth": c.depth,
                "bestCandidate": best_ids.contains(&c.id),
                "links": links,
                "text": text.chars().take(750).collect::<String>(),
            })
        })
        .collect();

    let comment_count = bundle.comments.len();
    let length_guide = if comment_count < 12 {
        format!("当前只有 {comment_count} 条评论，讨论规模不大：bodyMd 写 **200–350 字** 的精炼短文，用 1–2 个自然小标题即可；不要硬撑篇幅，也不要硬凑追问（纯吐槽帖 followUps 可返回 []）。")
    } else {
        format!("当前抽样 {comment_count} 条评论：bodyMd 写 **400–700 字** 的顺畅短专栏，用 2–3 个自然的 `## 小标题` 分层叙事，把最精彩的交锋和一线经验写透。")
    };

    let archetype_hint = match archetype {
        "show" => "帖子类型：Show HN / Launch HN。自然写清大家对这个产品的真实评价、常拿来对比的竞品/替代方案，以及原帖作者（isOp=true）在评论区的回应。",
        "ask" => "帖子类型：Ask HN。把大家最推荐的几种思路/方案流畅地串成对比，写清楚各自适合什么场景、踩过什么坑。",
        "video" => "帖子类型：YouTube 视频贴。先结合 videoTranscript 把视频讲的核心内容交代清楚，再自然过渡到 HN 评论区的补充、反驳与实操讨论。",
        _ => "帖子类型：新闻/观点/技术文章。先一句话交代背景或争议焦点；如果评论区明显戳破了标题党/错误前提，写进 factCheck；正文按讨论自然走向展开。",
    };

    let system_prompt = "你是《少数派》风格的资深中文科技专栏编辑。你刚读完一篇 Hacker News 帖子和评论区，现在要写一篇**流畅、自然、说人话、一口气能读完**的中文讨论精读给同行朋友看。

核心写作铁律：
1. 只返回合法 JSON，不要输出 Markdown 代码块或任何解释。严格按字段顺序输出：title → mood → verdict → factCheck → bodyMd → followUps。
2. **说人话、写连贯文章，禁止电报体和会议纪要**：不要用分号堆砌碎片短语，不要写“有评论者表示 / 另一位用户称”。像真人专栏作者一样写完整、自然、有呼吸感的短句；每段只讲清一件事（2–4 句，约 60–110 字），段间用 `\\n\\n` 空行分隔。
3. **只写一遍，严禁重复**：把最有意思的细节、亲历故事和尖锐观点直接自然融进正文叙事里（例如：`做运维的 @lloydatkinson 提到……`），不要在开头列一遍要点又在下面重复解释。
4. **顺手解释英文术语**：遇到英文缩写或专有名词（如 `PFAS`、`XHR`、`Under Attack Mode`、`WebGL`），第一次出现时用半句大白话或括号顺手点明是什么意思，读起来零门槛。
5. **不装腔、不说教、不凑数**：
   - 有实质分歧就在对应小节自然写出双方各自的理由和现实无奈；
   - 有原帖作者（isOp=true）回应就自然写“原帖作者在评论区补充道……”；
   - 如果评论区真的提到了有价值的替代工具、文档或文章，就在文末加 `## 延伸工具与链接` 用简洁列表列出（链接必须逐字来自输入 links，没链接只写名字）；**没提到就绝对不要写这一节**。
   - 不要强行写“给开发者的启发”之类的正确废话。
6. **事实与溯源铁律**：正文里引用的 `@用户名` 必须逐字来自输入 comments 中的 author；绝不能写“高赞/点赞最多/投票最高”（HN 不公开评论赞数）；不要编造评论里没有的数据、趋势或百分比。";

    let mut rules = vec![
        length_guide,
        archetype_hint.to_string(),
        "mood 选 2-5 字社区风向词（如：争议较大 / 实操干货 / 一边倒吐槽 / 理性科普 / 亲历反馈）。".to_string(),
        "verdict 用一句 35-55 字的大白话直接点明核心结论或大家在争什么，不要写“本帖讨论了……”。".to_string(),
        "factCheck 默认为 null；仅当评论区实质性纠偏或反驳了原文标题/核心事实时才填写（<=80字大白话）。".to_string(),
        "bodyMd 是整篇速读唯一主体：使用自然的 `## 小标题`、短段落、适量 **加粗**（每段最多 1-2 处）和 `@用户名`。".to_string(),
        "followUps 给 0-2 个真正让人想继续了解的自然问题（<=24字）；纯吐槽/新闻无深挖必要时直接返回 []，严禁编造奇怪问题。".to_string(),
    ];
    if bundle.comments.is_empty() {
        rules.push("当前帖子暂无评论，严禁在 bodyMd 里编造评论者或 @用户名。".to_string());
    }

    let mut user_payload = json!({
        "schema": "{\"title\":\"自然好懂的中文标题\",\"mood\":\"风向词\",\"verdict\":\"35-55字大白话总起\",\"factCheck\":null,\"bodyMd\":\"完整流畅的中文Markdown正文\",\"followUps\":[]}",
        "rules": rules,
        "story": {
            "title": bundle.story.title,
            "titleZh": bundle.story.title_zh,
            "summaryZh": bundle.story.summary_zh,
            "points": bundle.story.points,
            "comments": bundle.story.comments,
            "domain": bundle.story.domain,
            "author": bundle.story.author,
            "archetype": archetype,
        },
        "comments": comments_payload,
    });
    if let Some(excerpt) = story_excerpt {
        user_payload["storyExcerpt"] = json!(excerpt);
    }
    if let Some((text, has_caps)) = video_transcript {
        user_payload["videoSourceType"] = json!(if has_caps { "youtube-captions" } else { "youtube-description" });
        user_payload["videoTranscript"] = json!(text);
    }

    let llm_result = if let Some(key) = stream_key.filter(|s| !s.trim().is_empty()) {
        let sink = state.stream_sink(Some(key));
        ops::llm_chat(
            &state.subcast,
            &format!("hn-summary-{hn_id}"),
            &provider.provider,
            system_prompt,
            &[llm::Message { role: "user".into(), content: user_payload.to_string() }],
            Some(2200),
            Some(true),
            Some(false),
            &sink,
        )
        .await
    } else {
        ops::llm_chat(
            &state.subcast,
            &format!("hn-summary-{hn_id}"),
            &provider.provider,
            system_prompt,
            &[llm::Message { role: "user".into(), content: user_payload.to_string() }],
            Some(2200),
            Some(true),
            Some(false),
            &NoopSink,
        )
        .await
    };
    if let Some(key) = stream_key.filter(|s| !s.trim().is_empty()) {
        state.clear_stream(key);
    }
    let raw = llm_result?;

    let parsed = extract_json_object(&raw)?;
    let title = parsed
        .get("title")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| {
            if !bundle.story.title_zh.is_empty() {
                bundle.story.title_zh.as_str()
            } else {
                bundle.story.title.as_str()
            }
        })
        .to_string();

    let mood = parsed
        .get("mood")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(String::from);
    let verdict = parsed
        .get("verdict")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(String::from);
    let fact_check = parsed
        .get("factCheck")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty() && !s.eq_ignore_ascii_case("null"))
        .map(String::from);
    let body_md = parsed
        .get("bodyMd")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(String::from);
    let lead = verdict
        .clone()
        .or_else(|| {
            parsed
                .get("lead")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(String::from)
        })
        .unwrap_or_default();
    let mentioned_authors = body_md
        .as_deref()
        .map(|md| extract_verified_mentioned_authors(md, &known_authors, &best_id_vec, &bundle.comments))
        .unwrap_or_default();

    let follow_ups: Vec<String> = parsed
        .get("followUps")
        .and_then(|v| serde_json::from_value::<Vec<String>>(v.clone()).ok())
        .unwrap_or_default()
        .into_iter()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .take(2)
        .collect();

    bundle.article = Some(HnDiscussionArticle {
        story_id: bundle.story.id.clone(),
        status: "generated".to_string(),
        title,
        lead,
        sections: Vec::new(),
        highlights: Vec::new(),
        comment_quotes: Vec::new(),
        disagreements: Vec::new(),
        takeaways: Vec::new(),
        schema_version: 3,
        mood,
        verdict,
        fact_check,
        stances: Vec::new(),
        topics: Vec::new(),
        resources: Vec::new(),
        follow_ups,
        body_md,
        mentioned_authors,
        source_comment_count: bundle.comments.len(),
        model: provider.provider.model.clone(),
        updated_at: chrono::Utc::now().to_rfc3339(),
        signature: sig,
        error: None,
    });
    save_bundle(state, &bundle);
    Ok(bundle)
}

pub async fn translate_hn_comments(
    state: &SipState,
    hn_id: &str,
    force: bool,
) -> Result<HnDiscussionBundle> {
    let mut bundle = get_hn_discussion(state, hn_id, None, false).await?;
    let mut pending_indices = Vec::new();
    let mut pending_texts = Vec::new();

    for (idx, c) in bundle.comments.iter().take(MAX_COMMENTS).enumerate() {
        let already_zh = bundle
            .translations
            .get(&c.id)
            .is_some_and(|t| !t.text_zh.trim().is_empty() && has_cjk_chars(&t.text_zh));
        if (!force && already_zh) || c.text_plain.trim().is_empty() || has_cjk_chars(&c.text_plain) {
            continue;
        }
        pending_indices.push(idx);
        pending_texts.push(c.text_plain.chars().take(1200).collect::<String>());
    }

    if !pending_texts.is_empty() {
        let (results, engine) = translate_lines_batch(
            state,
            &bundle.story.title,
            &bundle.story.author,
            &pending_texts,
            force,
        )
        .await;
        for (idx, maybe_zh) in pending_indices.into_iter().zip(results) {
            if let Some(zh) = maybe_zh {
                let cid = bundle.comments[idx].id.clone();
                bundle.translations.insert(
                    cid.clone(),
                    HnCommentTranslation {
                        id: cid,
                        text_zh: zh,
                        status: "translated".to_string(),
                        model: Some(engine.clone()),
                    },
                );
            }
        }
        bundle.best_comments = select_best_comments(&bundle.comments, &bundle.translations, 4);
        save_bundle(state, &bundle);
    }

    Ok(bundle)
}

pub(crate) fn format_hn_context_for_ai(
    state: &SipState,
    article: &crate::rss_db::RssArticle,
) -> String {
    let hn_id = article
        .social_meta_json
        .as_deref()
        .and_then(|s| serde_json::from_str::<Value>(s).ok())
        .and_then(|v| v.pointer("/hn/hnId").and_then(Value::as_str).map(String::from))
        .or_else(|| {
            article
                .id
                .rsplit_once(":hn:")
                .map(|(_, id)| id.to_string())
        });
    let Some(hn_id) = hn_id else {
        return String::new();
    };
    let Some(bundle) = state
        .rss_db
        .lock()
        .get_hn_discussion(&hn_id)
        .ok()
        .flatten()
        .and_then(bundle_from_row)
    else {
        return String::new();
    };

    let mut parts = Vec::new();
    if let Some(ref art) = bundle.article {
        if is_article_ready(art) {
            parts.push(format!("HN 讨论速读：{}", art.title));
            if let Some(ref mood) = art.mood {
                if !mood.trim().is_empty() {
                    parts.push(format!("社区风向：{mood}"));
                }
            }
            if let Some(ref verdict) = art.verdict {
                if !verdict.trim().is_empty() {
                    parts.push(format!("一句话结论：{verdict}"));
                }
            } else if !art.lead.is_empty() {
                parts.push(format!("导语：{}", art.lead));
            }
            if let Some(ref fc) = art.fact_check {
                if !fc.trim().is_empty() {
                    parts.push(format!("评论区纠偏：{fc}"));
                }
            }
            if let Some(ref body_md) = art.body_md {
                if !body_md.trim().is_empty() {
                    let clipped: String = body_md.trim().chars().take(1800).collect();
                    parts.push(clipped);
                }
            }
            if !art.highlights.is_empty() {
                parts.push(format!("核心增量：\n- {}", art.highlights.join("\n- ")));
            }
            if !art.topics.is_empty() {
                let mut topic_lines = Vec::new();
                for t in &art.topics {
                    let mut block = format!("### {}\n{}", t.heading, t.summary);
                    for side in &t.sides {
                        block.push_str(&format!("\n- [{}] {}", side.stance, side.summary));
                    }
                    if let Some(ref op) = t.op_note {
                        block.push_str(&format!("\n- 原帖作者补充：{op}"));
                    }
                    topic_lines.push(block);
                }
                parts.push(format!("核心议题与交锋：\n{}", topic_lines.join("\n\n")));
            }
            if !art.resources.is_empty() {
                let rlines: Vec<String> = art
                    .resources
                    .iter()
                    .map(|r| {
                        let link = r.url.as_deref().map(|u| format!(" ({u})")).unwrap_or_default();
                        format!("- {}{link}：{}", r.name, r.why)
                    })
                    .collect();
                parts.push(format!("评论区提及资源：\n{}", rlines.join("\n")));
            }
            if !art.disagreements.is_empty() {
                parts.push(format!("主要分歧：\n- {}", art.disagreements.join("\n- ")));
            }
        }
    }
    if !bundle.best_comments.is_empty() {
        let mut lines = Vec::new();
        for c in bundle.best_comments.iter().take(4) {
            let text = bundle
                .translations
                .get(&c.id)
                .map(|t| t.text_zh.as_str())
                .filter(|s| !s.trim().is_empty())
                .unwrap_or(c.text_plain.as_str());
            lines.push(format!("@{}: {}", c.author, text.chars().take(360).collect::<String>()));
        }
        parts.push(format!("精选评论：\n{}", lines.join("\n")));
    }
    if parts.is_empty() {
        String::new()
    } else {
        format!("\n\n---\nHacker News 社区讨论上下文：\n{}", parts.join("\n\n"))
    }
}

pub async fn clip_hn_item(state: &SipState, hn_id: &str) -> Result<Value> {
    let bundle = get_hn_discussion(state, hn_id, None, false).await?;
    let meta_hint = CloudDiscussionMeta {
        article_ready: bundle.article.as_ref().is_some_and(is_article_ready),
        comments_count: bundle.comments.len(),
        best_count: bundle.best_comments.len(),
    };
    let mut story = bundle.story.clone();
    if story.topic_id.is_empty() {
        story.topic_id = "frontpage".to_string();
    }
    if story.topic_label.is_empty() {
        story.topic_label = "Hacker News".to_string();
    }
    let article = story_to_article("clip:hn", &story, Some(&meta_hint), &bundle.source_mode);
    let _ = state.rss_db.lock().upsert_articles(&[article.clone()]);
    Ok(json!({
        "article": article,
        "authorFeedUrl": "https://news.ycombinator.com/",
        "authorName": "Hacker News",
        "platform": "hn",
    }))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::rss_db::RssDb;
    use tempfile::tempdir;

    #[test]
    fn persists_and_loads_hn_discussion_bundle() -> Result<()> {
        let dir = tempdir()?;
        let db = RssDb::open(&dir.path().join("sip-hn-disc-test.db"))?;
        let row = HnDiscussionRow {
            hn_id: "43219876".into(),
            story_json: r#"{"id":"43219876","title":"Test Story"}"#.into(),
            comments_json: r#"[{"id":"101","author":"pg","textPlain":"hello"}]"#.into(),
            translations_json: "{}".into(),
            best_comments_json: "[]".into(),
            article_json: None,
            comments_status: "ready".into(),
            source_mode: "cloud".into(),
            fetched_at: 1_700_000_000,
        };
        db.upsert_hn_discussion(&row)?;
        let loaded = db.get_hn_discussion("43219876")?.expect("row exists");
        let bundle = bundle_from_row(loaded).expect("bundle decodes");
        assert_eq!(bundle.source_mode, "cloud");
        assert_eq!(bundle.comments.len(), 1);
        assert_eq!(bundle.comments[0].author, "pg");
        Ok(())
    }

    #[test]
    fn merges_preparing_cloud_bundle_with_local_comments() {
        let cloud = HnDiscussionBundle {
            hn_id: "50972876".into(),
            story: HnStory {
                id: "50972876".into(),
                title: "Cloud Title".into(),
                title_zh: "云端中文标题".into(),
                comments: Some(39),
                ..Default::default()
            },
            comments: vec![],
            translations: BTreeMap::new(),
            best_comments: vec![],
            article: Some(HnDiscussionArticle {
                status: "generated".into(),
                lead: "已有云端速读导语".into(),
                ..Default::default()
            }),
            comments_status: "preparing".into(),
            source_mode: "cloud".into(),
            fetched_at: 100,
        };
        let local = HnDiscussionBundle {
            hn_id: "50972876".into(),
            story: HnStory {
                id: "50972876".into(),
                title: "Local Title".into(),
                url: "https://example.com/post".into(),
                domain: "example.com".into(),
                points: Some(96),
                ..Default::default()
            },
            comments: vec![HnComment {
                id: "1".into(),
                author: "alice".into(),
                text_plain: "This is a substantive technical comment with real experience about latency and trade-offs.".into(),
                ..Default::default()
            }],
            translations: BTreeMap::new(),
            best_comments: vec![],
            article: None,
            comments_status: "ready".into(),
            source_mode: "local".into(),
            fetched_at: 200,
        };
        let merged = merge_cloud_with_local_discussion(cloud, local);
        assert_eq!(merged.comments_status, "ready");
        assert_eq!(merged.source_mode, "hybrid");
        assert_eq!(merged.comments.len(), 1);
        assert_eq!(merged.story.title_zh, "云端中文标题");
        assert_eq!(merged.story.domain, "example.com");
        assert_eq!(merged.article.as_ref().unwrap().lead, "已有云端速读导语");
        assert_eq!(merged.fetched_at, 200);
        assert!(!merged.best_comments.is_empty());

        let cloud_empty = HnDiscussionBundle {
            hn_id: "99".into(),
            story: HnStory::default(),
            comments: vec![],
            translations: BTreeMap::new(),
            best_comments: vec![],
            article: None,
            comments_status: "preparing".into(),
            source_mode: "cloud".into(),
            fetched_at: 10,
        };
        let local_empty = HnDiscussionBundle {
            hn_id: "99".into(),
            story: HnStory::default(),
            comments: vec![],
            translations: BTreeMap::new(),
            best_comments: vec![],
            article: None,
            comments_status: "empty".into(),
            source_mode: "local".into(),
            fetched_at: 20,
        };
        let still_empty = merge_cloud_with_local_discussion(cloud_empty, local_empty);
        assert_eq!(still_empty.comments_status, "preparing");
        assert_eq!(still_empty.source_mode, "cloud");
    }

    #[test]
    fn persists_and_loads_youtube_summary() -> Result<()> {
        let dir = tempdir()?;
        let db = RssDb::open(&dir.path().join("sip-yt-summary-test.db"))?;
        assert!(db.get_youtube_summary("abc123def45")?.is_none());
        let summary = YoutubeVideoSummary {
            video_id: "abc123def45".into(),
            title: "LLM 时代的 Linux".into(),
            author: "ExampleConf".into(),
            duration: Some(1200.0),
            has_captions: true,
            lead: "核心主旨".into(),
            highlights: vec!["要点一".into()],
            sections: vec![],
            takeaways: vec!["启发一".into()],
            model: "test-model".into(),
            updated_at: "2026-12-20T00:00:00Z".into(),
        };
        let raw = serde_json::to_string(&summary)?;
        db.upsert_youtube_summary(&summary.video_id, &raw, 1_700_000_000)?;
        let loaded = db.get_youtube_summary("abc123def45")?.expect("summary exists");
        let parsed: YoutubeVideoSummary = serde_json::from_str(&loaded)?;
        assert_eq!(parsed.title, "LLM 时代的 Linux");
        assert!(parsed.has_captions);
        Ok(())
    }

    #[test]
    fn samples_comments_breadth_first_with_reply_chain_and_deep_op_rescue() {
        let children = vec![
            json!({
                "id": 1,
                "author": "noise",
                "text": "lol +1"
            }),
            json!({
                "id": 2,
                "author": "alice",
                "text": "This is a detailed top-level critique about Cloudflare Turnstile blocking LibreWolf users.",
                "children": [
                    { "id": 21, "author": "shorty", "text": "same" },
                    {
                        "id": 22,
                        "author": "bob",
                        "text": "However, actually we saw this issue in production too with strict privacy settings and WebGL disabled.",
                        "children": [
                            {
                                "id": 221,
                                "author": "op_user",
                                "text": "Thanks, I updated the post with the exact Turnstile screenshot."
                            }
                        ]
                    },
                    {
                        "id": 23,
                        "author": "op_user",
                        "text": "Author here: yes, WebGL was indeed disabled."
                    }
                ]
            }),
            json!({
                "id": 3,
                "author": "carol",
                "text": "Check out <a href=\"https://example.org/alt\">Alt Tool</a> and <a href=\"https://news.ycombinator.com/item?id=1\">HN</a> instead of randomizing fingerprints."
            }),
        ];
        let mut out = Vec::new();
        sample_algolia_comments(&children, "op_user", &mut out);
        // noise filtered out
        assert!(!out.iter().any(|c| c.id == "1"));
        assert!(!out.iter().any(|c| c.id == "21"));
        // top-level breadth kept
        assert_eq!(out[0].id, "2");
        assert_eq!(out[1].id, "3");
        // OP direct reply prioritized before bob
        let op_direct = out.iter().find(|c| c.id == "23").expect("op direct reply");
        assert!(op_direct.is_op);
        assert_eq!(op_direct.depth, 1);
        assert_eq!(op_direct.reply_to.as_deref(), Some("alice"));
        // bob reply kept
        let bob = out.iter().find(|c| c.id == "22").expect("bob reply");
        assert_eq!(bob.depth, 1);
        assert_eq!(bob.reply_to.as_deref(), Some("alice"));
        // deep OP reply rescued
        let op_deep = out.iter().find(|c| c.id == "221").expect("deep op reply rescued");
        assert!(op_deep.is_op);
        assert_eq!(op_deep.depth, 2);

        let links = extract_comment_links(&out[1].text_html);
        assert_eq!(links, vec!["https://example.org/alt"]);
    }

    #[test]
    fn v2_discussion_article_serde_roundtrip_and_v1_compat() {
        let v1_json = r#"{"storyId":"1","status":"generated","title":"T","lead":"L","sections":[],"highlights":["h"],"commentQuotes":[],"disagreements":[],"takeaways":[],"sourceCommentCount":5,"model":"m","updatedAt":"","signature":"s"}"#;
        let v1: HnDiscussionArticle = serde_json::from_str(v1_json).expect("v1 decodes");
        assert_eq!(v1.schema_version, 0);
        assert!(v1.topics.is_empty());
        assert!(is_article_ready(&v1));

        let v2 = HnDiscussionArticle {
            story_id: "2".into(),
            status: "generated".into(),
            schema_version: 2,
            mood: Some("争议撕裂".into()),
            verdict: Some("核心争论在随机指纹是否反而更独特。".into()),
            fact_check: Some("截图疑似站点自定义规则。".into()),
            stances: normalize_stances(vec![
                HnStanceShare { label: "质疑".into(), pct: 3, tone: "skeptical".into() },
                HnStanceShare { label: "科普".into(), pct: 1, tone: "insight".into() },
            ]),
            topics: vec![HnDiscussionTopic {
                heading: "指纹策略".into(),
                summary: "**随机化**并非总能提升匿名性。".into(),
                authors: vec!["alice".into()],
                sides: vec![crate::hn::HnDebateSide {
                    stance: "反方".into(),
                    summary: "固定值更容易藏入人群。".into(),
                    authors: vec!["bob".into()],
                }],
                op_note: Some("作者补充了复现步骤。".into()),
            }],
            resources: vec![HnMentionedResource {
                name: "Tor Design".into(),
                url: Some("https://example.org/tor".into()),
                why: "解释固定指纹思路".into(),
                author: Some("carol".into()),
            }],
            follow_ups: vec!["为何随机指纹反而更唯一？".into()],
            ..Default::default()
        };
        assert_eq!(v2.stances.iter().map(|s| s.pct as u32).sum::<u32>(), 100);
        assert!(is_article_ready(&v2));
        let encoded = serde_json::to_string(&v2).expect("serialize");
        let decoded: HnDiscussionArticle = serde_json::from_str(&encoded).expect("deserialize");
        assert_eq!(decoded.schema_version, 2);
        assert_eq!(decoded.mood.as_deref(), Some("争议撕裂"));
        assert_eq!(decoded.topics.len(), 1);
        assert_eq!(decoded.resources.len(), 1);
        assert_eq!(decoded.follow_ups.len(), 1);
    }

    #[test]
    fn v3_prose_mentioned_authors_and_serde_roundtrip() {
        let mut known = HashMap::new();
        known.insert("lloydatkinson".to_string(), "lloydatkinson".to_string());
        known.insert("pocksuppet".to_string(), "pocksuppet".to_string());
        let comments = vec![
            HnComment { id: "1".into(), author: "lloydatkinson".into(), ..Default::default() },
            HnComment { id: "2".into(), author: "pocksuppet".into(), ..Default::default() },
            HnComment { id: "3".into(), author: "alice".into(), ..Default::default() },
        ];
        let body = "## 为什么会误杀\n\n做运维的 @LloydAtkinson 提到必须开防护，而 @ghost_user 并不存在。\n\n@pocksuppet 补充了绕过思路。";
        let verified = extract_verified_mentioned_authors(body, &known, &["3".into()], &comments);
        assert_eq!(verified, vec!["lloydatkinson", "pocksuppet"]);

        // Fallback to best comment authors when body has no valid @handle
        let fallback = extract_verified_mentioned_authors("没有提及用户名。", &known, &["3".into()], &comments);
        assert_eq!(fallback, vec!["alice"]);

        let v3 = HnDiscussionArticle {
            story_id: "50975635".into(),
            status: "generated".into(),
            schema_version: 3,
            mood: Some("争议较大".into()),
            verdict: Some("一句大白话结论。".into()),
            body_md: Some(body.to_string()),
            mentioned_authors: verified,
            ..Default::default()
        };
        assert!(is_article_ready(&v3));
        let encoded = serde_json::to_string(&v3).expect("serialize v3");
        assert!(encoded.contains("bodyMd"));
        let decoded: HnDiscussionArticle = serde_json::from_str(&encoded).expect("deserialize v3");
        assert_eq!(decoded.body_md.as_deref(), Some(body));
        assert_eq!(decoded.mentioned_authors, vec!["lloydatkinson", "pocksuppet"]);
    }
}
