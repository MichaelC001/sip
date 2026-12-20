/**
 * [INPUT]: cmd::search::query_single_platform, cmd::fetch::clip_single_target, cmd::process::resolve_ai, sip_native::{book_ai, book_discovery, discovery, obsidian_source, router, rss_api, social, social_discover, state::SipState, stats, weread_sync}
 * [OUTPUT]: ResearchArgs, DiscoverArgs, HnArgs, SyncArgs, BooksCommand, StatsArgs and flagship omnichannel knowledge hub handlers
 * [POS]: High-leverage cross-platform intelligence & library hub commands for ext/sip-cli
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
use crate::cmd::fetch::{clip_single_target, ClipOpts};
use crate::cmd::process::resolve_ai;
use crate::cmd::search::{query_single_platform, UnifiedHit};
use crate::content::smart_excerpt;
use crate::exit::CliError;
use crate::output::{html_to_clean_text, truncate, write_output_or_stdout, CliProgressSink, Out};
use clap::{Args, Subcommand};
use serde_json::{json, Value};
use sip_native::{
    book_ai, book_discovery, discovery, hn_discussion, obsidian_source, router, rss_api, social,
    social_discover, state::SipState, stats, weread_sync,
};
use std::path::PathBuf;
use std::sync::Arc;
use std::time::Instant;
use subcast_core::{llm, ops};
use tokio::task::JoinSet;

#[derive(Args)]
pub struct ResearchArgs {
    /// Topic to research across Sip's knowledge base and live platforms
    pub topic: Vec<String>,
    /// Comma-separated sources: local,reddit,hn,youtube,bilibili,github,bluesky,podcast
    #[arg(long = "on", default_value = "local,reddit,hn,youtube")]
    pub on: String,
    /// Sort order for reddit / hn: latest | relevance | top
    #[arg(long, default_value = "latest")]
    pub sort: String,
    /// Max hits per source
    #[arg(long, default_value_t = 4)]
    pub limit: usize,
    /// Automatically clip discovered external URLs into Sip library
    #[arg(long)]
    pub clip: bool,
    #[arg(long)]
    pub provider: Option<String>,
    #[arg(long)]
    pub model: Option<String>,
    #[arg(short = 'o', long = "output")]
    pub output: Option<PathBuf>,
}

#[derive(Args)]
pub struct DiscoverArgs {
    /// Collection: blogs | wechat | featured | media | packs | readwise
    pub collection: String,
    /// Optional keyword filter
    pub query: Vec<String>,
    #[arg(long, default_value_t = 20)]
    pub limit: usize,
}

#[derive(Args)]
pub struct HnArgs {
    /// Topic: top | new | best | show | ask
    #[arg(default_value = "top")]
    pub topic: String,
    #[arg(long, default_value_t = 15)]
    pub limit: usize,
}

#[derive(Args)]
pub struct SyncArgs {
    /// Scope: all | x | weread | obsidian | webdav | qiaomu
    #[arg(default_value = "all")]
    pub target: String,
}

#[derive(Subcommand)]
pub enum BooksCommand {
    /// List local ebooks in Sip bookshelf
    List { filter: Option<String> },
    /// Search Hacker Books / Project Gutenberg / Qiaomu Ebook
    Search {
        query: Vec<String>,
        #[arg(long, default_value = "all")]
        source: String,
        #[arg(long, default_value_t = 12)]
        limit: usize,
    },
    /// Import a local EPUB/PDF into Sip bookshelf
    Import { file: PathBuf },
    /// Export highlights and notes for a book ID
    Note {
        book_id: String,
        #[arg(short = 'o', long = "output")]
        output: Option<PathBuf>,
    },
    /// Show detailed book metadata and highlights
    Detail { book_id: String },
    /// Download/import a book from Gutenberg, Qiaomu Ebook, Calibre, or local path
    Download {
        id: String,
        /// Source: gutenberg | qiaomu | calibre | local
        #[arg(long, default_value = "gutenberg")]
        source: String,
        #[arg(long)]
        title: Option<String>,
        #[arg(long)]
        author: Option<String>,
        /// Also push downloaded book directly to paired Kindle
        #[arg(long)]
        kindle: bool,
    },
}

#[derive(Args)]
pub struct DigestArgs {
    /// Source pool: recommend | unread | briefing
    #[arg(long, default_value = "recommend")]
    pub source: String,
    /// Number of items to compile
    #[arg(long, default_value_t = 8)]
    pub limit: usize,
    /// Custom digest title
    #[arg(long)]
    pub title: Option<String>,
    /// Cover theme: paper | ink | warm
    #[arg(long, default_value = "paper")]
    pub theme: String,
    /// Push compiled EPUB directly to paired Kindle
    #[arg(long)]
    pub kindle: bool,
    /// Also export highlights/notes to Obsidian vault
    #[arg(long)]
    pub obsidian: bool,
    #[arg(short = 'o', long = "output-dir")]
    pub output_dir: Option<PathBuf>,
}

#[derive(Args)]
pub struct StatsArgs {
    /// Range: 7d | 30d | all
    #[arg(long, default_value = "30d")]
    pub range: String,
    /// Also generate AI cross-modal learning portrait
    #[arg(long)]
    pub portrait: bool,
}

pub async fn run_research(
    state: &Arc<SipState>,
    args: ResearchArgs,
    out: Out,
) -> Result<(), CliError> {
    let topic = args.topic.join(" ").trim().to_string();
    if topic.is_empty() {
        return Err(CliError::usage(
            "用法：sip research \"Rust async runtime\" --on local,reddit,hn,youtube",
        ));
    }
    let t0 = Instant::now();
    let sources: Vec<String> = args
        .on
        .split(',')
        .map(|s| s.trim().to_ascii_lowercase())
        .filter(|s| !s.is_empty())
        .collect();
    let per_source = args.limit.clamp(1, 8);

    // Phase 1: Parallel fan-out across all requested sources
    let mut set = JoinSet::new();
    for s in sources.clone() {
        let st = Arc::clone(state);
        let q = topic.clone();
        let sort = args.sort.clone();
        set.spawn(async move {
            query_single_platform(st, s, q, "posts".into(), sort, None, per_source).await
        });
    }
    let mut gathered: Vec<UnifiedHit> = Vec::new();
    while let Some(res) = set.join_next().await {
        if let Ok((_p, hits, _)) = res {
            gathered.extend(hits);
        }
    }

    // Phase 2: Parallel lightweight enrichment on top Reddit/HN threads (5s cap)
    let mut enrich_set = JoinSet::new();
    for (idx, hit) in gathered.iter().enumerate() {
        if hit.platform == "reddit" && hit.url.contains("/comments/") {
            let st = Arc::clone(state);
            let url = hit.url.clone();
            enrich_set.spawn(async move {
                let res = tokio::time::timeout(
                    std::time::Duration::from_secs(5),
                    social_discover::fetch_reddit_thread(&st, &url, 6),
                )
                .await
                .ok()
                .and_then(Result::ok)?;
                let mut extra = res["selftext"].as_str().unwrap_or("").trim().to_string();
                if let Some(cs) = res["comments"].as_array() {
                    let top_cs: Vec<&str> = cs.iter().take(4).filter_map(|v| v.as_str()).collect();
                    if !top_cs.is_empty() {
                        extra.push_str("\n热评：\n");
                        extra.push_str(&top_cs.join("\n"));
                    }
                }
                Some((idx, extra))
            });
        } else if hit.platform == "hn" {
            if let Some(hn_id) = sip_native::hn::extract_hn_id_from_url(&hit.snippet) {
                let st = Arc::clone(state);
                enrich_set.spawn(async move {
                    let disc = tokio::time::timeout(
                        std::time::Duration::from_secs(5),
                        hn_discussion::get_hn_discussion(&st, &hn_id, None, false),
                    )
                    .await
                    .ok()
                    .and_then(Result::ok)?;
                    let val = serde_json::to_value(&disc).ok()?;
                    let top_cs: Vec<String> = val["comments"]
                        .as_array()
                        .map(|arr| {
                            arr.iter()
                                .take(4)
                                .filter_map(|c| {
                                    let a = c["author"].as_str().unwrap_or("anon");
                                    let t = html_to_clean_text(c["text"].as_str().unwrap_or(""));
                                    if t.is_empty() { None } else { Some(format!("@{a}: {}", truncate(&t, 280))) }
                                })
                                .collect()
                        })
                        .unwrap_or_default();
                    if top_cs.is_empty() { None } else { Some((idx, format!("HN 热评：\n{}", top_cs.join("\n")))) }
                });
            }
        }
    }
    let mut enriched_snippets: std::collections::HashMap<usize, String> = std::collections::HashMap::new();
    while let Some(res) = enrich_set.join_next().await {
        if let Ok(Some((idx, txt))) = res {
            enriched_snippets.insert(idx, txt);
        }
    }

    let fetch_ms = t0.elapsed().as_millis() as u64;
    out.info(&format!(
        "[sip research] 已并行抓取 {} 条素材（来源：{} · {}ms）→ 生成跨平台综述…",
        gathered.len(),
        sources.join(","),
        fetch_ms
    ));

    if args.clip {
        let mut clipped = 0usize;
        for h in gathered.iter().filter(|h| h.url.starts_with("http")).take(10) {
            if clip_single_target(state, &h.url, &ClipOpts::default()).await.is_ok() {
                clipped += 1;
            }
        }
        out.info(&format!("[sip research] 已自动剪藏 {clipped} 条到 Sip 知识库"));
    }

    if gathered.is_empty() {
        return Err(CliError::not_found(format!("未在 {} 中找到关于「{topic}」的素材", sources.join(","))));
    }

    let mut context = String::new();
    let mut refs = Vec::new();
    for (i, h) in gathered.iter().enumerate() {
        let sn = i + 1;
        let extra = enriched_snippets.get(&i).map(String::as_str).unwrap_or("");
        let body = if !extra.is_empty() {
            smart_excerpt(&format!("{}\n{}", h.snippet, extra), 1600)
        } else {
            smart_excerpt(&h.snippet, 400)
        };
        context.push_str(&format!(
            "[S{sn}] ({}) {} | {} {} {}\n链接：{}\n{}\n\n",
            h.platform, h.title, h.author, h.metrics, h.published, h.url, body
        ));
        refs.push(json!({ "ref": format!("S{sn}"), "platform": h.platform, "title": h.title, "url": h.url }));
    }

    let ai_cfg = resolve_ai(state, "chatProvider", "chatModel", args.provider.as_deref(), args.model.as_deref())?;
    let system = "你是 Sip（细品）首席跨平台情报研究员。请基于以下来自本地知识库与 Reddit/HN/YouTube/GitHub/Bluesky/播客的实时素材 `[S1]`、`[S2]`...，输出一份高信息密度的简体中文研究简报：\n\
        1. **一句话结论**\n\
        2. **最新动态与核心共识**（按主题归类，关键论断后必须标注 `[S#]`）\n\
        3. **分歧、槽点与踩坑提醒**（重点提炼真实社区讨论）\n\
        4. **推荐深挖的教程/帖子/频道**\n\
        5. **参考来源清单**（保留完整 URL）\n\
        禁止编造素材以外的事实。";

    let stream_to_stdout = args.output.is_none() && !out.is_structured();
    let llm_sink = Arc::new(CliProgressSink::new(out.mode, stream_to_stdout));
    let report = ops::llm_chat(
        &state.subcast,
        &format!("cli-research-{}", chrono::Utc::now().timestamp_millis()),
        &ai_cfg.provider,
        system,
        &[llm::Message {
            role: "user".into(),
            content: format!("研究主题：{topic}\n\n<sources>\n{}\n</sources>", smart_excerpt(&context, 65_000)),
        }],
        Some(6144),
        None,
        None,
        llm_sink.as_ref(),
    )
    .await
    .map_err(CliError::from_anyhow)?;

    if stream_to_stdout && llm_sink.did_stream_llm() && !report.ends_with('\n') {
        println!();
    }
    let payload = json!({
        "topic": topic,
        "sources": sources,
        "fetchMs": fetch_ms,
        "count": gathered.len(),
        "model": ai_cfg.provider.model,
        "report": report,
        "references": refs,
    });
    if out.is_structured() {
        out.ok(&payload, || {});
    } else if !llm_sink.did_stream_llm() || args.output.is_some() {
        write_output_or_stdout(args.output.as_deref(), &report)?;
    }
    Ok(())
}

pub async fn run_discover(
    state: &Arc<SipState>,
    args: DiscoverArgs,
    out: Out,
) -> Result<(), CliError> {
    let col = args.collection.trim().to_ascii_lowercase();
    let q = args.query.join(" ");
    let limit = args.limit.clamp(1, 100);
    match col.as_str() {
        "blogs" | "wechat" | "featured" | "media" => {
            let (items, total) = discovery::query_discovery(&col, &q, limit);
            let j = json!({ "collection": col, "query": q, "total": total, "items": items });
            out.ok(&j, || {
                for it in &items {
                    println!("- [{}] {}  ({})", it.subtitle, it.name, it.url);
                    if !it.description.is_empty() {
                        println!("  {}", truncate(&it.description, 100));
                    }
                }
                eprintln!("── 共匹配 {total} 项（显示 {}）──", items.len());
            });
            Ok(())
        }
        "packs" => {
            let val = social_discover::list_starter_packs(state);
            out.ok(&val, || {
                for p in val.as_array().or_else(|| val["packs"].as_array()).cloned().unwrap_or_default() {
                    println!(
                        "- {} · {} ({} 项) — {}",
                        p["id"].as_str().unwrap_or(""),
                        p["title"].as_str().unwrap_or(""),
                        p["items"].as_array().map(|a| a.len()).unwrap_or(0),
                        p["subtitle"].as_str().unwrap_or("")
                    );
                }
            });
            Ok(())
        }
        "readwise" => {
            let val = social::list_readwise_leaderboard(state, "threads", &q, limit, false)
                .await
                .map_err(CliError::from_anyhow)?;
            out.ok(&val, || {
                for it in val["items"].as_array().cloned().unwrap_or_default() {
                    println!(
                        "- {} · {}\n  {}",
                        it["author"].as_str().unwrap_or(""),
                        it["title"].as_str().unwrap_or(""),
                        it["url"].as_str().unwrap_or("")
                    );
                }
            });
            Ok(())
        }
        _ => Err(CliError::usage(format!(
            "未知发现集合：{col}。支持：blogs | wechat | featured | media | packs | readwise"
        ))),
    }
}

pub async fn run_hn(args: HnArgs, out: Out) -> Result<(), CliError> {
    let raw = router::dispatch(
        "/hn/stories",
        &json!({ "topic": args.topic, "limit": args.limit }).to_string(),
    )
    .map_err(CliError::from_anyhow)?;
    let val: Value = serde_json::from_str(&raw).unwrap_or(Value::Null);
    out.ok(&val, || {
        let arr = val["stories"].as_array().or_else(|| val["articles"].as_array()).cloned().unwrap_or_default();
        for (i, s) in arr.iter().enumerate() {
            println!(
                "[{}] {}\n    {}",
                i + 1,
                s["title"].as_str().unwrap_or(""),
                s["link"].as_str().or_else(|| s["url"].as_str()).unwrap_or("")
            );
        }
    });
    Ok(())
}

pub async fn run_sync(state: &Arc<SipState>, args: SyncArgs, out: Out) -> Result<(), CliError> {
    let t = args.target.trim().to_ascii_lowercase();
    let mut results = serde_json::Map::new();
    let all = t == "all";
    if all || t == "obsidian" {
        let n = obsidian_source::scan_all_obsidian_sources(state).unwrap_or(0);
        results.insert("obsidian".into(), json!({ "scanned": n }));
    }
    if all || t == "qiaomu" {
        let r = rss_api::sync_qiaomu_sources(state).await;
        results.insert("qiaomu".into(), json!({ "ok": r.is_ok() }));
    }
    if all || t == "weread" {
        let r = weread_sync::sync_weread_all(state, 50).await;
        results.insert("weread".into(), r.unwrap_or_else(|e| json!({ "error": format!("{e:#}") })));
    }
    if all || t == "x" {
        let r = router::dispatch("/x/sync/native", "{}");
        results.insert("x".into(), r.ok().and_then(|s| serde_json::from_str(&s).ok()).unwrap_or(json!({ "ok": false })));
    }
    if all || t == "webdav" {
        let r = router::dispatch("/books/webdav/sync", "{}");
        results.insert("webdav".into(), r.ok().and_then(|s| serde_json::from_str(&s).ok()).unwrap_or(json!({ "ok": false })));
    }
    let payload = Value::Object(results);
    out.ok(&payload, || println!("{}", serde_json::to_string_pretty(&payload).unwrap_or_default()));
    Ok(())
}

pub async fn run_books(state: &Arc<SipState>, cmd: BooksCommand, out: Out) -> Result<(), CliError> {
    match cmd {
        BooksCommand::List { filter } => {
            let books = state.book_db.lock().list_books().map_err(CliError::from_anyhow)?;
            let f_low = filter.as_deref().map(|s| s.to_ascii_lowercase());
            let filtered: Vec<_> = books
                .into_iter()
                .filter(|b| {
                    f_low.as_deref()
                        .map(|f| b.title.to_ascii_lowercase().contains(f) || b.author.to_ascii_lowercase().contains(f))
                        .unwrap_or(true)
                })
                .collect();
            out.ok(&filtered, || {
                for b in &filtered {
                    println!("book:{}  [{}]  {} — {} ({:.0}%)", b.id, b.format.to_uppercase(), b.title, b.author, b.progress_fraction * 100.0);
                }
            });
            Ok(())
        }
        BooksCommand::Search { query, source, limit } => {
            let q = query.join(" ");
            let src = source.to_ascii_lowercase();
            let (gt, qm) = tokio::join!(
                async {
                    if src == "all" || src == "gutenberg" {
                        book_discovery::gutenberg_search(state, &q).await.ok()
                    } else { None }
                },
                async {
                    if src == "all" || src == "qiaomu" {
                        book_discovery::qiaomu_ebook_search(state, &q).await.ok()
                    } else { None }
                }
            );
            let payload = json!({
                "query": q,
                "gutenberg": gt.unwrap_or(Value::Null),
                "qiaomu": qm.unwrap_or(Value::Null),
                "limit": limit,
            });
            out.ok(&payload, || println!("{}", serde_json::to_string_pretty(&payload).unwrap_or_default()));
            Ok(())
        }
        BooksCommand::Import { file } => {
            let raw = router::dispatch(
                "/books/import-path",
                &json!({ "path": file }).to_string(),
            )
            .map_err(CliError::from_anyhow)?;
            let val: Value = serde_json::from_str(&raw).unwrap_or(Value::Null);
            out.ok(&val, || println!("✓ 已导入书籍：{}", file.display()));
            Ok(())
        }
        BooksCommand::Note { book_id, output } => {
            let val = book_ai::export_book_reading_note(state, &book_id)
                .map_err(CliError::from_anyhow)?;
            let md = val["markdown"].as_str().unwrap_or("");
            out.ok(&val, || {
                let _ = write_output_or_stdout(output.as_deref(), md);
            });
            Ok(())
        }
        BooksCommand::Detail { book_id } => {
            let id = book_id.strip_prefix("book:").unwrap_or(&book_id);
            let val = crate::cmd::ops::run_capability_off_rt(
                state,
                "sip_get_book",
                json!({ "id": id }),
                false,
            )
            .await?;
            out.ok(&val, || println!("{}", serde_json::to_string_pretty(&val).unwrap_or_default()));
            Ok(())
        }
        BooksCommand::Download { id, source, title, author, kindle } => {
            let mut payload = if source.eq_ignore_ascii_case("local") {
                json!({ "source": "local", "path": id })
            } else {
                json!({ "source": source, "id": id })
            };
            if let Some(t) = title { payload["title"] = json!(t); }
            if let Some(a) = author { payload["author"] = json!(a); }
            let mut val = crate::cmd::ops::run_capability_off_rt(state, "sip_download_book", payload, true).await?;
            if kindle {
                if let Some(bid) = val["book"]["id"].as_str().or_else(|| val["id"].as_str()) {
                    let kr = crate::cmd::ops::run_capability_off_rt(
                        state,
                        "sip_export_knowledge",
                        json!({ "target": "kindle_book", "book_id": bid }),
                        true,
                    )
                    .await;
                    if let Ok(k) = kr { val["kindle"] = k; }
                }
            }
            out.ok(&val, || println!("{}", serde_json::to_string_pretty(&val).unwrap_or_default()));
            Ok(())
        }
    }
}

pub async fn run_digest(state: &Arc<SipState>, args: DigestArgs, out: Out) -> Result<(), CliError> {
    let lim = args.limit.clamp(1, 30);
    let src = args.source.trim().to_ascii_lowercase();
    let mut items: Vec<Value> = Vec::new();
    let mut urls: Vec<String> = Vec::new();

    match src.as_str() {
        "unread" => {
            let val = crate::cmd::ops::run_capability_off_rt(
                state,
                "sip_list_articles",
                json!({ "only_unread": true, "sort": "latest", "limit": lim }),
                false,
            )
            .await?;
            for a in val["articles"].as_array().cloned().unwrap_or_default() {
                if let Some(id) = a["id"].as_str() {
                    items.push(json!({ "id": id, "kind": "article" }));
                }
            }
        }
        "briefing" => {
            let val = crate::cmd::ops::run_capability_off_rt(
                state,
                "sip_get_daily_briefing",
                json!({ "force": false }),
                false,
            )
            .await?;
            for it in val["items"].as_array().cloned().unwrap_or_default().into_iter().take(lim) {
                if let Some(id) = it["articleId"].as_str().or_else(|| it["id"].as_str()) {
                    let k = if it["kind"].as_str() == Some("episode") { "episode" } else { "article" };
                    items.push(json!({ "id": id, "kind": k }));
                } else if let Some(u) = it["link"].as_str().or_else(|| it["url"].as_str()) {
                    if u.starts_with("http") { urls.push(u.to_string()); }
                }
            }
        }
        _ => {
            let val = crate::cmd::ops::run_capability_off_rt(
                state,
                "sip_get_recommendations",
                json!({ "limit": lim }),
                false,
            )
            .await?;
            let list = val["items"]
                .as_array()
                .or_else(|| val["recommendations"].as_array())
                .cloned()
                .unwrap_or_default();
            for it in list.into_iter().take(lim) {
                if let Some(id) = it["id"].as_str() {
                    let k = if it["kind"].as_str() == Some("episode") || it["sourceKind"].as_str() == Some("media") {
                        "episode"
                    } else {
                        "article"
                    };
                    items.push(json!({ "id": id, "kind": k }));
                }
            }
        }
    }

    if items.is_empty() && urls.is_empty() {
        return Err(CliError::not_found(format!("来源「{src}」当前没有可汇编的条目")));
    }

    let today = chrono::Local::now().format("%Y-%m-%d").to_string();
    let title = args.title.unwrap_or_else(|| format!("Sip 每日精选 · {today}"));
    let mut payload = json!({
        "items": items,
        "urls": urls,
        "title": title,
        "cover_theme": args.theme,
        "content_mode": "bilingual",
        "include_highlights": true,
        "add_to_bookshelf": true,
        "send_to_kindle": args.kindle,
    });
    if let Some(ref d) = args.output_dir {
        payload["output_dir"] = json!(d);
    }

    let mut res = crate::cmd::ops::run_capability_off_rt(state, "sip_export_epub", payload, true).await?;
    if args.obsidian {
        if let Ok(ob) = crate::cmd::ops::run_capability_off_rt(
            state,
            "sip_export_knowledge",
            json!({ "target": "obsidian", "query_dsl": "has:highlights", "mode": "full" }),
            true,
        )
        .await
        {
            res["obsidian"] = ob;
        }
    }
    out.ok(&res, || {
        let p = res["path"].as_str().or_else(|| res["filePath"].as_str()).unwrap_or("");
        println!("✓ 已生成每日 EPUB 合集：{title}（{} 篇）", items.len() + urls.len());
        if !p.is_empty() {
            println!("  路径：{p}");
        }
    });
    Ok(())
}

pub async fn run_stats(state: &Arc<SipState>, args: StatsArgs, out: Out) -> Result<(), CliError> {
    let overview = stats::get_stats_overview(state, &args.range).map_err(CliError::from_anyhow)?;
    let portrait = if args.portrait {
        let ai_cfg = resolve_ai(state, "chatProvider", "chatModel", None, None)?;
        stats::generate_portrait(state, &args.range, Some(&ai_cfg.provider.id))
            .await
            .ok()
    } else {
        None
    };
    let payload = json!({ "range": args.range, "overview": overview, "portrait": portrait });
    out.ok(&payload, || println!("{}", serde_json::to_string_pretty(&payload).unwrap_or_default()));
    Ok(())
}
