/**
 * [INPUT]: 使用固定字面量预筛字幕和导读。使用 media_titles 的只读快照。从 SipState 读取划线、文章、单集和图书。复用 ambient_brain 分词和相似度计算。
 * [OUTPUT]: hybrid_search_knowledge 和带排序的入口返回正文或字幕命中片段。
 * [POS]: 供全局搜索与 MCP 共用。先筛候选，再合并精确匹配和语义匹配。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
use super::{
    BrainSearchHit, extract_terms, normalize_epoch_ms, score_tf_idf_cosine, strip_markup_and_urls,
    term_freq,
};
use crate::{
    rss_db::{RssArticle, RssDb},
    state::SipState,
};
use anyhow::Result;
use serde_json::{Value, json};
use std::borrow::Cow;
use std::collections::{HashMap, HashSet};

pub(super) fn extract_around_keyword(raw: &str, needle_low: &str, max_chars: usize) -> String {
    let cleaned = raw.split_whitespace().collect::<Vec<_>>().join(" ");
    if cleaned.chars().take(max_chars + 1).count() <= max_chars {
        return cleaned;
    }
    let low = cleaned.to_lowercase();
    let start = low
        .find(needle_low)
        .map(|at| {
            let margin = (max_chars / 3).min(max_chars.saturating_sub(needle_low.chars().count()));
            low[..at].chars().count().saturating_sub(margin)
        })
        .unwrap_or(0);
    let mut chars = cleaned.chars().skip(start);
    let mut excerpt = String::new();
    if start > 0 {
        excerpt.push('…');
    }
    excerpt.extend(chars.by_ref().take(max_chars));
    if chars.next().is_some() {
        excerpt.push('…');
    }
    excerpt
}

struct ArticleContext {
    snippet: String,
    // 在其他段落命中的词只用于检索，不能拼到原文摘录里。
    additional_matches: Vec<String>,
}

fn article_fields(a: &RssArticle) -> String {
    [
        a.title.as_str(),
        a.title_zh.as_deref().unwrap_or_default(),
        a.summary.as_str(),
        a.source_name.as_str(),
        a.doc_note.as_deref().unwrap_or_default(),
        &a.labels.join(" "),
        a.rewrite_title.as_deref().unwrap_or_default(),
    ]
    .join(" ")
}

// 列表只带摘要。仅对尚未在摘要等字段找到全部词的命中行补读正文。
// 使用一次有主键的查询。逐条丢弃原文，避免把大文章整批留在内存。
fn article_contexts(
    db: &RssDb,
    matches: &[RssArticle],
    tokens: &[String],
) -> Result<HashMap<String, ArticleContext>> {
    let needs_body = matches
        .iter()
        .filter_map(|a| {
            let low = article_fields(a).to_lowercase();
            tokens.iter().any(|t| !low.contains(t)).then_some(&a.id)
        })
        .collect::<Vec<_>>();
    let mut contexts = HashMap::new();
    if needs_body.is_empty() {
        return Ok(contexts);
    }
    let mut statement = db.conn().prepare_cached(
        "SELECT id, content_html, rewrite_body, translation_md, source_name FROM articles
            WHERE id IN (SELECT value FROM json_each(?1))",
    )?;
    let mut rows = statement.query([serde_json::to_string(&needs_body)?])?;
    while let Some(row) = rows.next()? {
        let mut excerpt = String::new();
        let mut additional_matches = Vec::new();
        let mut missing = tokens.iter().collect::<Vec<_>>();
        for i in 1..=4 {
            let Ok(raw) = row.get_ref(i)?.as_str() else {
                continue;
            };
            if raw.is_empty() {
                continue;
            }
            let plain = strip_markup_and_urls(raw, raw.len());
            let low = plain.to_lowercase();
            let Some(needle) = missing.iter().find(|t| low.contains(t.as_str())) else {
                continue;
            };
            if excerpt.is_empty() {
                excerpt = extract_around_keyword(&plain, needle, 240);
            }
            // 搜索词可以分布在相隔很远的段落或不同版本。
            missing.retain(|token| {
                if !low.contains(token.as_str()) {
                    return true;
                }
                if !excerpt.to_lowercase().contains(token.as_str()) {
                    additional_matches.push((*token).clone());
                }
                false
            });
            if missing.is_empty() {
                break;
            }
        }
        if !excerpt.is_empty() {
            contexts.insert(
                row.get(0)?,
                ArticleContext {
                    snippet: excerpt,
                    additional_matches,
                },
            );
        }
    }
    Ok(contexts)
}

// 字幕检索仅读取原句，跳过词级时间戳、说话人和结构字段。
#[derive(serde::Deserialize)]
struct SubtitleLine<'a> {
    #[serde(borrow)]
    text: Cow<'a, str>,
}

fn episode_excerpt(kind: &str, raw: &str, needle: &str) -> Option<String> {
    let excerpt = |text: &str| {
        text.to_lowercase()
            .contains(needle)
            .then(|| extract_around_keyword(text, needle, 220))
    };
    if kind == "transcript" {
        if let Ok(lines) = serde_json::from_str::<Vec<SubtitleLine<'_>>>(raw) {
            return lines.iter().find_map(|line| excerpt(&line.text));
        }
    } else if kind == "zh" || kind.starts_with("zh:") {
        if let Ok(lines) = serde_json::from_str::<Vec<Option<String>>>(raw) {
            return lines.iter().flatten().find_map(|line| excerpt(line));
        }
    } else {
        return Some(extract_around_keyword(raw, needle, 180));
    }
    // 保留旧版纯文本字幕。损坏的 JSON 不能进入搜索卡片。
    if raw.trim_start().starts_with(['[', '{']) {
        return None;
    }
    excerpt(raw)
}

fn episode_excerpts(conn: &rusqlite::Connection, needle: &str) -> Result<HashMap<String, String>> {
    let mut snippets = HashMap::new();
    if needle.is_empty() {
        return Ok(snippets);
    }
    // 逐行借用原数据。只解析包含关键词的字幕，避免解码几万行无关 JSON。
    // 保留 LIKE 对 ASCII 的大小写规则。搜索词中的 %、_ 和正则符号都按原文匹配。
    let find = regex::bytes::RegexBuilder::new(&regex::escape(needle))
        .unicode(false)
        .case_insensitive(true)
        .build()?;
    for sql in [
        "SELECT episode_id, 'transcript', segments FROM transcripts",
        "SELECT episode_id, kind, data FROM blobs
         WHERE kind IN ('zh', 'zh:zh-CN', 'article', 'qiaomu-deep', 'summary', 'guide')",
    ] {
        let mut stmt = conn.prepare_cached(sql)?;
        let mut rows = stmt.query([])?;
        let mut accepted = 0;
        while let Some(row) = rows.next()? {
            let raw = row.get_ref(2)?;
            if !find.is_match(raw.as_bytes()?) {
                continue;
            }
            let id = row.get_ref(0)?.as_str()?;
            if snippets.contains_key(id) {
                continue;
            }
            let kind = row.get_ref(1)?.as_str()?;
            let data = raw.as_str()?;
            if let Some(hit) = episode_excerpt(kind, data, needle) {
                snippets.insert(id.to_owned(), hit);
                accepted += 1;
                if accepted >= 60 {
                    break;
                }
            }
        }
    }
    Ok(snippets)
}

/// Cross-modal hybrid search across Highlights, Articles (RSS + Obsidian), Media Episodes (full history + zh titles + transcripts), and Books with RRF fusion.
pub fn hybrid_search_knowledge(
    state: &SipState,
    query: &str,
    source_types: Option<&[String]>,
    limit: usize,
) -> Result<Value> {
    hybrid_search_knowledge_sorted(state, query, source_types, limit, "relevance")
}

pub fn hybrid_search_knowledge_sorted(
    state: &SipState,
    query: &str,
    source_types: Option<&[String]>,
    limit: usize,
    sort: &str,
) -> Result<Value> {
    let clean_q = query.trim();
    if clean_q.is_empty() {
        return Ok(json!({ "hits": [], "total": 0 }));
    }
    let q_low = clean_q.to_lowercase();
    let q_tokens: Vec<String> = clean_q
        .split_whitespace()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_lowercase)
        .collect();
    let q_terms = extract_terms(clean_q);
    let q_tf = term_freq(&q_terms);
    let filter_set: Option<HashSet<String>> = source_types.and_then(|arr| {
        if arr.is_empty() {
            None
        } else {
            Some(arr.iter().map(|s| s.to_ascii_lowercase()).collect())
        }
    });

    let allow = |k: &str| -> bool {
        match &filter_set {
            None => true,
            Some(set) => set.contains("all") || set.contains(k),
        }
    };

    let mut raw_docs: Vec<(BrainSearchHit, String)> = Vec::new();
    let mut exact_titles = HashSet::new();

    if allow("highlight") || allow("weread") || allow("obsidian") || allow("media") || allow("book")
    {
        let (matched_hls, recent_hls) = {
            let db = state.rss_read();
            let m = db.list_highlights(None, Some(clean_q)).unwrap_or_default();
            let r = db.list_highlights_limit(100).unwrap_or_default();
            (m, r)
        };
        let mut seen_hl_ids: HashSet<String> = HashSet::new();
        for h in matched_hls.into_iter().chain(recent_hls.into_iter()) {
            if !seen_hl_ids.insert(h.id.clone()) {
                continue;
            }
            if !allow("highlight") && !allow(&h.source_kind) {
                continue;
            }
            let text = format!(
                "{} {} {} {} {}",
                h.quote_orig,
                h.quote_zh,
                h.note,
                h.source_title,
                h.tags.join(" ")
            );
            raw_docs.push((
                BrainSearchHit {
                    kind: "highlight".to_string(),
                    id: h.id,
                    title: h.source_title,
                    subtitle: format!("{} · {}", h.source_kind, h.source_author),
                    snippet: h.quote_orig.chars().take(240).collect(),
                    url: h.source_url,
                    source_kind: h.source_kind,
                    score: 0.0,
                    matched_terms: Vec::new(),
                    published_at: normalize_epoch_ms(h.created_at),
                },
                text,
            ));
        }
    }

    if allow("article") || allow("rss") || allow("obsidian") {
        let mut seen_article_ids: HashSet<String> = HashSet::new();
        let (matched_arts, recent_arts, mut contexts) = {
            let db = state.rss_read();
            let m = db.list_articles(None, None, None, None, false, false, Some(clean_q), 80)?;
            let contexts = article_contexts(&db, &m, &q_tokens)?;
            let r = db.list_articles(None, None, None, None, false, false, None, 40)?;
            (m, r, contexts)
        };
        for a in matched_arts.into_iter().chain(recent_arts.into_iter()) {
            if !seen_article_ids.insert(a.id.clone()) {
                continue;
            }
            let k = if a.origin == "obsidian" {
                "obsidian"
            } else {
                "rss"
            };
            if !allow("article") && !allow(k) {
                continue;
            }
            let mut text = article_fields(&a);
            let snippet = match contexts.remove(&a.id) {
                Some(context) => {
                    text.push(' ');
                    text.push_str(&context.snippet);
                    for found in context.additional_matches {
                        text.push(' ');
                        text.push_str(&found);
                    }
                    context.snippet
                }
                None => a.summary.chars().take(240).collect(),
            };
            raw_docs.push((
                BrainSearchHit {
                    kind: if a.origin == "obsidian" {
                        "obsidian".to_string()
                    } else {
                        "article".to_string()
                    },
                    id: a.id,
                    title: a.title_zh.unwrap_or(a.title),
                    subtitle: a.source_name,
                    snippet,
                    url: a.link,
                    source_kind: a.origin,
                    score: 0.0,
                    matched_terms: Vec::new(),
                    published_at: normalize_epoch_ms(a.published_ts),
                },
                text,
            ));
        }
    }

    if allow("episode") || allow("media") {
        let custom_show_names = state.rss_read().get_media_show_names();
        let primary_needle = q_tokens
            .first()
            .map(String::as_str)
            .unwrap_or(q_low.as_str());
        let (episodes, content_snippets) = {
            let conn = state.subcast.db.lock();
            let episodes = state.media_titles.load(&conn)?;
            let snippets = episode_excerpts(&conn, primary_needle)?;
            (episodes, snippets)
        };

        // 先按命中强度分组。最近 160 个同系列片名不能挤掉完整标题。
        const MATCH_LIMIT: usize = 160;
        let mut tiers: [Vec<_>; 4] = Default::default();
        let mut recent = Vec::new();
        let mut names = HashMap::new();
        for ep in episodes.iter() {
            // 单独导入的节目共用 single 标识。按实际作者名复用小写文本。
            let show = custom_show_names
                .get(&ep.show_id)
                .filter(|name| !name.trim().is_empty())
                .unwrap_or(&ep.show_title)
                .as_str();
            let folded_show = names.entry(show).or_insert_with(|| show.to_lowercase());
            let passage = content_snippets.get(&ep.id);
            let contains = |q: &str| ep.folded.contains(q) || folded_show.contains(q);
            let tier = if ep.folded.split('\n').any(|title| title == q_low) {
                0
            } else if ep.folded.contains(&q_low) {
                1
            } else if passage.is_some() || q_tokens.iter().all(|t| contains(t)) {
                2
            } else if q_tokens.iter().chain(&q_terms).any(|t| contains(t)) {
                3
            } else {
                if recent.len() < 24 {
                    recent.push((ep, show, passage));
                }
                continue;
            };
            if tiers[tier].len() < MATCH_LIMIT {
                tiers[tier].push((ep, show, passage));
            }
        }
        for (ep, show_name, content_hit) in
            tiers.into_iter().flatten().take(MATCH_LIMIT).chain(recent)
        {
            if ep.title.to_lowercase() == q_low {
                exact_titles.insert(raw_docs.len());
            }
            let zh_title = ep.translated.as_ref();
            let combined = format!(
                "{} {} {} {}",
                ep.title,
                zh_title.map_or("", String::as_str),
                show_name,
                content_hit.map_or("", String::as_str)
            );
            let mins = ep.duration.floor() as i64 / 60;
            let dur_label = if mins >= 60 {
                format!("{}h{}m", mins / 60, mins % 60)
            } else if mins >= 1 {
                format!("{}m", mins)
            } else {
                String::new()
            };
            let subtitle = match (show_name.is_empty(), dur_label.is_empty()) {
                (false, false) => format!("{show_name} · {dur_label}"),
                (false, true) => show_name.to_owned(),
                (true, false) => dur_label,
                (true, true) => "音视频单集".to_string(),
            };
            let display_title = zh_title.unwrap_or(&ep.title).clone();
            let snippet = if let Some(snip) = content_hit {
                snip.clone()
            } else if zh_title.is_some() {
                ep.title.chars().take(220).collect()
            } else {
                show_name.to_owned()
            };
            let source_kind = if ep.is_video {
                "youtube".to_string()
            } else {
                "podcast".to_string()
            };
            raw_docs.push((
                BrainSearchHit {
                    kind: "episode".to_string(),
                    id: ep.id.clone(),
                    title: display_title,
                    subtitle,
                    snippet,
                    url: ep.link.clone(),
                    source_kind,
                    score: 0.0,
                    matched_terms: Vec::new(),
                    published_at: ep.published.and_then(normalize_epoch_ms),
                },
                combined,
            ));
        }
    }

    if allow("book") {
        let books = state.book_db.lock().list_books().unwrap_or_default();
        for b in books {
            let text = format!("{} {} {} {}", b.title, b.author, b.description, b.tags);
            raw_docs.push((
                BrainSearchHit {
                    kind: "book".to_string(),
                    id: b.id.clone(),
                    title: b.title,
                    subtitle: b.author,
                    snippet: b.description.chars().take(220).collect(),
                    url: format!("sip://book/{}", b.id),
                    source_kind: "book".to_string(),
                    score: 0.0,
                    matched_terms: Vec::new(),
                    published_at: normalize_epoch_ms(b.last_read_at.max(b.added_at)),
                },
                text,
            ));
        }
    }

    // Compute IDF + exact substring rank + cosine rank, then fuse with Reciprocal Rank Fusion (RRF)
    let mut tfs = Vec::with_capacity(raw_docs.len());
    let mut df: HashMap<String, usize> = HashMap::new();
    for (_hit, text) in &raw_docs {
        let terms = extract_terms(text);
        let tf = term_freq(&terms);
        for k in tf.keys() {
            *df.entry(k.clone()).or_insert(0) += 1;
        }
        tfs.push(tf);
    }
    let n = (raw_docs.len().max(1)) as f64;
    let idf: HashMap<String, f64> = df
        .into_iter()
        .map(|(k, c)| (k, ((n + 1.0) / (c as f64 + 1.0)).ln() + 1.0))
        .collect();

    let mut exact_ranked: Vec<(usize, f64)> = Vec::new();
    let mut sem_ranked: Vec<(usize, f64, Vec<String>)> = Vec::new();
    for (idx, (hit, text)) in raw_docs.iter().enumerate() {
        let low = text.to_lowercase();
        let title_low = hit.title.to_lowercase();
        let mut ex_score = 0.0;
        if title_low == q_low || exact_titles.contains(&idx) {
            exact_titles.insert(idx);
            ex_score += 5.0;
        } else if title_low.contains(&q_low) {
            ex_score += 3.0;
        } else if q_tokens.len() > 1 && q_tokens.iter().all(|t| title_low.contains(t)) {
            ex_score += 2.4;
        }
        if low.contains(&q_low) {
            ex_score += 1.5;
        } else if q_tokens.len() > 1 && q_tokens.iter().all(|t| low.contains(t)) {
            ex_score += 1.2;
        }
        if ex_score > 0.0 {
            exact_ranked.push((idx, ex_score));
        }
        let (cos, matched) = score_tf_idf_cosine(&q_tf, &tfs[idx], &idf);
        if cos > 0.03 {
            sem_ranked.push((idx, cos, matched));
        }
    }

    exact_ranked.sort_by(|a, b| b.1.partial_cmp(&a.1).unwrap_or(std::cmp::Ordering::Equal));
    sem_ranked.sort_by(|a, b| b.1.partial_cmp(&a.1).unwrap_or(std::cmp::Ordering::Equal));

    let k_rrf = 30.0;
    let mut rrf_scores: HashMap<usize, f64> = HashMap::new();
    let mut matched_map: HashMap<usize, Vec<String>> = HashMap::new();
    for (rank, (idx, _)) in exact_ranked.into_iter().enumerate() {
        *rrf_scores.entry(idx).or_insert(0.0) += 1.2 / (k_rrf + rank as f64 + 1.0);
    }
    for (rank, (idx, _, terms)) in sem_ranked.into_iter().enumerate() {
        *rrf_scores.entry(idx).or_insert(0.0) += 1.0 / (k_rrf + rank as f64 + 1.0);
        matched_map.insert(idx, terms);
    }

    let mut ranked: Vec<(usize, f64)> = rrf_scores.into_iter().collect();
    let by_score =
        |a: &(usize, f64), b: &(usize, f64)| b.1.total_cmp(&a.1).then_with(|| a.0.cmp(&b.0));
    if sort.trim().eq_ignore_ascii_case("recent") {
        ranked.sort_by(|a, b| {
            let ta = raw_docs[a.0].0.published_at.unwrap_or(0);
            let tb = raw_docs[b.0].0.published_at.unwrap_or(0);
            tb.cmp(&ta).then_with(|| by_score(a, b))
        });
    } else {
        ranked.sort_by(|a, b| {
            exact_titles
                .contains(&b.0)
                .cmp(&exact_titles.contains(&a.0))
                .then_with(|| by_score(a, b))
        });
    }

    let cap = limit.clamp(1, 50);
    let total = ranked.len();
    let mut hits = Vec::new();
    for (idx, sc) in ranked.into_iter().take(cap) {
        let mut hit = raw_docs[idx].0.clone();
        hit.score = (sc * 1000.0).round() / 10.0;
        hit.matched_terms = matched_map.remove(&idx).unwrap_or_default();
        hits.push(hit);
    }

    Ok(json!({ "hits": hits, "total": total }))
}
