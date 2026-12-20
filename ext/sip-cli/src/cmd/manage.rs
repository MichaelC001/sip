/**
 * [INPUT]: cmd::ops::run_capability_off_rt, resolver::resolve_target, sip_native::state::SipState
 * [OUTPUT]: MarkArgs (`sip mark` / `triage`), EpCommand (`sip ep show|update`), RecommendArgs (`sip recommend` / `for-you`)
 * [POS]: Reading stream triage, episode playback/status, and personalized recommendation commands merged from Sip MCP
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
use crate::cmd::ops::run_capability_off_rt;
use crate::exit::CliError;
use crate::output::Out;
use crate::resolver::{resolve_target, ResolvedTarget};
use clap::{Args, Subcommand};
use serde_json::json;
use sip_native::state::SipState;
use std::sync::Arc;

#[derive(Args)]
pub struct MarkArgs {
    /// Article ID(s) to update (omit when using `--all-read`)
    pub ids: Vec<String>,
    #[arg(long, conflicts_with = "unread")]
    pub read: bool,
    #[arg(long, conflicts_with = "read")]
    pub unread: bool,
    #[arg(long, conflicts_with = "unbookmark")]
    pub bookmark: bool,
    #[arg(long, conflicts_with = "bookmark")]
    pub unbookmark: bool,
    /// Comma-separated labels to apply
    #[arg(long)]
    pub labels: Option<String>,
    /// Document-level note
    #[arg(long)]
    pub note: Option<String>,
    /// Triage status: inbox | later | archive
    #[arg(long)]
    pub triage: Option<String>,
    /// Fetch and store readable fulltext HTML
    #[arg(long)]
    pub fulltext: bool,
    /// Save offline HTML archive snapshot
    #[arg(long)]
    pub archive: bool,
    /// Mark all matching articles as read
    #[arg(long)]
    pub all_read: bool,
    /// Optional origin filter for `--all-read`: qiaomu | personal | social | obsidian
    #[arg(long)]
    pub origin: Option<String>,
    /// Optional source ID filter for `--all-read`
    #[arg(long)]
    pub source: Option<String>,
}

#[derive(Subcommand)]
pub enum EpCommand {
    /// Show full episode metadata, transcript stats, guide, and deep-read
    Show {
        target: String,
        #[arg(long)]
        no_transcript: bool,
        #[arg(long)]
        zh: bool,
        #[arg(long)]
        max_chars: Option<usize>,
    },
    /// Update episode watched status, favorite flag, or playback progress
    Update {
        target: String,
        #[arg(long, conflicts_with = "unwatched")]
        watched: bool,
        #[arg(long, conflicts_with = "watched")]
        unwatched: bool,
        #[arg(long, conflicts_with = "unfavorite")]
        favorite: bool,
        #[arg(long, conflicts_with = "favorite")]
        unfavorite: bool,
        /// Playback position in seconds or `MM:SS` / `HH:MM:SS`
        #[arg(long)]
        progress: Option<String>,
    },
}

#[derive(Args)]
pub struct RecommendArgs {
    /// Optional kind filter: article | media
    #[arg(long)]
    pub kind: Option<String>,
    #[arg(long, default_value_t = 18)]
    pub limit: usize,
}

fn parse_progress_secs(raw: &str) -> Result<f64, CliError> {
    let t = raw.trim();
    if let Ok(v) = t.parse::<f64>() {
        return Ok(v.max(0.0));
    }
    let parts: Vec<&str> = t.split(':').collect();
    match parts.as_slice() {
        [m, s] => {
            let mm = m.parse::<f64>().map_err(|_| CliError::usage(format!("无效进度：{raw}")))?;
            let ss = s.parse::<f64>().map_err(|_| CliError::usage(format!("无效进度：{raw}")))?;
            Ok((mm * 60.0 + ss).max(0.0))
        }
        [h, m, s] => {
            let hh = h.parse::<f64>().map_err(|_| CliError::usage(format!("无效进度：{raw}")))?;
            let mm = m.parse::<f64>().map_err(|_| CliError::usage(format!("无效进度：{raw}")))?;
            let ss = s.parse::<f64>().map_err(|_| CliError::usage(format!("无效进度：{raw}")))?;
            Ok((hh * 3600.0 + mm * 60.0 + ss).max(0.0))
        }
        _ => Err(CliError::usage(format!("无效进度格式：{raw}（支持秒数或 MM:SS / HH:MM:SS）"))),
    }
}

pub async fn run_mark(state: &Arc<SipState>, args: MarkArgs, out: Out) -> Result<(), CliError> {
    let clean_ids: Vec<String> = args
        .ids
        .iter()
        .map(|s| s.trim().strip_prefix("art:").unwrap_or(s.trim()).to_string())
        .filter(|s| !s.is_empty())
        .collect();

    if args.all_read {
        let val = run_capability_off_rt(
            state,
            "sip_update_article",
            json!({
                "mark_all_read": true,
                "origin": args.origin,
                "source_id": args.source,
            }),
            true,
        )
        .await?;
        out.ok(&val, || {
            println!("✓ 已全部标为已读（{} 篇）", val["markedCount"].as_u64().unwrap_or(0));
        });
        return Ok(());
    }

    if clean_ids.is_empty() {
        return Err(CliError::usage("请提供文章 ID，或使用 `--all-read`"));
    }

    let is_read = if args.read {
        Some(true)
    } else if args.unread {
        Some(false)
    } else {
        None
    };
    let is_bookmarked = if args.bookmark {
        Some(true)
    } else if args.unbookmark {
        Some(false)
    } else {
        None
    };
    let labels: Option<Vec<String>> = args.labels.as_deref().map(|s| {
        s.split(',')
            .map(str::trim)
            .filter(|x| !x.is_empty())
            .map(str::to_string)
            .collect()
    });

    // Batch read/unread fast path
    if clean_ids.len() > 1
        && is_bookmarked.is_none()
        && labels.is_none()
        && args.note.is_none()
        && args.triage.is_none()
        && !args.fulltext
        && !args.archive
    {
        let val = run_capability_off_rt(
            state,
            "sip_update_article",
            json!({
                "article_ids": clean_ids,
                "is_read": is_read.unwrap_or(true),
            }),
            true,
        )
        .await?;
        out.ok(&val, || {
            println!("✓ 已批量更新 {} 篇文章状态", clean_ids.len());
        });
        return Ok(());
    }

    let mut results = Vec::new();
    for id in &clean_ids {
        let mut payload = json!({ "id": id });
        if let Some(r) = is_read {
            payload["is_read"] = json!(r);
        }
        if let Some(b) = is_bookmarked {
            payload["is_bookmarked"] = json!(b);
        }
        if let Some(ref l) = labels {
            payload["labels"] = json!(l);
        }
        if let Some(ref n) = args.note {
            payload["doc_note"] = json!(n);
        }
        if let Some(ref t) = args.triage {
            payload["triage_status"] = json!(t);
        }
        if args.fulltext {
            payload["fetch_fulltext"] = json!(true);
        }
        if args.archive {
            payload["archive_offline"] = json!(true);
        }
        let val = run_capability_off_rt(state, "sip_update_article", payload, true).await?;
        results.push(val);
    }

    let out_val = if results.len() == 1 {
        results.remove(0)
    } else {
        json!({ "count": results.len(), "items": results })
    };
    out.ok(&out_val, || {
        println!("✓ 已更新 {} 篇文章", clean_ids.len());
    });
    Ok(())
}

pub async fn run_ep(state: &Arc<SipState>, cmd: EpCommand, out: Out) -> Result<(), CliError> {
    match cmd {
        EpCommand::Show { target, no_transcript, zh, max_chars } => {
            let resolved = resolve_target(state, &target, false, true).await?;
            let ResolvedTarget::Episode { episode_id, .. } = resolved else {
                return Err(CliError::usage("ep show 仅支持播客/视频单集"));
            };
            let mut payload = json!({
                "id": episode_id,
                "include_transcript": !no_transcript,
                "include_zh": zh,
            });
            if let Some(mc) = max_chars {
                payload["max_chars"] = json!(mc);
            }
            let val = run_capability_off_rt(state, "sip_get_episode", payload, false).await?;
            out.ok(&val, || println!("{}", serde_json::to_string_pretty(&val).unwrap_or_default()));
            Ok(())
        }
        EpCommand::Update { target, watched, unwatched, favorite, unfavorite, progress } => {
            let resolved = resolve_target(state, &target, false, true).await?;
            let ResolvedTarget::Episode { episode_id, .. } = resolved else {
                return Err(CliError::usage("ep update 仅支持播客/视频单集"));
            };
            let mut payload = json!({ "id": episode_id });
            if watched {
                payload["watched"] = json!(true);
            } else if unwatched {
                payload["watched"] = json!(false);
            }
            if favorite {
                payload["favorite"] = json!(true);
            } else if unfavorite {
                payload["favorite"] = json!(false);
            }
            if let Some(ref p) = progress {
                payload["progress"] = json!(parse_progress_secs(p)?);
            }
            let val = run_capability_off_rt(state, "sip_update_episode", payload, true).await?;
            out.ok(&val, || println!("✓ 已更新单集：{episode_id}"));
            Ok(())
        }
    }
}

pub async fn run_recommend(
    state: &Arc<SipState>,
    args: RecommendArgs,
    out: Out,
) -> Result<(), CliError> {
    let mut payload = json!({ "limit": args.limit.clamp(1, 50) });
    if let Some(ref k) = args.kind {
        payload["kind"] = json!(k);
    }
    let val = run_capability_off_rt(state, "sip_get_recommendations", payload, false).await?;
    out.ok(&val, || {
        let items = val["items"]
            .as_array()
            .or_else(|| val["recommendations"].as_array())
            .cloned()
            .unwrap_or_default();
        if items.is_empty() {
            println!("暂无推荐内容。");
            return;
        }
        for (i, it) in items.iter().enumerate() {
            let id = it["id"].as_str().unwrap_or("");
            let kind = it["kind"].as_str().or_else(|| it["sourceKind"].as_str()).unwrap_or("");
            let title = it["title"].as_str().unwrap_or("");
            let src = it["sourceName"].as_str().or_else(|| it["subtitle"].as_str()).unwrap_or("");
            let url = it["link"].as_str().or_else(|| it["url"].as_str()).unwrap_or("");
            let prefix = if kind == "episode" || kind == "media" { "ep" } else { "art" };
            println!("[{}] [{prefix}:{id}] {title} ({src})", i + 1);
            if !url.is_empty() {
                println!("    {url}");
            }
        }
    });
    Ok(())
}
