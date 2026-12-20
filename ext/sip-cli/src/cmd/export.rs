/**
 * [INPUT]: cmd::ops::{run_capability_off_rt, run_rpc_off_rt}, sip_native::{knowledge, rss_api, state::SipState}, subcast_core::{db, subexport}, resolver::resolve_target
 * [OUTPUT]: EpubArgs, ExportArgs (caption/highlights/obsidian/kindle/anki/opml/vocab-csv/vocab-anki/backup-zip), upgraded HighlightCommand (`edit`), upgraded VocabCommand (`due`/`rate`/`delete`/`--filter`/`--query`)
 * [POS]: Publishing, export, highlight, and FSRS vocabulary commands for ext/sip-cli
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
use crate::cmd::ops::{run_capability_off_rt, run_rpc_off_rt};
use crate::exit::CliError;
use crate::output::{truncate, write_output_or_stdout, Out};
use crate::resolver::{resolve_target, ResolvedTarget};
use clap::{Args, Subcommand};
use serde_json::{json, Value};
use sip_native::{knowledge, rss_api, state::SipState};
use std::path::PathBuf;
use std::sync::Arc;
use subcast_core::{db, subexport};

#[derive(Args)]
pub struct EpubArgs {
    /// Article IDs (`art:<id>` or bare ID), episode IDs (`ep:<id>`), and/or external URLs
    pub targets: Vec<String>,
    /// Book title
    #[arg(long)]
    pub title: Option<String>,
    /// Book author
    #[arg(long)]
    pub author: Option<String>,
    /// Cover theme: paper | ink | warm
    #[arg(long, default_value = "paper")]
    pub theme: String,
    /// Content mode: bilingual | orig | zh
    #[arg(long, default_value = "bilingual")]
    pub mode: String,
    /// Include full episode transcript when compiling episodes
    #[arg(long)]
    pub transcript: bool,
    /// Exclude user highlights
    #[arg(long)]
    pub no_highlights: bool,
    /// Do not add compiled EPUB to local Sip bookshelf
    #[arg(long)]
    pub no_bookshelf: bool,
    /// Also push compiled EPUB directly to paired Kindle
    #[arg(long)]
    pub kindle: bool,
    /// Optional output directory
    #[arg(short = 'o', long = "output-dir")]
    pub output_dir: Option<PathBuf>,
}

#[derive(Args)]
pub struct ExportArgs {
    /// Export type: caption | highlights | obsidian | kindle | anki | opml | vocab-csv | vocab-anki | backup-zip
    pub kind: String,
    /// Optional target (required for `caption` and `kindle`)
    pub target: Option<String>,
    /// Caption format: md | srt | vtt | ass | lrc | txt
    #[arg(long, default_value = "md")]
    pub format: String,
    /// Caption content: bilingual | original | translation
    #[arg(long, default_value = "bilingual")]
    pub content: String,
    /// Obsidian export target folder (defaults to first enabled Obsidian source)
    #[arg(long)]
    pub dir: Option<PathBuf>,
    /// Obsidian Query DSL filter (default: `has:highlights`)
    #[arg(long, default_value = "has:highlights")]
    pub query: String,
    /// Obsidian export mode: full | highlights
    #[arg(long, default_value = "full")]
    pub mode: String,
    /// Exclude offline HTML in `backup-zip`
    #[arg(long)]
    pub no_html: bool,
    /// Output file or directory
    #[arg(short = 'o', long = "output")]
    pub output: Option<PathBuf>,
}

#[derive(Subcommand)]
pub enum HighlightCommand {
    List {
        query: Option<String>,
        #[arg(long, default_value_t = 20)]
        limit: usize,
    },
    Add {
        quote: String,
        #[arg(long)]
        note: Option<String>,
        #[arg(long)]
        title: Option<String>,
        #[arg(long)]
        url: Option<String>,
    },
    /// Edit margin note on an existing highlight
    Edit {
        id: String,
        #[arg(long)]
        note: String,
    },
    Delete {
        id: String,
    },
}

#[derive(Subcommand)]
pub enum VocabCommand {
    List {
        /// Filter: all | due | mastered
        #[arg(long, default_value = "all")]
        filter: String,
        #[arg(long)]
        query: Option<String>,
        #[arg(long, default_value_t = 30)]
        limit: usize,
    },
    /// Show vocabulary words due for FSRS review today
    Due {
        #[arg(long, default_value_t = 30)]
        limit: usize,
    },
    /// Rate a vocab word with FSRS (1=Again, 2=Hard, 3=Good, 4=Easy)
    Rate {
        id: String,
        grade: u8,
    },
    Lookup {
        word: String,
    },
    Add {
        word: String,
        #[arg(long)]
        context: Option<String>,
    },
    Delete {
        id: String,
    },
}

pub async fn run_epub(state: &Arc<SipState>, args: EpubArgs, out: Out) -> Result<(), CliError> {
    if args.targets.is_empty() {
        return Err(CliError::usage("请提供至少一个文章 ID、单集 ID 或网页 URL"));
    }
    let mut items: Vec<Value> = Vec::new();
    let mut urls: Vec<String> = Vec::new();
    for raw in &args.targets {
        let t = raw.trim();
        if t.starts_with("http://") || t.starts_with("https://") {
            urls.push(t.to_string());
        } else if let Some(eid) = t.strip_prefix("ep:") {
            items.push(json!({ "id": eid.trim(), "kind": "episode" }));
        } else if let Some(aid) = t.strip_prefix("art:") {
            items.push(json!({ "id": aid.trim(), "kind": "article" }));
        } else {
            items.push(json!({ "id": t, "kind": "article" }));
        }
    }
    let mut payload = json!({
        "items": items,
        "urls": urls,
        "cover_theme": args.theme,
        "content_mode": args.mode,
        "include_highlights": !args.no_highlights,
        "include_transcript": args.transcript,
        "add_to_bookshelf": !args.no_bookshelf,
        "send_to_kindle": args.kindle,
    });
    if let Some(ref title) = args.title { payload["title"] = json!(title); }
    if let Some(ref author) = args.author { payload["author"] = json!(author); }
    if let Some(ref dir) = args.output_dir { payload["output_dir"] = json!(dir); }

    let val = run_capability_off_rt(state, "sip_export_epub", payload, true).await?;
    out.ok(&val, || {
        let p = val["path"].as_str().or_else(|| val["filePath"].as_str()).unwrap_or("");
        let title = val["title"].as_str().unwrap_or("Sip Digest");
        println!("✓ 已生成 EPUB 3：{title}");
        if !p.is_empty() {
            println!("  路径：{p}");
        }
        if let Some(k) = val.get("kindle") {
            println!("  Kindle：{}", serde_json::to_string(k).unwrap_or_default());
        }
    });
    Ok(())
}

pub async fn run_export(
    state: &Arc<SipState>,
    args: ExportArgs,
    out: Out,
) -> Result<(), CliError> {
    let kind = args.kind.trim().to_ascii_lowercase();
    match kind.as_str() {
        "caption" | "subtitle" | "sub" => {
            let target = args
                .target
                .as_deref()
                .ok_or_else(|| CliError::usage("导出字幕请指定单集，如：sip export caption \"Lex Fridman:latest\""))?;
            let resolved = resolve_target(state, target, false, true).await?;
            let ResolvedTarget::Episode { episode_id, .. } = resolved else {
                return Err(CliError::usage("caption 导出仅支持播客/视频单集"));
            };
            let (ep, tr, zh) = {
                let conn = state.subcast.db.lock();
                let ep = db::get_episode_resolved(&conn, &episode_id)
                    .map_err(CliError::from_anyhow)?
                    .ok_or_else(|| CliError::not_found("单集不存在"))?;
                let tr = db::get_transcript(&conn, &episode_id)
                    .map_err(CliError::from_anyhow)?
                    .ok_or_else(|| CliError::missing("该单集尚无字幕，请先执行 sip fetch 或 sip transcribe"))?;
                let zh: Option<Vec<Option<String>>> = db::get_blob(&conn, &episode_id, "zh")
                    .ok()
                    .flatten()
                    .and_then(|s| serde_json::from_str(&s).ok());
                (ep, tr, zh)
            };
            let fmt = subexport::SubFormat::parse(&args.format)
                .ok_or_else(|| CliError::usage(format!("不支持的字幕格式：{}", args.format)))?;
            let content = match args.content.trim().to_ascii_lowercase().as_str() {
                "original" | "orig" => subexport::SubContent::Original,
                "translation" | "zh" => subexport::SubContent::Translation,
                _ => subexport::SubContent::Bilingual,
            };
            let cues = subexport::build_cues(&tr.segments, zh.as_deref(), content);
            let blocks = subexport::build_blocks(&tr.segments, zh.as_deref(), content);
            let meta = subexport::ExportMeta { title: ep.title.clone(), show: ep.show_title.clone(), url: ep.link.clone() };
            let rendered = subexport::render(fmt, &cues, &blocks, &meta);
            let payload = json!({ "episodeId": episode_id, "format": fmt.ext(), "text": rendered });
            out.ok(&payload, || {
                let _ = write_output_or_stdout(args.output.as_deref(), &rendered);
            });
            if out.is_structured() {
                if let Some(ref p) = args.output { let _ = std::fs::write(p, rendered); }
            }
            Ok(())
        }
        "obsidian" => {
            let mut payload = json!({
                "target": "obsidian",
                "query_dsl": args.query,
                "mode": args.mode,
            });
            if let Some(ref d) = args.dir.as_ref().or(args.output.as_ref()) {
                payload["target_dir"] = json!(d);
            }
            let val = run_capability_off_rt(state, "sip_export_knowledge", payload, true).await?;
            out.ok(&val, || println!("{}", serde_json::to_string_pretty(&val).unwrap_or_default()));
            Ok(())
        }
        "kindle" => {
            let book_id = args
                .target
                .as_deref()
                .map(|s| s.strip_prefix("book:").unwrap_or(s))
                .ok_or_else(|| CliError::usage("用法：sip export kindle <book_id>"))?;
            let val = run_capability_off_rt(
                state,
                "sip_export_knowledge",
                json!({ "target": "kindle_book", "book_id": book_id }),
                true,
            )
            .await?;
            out.ok(&val, || println!("{}", serde_json::to_string_pretty(&val).unwrap_or_default()));
            Ok(())
        }
        "anki" => {
            let val = run_capability_off_rt(state, "sip_export_knowledge", json!({ "target": "anki" }), true).await?;
            out.ok(&val, || println!("{}", serde_json::to_string_pretty(&val).unwrap_or_default()));
            Ok(())
        }
        "backup-zip" | "zip" => {
            let mut payload = json!({ "includeOfflineHtml": !args.no_html });
            if let Some(ref p) = args.output {
                payload["outputDir"] = json!(p);
            }
            let val = run_rpc_off_rt("/library/export/zip".into(), payload.to_string()).await?;
            out.ok(&val, || {
                let path = val["path"].as_str().unwrap_or("");
                println!("✓ 已导出全库备份 ZIP：{path}");
            });
            Ok(())
        }
        "highlights" | "hl" => {
            let val = knowledge::export_highlights_markdown(state).map_err(CliError::from_anyhow)?;
            let md = val["markdown"].as_str().unwrap_or("");
            out.ok(&val, || {
                let _ = write_output_or_stdout(args.output.as_deref(), md);
            });
            Ok(())
        }
        "opml" => {
            let xml = rss_api::export_opml_from_db(state).map_err(CliError::from_anyhow)?;
            out.ok(&json!({ "opml": xml }), || {
                let _ = write_output_or_stdout(args.output.as_deref(), &xml);
            });
            Ok(())
        }
        "vocab-csv" => {
            let val = knowledge::export_vocab_csv(state).map_err(CliError::from_anyhow)?;
            let csv = val["csv"].as_str().unwrap_or("");
            out.ok(&val, || {
                let _ = write_output_or_stdout(args.output.as_deref(), csv);
            });
            Ok(())
        }
        "vocab-anki" => {
            let val = knowledge::export_vocab_anki(state).await.map_err(CliError::from_anyhow)?;
            out.ok(&val, || println!("{}", serde_json::to_string_pretty(&val).unwrap_or_default()));
            Ok(())
        }
        _ => Err(CliError::usage(format!(
            "未知导出类型：{kind}。支持：caption | highlights | obsidian | kindle | anki | opml | vocab-csv | vocab-anki | backup-zip"
        ))),
    }
}

pub async fn run_highlight(
    state: &Arc<SipState>,
    cmd: HighlightCommand,
    out: Out,
) -> Result<(), CliError> {
    match cmd {
        HighlightCommand::List { query, limit } => {
            let items = state.rss_read().list_highlights(None, query.as_deref()).map_err(CliError::from_anyhow)?;
            let slice: Vec<_> = items.into_iter().take(limit.clamp(1, 500)).collect();
            out.ok(&slice, || {
                for h in &slice {
                    let q = if !h.quote_orig.is_empty() { &h.quote_orig } else { &h.quote_zh };
                    println!("{}  [{}]  {}", h.id, h.source_title, truncate(&q.replace('\n', " "), 110));
                }
            });
            Ok(())
        }
        HighlightCommand::Add { quote, note, title, url } => {
            let val = knowledge::add_highlight(
                state,
                &json!({
                    "sourceKind": "article",
                    "sourceTitle": title.unwrap_or_else(|| "CLI Note".into()),
                    "sourceUrl": url.unwrap_or_default(),
                    "quoteOrig": quote,
                    "note": note.unwrap_or_default(),
                }),
            )
            .map_err(CliError::from_anyhow)?;
            out.ok(&val, || println!("✓ 已保存划线"));
            Ok(())
        }
        HighlightCommand::Edit { id, note } => {
            let val = run_capability_off_rt(
                state,
                "sip_manage_highlight",
                json!({ "action": "update_note", "id": id, "note": note }),
                true,
            )
            .await?;
            out.ok(&val, || println!("✓ 已更新划线批注：{id}"));
            Ok(())
        }
        HighlightCommand::Delete { id } => {
            let val = knowledge::delete_highlight(state, &id).map_err(CliError::from_anyhow)?;
            out.ok(&val, || println!("✓ 已删除划线：{id}"));
            Ok(())
        }
    }
}

pub async fn run_vocab(state: &Arc<SipState>, cmd: VocabCommand, out: Out) -> Result<(), CliError> {
    match cmd {
        VocabCommand::List { filter, query, limit } => {
            let val = run_capability_off_rt(
                state,
                "sip_list_vocab",
                json!({ "filter": filter, "query": query.unwrap_or_default(), "limit": limit }),
                false,
            )
            .await?;
            out.ok(&val, || print_vocab_list(&val));
            Ok(())
        }
        VocabCommand::Due { limit } => {
            let val = run_capability_off_rt(
                state,
                "sip_list_vocab",
                json!({ "filter": "due", "limit": limit }),
                false,
            )
            .await?;
            out.ok(&val, || print_vocab_list(&val));
            Ok(())
        }
        VocabCommand::Rate { id, grade } => {
            let g = grade.clamp(1, 4);
            let val = run_capability_off_rt(
                state,
                "sip_rate_vocab",
                json!({ "action": "rate", "id": id, "grade": g }),
                true,
            )
            .await?;
            out.ok(&val, || println!("✓ 已完成 FSRS 评分：{id} (grade={g})"));
            Ok(())
        }
        VocabCommand::Lookup { word } => {
            let val = knowledge::lookup_vocab_word(state, &word, None).await.map_err(CliError::from_anyhow)?;
            out.ok(&val, || println!("{}", serde_json::to_string_pretty(&val).unwrap_or_default()));
            Ok(())
        }
        VocabCommand::Add { word, context } => {
            let val = knowledge::add_vocab_word(
                state,
                &json!({ "word": word, "context": context.unwrap_or_default() }),
            )
            .map_err(CliError::from_anyhow)?;
            out.ok(&val, || println!("✓ 已加入生词本：{word}"));
            Ok(())
        }
        VocabCommand::Delete { id } => {
            let val = run_capability_off_rt(
                state,
                "sip_rate_vocab",
                json!({ "action": "delete", "id": id }),
                true,
            )
            .await?;
            out.ok(&val, || println!("✓ 已删除生词：{id}"));
            Ok(())
        }
    }
}

fn print_vocab_list(val: &Value) {
    let words = val["words"].as_array().cloned().unwrap_or_default();
    if words.is_empty() {
        println!("（无匹配生词）");
        return;
    }
    for w in words {
        let id = w["id"].as_str().unwrap_or("");
        let word = w["word"].as_str().unwrap_or("");
        let meaning = w["meaning"].as_str().or_else(|| w["translation"].as_str()).unwrap_or("");
        println!("{id}  {word:<20}  {}", truncate(&meaning.replace('\n', " "), 80));
    }
}
