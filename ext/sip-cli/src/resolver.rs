/**
 * [INPUT]: sip_native::{ambient_brain, hn, social, state::SipState}, subcast_core::{db, feeds, resolver}, std::io::Read
 * [OUTPUT]: ResolvedTarget enum and universal resolve_target() covering stdin, local files, explicit prefixes, URLs (HN/Media/Social/Web), Show:selector, IDs, and fuzzy hybrid search
 * [POS]: Single fast target resolver for fetch, summarize, ask, translate, transcribe, cards, pipe, and export
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
use crate::exit::CliError;
use sip_native::{ambient_brain, hn, social, state::SipState};
use std::io::Read;
use std::path::{Path, PathBuf};
use subcast_core::{db, feeds, model::Episode, resolver as sc_resolver};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum LocalFileKind {
    AudioVideo,
    Book,
    Text,
}

#[derive(Clone, Debug)]
pub enum ResolvedTarget {
    Stdin(String),
    Episode {
        episode_id: String,
        episode: Option<Episode>,
    },
    Article {
        article_id: String,
    },
    Book {
        book_id: String,
    },
    LocalFile {
        path: PathBuf,
        kind: LocalFileKind,
    },
    HnItem {
        hn_id: String,
        url: String,
    },
    SocialUrl {
        url: String,
    },
    WebUrl {
        url: String,
    },
}

pub fn classify_local_file(path: &Path) -> LocalFileKind {
    let ext = path
        .extension()
        .and_then(|e| e.to_str())
        .map(|s| s.to_ascii_lowercase())
        .unwrap_or_default();
    match ext.as_str() {
        "mp3" | "m4a" | "wav" | "flac" | "ogg" | "opus" | "aac" | "mp4" | "mov" | "mkv"
        | "webm" | "m4v" => LocalFileKind::AudioVideo,
        "epub" | "pdf" | "mobi" | "azw3" | "fb2" | "cbz" => LocalFileKind::Book,
        _ => LocalFileKind::Text,
    }
}

pub fn is_media_url(raw: &str) -> bool {
    let low = raw.trim().to_ascii_lowercase();
    if !(low.starts_with("http://") || low.starts_with("https://")) {
        return false;
    }
    if low.contains("youtube.com/watch")
        || low.contains("youtu.be/")
        || low.contains("youtube.com/shorts/")
        || low.contains("youtube.com/live/")
        || low.contains("bilibili.com/video/")
        || low.contains("b23.tv/")
        || low.contains("xiaoyuzhoufm.com/episode/")
        || low.contains("podcasts.apple.com/")
        || low.contains("ted.com/talks/")
        || low.contains("lex.qiaomu.ai/ep/")
    {
        return true;
    }
    let path_part = low.split('?').next().unwrap_or(&low);
    matches!(
        Path::new(path_part)
            .extension()
            .and_then(|e| e.to_str()),
        Some("mp3" | "m4a" | "wav" | "ogg" | "mp4" | "webm" | "m3u8")
    ) || feeds::is_direct_feed(raw)
}

pub fn is_social_post_url(raw: &str) -> bool {
    let low = raw.trim().to_ascii_lowercase();
    if !(low.starts_with("http://") || low.starts_with("https://")) {
        return false;
    }
    low.contains("x.com/")
        || low.contains("twitter.com/")
        || low.contains("weibo.com/")
        || low.contains("m.weibo.cn/")
        || low.contains("zhihu.com/")
        || low.contains("okjike.com/")
        || low.contains("xiaohongshu.com/")
        || low.contains("xhslink.com/")
        || low.contains("bsky.app/")
        || low.contains("reddit.com/r/")
        || low.contains("threads.net/")
        || social::resolve_social_target(raw).is_some()
}

pub fn classify_url(raw: &str) -> &'static str {
    if hn::extract_hn_id_from_url(raw).is_some() {
        "hn"
    } else if is_media_url(raw) {
        "media"
    } else if is_social_post_url(raw) {
        "social"
    } else {
        "web"
    }
}

fn find_article_id_by_url(state: &SipState, url: &str) -> Option<String> {
    let trimmed = url.trim();
    if trimmed.is_empty() {
        return None;
    }
    let db = state.rss_read();
    db.conn()
        .query_row(
            "SELECT id FROM articles WHERE link = ?1 LIMIT 1",
            [trimmed],
            |r| r.get::<_, String>(0),
        )
        .ok()
}

fn find_episode_by_url(state: &SipState, url: &str) -> Option<Episode> {
    let trimmed = url.trim();
    let yt_id = feeds::youtube_video_id(trimmed);
    let conn = state.subcast.db.lock();
    if let Some(vid) = yt_id.as_deref() {
        if let Ok(Some(ep)) = db::get_episode_resolved(&conn, vid) {
            return Some(ep);
        }
        if let Ok(id) = conn.query_row(
            "SELECT id FROM episodes WHERE video_id = ?1 LIMIT 1",
            [vid],
            |r| r.get::<_, String>(0),
        ) {
            if let Ok(Some(ep)) = db::get_episode_resolved(&conn, &id) {
                return Some(ep);
            }
        }
    }
    let id = conn
        .query_row(
            "SELECT id FROM episodes WHERE link = ?1 OR audio_url = ?1 OR guid = ?1 LIMIT 1",
            [trimmed],
            |r| r.get::<_, String>(0),
        )
        .ok()?;
    db::get_episode_resolved(&conn, &id).ok().flatten()
}

fn match_local_show_and_episode(
    state: &SipState,
    show_query: &str,
    selector: &str,
) -> Option<Episode> {
    let q_low = show_query.trim().to_ascii_lowercase();
    if q_low.is_empty() {
        return None;
    }
    let conn = state.subcast.db.lock();
    let shows = db::list_shows(&conn).ok()?;
    let show = shows.into_iter().find(|s| {
        s.id.eq_ignore_ascii_case(show_query.trim())
            || s.title.to_ascii_lowercase().contains(&q_low)
            || s.author
                .as_deref()
                .map(|a| a.to_ascii_lowercase().contains(&q_low))
                .unwrap_or(false)
    })?;
    let eps = db::list_episodes(&conn, Some(&show.id), 200).ok()?;
    if eps.is_empty() {
        return None;
    }
    let sel = selector.trim();
    let sel_low = sel.to_ascii_lowercase();
    let chosen = if sel_low.is_empty() || sel_low == "latest" || sel_low == "@1" || sel_low == "最新"
    {
        eps.into_iter().next()
    } else if let Some(n_str) = sel_low.strip_prefix('@') {
        let idx = n_str.parse::<usize>().ok()?.saturating_sub(1);
        eps.into_iter().nth(idx)
    } else {
        eps.into_iter().find(|e| {
            e.id.eq_ignore_ascii_case(sel)
                || e.guid.to_ascii_lowercase().contains(&sel_low)
                || e.title.to_ascii_lowercase().contains(&sel_low)
        })
    };
    chosen.map(|mut ep| {
        if ep.show_title.is_none() {
            ep.show_title = Some(show.title.clone());
        }
        ep
    })
}

pub async fn resolve_target(
    state: &SipState,
    raw: &str,
    refresh: bool,
    first: bool,
) -> Result<ResolvedTarget, CliError> {
    let input = raw.trim();
    if input.is_empty() {
        return Err(CliError::usage("目标不能为空，请提供链接、节目名、ID、本地文件或 '-'"));
    }

    // 1. Stdin pipe
    if input == "-" {
        let mut buf = String::new();
        std::io::stdin()
            .read_to_string(&mut buf)
            .map_err(|e| CliError::new(crate::exit::ERR, "io", format!("读取 stdin 失败：{e}")))?;
        return Ok(ResolvedTarget::Stdin(buf));
    }

    // 2. Local file path
    let as_path = PathBuf::from(input);
    if as_path.is_file() {
        let kind = classify_local_file(&as_path);
        return Ok(ResolvedTarget::LocalFile {
            path: as_path,
            kind,
        });
    }

    // 3. Explicit type prefixes
    if let Some(id) = input.strip_prefix("ep:") {
        let id = id.trim();
        let ep = db::get_episode_resolved(&state.subcast.db.lock(), id)
            .ok()
            .flatten()
            .ok_or_else(|| CliError::not_found(format!("找不到单集：{id}")))?;
        return Ok(ResolvedTarget::Episode {
            episode_id: ep.id.clone(),
            episode: Some(ep),
        });
    }
    if let Some(id) = input.strip_prefix("art:") {
        let id = id.trim();
        let exists = state.rss_read().get_article(id).ok().flatten().is_some();
        if !exists {
            return Err(CliError::not_found(format!("找不到文章：{id}")));
        }
        return Ok(ResolvedTarget::Article {
            article_id: id.to_string(),
        });
    }
    if let Some(id) = input.strip_prefix("book:") {
        let id = id.trim();
        let exists = state.book_db.lock().get_book(id).ok().flatten().is_some();
        if !exists {
            return Err(CliError::not_found(format!("找不到书籍：{id}")));
        }
        return Ok(ResolvedTarget::Book {
            book_id: id.to_string(),
        });
    }

    // 4. URLs (instant local DB check before hitting network)
    if input.starts_with("http://") || input.starts_with("https://") {
        if let Some(hn_id) = hn::extract_hn_id_from_url(input) {
            return Ok(ResolvedTarget::HnItem {
                hn_id,
                url: input.to_string(),
            });
        }
        if is_media_url(input) {
            if !refresh {
                if let Some(ep) = find_episode_by_url(state, input) {
                    return Ok(ResolvedTarget::Episode {
                        episode_id: ep.id.clone(),
                        episode: Some(ep),
                    });
                }
            }
            // Ingest/resolve single URL via SubCast core resolver (no full subscription bloat)
            match sc_resolver::resolve_episode(&state.subcast, input).await {
                Ok(ep) => {
                    return Ok(ResolvedTarget::Episode {
                        episode_id: ep.id.clone(),
                        episode: Some(ep),
                    });
                }
                Err(err) => {
                    return Err(CliError::from_anyhow(err));
                }
            }
        }
        if let Some(aid) = find_article_id_by_url(state, input) {
            if !refresh {
                return Ok(ResolvedTarget::Article { article_id: aid });
            }
        }
        if is_social_post_url(input) {
            return Ok(ResolvedTarget::SocialUrl {
                url: input.to_string(),
            });
        }
        return Ok(ResolvedTarget::WebUrl {
            url: input.to_string(),
        });
    }

    // 5. Show:selector syntax (e.g. "Lex Fridman:latest", "Lex Fridman:@2", "Lex Fridman:kokotajlo")
    if let Some((show_part, sel_part)) = input.split_once(':') {
        let show_q = show_part.trim();
        let sel = sel_part.trim();
        if !show_q.is_empty() && !sel.is_empty() {
            if !refresh {
                if let Some(ep) = match_local_show_and_episode(state, show_q, sel) {
                    return Ok(ResolvedTarget::Episode {
                        episode_id: ep.id.clone(),
                        episode: Some(ep),
                    });
                }
            } else if let Ok(show) = sc_resolver::resolve_show(&state.subcast.db.lock(), show_q) {
                let _ = subcast_core::ops::refresh_show(&state.subcast, &show.id).await;
                if let Some(ep) = match_local_show_and_episode(state, &show.id, sel) {
                    return Ok(ResolvedTarget::Episode {
                        episode_id: ep.id.clone(),
                        episode: Some(ep),
                    });
                }
            }
            // Fallback to SubCast resolver (supports unsubscribed Apple Podcasts lookup!)
            let ep = sc_resolver::resolve_episode(&state.subcast, input)
                .await
                .map_err(CliError::from_anyhow)?;
            return Ok(ResolvedTarget::Episode {
                episode_id: ep.id.clone(),
                episode: Some(ep),
            });
        }
    }

    // 6. Direct ID match across all 3 local DBs (< 2ms!)
    if let Ok(Some(ep)) = db::get_episode_resolved(&state.subcast.db.lock(), input) {
        return Ok(ResolvedTarget::Episode {
            episode_id: ep.id.clone(),
            episode: Some(ep),
        });
    }
    if state.rss_read().get_article(input).ok().flatten().is_some() {
        return Ok(ResolvedTarget::Article {
            article_id: input.to_string(),
        });
    }
    if state.book_db.lock().get_book(input).ok().flatten().is_some() {
        return Ok(ResolvedTarget::Book {
            book_id: input.to_string(),
        });
    }

    // 7. Subscribed show title match -> latest episode
    if let Some(ep) = match_local_show_and_episode(state, input, "latest") {
        return Ok(ResolvedTarget::Episode {
            episode_id: ep.id.clone(),
            episode: Some(ep),
        });
    }

    // 8. Fuzzy hybrid search across Sip library
    let search_val = ambient_brain::hybrid_search_knowledge(state, input, None, 5)
        .unwrap_or_else(|_| serde_json::json!({ "hits": [] }));
    let hits = search_val
        .get("hits")
        .and_then(|v| v.as_array())
        .cloned()
        .unwrap_or_default();

    if hits.len() == 1 || (first && !hits.is_empty()) {
        let hit = &hits[0];
        let kind = hit.get("kind").or_else(|| hit.get("sourceKind")).and_then(|v| v.as_str()).unwrap_or("");
        let id = hit.get("id").or_else(|| hit.get("sourceId")).and_then(|v| v.as_str()).unwrap_or("");
        if !id.is_empty() {
            match kind {
                "episode" | "media" => {
                    let ep = db::get_episode_resolved(&state.subcast.db.lock(), id)
                        .ok()
                        .flatten();
                    return Ok(ResolvedTarget::Episode {
                        episode_id: id.to_string(),
                        episode: ep,
                    });
                }
                "book" => {
                    return Ok(ResolvedTarget::Book {
                        book_id: id.to_string(),
                    });
                }
                _ => {
                    return Ok(ResolvedTarget::Article {
                        article_id: id.to_string(),
                    });
                }
            }
        }
    }

    if !hits.is_empty() {
        let mut msg = format!("找到多个匹配「{input}」的内容，请指定 ID 或加 --first：\n");
        for h in hits.iter().take(5) {
            let kind = h.get("kind").or_else(|| h.get("sourceKind")).and_then(|v| v.as_str()).unwrap_or("?");
            let id = h.get("id").or_else(|| h.get("sourceId")).and_then(|v| v.as_str()).unwrap_or("?");
            let title = h.get("title").or_else(|| h.get("sourceTitle")).and_then(|v| v.as_str()).unwrap_or("");
            let prefix = match kind {
                "episode" | "media" => "ep",
                "book" => "book",
                _ => "art",
            };
            msg.push_str(&format!("  - {prefix}:{id}  {title}\n"));
        }
        return Err(CliError::not_found(msg.trim_end()));
    }

    // 9. Last resort: try online podcast lookup via SubCast resolver
    if let Ok(ep) = sc_resolver::resolve_episode(&state.subcast, input).await {
        return Ok(ResolvedTarget::Episode {
            episode_id: ep.id.clone(),
            episode: Some(ep),
        });
    }

    Err(CliError::not_found(format!(
        "本地库与播客目录中都未找到「{input}」。试试 `sip search \"{input}\" --online`"
    )))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn classifies_urls_and_files() {
        assert_eq!(classify_url("https://www.youtube.com/watch?v=69lmLakvDdE"), "media");
        assert_eq!(classify_url("https://youtu.be/69lmLakvDdE"), "media");
        assert_eq!(classify_url("https://www.bilibili.com/video/BV1xx411c7mD"), "media");
        assert_eq!(classify_url("https://www.xiaoyuzhoufm.com/episode/abc123"), "media");
        assert_eq!(classify_url("https://news.ycombinator.com/item?id=42424242"), "hn");
        assert_eq!(classify_url("https://x.com/vista8/status/123456"), "social");
        assert_eq!(classify_url("https://weibo.com/123456789/abc"), "social");
        assert_eq!(classify_url("https://www.zhihu.com/question/12345"), "social");
        assert_eq!(classify_url("https://blog.qiaomu.ai/posts/test"), "web");

        assert_eq!(classify_local_file(Path::new("talk.mp3")), LocalFileKind::AudioVideo);
        assert_eq!(classify_local_file(Path::new("book.epub")), LocalFileKind::Book);
        assert_eq!(classify_local_file(Path::new("notes.md")), LocalFileKind::Text);
    }
}
