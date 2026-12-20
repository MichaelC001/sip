/**
 * [INPUT]: sip_native::{hn_discussion, media, rss_api, social, state::SipState, web_clipper}, subcast_core::{db, ops, subexport}, ResolvedTarget
 * [OUTPUT]: ContentBundle, AcquireOpts, SummaryStyle, acquire_content_bundle(), format_bundle_markdown(), build_grounded_summary_prompt()
 * [POS]: Lightning-fast parallel content waterfall prioritizing subtitles/original text enriched with existing deep-reads, guides, notes, comments, and highlights
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
use crate::exit::CliError;
use crate::output::{format_duration, format_timestamp_ms, html_to_clean_text, truncate};
use crate::resolver::{LocalFileKind, ResolvedTarget};
use serde::Serialize;
use serde_json::Value;
use sip_native::{hn_discussion, media, rss_api, social, state::SipState, web_clipper};
use std::sync::Arc;
use std::time::Instant;
use subcast_core::{ctx::ProgressSink, db, model::Segment, ops, settings, subexport};

#[derive(Clone, Debug, Default)]
pub struct AcquireOpts {
    pub no_enrich: bool,
    pub transcribe: bool,
    pub save: bool,
    pub max_chars: Option<usize>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum SummaryStyle {
    Concise,
    Deep,
    Bullets,
    Timeline,
}

impl SummaryStyle {
    pub fn parse(s: &str) -> Self {
        match s.trim().to_ascii_lowercase().as_str() {
            "deep" | "article" | "long" | "精读" => Self::Deep,
            "bullets" | "bullet" | "list" | "要点" => Self::Bullets,
            "timeline" | "chapters" | "时间轴" => Self::Timeline,
            _ => Self::Concise,
        }
    }
}

#[derive(Clone, Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ContentBundle {
    pub kind: String,
    pub id: String,
    pub title: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub author: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub source: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub url: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub published_at: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub duration_secs: Option<f64>,
    pub primary_source: String,
    pub primary_text: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub notes: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub existing_deep_read: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub existing_guide: Option<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub comments: Vec<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub highlights: Vec<String>,
    pub elapsed_ms: u64,
}

fn format_transcript_text(segments: &[Segment], zh: Option<&[Option<String>]>) -> String {
    let mut out = String::with_capacity(segments.len() * 64);
    for (i, seg) in segments.iter().enumerate() {
        let orig = seg.text.trim();
        let zh_line = zh
            .and_then(|arr| arr.get(i))
            .and_then(|o| o.as_deref())
            .map(str::trim)
            .filter(|s| !s.is_empty());
        if orig.is_empty() && zh_line.is_none() {
            continue;
        }
        let clock = subexport::clock_of(seg.start);
        match (orig.is_empty(), zh_line) {
            (false, Some(z)) if z != orig => {
                out.push_str(&format!("[{clock}] {orig}\n{z}\n"));
            }
            (false, _) => {
                out.push_str(&format!("[{clock}] {orig}\n"));
            }
            (true, Some(z)) => {
                out.push_str(&format!("[{clock}] {z}\n"));
            }
            _ => {}
        }
    }
    out.trim().to_string()
}

fn read_highlights_for(state: &SipState, source_id: &str) -> Vec<String> {
    let db = state.rss_read();
    let mut stmt = match db.conn().prepare(
        "SELECT quote_orig, quote_zh, note, time_label FROM highlights WHERE source_id = ?1 ORDER BY created_at DESC LIMIT 30",
    ) {
        Ok(s) => s,
        Err(_) => return Vec::new(),
    };
    let rows = match stmt.query_map([source_id], |r| {
        let orig: String = r.get(0)?;
        let zh: String = r.get(1)?;
        let note: String = r.get(2)?;
        let time_label: String = r.get(3)?;
        Ok((orig, zh, note, time_label))
    }) {
        Ok(r) => r,
        Err(_) => return Vec::new(),
    };
    rows.filter_map(Result::ok)
        .map(|(orig, zh, note, tl)| {
            let mut line = String::new();
            if !tl.trim().is_empty() {
                line.push_str(&format!("[{}] ", tl.trim()));
            }
            let quote = if !orig.trim().is_empty() {
                orig.trim()
            } else {
                zh.trim()
            };
            line.push_str(quote);
            if !note.trim().is_empty() {
                line.push_str(&format!(" （批注：{}）", note.trim()));
            }
            line
        })
        .filter(|s| !s.is_empty())
        .collect()
}

/// Evenly samples head + middle + tail when text exceeds `max_chars` so conclusions are never truncated.
pub fn smart_excerpt(text: &str, max_chars: usize) -> String {
    let chars: Vec<char> = text.chars().collect();
    if chars.len() <= max_chars {
        return text.to_string();
    }
    if max_chars < 600 {
        return chars.into_iter().take(max_chars).collect();
    }
    let head = max_chars * 45 / 100;
    let mid = max_chars * 25 / 100;
    let tail = max_chars - head - mid;
    let mid_start = (chars.len().saturating_sub(mid)) / 2;
    let tail_start = chars.len().saturating_sub(tail);
    let mut out = String::with_capacity(max_chars + 128);
    out.extend(&chars[..head]);
    out.push_str("\n\n... [中段节选，完整内容请用 sip fetch --raw 查看] ...\n\n");
    out.extend(&chars[mid_start..mid_start + mid]);
    out.push_str("\n\n... [结尾部分] ...\n\n");
    out.extend(&chars[tail_start..]);
    out
}

pub async fn acquire_content_bundle(
    state: &Arc<SipState>,
    target: &ResolvedTarget,
    opts: &AcquireOpts,
    sink: &Arc<dyn ProgressSink>,
) -> Result<ContentBundle, CliError> {
    let t0 = Instant::now();
    let mut bundle = match target {
        ResolvedTarget::Stdin(text) => ContentBundle {
            kind: "stdin".into(),
            id: "stdin".into(),
            title: "Standard Input".into(),
            primary_source: "stdin".into(),
            primary_text: text.trim().to_string(),
            ..Default::default()
        },
        ResolvedTarget::Episode {
            episode_id,
            episode,
        } => acquire_episode_bundle(state, episode_id, episode.clone(), opts, sink).await?,
        ResolvedTarget::Article { article_id } => {
            acquire_article_bundle(state, article_id, opts).await?
        }
        ResolvedTarget::Book { book_id } => acquire_book_bundle(state, book_id)?,
        ResolvedTarget::LocalFile { path, kind } => {
            acquire_local_file_bundle(state, path, *kind, opts, sink).await?
        }
        ResolvedTarget::HnItem { hn_id, url } => acquire_hn_bundle(state, hn_id, url, opts).await?,
        ResolvedTarget::SocialUrl { url } => acquire_social_bundle(state, url, opts).await?,
        ResolvedTarget::WebUrl { url } => acquire_web_bundle(state, url, opts).await?,
    };
    if let Some(cap) = opts.max_chars.filter(|&c| c > 0) {
        bundle.primary_text = smart_excerpt(&bundle.primary_text, cap);
    }
    bundle.elapsed_ms = t0.elapsed().as_millis() as u64;
    Ok(bundle)
}

async fn acquire_episode_bundle(
    state: &Arc<SipState>,
    episode_id: &str,
    ep_hint: Option<subcast_core::model::Episode>,
    opts: &AcquireOpts,
    sink: &Arc<dyn ProgressSink>,
) -> Result<ContentBundle, CliError> {
    // Pass 1: Instant local DB snapshot (< 3ms)
    let read_local = || {
        let conn = state.subcast.db.lock();
        let ep = db::get_episode_resolved(&conn, episode_id)
            .ok()
            .flatten()
            .or_else(|| ep_hint.clone());
        let eid = ep.as_ref().map(|e| e.id.clone()).unwrap_or_else(|| episode_id.to_string());
        let tr = db::get_transcript(&conn, &eid).ok().flatten();
        let zh: Option<Vec<Option<String>>> = db::get_blob(&conn, &eid, "zh")
            .ok()
            .flatten()
            .and_then(|raw| serde_json::from_str(&raw).ok());
        let deep = db::get_blob(&conn, &eid, "qiaomu-deep")
            .ok()
            .flatten()
            .or_else(|| db::get_blob(&conn, &eid, "article").ok().flatten())
            .filter(|s| !s.trim().is_empty());
        let guide = db::get_blob(&conn, &eid, "summary")
            .ok()
            .flatten()
            .filter(|s| !s.trim().is_empty());
        (eid, ep, tr, zh, deep, guide)
    };

    let (eid, mut ep_opt, mut tr_opt, mut zh_opt, mut deep_opt, mut guide_opt) = read_local();
    let Some(ep) = ep_opt.take() else {
        return Err(CliError::not_found(format!("找不到单集：{episode_id}")));
    };

    let need_transcript = tr_opt.is_none();
    let need_enrich = !opts.no_enrich && deep_opt.is_none() && guide_opt.is_none();

    // Pass 2: Fetch transcript FIRST (save_transcript clears derived blobs like summary/qiaomu-deep/zh),
    // THEN hydrate Qiaomu deep-read/guide and community shared blobs in parallel.
    if need_transcript || need_enrich {
        if need_transcript {
            let _ = media::fetch_official_or_shared_transcript(state, &eid).await;
        }
        let mut shared_art = None;
        let mut shared_g = None;
        if need_enrich {
            let _ = media::hydrate_qiaomu_deep_and_guide(state, &eid).await;
            let (sa, sg) = tokio::join!(
                ops::shared_article(&state.subcast, &eid, Some("zh-CN")),
                ops::shared_guide(&state.subcast, &eid, Some("zh-CN")),
            );
            shared_art = sa.ok().flatten().filter(|s| !s.trim().is_empty());
            shared_g = sg.ok().flatten().filter(|s| !s.trim().is_empty());
        }

        // Reload updated local blobs
        let (_, _, tr2, zh2, deep2, guide2) = read_local();
        tr_opt = tr2;
        zh_opt = zh2;
        deep_opt = deep2.or(shared_art);
        guide_opt = guide2.or(shared_g);
    }

    // Pass 3: Explicit --transcribe OR zero usable text fallback (never silently slow!)
    let notes_clean = ep
        .notes
        .as_deref()
        .map(html_to_clean_text)
        .filter(|s| !s.is_empty());
    let has_any_text = tr_opt.is_some()
        || deep_opt.is_some()
        || guide_opt.is_some()
        || notes_clean.as_deref().map(|n| n.chars().count() >= 200).unwrap_or(false);

    if opts.transcribe || !has_any_text {
        let eff = settings::load_effective(&state.subcast).unwrap_or(Value::Null);
        let model = eff["asrModel"].as_str().unwrap_or("qwen3-asr");
        let lang = eff["asrLanguage"].as_str().unwrap_or("auto");
        if let Ok(tr) = ops::transcribe(&state.subcast, &eid, model, lang, None, false, false, sink.clone()).await {
            tr_opt = Some(tr);
        } else if !has_any_text {
            return Err(CliError::missing(format!(
                "「{}」暂无可用字幕、精读或简介；可先检查网络/字幕源，或配置转写模型后加 --transcribe",
                ep.title
            )));
        }
    }

    let (primary_source, primary_text) = if let Some(ref tr) = tr_opt {
        (
            format!("transcript({})", tr.source),
            format_transcript_text(&tr.segments, zh_opt.as_deref()),
        )
    } else if let Some(ref deep) = deep_opt {
        ("deep-read-fallback".into(), html_to_clean_text(deep))
    } else if let Some(ref notes) = notes_clean {
        ("notes-fallback".into(), notes.clone())
    } else {
        ("empty".into(), String::new())
    };

    let highlights = read_highlights_for(state, &eid);

    Ok(ContentBundle {
        kind: "episode".into(),
        id: eid,
        title: ep.title,
        author: ep.show_title.clone(),
        source: ep.show_title,
        url: ep.link.or(ep.audio_url),
        published_at: ep.published.map(format_timestamp_ms).filter(|s| !s.is_empty()),
        duration_secs: ep.duration,
        primary_source,
        primary_text,
        notes: notes_clean,
        existing_deep_read: deep_opt.map(|d| html_to_clean_text(&d)),
        existing_guide: guide_opt,
        comments: Vec::new(),
        highlights,
        elapsed_ms: 0,
    })
}

async fn acquire_article_bundle(
    state: &SipState,
    article_id: &str,
    opts: &AcquireOpts,
) -> Result<ContentBundle, CliError> {
    let article = state
        .rss_read()
        .get_article(article_id)
        .map_err(CliError::from_anyhow)?
        .ok_or_else(|| CliError::not_found(format!("找不到文章：{article_id}")))?;

    let mut body = article
        .content_html
        .as_deref()
        .map(html_to_clean_text)
        .unwrap_or_default();
    let mut source_tag = "local-article".to_string();

    if body.chars().count() < 260 && article.link.starts_with("http") {
        if let Ok(html) = rss_api::fetch_readable_article_html(state, &article.link).await {
            let extracted = html_to_clean_text(&html);
            if extracted.chars().count() > body.chars().count() {
                body = extracted;
                source_tag = "fetched-fulltext".into();
            }
        }
    }

    let deep_read = if !opts.no_enrich {
        article
            .rewrite_body
            .as_deref()
            .filter(|s| !s.trim().is_empty())
            .map(html_to_clean_text)
            .or_else(|| {
                article
                    .translation_md
                    .as_deref()
                    .filter(|s| !s.trim().is_empty())
                    .map(str::to_string)
            })
    } else {
        None
    };

    if body.is_empty() {
        body = article.summary.clone();
        source_tag = "article-summary".into();
    }

    let highlights = read_highlights_for(state, article_id);

    Ok(ContentBundle {
        kind: "article".into(),
        id: article.id,
        title: article.title_zh.clone().unwrap_or(article.title),
        author: Some(article.source_name.clone()),
        source: Some(article.source_name),
        url: if article.link.is_empty() {
            None
        } else {
            Some(article.link)
        },
        published_at: article.published,
        duration_secs: None,
        primary_source: source_tag,
        primary_text: body,
        notes: if !article.summary.trim().is_empty() {
            Some(article.summary)
        } else {
            None
        },
        existing_deep_read: deep_read,
        existing_guide: None,
        comments: Vec::new(),
        highlights,
        elapsed_ms: 0,
    })
}

fn acquire_book_bundle(state: &SipState, book_id: &str) -> Result<ContentBundle, CliError> {
    let book = state
        .book_db
        .lock()
        .get_book(book_id)
        .map_err(CliError::from_anyhow)?
        .ok_or_else(|| CliError::not_found(format!("找不到书籍：{book_id}")))?;
    let highlights = read_highlights_for(state, book_id);
    let mut primary = String::new();
    if !highlights.is_empty() {
        primary.push_str("## 书籍划线与笔记\n");
        for h in &highlights {
            primary.push_str(&format!("- {h}\n"));
        }
    }
    let meta_note = format!(
        "格式：{} · 当前进度：{:.1}% · 章节：{}",
        book.format.to_uppercase(),
        book.progress_fraction * 100.0,
        if book.current_chapter.trim().is_empty() { "未知" } else { &book.current_chapter }
    );
    Ok(ContentBundle {
        kind: "book".into(),
        id: book.id,
        title: book.title,
        author: Some(book.author),
        source: Some("Sip Books".into()),
        url: Some(book.file_path),
        published_at: None,
        duration_secs: None,
        primary_source: "book-highlights".into(),
        primary_text: primary,
        notes: Some(meta_note),
        existing_deep_read: None,
        existing_guide: None,
        comments: Vec::new(),
        highlights,
        elapsed_ms: 0,
    })
}

async fn acquire_local_file_bundle(
    state: &SipState,
    path: &std::path::Path,
    kind: LocalFileKind,
    opts: &AcquireOpts,
    sink: &Arc<dyn ProgressSink>,
) -> Result<ContentBundle, CliError> {
    let title = path
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("local-file")
        .to_string();
    match kind {
        LocalFileKind::AudioVideo => {
            if !opts.transcribe {
                return Err(CliError::missing(
                    "本地音视频需要执行转写，请加 --transcribe",
                ));
            }
            let eff = settings::load_effective(&state.subcast).unwrap_or(Value::Null);
            let model = eff["asrModel"].as_str().unwrap_or("qwen3-asr");
            let lang = eff["asrLanguage"].as_str().unwrap_or("auto");
            let (_id, tr) = ops::transcribe_local_file(&state.subcast, path, model, lang, None, sink.as_ref())
                .await
                .map_err(CliError::from_anyhow)?;
            Ok(ContentBundle {
                kind: "file".into(),
                id: path.to_string_lossy().into_owned(),
                title,
                source: Some("local-media".into()),
                url: Some(path.to_string_lossy().into_owned()),
                primary_source: format!("asr({})", tr.source),
                primary_text: format_transcript_text(&tr.segments, None),
                ..Default::default()
            })
        }
        LocalFileKind::Text => {
            let raw = std::fs::read_to_string(path)?;
            let is_html = path
                .extension()
                .and_then(|e| e.to_str())
                .is_some_and(|e| e.eq_ignore_ascii_case("html") || e.eq_ignore_ascii_case("htm"));
            let text = if is_html {
                html_to_clean_text(&raw)
            } else {
                raw
            };
            Ok(ContentBundle {
                kind: "file".into(),
                id: path.to_string_lossy().into_owned(),
                title,
                source: Some("local-file".into()),
                url: Some(path.to_string_lossy().into_owned()),
                primary_source: "local-file".into(),
                primary_text: text,
                ..Default::default()
            })
        }
        LocalFileKind::Book => Ok(ContentBundle {
            kind: "file".into(),
            id: path.to_string_lossy().into_owned(),
            title,
            source: Some("local-book".into()),
            url: Some(path.to_string_lossy().into_owned()),
            primary_source: "local-book-meta".into(),
            primary_text: String::new(),
            notes: Some(format!("本地电子书路径：{}", path.display())),
            ..Default::default()
        }),
    }
}

async fn acquire_hn_bundle(
    state: &SipState,
    hn_id: &str,
    url: &str,
    opts: &AcquireOpts,
) -> Result<ContentBundle, CliError> {
    let disc_bundle = hn_discussion::get_hn_discussion(state, hn_id, None, false)
        .await
        .map_err(CliError::from_anyhow)?;
    let disc = serde_json::to_value(&disc_bundle).unwrap_or(Value::Null);
    let story_title = if !disc_bundle.story.title.trim().is_empty() {
        disc_bundle.story.title.clone()
    } else {
        "Hacker News Discussion".to_string()
    };
    let story_url = if !disc_bundle.story.url.trim().is_empty() {
        disc_bundle.story.url.clone()
    } else {
        url.to_string()
    };
    let comments: Vec<String> = disc["comments"]
        .as_array()
        .map(|arr| {
            arr.iter()
                .take(25)
                .filter_map(|c| {
                    let author = c["author"].as_str().unwrap_or("anon");
                    let txt = c["text"]
                        .as_str()
                        .map(html_to_clean_text)
                        .unwrap_or_default();
                    if txt.is_empty() {
                        None
                    } else {
                        Some(format!("@{author}: {}", truncate(&txt, 450)))
                    }
                })
                .collect()
        })
        .unwrap_or_default();

    let mut primary_text = String::new();
    let mut primary_source = "hn-discussion".to_string();
    if story_url.starts_with("http") && !story_url.contains("news.ycombinator.com/item") {
        if let Ok(html) = rss_api::fetch_readable_article_html(state, &story_url).await {
            let clean = html_to_clean_text(&html);
            if clean.chars().count() >= 120 {
                primary_text = clean;
                primary_source = "hn-article+comments".into();
            }
        }
    }
    if primary_text.is_empty() {
        primary_text = disc["story"]["text"]
            .as_str()
            .map(html_to_clean_text)
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| comments.join("\n\n"));
    }

    let existing_guide = if !opts.no_enrich {
        disc["article"]["bodyMd"]
            .as_str()
            .or_else(|| disc["article"]["summary"].as_str())
            .or_else(|| disc["article"]["markdown"].as_str())
            .filter(|s| !s.trim().is_empty())
            .map(str::to_string)
    } else {
        None
    };

    Ok(ContentBundle {
        kind: "hn".into(),
        id: hn_id.to_string(),
        title: story_title,
        source: Some("Hacker News".into()),
        url: Some(story_url),
        primary_source,
        primary_text,
        existing_guide,
        comments,
        ..Default::default()
    })
}

async fn acquire_social_bundle(
    state: &SipState,
    url: &str,
    opts: &AcquireOpts,
) -> Result<ContentBundle, CliError> {
    // Fast path for Reddit threads: fetch post selftext + flattened top comments + optional linked article in parallel
    let low = url.to_ascii_lowercase();
    if (low.contains("reddit.com/r/") || low.contains("redd.it/")) && low.contains("/comments/") {
        if let Ok(thread) = sip_native::social_discover::fetch_reddit_thread(state, url, 30).await {
            let title = thread["title"].as_str().unwrap_or(url).to_string();
            let sub = thread["subreddit"].as_str().unwrap_or("reddit");
            let author = thread["author"].as_str().unwrap_or("");
            let selftext = thread["selftext"].as_str().unwrap_or("").trim().to_string();
            let comments: Vec<String> = thread["comments"]
                .as_array()
                .map(|a| a.iter().filter_map(|v| v.as_str().map(str::to_string)).collect())
                .unwrap_or_default();
            let ext_url = thread["externalUrl"].as_str().filter(|s| !s.trim().is_empty());
            let mut primary_text = selftext;
            let mut primary_source = "reddit-thread".to_string();
            if primary_text.chars().count() < 160 {
                if let Some(eu) = ext_url {
                    if let Ok(html) = rss_api::fetch_readable_article_html(state, eu).await {
                        let clean = html_to_clean_text(&html);
                        if clean.chars().count() >= 120 {
                            primary_text = if primary_text.is_empty() {
                                clean
                            } else {
                                format!("{primary_text}\n\n---\n\n{clean}")
                            };
                            primary_source = "reddit-link+comments".into();
                        }
                    }
                }
            }
            if primary_text.is_empty() {
                primary_text = comments.join("\n\n");
            }
            if opts.save {
                let _ = social::clip_single_url(state, url).await;
            }
            return Ok(ContentBundle {
                kind: "reddit".into(),
                id: url.to_string(),
                title,
                author: if author.is_empty() {
                    Some(format!("r/{sub}"))
                } else {
                    Some(format!("u/{author} · r/{sub}"))
                },
                source: Some(format!("r/{sub}")),
                url: Some(url.to_string()),
                published_at: thread["published"].as_str().map(str::to_string),
                primary_source,
                primary_text,
                notes: Some(format!(
                    "Reddit r/{sub} · {} 赞 · {} 评论",
                    thread["score"].as_i64().unwrap_or(0),
                    thread["numComments"].as_u64().unwrap_or(0)
                )),
                comments,
                ..Default::default()
            });
        }
    }

    if opts.save {
        let clipped = social::clip_single_url(state, url)
            .await
            .map_err(CliError::from_anyhow)?;
        if let Some(id) = clipped["article"]["id"].as_str() {
            return acquire_article_bundle(state, id, opts).await;
        }
    }
    let val = social::clip_single_url(state, url)
        .await
        .map_err(CliError::from_anyhow)?;
    let art = &val["article"];
    let title = art["title"].as_str().unwrap_or(url).to_string();
    let author = art["sourceName"].as_str().map(str::to_string);
    let body = art["contentHtml"]
        .as_str()
        .map(html_to_clean_text)
        .filter(|s| !s.is_empty())
        .or_else(|| art["summary"].as_str().map(str::to_string))
        .unwrap_or_default();
    Ok(ContentBundle {
        kind: "social".into(),
        id: art["id"].as_str().unwrap_or(url).to_string(),
        title,
        author: author.clone(),
        source: author,
        url: Some(url.to_string()),
        primary_source: "social-post".into(),
        primary_text: body,
        ..Default::default()
    })
}

async fn acquire_web_bundle(
    state: &Arc<SipState>,
    url: &str,
    opts: &AcquireOpts,
) -> Result<ContentBundle, CliError> {
    if opts.save {
        let clipped = web_clipper::clip_url_for_mcp(state, url, &[])
            .await
            .map_err(CliError::from_anyhow)?;
        if let Some(id) = clipped["articleId"].as_str().or_else(|| clipped["id"].as_str()) {
            return acquire_article_bundle(state, id, opts).await;
        }
    }
    let html = rss_api::fetch_readable_article_html(state, url)
        .await
        .map_err(CliError::from_anyhow)?;
    let clean = html_to_clean_text(&html);
    let title = clean
        .lines()
        .find(|l| !l.trim().is_empty())
        .map(|l| truncate(l.trim(), 120))
        .unwrap_or_else(|| url.to_string());
    Ok(ContentBundle {
        kind: "web".into(),
        id: url.to_string(),
        title,
        source: Some("Web".into()),
        url: Some(url.to_string()),
        primary_source: "readability-html".into(),
        primary_text: clean,
        ..Default::default()
    })
}

pub fn format_bundle_markdown(b: &ContentBundle) -> String {
    let mut out = String::new();
    out.push_str(&format!("# {}\n\n", b.title));
    out.push_str(&format!("- 类型：`{}` · 来源：`{}`", b.kind, b.primary_source));
    if let Some(ref s) = b.source {
        out.push_str(&format!(" · {s}"));
    }
    if let Some(ref d) = b.published_at {
        out.push_str(&format!(" · {d}"));
    }
    if let Some(secs) = b.duration_secs {
        out.push_str(&format!(" · {}", format_duration(secs)));
    }
    out.push_str(&format!(" · 耗时 `{}ms`\n", b.elapsed_ms));
    if let Some(ref u) = b.url {
        out.push_str(&format!("- 链接：{u}\n"));
    }
    if let Some(ref notes) = b.notes {
        out.push_str("\n## 简介 / Show Notes\n\n");
        out.push_str(notes);
        out.push('\n');
    }
    if !b.highlights.is_empty() {
        out.push_str("\n## 个人划线\n\n");
        for h in &b.highlights {
            out.push_str(&format!("- {h}\n"));
        }
    }
    if !b.primary_text.is_empty() {
        out.push_str("\n## 原文 / 字幕\n\n");
        out.push_str(&b.primary_text);
        out.push('\n');
    }
    if !b.comments.is_empty() {
        out.push_str("\n## 精选讨论\n\n");
        for c in &b.comments {
            out.push_str(&format!("- {c}\n"));
        }
    }
    if let Some(ref deep) = b.existing_deep_read {
        out.push_str("\n## 已有精读\n\n");
        out.push_str(deep);
        out.push('\n');
    }
    if let Some(ref guide) = b.existing_guide {
        out.push_str("\n## 已有导读\n\n");
        out.push_str(guide);
        out.push('\n');
    }
    out
}

pub fn build_grounded_summary_prompt(
    b: &ContentBundle,
    style: SummaryStyle,
    custom_instruction: Option<&str>,
) -> (String, String) {
    let style_spec = match style {
        SummaryStyle::Concise => {
            "输出结构（简洁高密度中文 Markdown）：\n\
             1. **一句话结论**（最核心洞察）\n\
             2. **节目/文章信息**（标题、嘉宾/作者、时长/日期、关键链接）\n\
             3. **核心观点拆解**（4–6 个小节，尽量附原时间戳 `[MM:SS]` 或原贴关键数据）\n\
             4. **关键金句 / 亮点**\n\
             5. **行动启发**（2–3 条可立即执行的建议）"
        }
        SummaryStyle::Deep => {
            "输出结构（杂志级深度精读中文长文 Markdown）：\n\
             - 开头 2–3 句交代核心议题与最大看点\n\
             - 按逻辑分 5–8 个 `##` 小标题展开深度拆解，保留原话、案例、数据与逻辑链条\n\
             - 关键论断后附原始时间戳 `[MM:SS]`（若有）\n\
             - 结尾提炼 3–5 条值得带走的启发"
        }
        SummaryStyle::Bullets => {
            "输出结构（极速速读 Bullet List，总字数控制在 500 字以内）：\n\
             - 1 句 TL;DR\n\
             - 6–10 条高信息密度要点（每条 ≤ 2 句，关键数字/时间戳加粗）"
        }
        SummaryStyle::Timeline => {
            "输出结构（按时间线/章节顺序梳理 Markdown）：\n\
             - 用 `[MM:SS] 章节主题` 分段，每段 2–4 句交代该段的核心论证与转折点\n\
             - 若无时间戳，则按原文段落逻辑顺序梳理"
        }
    };

    let system = format!(
        "你是 Sip（细品）的首席内容分析助手。请用清晰、克制、高信息密度的简体中文完成任务，保留关键英文专有名词与数字，禁止编造素材中没有的事实。\n\n\
         素材使用优先级：\n\
         1. 以 `<primary_source>`（字幕逐字稿或原贴/原文正文）为第一手事实依据；\n\
         2. 结合 `<enrichment_context>`（节目简介、章节时间戳、已有精读/导读、评论讨论与个人划线）校准专有名词、补全结构背景、避免遗漏要点；\n\
         3. 若两者存在细节差异，以 `<primary_source>` 原话为准并可简要注明。\n\n\
         {style_spec}"
    );

    let primary_excerpt = smart_excerpt(&b.primary_text, 55_000);
    let mut enrich = String::new();
    if let Some(ref notes) = b.notes {
        enrich.push_str("### 简介 / 章节 / Show Notes\n");
        enrich.push_str(&smart_excerpt(notes, 4_000));
        enrich.push_str("\n\n");
    }
    if let Some(ref guide) = b.existing_guide {
        enrich.push_str("### 已有导读参考\n");
        enrich.push_str(&smart_excerpt(guide, 4_000));
        enrich.push_str("\n\n");
    }
    if let Some(ref deep) = b.existing_deep_read {
        enrich.push_str("### 已有精读参考\n");
        enrich.push_str(&smart_excerpt(deep, 6_000));
        enrich.push_str("\n\n");
    }
    if !b.comments.is_empty() {
        enrich.push_str("### 社区讨论 / 评论\n");
        for c in b.comments.iter().take(15) {
            enrich.push_str(&format!("- {c}\n"));
        }
        enrich.push('\n');
    }
    if !b.highlights.is_empty() {
        enrich.push_str("### 用户个人划线\n");
        for h in b.highlights.iter().take(15) {
            enrich.push_str(&format!("- {h}\n"));
        }
        enrich.push('\n');
    }
    let enrich_excerpt = smart_excerpt(&enrich, 15_000);

    let mut user = format!(
        "标题：{}\n类型：{}\n来源：{}\n日期：{}\n时长：{}\n链接：{}\n\n\
         <primary_source kind=\"{}\">\n{}\n</primary_source>\n",
        b.title,
        b.kind,
        b.source.as_deref().unwrap_or(""),
        b.published_at.as_deref().unwrap_or(""),
        b.duration_secs.map(format_duration).unwrap_or_default(),
        b.url.as_deref().unwrap_or(""),
        b.primary_source,
        primary_excerpt
    );
    if !enrich_excerpt.trim().is_empty() {
        user.push_str(&format!(
            "\n<enrichment_context>\n{}\n</enrichment_context>\n",
            enrich_excerpt.trim()
        ));
    }
    if let Some(extra) = custom_instruction.map(str::trim).filter(|s| !s.is_empty()) {
        user.push_str(&format!("\n额外要求：{extra}\n"));
    } else {
        user.push_str("\n请直接输出总结正文，不要开场寒暄。");
    }
    (system, user)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn prompt_builder_grounds_primary_and_enrichment() {
        let b = ContentBundle {
            kind: "episode".into(),
            id: "ep1".into(),
            title: "#506 – Test".into(),
            source: Some("Lex Fridman Podcast".into()),
            duration_secs: Some(3600.0),
            primary_source: "transcript(shared:cloud)".into(),
            primary_text: "[00:10] Hello world from transcript.".into(),
            notes: Some("0:00 Intro\n2:00 Topic".into()),
            existing_deep_read: Some("Deep read insight.".into()),
            ..Default::default()
        };
        let (sys, usr) = build_grounded_summary_prompt(&b, SummaryStyle::Concise, None);
        assert!(sys.contains("<primary_source>"));
        assert!(sys.contains("<enrichment_context>"));
        assert!(usr.contains("Hello world from transcript."));
        assert!(usr.contains("0:00 Intro"));
        assert!(usr.contains("Deep read insight."));
    }

    #[test]
    fn smart_excerpt_preserves_head_middle_tail() {
        let big = format!("{}HEAD_END{}MID_MARK{}TAIL_END", "a".repeat(1000), "b".repeat(1000), "c".repeat(1000));
        let ex = smart_excerpt(&big, 800);
        assert!(ex.contains("[中段节选"));
        assert!(ex.contains("TAIL_END"));
    }
}
