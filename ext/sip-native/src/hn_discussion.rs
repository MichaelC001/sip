/**
 * [INPUT]: depends on hn::{HnBestComment, HnComment, HnCommentTranslation, HnDiscussionArticle, HnDiscussionBundle, HnDiscussionQuote, HnDiscussionSection, HnStory, CloudDiscussionMeta, ...}, rss_db::HnDiscussionRow, social::{domain_from_url, strip_tags_keep_breaks}, walk_translation::{has_cjk_chars, translate_lines_batch}, and subcast_core::{llm, ops, settings, ctx::NoopSink}
 * [OUTPUT]: exports get_hn_discussion, generate_hn_discussion_summary, translate_hn_comments, and clip_hn_item
 * [POS]: Discussion & comment subsystem for Hacker News in ext/sip-native (cloud snapshot + Algolia/Firebase local fallback + SQLite cache + AI discussion summary & batch comment translation)
 * [PROTOCOL]: Update this header on change, then check GEMINI.md
 */
use crate::hn::{
    clean_hn_origin, fetch_firebase_items, parse_ts_ms, select_best_comments, story_to_article,
    CloudDiscussionMeta, HnBestComment, HnComment, HnCommentTranslation, HnDiscussionArticle,
    HnDiscussionBundle, HnDiscussionQuote, HnDiscussionSection, HnStory, CLOUD_TIMEOUT_SECS,
    LOCAL_TIMEOUT_SECS,
};
use crate::rss_db::HnDiscussionRow;
use crate::social::{domain_from_url, strip_tags_keep_breaks};
use crate::state::SipState;
use crate::walk_translation::{has_cjk_chars, translate_lines_batch};
use anyhow::{anyhow, Result};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::collections::{BTreeMap, HashSet};
use std::time::Duration;
use subcast_core::{ctx::NoopSink, llm, ops, settings};

const CACHE_TTL_SECS: i64 = 15 * 60;
const MAX_COMMENTS: usize = 24;
const DISCUSSION_ARTICLE_VERSION: u32 = 2;

