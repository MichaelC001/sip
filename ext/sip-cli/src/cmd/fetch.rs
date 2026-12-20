/**
 * [INPUT]: content::{acquire_content_bundle, format_bundle_markdown, AcquireOpts}, resolver::resolve_target, sip_native::{hn_discussion, knowledge, media, obsidian_source, router, rss_api, social, social_discover, state::SipState, web_clipper, wechat_mp}
 * [OUTPUT]: FetchArgs, ClipArgs (batch + stdin + note + folder + archive + summarize), full SubCommand lifecycle (list/preview/add/remove/refresh/packs/pack-install/import-opml/export-opml)
 * [POS]: Omnichannel retrieval, clipping, and subscription management for ext/sip-cli
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
use crate::cmd::process::{run_summarize, SummarizeArgs};
use crate::content::{acquire_content_bundle, format_bundle_markdown, AcquireOpts};
use crate::exit::CliError;
use crate::output::{write_output_or_stdout, Out};
use crate::resolver::{classify_url, resolve_target};
use clap::{Args, Subcommand};
use serde_json::{json, Value};
use sip_native::{
    hn_discussion, knowledge, media, obsidian_source, router, rss_api, social, social_discover,
    state::SipState, web_clipper, wechat_mp,
};
use std::io::Read;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use subcast_core::{ctx::ProgressSink, db};

#[derive(Args)]
pub struct FetchArgs {
    /// Episode (`Show:latest`, ID), article ID, book ID, URL (Web/YouTube/Bilibili/Reddit/X/HN), local file, or `-` (stdin)
    pub target: String,
    /// Output raw primary text only (transcript or article body)
    #[arg(long)]
    pub raw: bool,
    /// Skip enriching with existing deep-reads, guides, or comments
    #[arg(long)]
    pub no_enrich: bool,
    /// Force refreshing show feed or bypassing local URL cache
    #[arg(long)]
    pub refresh: bool,
    /// Persist fetched web/social URL into Sip library
    #[arg(long)]
    pub save: bool,
    /// Allow slow audio ASR transcription if no captions exist
    #[arg(long)]
    pub transcribe: bool,
    /// Pick first match when fuzzy search returns multiple candidates
    #[arg(long)]
    pub first: bool,
    /// Truncate primary text to at most N characters (head + middle + tail)
    #[arg(long)]
    pub max_chars: Option<usize>,
    /// Write output to file
    #[arg(short = 'o', long = "output")]
    pub output: Option<PathBuf>,
}

#[derive(Args)]
pub struct ClipArgs {
    /// One or more URLs to clip into Sip, or `-` to read newline-separated URLs from stdin
    pub targets: Vec<String>,
    /// Optional comma-separated tags
    #[arg(long)]
    pub tags: Option<String>,
    /// Optional personal note attached as a highlight
    #[arg(long)]
    pub note: Option<String>,
    /// Also save offline Markdown + images to Sip's Clipper/Obsidian folder
    #[arg(long)]
    pub folder: bool,
    /// Also archive offline HTML snapshot in Sip
    #[arg(long)]
    pub archive: bool,
    /// Immediately summarize the clipped item(s)
    #[arg(long)]
    pub summarize: bool,
}

#[derive(Clone, Default)]
pub struct ClipOpts {
    pub tags: Vec<String>,
    pub note: Option<String>,
    pub folder: bool,
    pub archive: bool,
}

#[derive(Subcommand)]
pub enum SubCommand {
    /// List subscriptions across all modalities
    List {
        /// Optional name/URL keyword filter
        filter: Option<String>,
        /// Filter kind: all | rss | qiaomu | media | social | obsidian
        #[arg(long, default_value = "all")]
        kind: String,
    },
    /// Preview an RSS feed, podcast, YouTube/Bilibili channel, or social profile without subscribing
    Preview { target: String },
    /// Subscribe to one or more RSS feeds, podcasts, YouTube/Bilibili channels, social profiles (`r/rust`, `@karpathy`), `wechat:<name>`, or local Obsidian folders
    Add {
        targets: Vec<String>,
        #[arg(long)]
        title: Option<String>,
        #[arg(long)]
        group: Option<String>,
    },
    /// Unsubscribe cleanly across all 5 modalities (preserves articles with highlights/notes/bookmarks)
    #[command(visible_aliases = ["rm", "unsub", "unsubscribe"])]
    Remove {
        targets: Vec<String>,
        #[arg(long, short = 'y')]
        yes: bool,
    },
    /// Refresh one subscription or all subscriptions in parallel
    Refresh {
        target: Option<String>,
        #[arg(long)]
        all: bool,
    },
    /// List curated cross-platform Starter Packs
    Packs,
    /// Install a curated Starter Pack (subscribes all feeds/accounts in parallel)
    PackInstall { pack_id: String },
    /// Import subscriptions from an OPML file
    ImportOpml { file: PathBuf },
    /// Export subscriptions to OPML
    ExportOpml {
        #[arg(short = 'o', long = "output")]
        output: Option<PathBuf>,
    },
    /// Manage subscription folders (create / rename / delete)
    Folder {
        #[command(subcommand)]
        command: FolderCommand,
    },
    /// Rename or move a subscription to a folder
    Edit {
        id: String,
        /// Kind: rss | social | qiaomu | media | obsidian
        #[arg(long, default_value = "rss")]
        kind: String,
        #[arg(long)]
        title: Option<String>,
        #[arg(long)]
        group: Option<String>,
    },
}

#[derive(Subcommand)]
pub enum FolderCommand {
    Create { name: String },
    Rename { old_name: String, new_name: String },
    Delete {
        name: String,
        #[arg(long)]
        delete_feeds: bool,
    },
}

pub async fn run_fetch(
    state: &Arc<SipState>,
    args: FetchArgs,
    sink: &Arc<dyn ProgressSink>,
    out: Out,
) -> Result<(), CliError> {
    let resolved = resolve_target(state, &args.target, args.refresh, args.first).await?;
    let bundle = acquire_content_bundle(
        state,
        &resolved,
        &AcquireOpts {
            no_enrich: args.no_enrich,
            transcribe: args.transcribe,
            save: args.save,
            max_chars: args.max_chars,
        },
        sink,
    )
    .await?;

    out.ok(&bundle, || {
        let text = if args.raw {
            bundle.primary_text.clone()
        } else {
            format_bundle_markdown(&bundle)
        };
        if let Err(e) = write_output_or_stdout(args.output.as_deref(), &text) {
            eprintln!("error: 写入输出失败：{e}");
        }
    });
    if out.is_structured() {
        if let Some(ref p) = args.output {
            let _ = std::fs::write(p, serde_json::to_string_pretty(&bundle).unwrap_or_default());
        }
    }
    Ok(())
}

pub async fn clip_single_target(
    state: &Arc<SipState>,
    raw_url: &str,
    opts: &ClipOpts,
) -> Result<Value, CliError> {
    let url = raw_url.trim();
    if !(url.starts_with("http://") || url.starts_with("https://")) {
        return Err(CliError::usage(format!("无效链接（需 http/https）：{url}")));
    }
    let tag_refs: Vec<&str> = opts.tags.iter().map(String::as_str).collect();

    let mut result = match classify_url(url) {
        "hn" => {
            let hn_id = sip_native::hn::extract_hn_id_from_url(url)
                .ok_or_else(|| CliError::usage("无法解析 Hacker News ID"))?;
            hn_discussion::clip_hn_item(state, &hn_id)
                .await
                .map_err(CliError::from_anyhow)?
        }
        "media" => {
            let ep = subcast_core::resolver::resolve_episode(&state.subcast, url)
                .await
                .map_err(CliError::from_anyhow)?;
            json!({ "kind": "episode", "id": ep.id, "title": ep.title, "link": ep.link })
        }
        "social" => social::clip_single_url(state, url)
            .await
            .map_err(CliError::from_anyhow)?,
        _ => web_clipper::clip_url_for_mcp(state, url, &tag_refs)
            .await
            .map_err(CliError::from_anyhow)?,
    };

    let art_id = result["articleId"]
        .as_str()
        .or_else(|| result["id"].as_str())
        .or_else(|| result["article"]["id"].as_str())
        .map(str::to_string);

    if let Some(ref note) = opts.note.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        let title = result["title"]
            .as_str()
            .or_else(|| result["article"]["title"].as_str())
            .unwrap_or(url);
        let _ = knowledge::add_highlight(
            state,
            &json!({
                "sourceKind": "article",
                "sourceId": art_id.as_deref().unwrap_or(""),
                "sourceTitle": title,
                "sourceUrl": url,
                "quoteOrig": title,
                "note": note,
                "tags": opts.tags,
            }),
        );
    }

    if opts.folder {
        if let Ok(folder_res) = web_clipper::clip_url_to_local_folder(state, url).await {
            result["folderClip"] = folder_res;
        }
    }
    if opts.archive {
        if let Some(ref aid) = art_id {
            let _ = router::dispatch("/article/archive", &json!({ "articleId": aid }).to_string());
        }
    }
    Ok(result)
}

pub async fn run_clip(state: &Arc<SipState>, args: ClipArgs, out: Out) -> Result<(), CliError> {
    let mut urls = Vec::new();
    for t in &args.targets {
        if t.trim() == "-" {
            let mut buf = String::new();
            std::io::stdin().read_to_string(&mut buf)?;
            for line in buf.lines() {
                let u = line.trim();
                if u.starts_with("http://") || u.starts_with("https://") {
                    urls.push(u.to_string());
                }
            }
        } else if !t.trim().is_empty() {
            urls.push(t.trim().to_string());
        }
    }
    if urls.is_empty() {
        return Err(CliError::usage("请提供至少一个 URL，或用 `-` 从 stdin 传入 URL 列表"));
    }

    let tags: Vec<String> = args
        .tags
        .as_deref()
        .map(|s| s.split(',').map(|x| x.trim().to_string()).filter(|x| !x.is_empty()).collect())
        .unwrap_or_default();
    let opts = ClipOpts {
        tags,
        note: args.note.clone(),
        folder: args.folder,
        archive: args.archive,
    };

    let mut results = Vec::new();
    let mut errors = Vec::new();
    for u in &urls {
        match clip_single_target(state, u, &opts).await {
            Ok(val) => results.push(val),
            Err(e) => errors.push(json!({ "url": u, "error": e.message })),
        }
    }

    let payload = json!({
        "clipped": results.len(),
        "failed": errors.len(),
        "items": results,
        "errors": errors,
    });
    out.ok(&payload, || {
        for r in &results {
            let title = r["title"]
                .as_str()
                .or_else(|| r["article"]["title"].as_str())
                .unwrap_or("");
            let id = r["articleId"]
                .as_str()
                .or_else(|| r["id"].as_str())
                .or_else(|| r["article"]["id"].as_str())
                .unwrap_or("");
            println!("✓ 已剪藏：{title}");
            if !id.is_empty() {
                println!("  id: {id}");
            }
        }
        for e in &errors {
            eprintln!("✗ 失败 {}：{}", e["url"].as_str().unwrap_or(""), e["error"].as_str().unwrap_or(""));
        }
    });

    if args.summarize {
        for u in urls.iter().take(3) {
            let _ = run_summarize(
                state,
                SummarizeArgs {
                    target: u.clone(),
                    style: "concise".into(),
                    cached: false,
                    fresh: false,
                    no_enrich: false,
                    refresh: false,
                    transcribe: false,
                    save: false,
                    first: true,
                    provider: None,
                    model: None,
                    prompt: None,
                    output: None,
                },
                out,
            )
            .await;
        }
    }

    if results.is_empty() && !errors.is_empty() {
        return Err(CliError::network("全部剪藏失败"));
    }
    Ok(())
}

pub async fn subscribe_one_target(
    state: &Arc<SipState>,
    raw: &str,
    title: Option<&str>,
    group: Option<&str>,
) -> Result<Value, CliError> {
    let t = raw.trim();
    if t.is_empty() {
        return Err(CliError::usage("订阅目标不能为空"));
    }
    // 1. Local Obsidian / Markdown folder
    if Path::new(t).is_dir() {
        let res = router::dispatch(
            "/obsidian/source/add",
            &json!({ "folderPath": t, "name": title, "groupName": group }).to_string(),
        )
        .map_err(CliError::from_anyhow)?;
        return Ok(serde_json::from_str(&res).unwrap_or(json!({ "kind": "obsidian", "path": t })));
    }
    // 2. WeChat MP by name (`wechat:<name>`)
    if let Some(name) = t.strip_prefix("wechat:") {
        let (feed, count) = wechat_mp::subscribe_wechat_by_name(state, name.trim(), None, None, None, group)
            .await
            .map_err(CliError::from_anyhow)?;
        return Ok(json!({ "kind": "wechat", "feed": feed, "added": count }));
    }
    // 3. Existing Qiaomu curated source ID
    if let Ok(q_sources) = state.rss_read().list_qiaomu_sources() {
        if let Some(qs) = q_sources.into_iter().find(|q| q.id.eq_ignore_ascii_case(t)) {
            state
                .rss_db
                .lock()
                .update_qiaomu_source_meta(&qs.id, None, None, Some(true))
                .map_err(CliError::from_anyhow)?;
            return Ok(json!({ "kind": "qiaomu", "id": qs.id, "name": qs.name, "subscribed": true }));
        }
    }
    // 4. Media (YouTube / Bilibili / Xiaoyuzhou / Apple Podcasts / TED)
    let low = t.to_ascii_lowercase();
    if classify_url(t) == "media"
        || low.contains("youtube.com")
        || low.contains("bilibili.com")
        || low.contains("space.bilibili.com")
        || low.contains("xiaoyuzhoufm.com")
        || low.contains("podcasts.apple.com")
        || low.contains("ted.com")
    {
        return media::subscribe_media(state, t)
            .await
            .map_err(CliError::from_anyhow);
    }
    // 5. Social URL or handle (`r/rust`, `@karpathy`, etc.)
    if classify_url(t) == "social"
        || low.starts_with("r/")
        || low.starts_with("@")
        || social::resolve_social_target(t).is_some()
    {
        let feed = social::subscribe_social(state, t, title, group)
            .await
            .map_err(CliError::from_anyhow)?;
        return Ok(json!({ "kind": "social", "feed": feed }));
    }
    // 6. Standard RSS/Atom feed URL
    let (feed, added) = rss_api::subscribe_personal_feed(state, t, title, group)
        .await
        .map_err(CliError::from_anyhow)?;
    Ok(json!({ "kind": "rss", "feed": feed, "added": added }))
}

pub async fn unsubscribe_one_target(
    state: &Arc<SipState>,
    raw: &str,
) -> Result<Value, CliError> {
    let target = raw.trim();
    let low = target.to_ascii_lowercase();

    #[derive(Clone)]
    struct Candidate {
        kind: &'static str,
        id: String,
        title: String,
        url: String,
    }

    let mut exact = Vec::new();
    let mut fuzzy = Vec::new();
    {
        let db = state.rss_read();
        for f in db.list_personal_feeds().unwrap_or_default() {
            let c = Candidate {
                kind: "rss",
                id: f.id.clone(),
                title: f.title.clone(),
                url: f.url.clone(),
            };
            if f.id == target || f.url.eq_ignore_ascii_case(target) {
                exact.push(c);
            } else if f.title.to_ascii_lowercase().contains(&low) || f.url.to_ascii_lowercase().contains(&low) {
                fuzzy.push(c);
            }
        }
        for q in db.list_qiaomu_sources().unwrap_or_default() {
            if !q.subscribed {
                continue;
            }
            let c = Candidate {
                kind: "qiaomu",
                id: q.id.clone(),
                title: q.name.clone(),
                url: String::new(),
            };
            if q.id == target {
                exact.push(c);
            } else if q.name.to_ascii_lowercase().contains(&low) {
                fuzzy.push(c);
            }
        }
        for o in db.list_obsidian_sources().unwrap_or_default() {
            let c = Candidate {
                kind: "obsidian",
                id: o.id.clone(),
                title: o.name.clone(),
                url: o.folder_path.clone(),
            };
            if o.id == target || o.folder_path == target {
                exact.push(c);
            } else if o.name.to_ascii_lowercase().contains(&low) {
                fuzzy.push(c);
            }
        }
    }
    for s in db::list_shows(&state.subcast.db.lock()).unwrap_or_default() {
        let c = Candidate {
            kind: "media",
            id: s.id.clone(),
            title: s.title.clone(),
            url: s.feed_url.clone(),
        };
        if s.id == target || s.feed_url.eq_ignore_ascii_case(target) {
            exact.push(c);
        } else if s.title.to_ascii_lowercase().contains(&low) {
            fuzzy.push(c);
        }
    }

    let picked = if exact.len() == 1 {
        exact.remove(0)
    } else if exact.is_empty() && fuzzy.len() == 1 {
        fuzzy.remove(0)
    } else {
        let list = if !exact.is_empty() { exact } else { fuzzy };
        if list.is_empty() {
            return Err(CliError::not_found(format!("未找到匹配的订阅：{target}")));
        }
        let mut msg = format!("找到多个匹配「{target}」的订阅，请使用精确 ID 取消订阅：\n");
        for c in &list {
            msg.push_str(&format!("  - [{}] {}  {}\n", c.kind, c.id, c.title));
        }
        return Err(CliError::usage(msg.trim_end()));
    };

    match picked.kind {
        "rss" => {
            state
                .rss_db
                .lock()
                .delete_personal_feed(&picked.id)
                .map_err(CliError::from_anyhow)?;
        }
        "qiaomu" => {
            state
                .rss_db
                .lock()
                .update_qiaomu_source_meta(&picked.id, None, None, Some(false))
                .map_err(CliError::from_anyhow)?;
        }
        "media" => {
            media::delete_show(state, &picked.id).map_err(CliError::from_anyhow)?;
        }
        "obsidian" => {
            router::dispatch("/obsidian/source/delete", &json!({ "id": picked.id }).to_string())
                .map_err(CliError::from_anyhow)?;
        }
        _ => {}
    }

    Ok(json!({
        "removed": true,
        "kind": picked.kind,
        "id": picked.id,
        "title": picked.title,
        "url": picked.url,
        "note": "已保留含有划线、笔记、收藏、标签或对话的历史原文",
    }))
}

pub async fn run_sub(state: &Arc<SipState>, cmd: SubCommand, out: Out) -> Result<(), CliError> {
    match cmd {
        SubCommand::List { filter, kind } => {
            let k = kind.trim().to_ascii_lowercase();
            let f_low = filter.as_deref().map(|s| s.trim().to_ascii_lowercase());
            let match_f = |s: &str| f_low.as_deref().map(|f| s.to_ascii_lowercase().contains(f)).unwrap_or(true);
            let shows = if matches!(k.as_str(), "all" | "media") {
                db::list_shows(&state.subcast.db.lock()).unwrap_or_default()
                    .into_iter().filter(|s| match_f(&s.title) || match_f(&s.feed_url)).collect()
            } else { Vec::new() };
            let personal = if matches!(k.as_str(), "all" | "rss" | "social") {
                state.rss_read().list_personal_feeds().unwrap_or_default()
                    .into_iter().filter(|f| match_f(&f.title) || match_f(&f.url)).collect()
            } else { Vec::new() };
            let qiaomu = if matches!(k.as_str(), "all" | "qiaomu") {
                state.rss_read().list_qiaomu_sources().unwrap_or_default()
                    .into_iter().filter(|q| q.subscribed && match_f(&q.name)).collect()
            } else { Vec::new() };
            let obs = if matches!(k.as_str(), "all" | "obsidian") {
                state.rss_read().list_obsidian_sources().unwrap_or_default()
                    .into_iter().filter(|o| match_f(&o.name)).collect()
            } else { Vec::new() };

            let j = json!({
                "shows": shows.iter().map(|s| json!({ "id": s.id, "kind": s.kind, "title": s.title, "url": s.feed_url })).collect::<Vec<_>>(),
                "feeds": personal.iter().map(|f| json!({ "id": f.id, "title": f.title, "url": f.url, "group": f.group_name })).collect::<Vec<_>>(),
                "qiaomu": qiaomu.iter().map(|q| json!({ "id": q.id, "name": q.name })).collect::<Vec<_>>(),
                "obsidian": obs.iter().map(|o| json!({ "id": o.id, "name": o.name, "path": o.folder_path })).collect::<Vec<_>>(),
            });
            out.ok(&j, || {
                if !shows.is_empty() {
                    println!("── 音视频订阅 ({}) ──", shows.len());
                    for s in &shows { println!("  {}  [{}]  {}", s.id, s.kind, s.title); }
                }
                if !qiaomu.is_empty() {
                    println!("\n── 精选订阅 ({}) ──", qiaomu.len());
                    for q in &qiaomu { println!("  {}  {}", q.id, q.name); }
                }
                if !personal.is_empty() {
                    println!("\n── RSS / 社交订阅 ({}) ──", personal.len());
                    for f in &personal { println!("  {}  {}  {}", f.id, f.title, f.url); }
                }
                if !obs.is_empty() {
                    println!("\n── Obsidian / 本地文件夹 ({}) ──", obs.len());
                    for o in &obs { println!("  {}  {}  {}", o.id, o.name, o.folder_path); }
                }
            });
            Ok(())
        }
        SubCommand::Preview { target } => {
            let t = target.trim();
            let val = if classify_url(t) == "media" || t.contains("youtube.com") || t.contains("bilibili.com") || t.contains("xiaoyuzhoufm.com") {
                media::preview_media(state, t, false).await.map_err(CliError::from_anyhow)?
            } else if classify_url(t) == "social" || t.starts_with("r/") || t.starts_with('@') {
                social::preview_social(state, t, None).await.map_err(CliError::from_anyhow)?
            } else {
                let (title, feed_url, site_url, items) = rss_api::preview_rss_feed(state, t, None)
                    .await
                    .map_err(CliError::from_anyhow)?;
                json!({
                    "title": title,
                    "feedUrl": feed_url,
                    "siteUrl": site_url,
                    "items": items.into_iter().take(10).collect::<Vec<_>>(),
                })
            };
            out.ok(&val, || println!("{}", serde_json::to_string_pretty(&val).unwrap_or_default()));
            Ok(())
        }
        SubCommand::Add { targets, title, group } => {
            if targets.is_empty() {
                return Err(CliError::usage("请提供至少一个订阅目标"));
            }
            let mut ok_list = Vec::new();
            let mut err_list = Vec::new();
            for t in &targets {
                match subscribe_one_target(state, t, title.as_deref(), group.as_deref()).await {
                    Ok(v) => ok_list.push(json!({ "target": t, "result": v })),
                    Err(e) => err_list.push(json!({ "target": t, "error": e.message })),
                }
            }
            let payload = json!({ "added": ok_list.len(), "failed": err_list.len(), "items": ok_list, "errors": err_list });
            out.ok(&payload, || {
                for it in &ok_list { println!("✓ 已订阅：{}", it["target"].as_str().unwrap_or("")); }
                for e in &err_list { eprintln!("✗ 失败 {}：{}", e["target"].as_str().unwrap_or(""), e["error"].as_str().unwrap_or("")); }
            });
            if ok_list.is_empty() && !err_list.is_empty() {
                return Err(CliError::network("订阅失败"));
            }
            Ok(())
        }
        SubCommand::Remove { targets, .. } => {
            if targets.is_empty() {
                return Err(CliError::usage("请提供要取消订阅的 ID、URL 或名称"));
            }
            let mut removed = Vec::new();
            let mut errors = Vec::new();
            for t in &targets {
                match unsubscribe_one_target(state, t).await {
                    Ok(v) => removed.push(v),
                    Err(e) => errors.push(json!({ "target": t, "error": e.message })),
                }
            }
            let payload = json!({ "removed": removed.len(), "failed": errors.len(), "items": removed, "errors": errors });
            out.ok(&payload, || {
                for r in &removed {
                    println!(
                        "✓ 已取消订阅：[{}] {} ({}) · 已保留有划线/笔记/收藏的历史原文",
                        r["kind"].as_str().unwrap_or(""),
                        r["title"].as_str().unwrap_or(""),
                        r["id"].as_str().unwrap_or("")
                    );
                }
                for e in &errors { eprintln!("✗ {}：{}", e["target"].as_str().unwrap_or(""), e["error"].as_str().unwrap_or("")); }
            });
            if removed.is_empty() && !errors.is_empty() {
                return Err(CliError::not_found("未移除任何订阅"));
            }
            Ok(())
        }
        SubCommand::Refresh { target, all } => {
            if !all {
                if let Some(t) = target {
                    if let Ok(show) = subcast_core::resolver::resolve_show(&state.subcast.db.lock(), &t) {
                        let refreshed = subcast_core::ops::refresh_show(&state.subcast, &show.id)
                            .await
                            .map_err(CliError::from_anyhow)?;
                        let j = json!({ "kind": "show", "id": refreshed.id, "title": refreshed.title });
                        out.ok(&j, || println!("✓ 已刷新 {}", refreshed.title));
                        return Ok(());
                    }
                    let (added, errs) = rss_api::refresh_personal_feed(state, &t)
                        .await
                        .map_err(CliError::from_anyhow)?;
                    let j = json!({ "kind": "feed", "id": t, "added": added, "errors": errs });
                    out.ok(&j, || println!("✓ 已刷新 {t}（新增 {added} 篇）"));
                    return Ok(());
                }
            }
            let (rss_res, obs_count) = tokio::join!(
                rss_api::refresh_all_personal_feeds(state),
                async { obsidian_source::scan_all_obsidian_sources(state).unwrap_or(0) }
            );
            let (feeds, added, errs) = rss_res.map_err(CliError::from_anyhow)?;
            let j = json!({ "feeds": feeds, "added": added, "errors": errs, "obsidianScanned": obs_count });
            out.ok(&j, || println!("✓ 已刷新 {feeds} 个订阅（新增 {added} 篇，失败 {errs}）· Obsidian 扫描 {obs_count} 篇"));
            Ok(())
        }
        SubCommand::Packs => {
            let val = social_discover::list_starter_packs(state);
            out.ok(&val, || {
                for p in val.as_array().or_else(|| val["packs"].as_array()).cloned().unwrap_or_default() {
                    println!(
                        "{}  {}  ({} 项) — {}",
                        p["id"].as_str().unwrap_or(""),
                        p["title"].as_str().unwrap_or(""),
                        p["items"].as_array().map(|a| a.len()).unwrap_or(0),
                        p["subtitle"].as_str().unwrap_or("")
                    );
                }
            });
            Ok(())
        }
        SubCommand::PackInstall { pack_id } => {
            let val = social_discover::list_starter_packs(state);
            let packs = val.as_array().or_else(|| val["packs"].as_array()).cloned().unwrap_or_default();
            let pack = packs
                .into_iter()
                .find(|p| p["id"].as_str().is_some_and(|id| id.eq_ignore_ascii_case(&pack_id)))
                .ok_or_else(|| CliError::not_found(format!("未找到 Starter Pack：{pack_id}")))?;
            let items = pack["items"].as_array().cloned().unwrap_or_default();
            let mut ok = 0usize;
            let mut fail = 0usize;
            for it in &items {
                if let Some(u) = it["inputUrl"].as_str() {
                    if subscribe_one_target(state, u, it["name"].as_str(), pack["title"].as_str()).await.is_ok() {
                        ok += 1;
                    } else {
                        fail += 1;
                    }
                }
            }
            let j = json!({ "packId": pack_id, "added": ok, "failed": fail });
            out.ok(&j, || println!("✓ 已安装 Starter Pack {pack_id}（成功 {ok}，失败 {fail}）"));
            Ok(())
        }
        SubCommand::ImportOpml { file } => {
            let xml = std::fs::read_to_string(&file)?;
            let count = rss_api::import_opml_into_db(state, &xml).map_err(CliError::from_anyhow)?;
            let j = json!({ "file": file, "imported": count });
            out.ok(&j, || println!("✓ 已从 OPML 导入 {count} 个订阅"));
            Ok(())
        }
        SubCommand::ExportOpml { output } => {
            let xml = rss_api::export_opml_from_db(state).map_err(CliError::from_anyhow)?;
            out.ok(&json!({ "opml": xml }), || {
                let _ = write_output_or_stdout(output.as_deref(), &xml);
            });
            Ok(())
        }
        SubCommand::Folder { command } => {
            let payload = match command {
                FolderCommand::Create { name } => json!({ "action": "create_folder", "folder": name }),
                FolderCommand::Rename { old_name, new_name } => {
                    json!({ "action": "rename_folder", "folder": old_name, "new_name": new_name })
                }
                FolderCommand::Delete { name, delete_feeds } => {
                    json!({ "action": "delete_folder", "folder": name, "delete_feeds": delete_feeds })
                }
            };
            let val = crate::cmd::ops::run_capability_off_rt(state, "sip_manage_subscription", payload, true).await?;
            out.ok(&val, || println!("{}", serde_json::to_string_pretty(&val).unwrap_or_default()));
            Ok(())
        }
        SubCommand::Edit { id, kind, title, group } => {
            let mut payload = json!({ "action": "update", "id": id, "kind": kind });
            if let Some(t) = title { payload["title"] = json!(t); }
            if let Some(g) = group { payload["group"] = json!(g); }
            let val = crate::cmd::ops::run_capability_off_rt(state, "sip_manage_subscription", payload, true).await?;
            out.ok(&val, || println!("✓ 已更新订阅：{id}"));
            Ok(())
        }
    }
}
