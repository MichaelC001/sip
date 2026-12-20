/**
 * [INPUT]: clap::Subcommand, sub-modules (do_cmd, export, fetch, hub, ops, pipe, process, search)
 * [OUTPUT]: Commands enum and dispatch() function routing all sip CLI subcommands
 * [POS]: Top-level command registry for ext/sip-cli
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
pub mod do_cmd;
pub mod export;
pub mod fetch;
pub mod hub;
pub mod manage;
pub mod ops;
pub mod pipe;
pub mod process;
pub mod search;

use crate::exit::CliError;
use crate::output::{CliProgressSink, Out};
use clap::Subcommand;
use clap_complete::Shell;
use sip_native::state::SipState;
use std::sync::Arc;
use subcast_core::ctx::ProgressSink;

#[derive(Subcommand)]
pub enum Commands {
    /// Parallel cross-modal search across local library AND online platforms (Reddit, YouTube, Bilibili, HN, GitHub, Bluesky, TED, Podcast, WeChat, X, Weibo, Zhihu, Jike, XHS, Blogs, Books)
    Search(search::SearchArgs),
    /// Multi-platform parallel research & cited Chinese intelligence brief
    Research(hub::ResearchArgs),
    /// Browse Sip's built-in directories (blogs, wechat, featured, media, packs, readwise)
    Discover(hub::DiscoverArgs),
    /// Live Hacker News frontpage (top | new | best | show | ask)
    Hn(hub::HnArgs),
    /// List shows, episodes, feeds, articles, books, highlights, or vocab
    Ls(search::LsArgs),
    /// Find ambient cross-modal connections related to a topic or text
    Ambient(search::AmbientArgs),

    /// Fetch content fast (prioritizing transcripts/original text/Reddit threads enriched with notes/deep-reads)
    Fetch(fetch::FetchArgs),
    /// Clip one or more URLs (or stdin `-`) into Sip with optional tags, note, folder Markdown, archive, or instant summary
    Clip(fetch::ClipArgs),
    /// Full subscription lifecycle (list/preview/add/remove/refresh/packs/pack-install/import-opml/export-opml)
    Sub {
        #[command(subcommand)]
        command: fetch::SubCommand,
    },

    /// Summarize any content fast (streaming; grounds on subtitles/original text + deep-read/notes)
    #[command(visible_aliases = ["sum", "guide"])]
    Summarize(process::SummarizeArgs),
    /// Ask questions about any target (or the entire Sip library with --library)
    Ask(process::AskArgs),
    /// Translate an episode's subtitles or any article/URL/stdin text
    Translate(process::TranslateArgs),
    /// Fetch official/shared captions or transcribe audio/video
    Transcribe(process::TranscribeArgs),
    /// Generate illustrated knowledge card JSON from any target
    Cards(process::CardsArgs),
    /// Show or generate today's Sip Daily Briefing
    Briefing(process::BriefingArgs),

    /// Run a composable multi-stage pipeline on a target
    Pipe(pipe::PipeArgs),
    /// Natural-language command router (< 1ms deterministic rules + LLM fallback)
    Do(do_cmd::DoArgs),

    /// Sync X bookmarks, WeRead, Obsidian vaults, WebDAV, or Qiaomu curated sources
    Sync(hub::SyncArgs),
    /// Local bookshelf, Gutenberg/Qiaomu search, import, and note export
    Books {
        #[command(subcommand)]
        command: hub::BooksCommand,
    },
    /// Cross-modal reading/listening statistics and optional AI portrait
    Stats(hub::StatsArgs),

    /// Export captions, highlights, Obsidian vault, Kindle book, Anki, OPML, vocab, or full backup ZIP
    Export(export::ExportArgs),
    /// Compile selected articles, episodes, or URLs into a typographic EPUB 3 (optionally send to Kindle)
    Epub(export::EpubArgs),
    /// One-shot daily digest EPUB pipeline from recommendations, unread items, or briefing
    Digest(hub::DigestArgs),
    /// Update article read/bookmark/labels/note/triage/fulltext/archive status
    #[command(visible_alias = "triage")]
    Mark(manage::MarkArgs),
    /// Inspect or update podcast/video episode status (watched, favorite, progress)
    Ep {
        #[command(subcommand)]
        command: manage::EpCommand,
    },
    /// Personalized cross-modal recommendations powered by Sip's reading memory
    #[command(visible_alias = "for-you")]
    Recommend(manage::RecommendArgs),
    /// Manage highlights and margin notes
    Highlight {
        #[command(subcommand)]
        command: export::HighlightCommand,
    },
    /// Manage FSRS vocabulary book, due reviews, and lookups
    Vocab {
        #[command(subcommand)]
        command: export::VocabCommand,
    },

    /// List or execute any of the 40 official Sip MCP capabilities directly
    Cap {
        #[command(subcommand)]
        command: ops::CapCommand,
    },
    /// Print ready-to-use agent skill / tool guide (claude | codex | compact)
    Skill {
        #[arg(long, default_value = "claude")]
        format: String,
    },
    /// Run Sip MCP server over stdio
    Mcp(ops::McpArgs),
    /// Direct JSON-RPC call into any Sip native router endpoint
    Rpc(ops::RpcArgs),
    /// Check local Sip databases, AI readiness, and diagnostics
    Doctor(ops::DoctorArgs),
    /// Print shell completion scripts
    Completions { shell: Shell },
}

pub async fn dispatch(
    cmd: Commands,
    state: &Arc<SipState>,
    out: Out,
) -> Result<(), CliError> {
    match cmd {
        Commands::Search(args) => search::run_search(state, args, out).await,
        Commands::Research(args) => hub::run_research(state, args, out).await,
        Commands::Discover(args) => hub::run_discover(state, args, out).await,
        Commands::Hn(args) => hub::run_hn(args, out).await,
        Commands::Ls(args) => search::run_ls(state, args, out).await,
        Commands::Ambient(args) => search::run_ambient(state, args, out).await,
        Commands::Fetch(args) => {
            let sink: Arc<dyn ProgressSink> = Arc::new(CliProgressSink::new(out.mode, false));
            fetch::run_fetch(state, args, &sink, out).await
        }
        Commands::Clip(args) => fetch::run_clip(state, args, out).await,
        Commands::Sub { command } => fetch::run_sub(state, command, out).await,
        Commands::Summarize(args) => process::run_summarize(state, args, out).await,
        Commands::Ask(args) => process::run_ask(state, args, out).await,
        Commands::Translate(args) => process::run_translate(state, args, out).await,
        Commands::Transcribe(args) => process::run_transcribe(state, args, out).await,
        Commands::Cards(args) => process::run_cards(state, args, out).await,
        Commands::Briefing(args) => process::run_briefing(state, args, out).await,
        Commands::Pipe(args) => pipe::run_pipe(state, args, out).await,
        Commands::Do(args) => do_cmd::run_do(state, args, out).await,
        Commands::Sync(args) => hub::run_sync(state, args, out).await,
        Commands::Books { command } => hub::run_books(state, command, out).await,
        Commands::Stats(args) => hub::run_stats(state, args, out).await,
        Commands::Export(args) => export::run_export(state, args, out).await,
        Commands::Epub(args) => export::run_epub(state, args, out).await,
        Commands::Digest(args) => hub::run_digest(state, args, out).await,
        Commands::Mark(args) => manage::run_mark(state, args, out).await,
        Commands::Ep { command } => manage::run_ep(state, command, out).await,
        Commands::Recommend(args) => manage::run_recommend(state, args, out).await,
        Commands::Highlight { command } => export::run_highlight(state, command, out).await,
        Commands::Vocab { command } => export::run_vocab(state, command, out).await,
        Commands::Cap { command } => ops::run_cap(state, command, out).await,
        Commands::Skill { .. } => Ok(()),
        Commands::Mcp(args) => ops::run_mcp(state, args).await,
        Commands::Rpc(args) => ops::run_rpc(args, out).await,
        Commands::Doctor(args) => ops::run_doctor(state, args, out),
        Commands::Completions { .. } => Ok(()),
    }
}