fn flatten_algolia_comments(children: &[Value], out: &mut Vec<HnComment>) {
    for c in children {
        if out.len() >= MAX_COMMENTS {
            break;
        }
        let cid = c
            .get("id")
            .and_then(|v| v.as_u64().map(|n| n.to_string()).or_else(|| v.as_str().map(String::from)))
            .unwrap_or_default();
        let text_html = c.get("text").and_then(Value::as_str).unwrap_or("").trim().to_string();
        let text_plain = strip_tags_keep_breaks(&text_html);
        if !cid.is_empty() && !text_plain.trim().is_empty() {
            let author = c.get("author").and_then(Value::as_str).unwrap_or("anon").to_string();
            out.push(HnComment {
                id: cid.clone(),
                author,
                text_html,
                text_plain,
                url: format!("https://news.ycombinator.com/item?id={cid}"),
                published_at: c.get("created_at").and_then(Value::as_str).map(String::from),
            });
        }
        if out.len() < MAX_COMMENTS {
            if let Some(sub) = c.get("children").and_then(Value::as_array) {
                flatten_algolia_comments(&sub[..sub.len().min(2)], out);
            }
        }
    }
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
                    flatten_algolia_comments(children, &mut comments);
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
                    .map(|a| a.iter().filter_map(Value::as_u64).take(MAX_COMMENTS).collect())
                    .unwrap_or_default();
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
                    let cid = cid_num.to_string();
                    let ts = kv.get("time").and_then(Value::as_i64).unwrap_or(0);
                    comments.push(HnComment {
                        id: cid.clone(),
                        author: kv.get("by").and_then(Value::as_str).unwrap_or("anon").to_string(),
                        text_html: html,
                        text_plain: plain,
                        url: format!("https://news.ycombinator.com/item?id={cid}"),
                        published_at: chrono::DateTime::from_timestamp(ts, 0).map(|d| d.to_rfc3339()),
                    });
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

fn is_article_ready(a: &HnDiscussionArticle) -> bool {
    (a.status == "generated" || a.status == "cached")
        && (!a.lead.trim().is_empty() || !a.highlights.is_empty())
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

pub async fn generate_hn_discussion_summary(
    state: &SipState,
    hn_id: &str,
    force: bool,
    article_id: Option<&str>,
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

    let best_ids: HashSet<String> = select_best_comments(&bundle.comments, &bundle.translations, 6)
        .into_iter()
        .map(|b| b.id)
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
            json!({
                "id": c.id,
                "author": c.author,
                "bestCandidate": best_ids.contains(&c.id),
                "text": text.chars().take(900).collect::<String>(),
            })
        })
        .collect();

    let (system_prompt, rules) = if let Some((_, has_caps)) = &video_transcript {
        let src_label = if *has_caps { "视频字幕" } else { "视频简介" };
        if bundle.comments.is_empty() {
            (
                format!("你是中文技术媒体编辑。请根据提供的 YouTube {src_label}，整理一篇克制、准确、便于快速阅读的中文速读文章。不要编造素材里没有的信息，不营销。当前没有 HN 评论，所以 commentQuotes 必须返回空数组。只返回 JSON。"),
                vec![
                    "当前帖子暂无评论，commentQuotes 必须为 []，disagreements 可为 []。",
                    "严禁编造评论者或不存在的社区观点。",
                ],
            )
        } else {
            (
                format!("你是中文技术媒体编辑。请结合提供的 YouTube {src_label} 与 Hacker News 评论讨论，整理一篇克制、准确、便于快速阅读的中文速读文章：先概括视频本身讲了什么，再提炼 HN 社区的补充、反驳与实操讨论。不要编造输入里没有的信息，不写政治军事扩展，不营销。Hacker News 不提供评论点赞数，所以不要写高赞、点赞最多等表述。只返回 JSON。"),
                vec![
                    "highlights 和 sections 需同时覆盖视频核心内容与 HN 评论讨论重点。",
                    "commentQuotes 选 2-4 条，优先 bestCandidate=true 且观点具体、有经验或反驳价值的评论。",
                    "quote 必须来自评论原意，可以压缩改写成自然中文，但不能加入评论没有的信息。",
                    "point 是编辑提炼的核心观点，不要重复 quote 原句。",
                    "不要使用高赞、点赞最多、投票最高等无法从输入验证的词。",
                ],
            )
        }
    } else {
        (
            "你是中文技术媒体编辑。把 Hacker News 评论讨论改写成一篇克制、准确、便于快速阅读的中文文章。不要编造评论里没有的信息，不写政治军事扩展，不营销。Hacker News 不提供评论点赞数，所以不要写高赞、点赞最多等表述；只能说精选评论或评论观点。只返回 JSON。".to_string(),
            vec![
                "commentQuotes 选 2-4 条，优先 bestCandidate=true 且观点具体、有经验或反驳价值的评论。",
                "quote 必须来自评论原意，可以压缩改写成自然中文，但不能加入评论没有的信息。",
                "point 是编辑提炼的核心观点，不要重复 quote 原句。",
                "不要使用高赞、点赞最多、投票最高等无法从输入验证的词。",
            ],
        )
    };
    let mut user_payload = json!({
        "schema": "Return {\"title\":\"中文文章标题\",\"lead\":\"80字内导语\",\"sections\":[{\"heading\":\"小标题\",\"body\":\"120字内正文\"}],\"highlights\":[\"3-5条要点\"],\"commentQuotes\":[{\"author\":\"HN用户名\",\"point\":\"22字内核心观点\",\"quote\":\"45字内中文原意引用\"}],\"disagreements\":[\"0-3条分歧\"],\"takeaways\":[\"2-4条给开发者/产品人的启发\"]}",
        "rules": rules,
        "story": {
            "title": bundle.story.title,
            "titleZh": bundle.story.title_zh,
            "summaryZh": bundle.story.summary_zh,
            "points": bundle.story.points,
            "comments": bundle.story.comments,
            "domain": bundle.story.domain,
        },
        "comments": comments_payload,
    });
    if let Some((text, has_caps)) = video_transcript {
        user_payload["videoSourceType"] = json!(if has_caps { "youtube-captions" } else { "youtube-description" });
        user_payload["videoTranscript"] = json!(text);
    }

    let raw = ops::llm_chat(
        &state.subcast,
        &format!("hn-summary-{hn_id}"),
        &provider.provider,
        &system_prompt,
        &[llm::Message { role: "user".into(), content: user_payload.to_string() }],
        Some(2200),
        Some(true),
        Some(false),
        &NoopSink,
    )
    .await?;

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

    bundle.article = Some(HnDiscussionArticle {
        story_id: bundle.story.id.clone(),
        status: "generated".to_string(),
        title,
        lead: parsed.get("lead").and_then(Value::as_str).unwrap_or("").trim().to_string(),
        sections: parsed.get("sections").and_then(|v| serde_json::from_value::<Vec<HnDiscussionSection>>(v.clone()).ok()).unwrap_or_default().into_iter().take(5).collect(),
        highlights: parsed.get("highlights").and_then(|v| serde_json::from_value::<Vec<String>>(v.clone()).ok()).unwrap_or_default().into_iter().take(5).collect(),
        comment_quotes: parsed
            .get("commentQuotes")
            .and_then(|v| serde_json::from_value::<Vec<HnDiscussionQuote>>(v.clone()).ok())
            .unwrap_or_default()
            .into_iter()
            .filter(|q| !q.point.trim().is_empty() && !q.quote.trim().is_empty())
            .take(4)
            .collect(),
        disagreements: parsed.get("disagreements").and_then(|v| serde_json::from_value::<Vec<String>>(v.clone()).ok()).unwrap_or_default().into_iter().take(3).collect(),
        takeaways: parsed.get("takeaways").and_then(|v| serde_json::from_value::<Vec<String>>(v.clone()).ok()).unwrap_or_default().into_iter().take(4).collect(),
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
            if !art.lead.is_empty() {
                parts.push(format!("导语：{}", art.lead));
            }
            if !art.highlights.is_empty() {
                parts.push(format!("核心要点：\n- {}", art.highlights.join("\n- ")));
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
}
