/**
 * [INPUT]: content::{acquire_content_bundle, build_grounded_summary_prompt, format_bundle_markdown, AcquireOpts, SummaryStyle}, resolver::resolve_target, subcast_core::{ai, db, llm, ops, subexport}
 * [OUTPUT]: PipeArgs and run_pipe() acquiring content once and executing fetch/transcribe/translate/summarize/cards/export stages
 * [POS]: Composable end-to-end processing pipeline for ext/sip-cli
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
use crate::cmd::process::resolve_ai;
use crate::content::{
    acquire_content_bundle, build_grounded_summary_prompt, format_bundle_markdown, smart_excerpt,
    AcquireOpts, SummaryStyle,
};
use crate::exit::CliError;
use crate::output::{CliProgressSink, Out};
use crate::resolver::{resolve_target, ResolvedTarget};
use clap::Args;
use serde_json::json;
use sip_native::state::SipState;
use std::path::PathBuf;
use std::sync::Arc;
use subcast_core::{ai, ctx::ProgressSink, db, llm, ops, subexport};

#[derive(Args)]
pub struct PipeArgs {
    /// Target (`Show:latest`, URL, ID, file, or `-`)
    pub target: String,
    /// Comma-separated stages: fetch,transcribe,translate,summarize,cards,export
    #[arg(long, default_value = "fetch,summarize")]
    pub stages: String,
    /// Summary style: concise | deep | bullets | timeline
    #[arg(long, default_value = "concise")]
    pub style: String,
    /// Export caption format (md | srt | vtt | txt)
    #[arg(long, default_value = "md")]
    pub format: String,
    #[arg(long)]
    pub provider: Option<String>,
    #[arg(long)]
    pub model: Option<String>,
    #[arg(long)]
    pub first: bool,
    #[arg(short = 'o', long = "output-dir")]
    pub output_dir: Option<PathBuf>,
}

pub async fn run_pipe(state: &Arc<SipState>, args: PipeArgs, out: Out) -> Result<(), CliError> {
    let stages: Vec<String> = args
        .stages
        .split(',')
        .map(|s| s.trim().to_ascii_lowercase())
        .filter(|s| !s.is_empty())
        .collect();
    if stages.is_empty() {
        return Err(CliError::usage("请在 --stages 中至少指定一个阶段"));
    }

    let out_dir = args
        .output_dir
        .unwrap_or_else(|| PathBuf::from("./sip-out"));
    std::fs::create_dir_all(&out_dir)?;

    let resolved = resolve_target(state, &args.target, false, args.first).await?;
    let sink: Arc<dyn ProgressSink> = Arc::new(CliProgressSink::new(out.mode, false));
    let want_transcribe = stages.iter().any(|s| s == "transcribe");

    let bundle = acquire_content_bundle(
        state,
        &resolved,
        &AcquireOpts {
            no_enrich: false,
            transcribe: want_transcribe,
            save: false,
            max_chars: None,
        },
        &sink,
    )
    .await?;

    let mut manifest = json!({
        "id": bundle.id,
        "kind": bundle.kind,
        "title": bundle.title,
        "primarySource": bundle.primary_source,
        "outputDir": out_dir,
        "stages": {}
    });

    let safe_base = subexport::safe_filename(&bundle.title, "md")
        .trim_end_matches(".md")
        .to_string();

    if stages.iter().any(|s| s == "fetch") {
        let p = out_dir.join(format!("{safe_base}.source.md"));
        std::fs::write(&p, format_bundle_markdown(&bundle))?;
        manifest["stages"]["fetch"] = json!({ "path": p, "elapsedMs": bundle.elapsed_ms });
    }

    if stages.iter().any(|s| s == "translate") {
        if let ResolvedTarget::Episode { ref episode_id, .. } = resolved {
            let r = ai::translate_episode(
                &state.subcast,
                episode_id,
                "auto",
                None,
                args.provider.as_deref(),
                args.model.as_deref(),
                "zh-CN",
                false,
                true,
                sink.as_ref(),
            )
            .await
            .map_err(CliError::from_anyhow)?;
            manifest["stages"]["translate"] = serde_json::to_value(r).unwrap_or_default();
        }
    }

    if stages.iter().any(|s| s == "summarize") {
        let style = SummaryStyle::parse(&args.style);
        let (p_key, m_key) = if style == SummaryStyle::Deep {
            ("articleProvider", "articleModel")
        } else {
            ("guideProvider", "guideModel")
        };
        let ai_cfg = resolve_ai(state, p_key, m_key, args.provider.as_deref(), args.model.as_deref())?;
        let (system, user) = build_grounded_summary_prompt(&bundle, style, None);
        let md = ops::llm_chat(
            &state.subcast,
            &format!("cli-pipe-sum-{}", chrono::Utc::now().timestamp_millis()),
            &ai_cfg.provider,
            &system,
            &[llm::Message {
                role: "user".into(),
                content: user,
            }],
            Some(if style == SummaryStyle::Deep { 8192 } else { 4096 }),
            None,
            None,
            sink.as_ref(),
        )
        .await
        .map_err(CliError::from_anyhow)?;
        let p = out_dir.join(format!("{safe_base}.summary.md"));
        std::fs::write(&p, &md)?;
        manifest["stages"]["summarize"] = json!({ "path": p, "model": ai_cfg.provider.model });
    }

    if stages.iter().any(|s| s == "cards") {
        let ai_cfg = resolve_ai(state, "xhsProvider", "xhsModel", args.provider.as_deref(), args.model.as_deref())?;
        let raw = ops::llm_chat(
            &state.subcast,
            &format!("cli-pipe-cards-{}", chrono::Utc::now().timestamp_millis()),
            &ai_cfg.provider,
            "请将内容提炼为 6 张 3:4 知识卡片，严格输出 JSON：{\"title\":\"\",\"slides\":[{\"index\":1,\"heading\":\"\",\"body\":\"\",\"quote\":\"\"}]}",
            &[llm::Message {
                role: "user".into(),
                content: format!("{}\n\n{}", bundle.title, smart_excerpt(&bundle.primary_text, 35_000)),
            }],
            Some(4096),
            Some(true),
            None,
            sink.as_ref(),
        )
        .await
        .map_err(CliError::from_anyhow)?;
        let p = out_dir.join(format!("{safe_base}.cards.json"));
        std::fs::write(&p, &raw)?;
        manifest["stages"]["cards"] = json!({ "path": p });
    }

    if stages.iter().any(|s| s == "export") {
        if let ResolvedTarget::Episode { ref episode_id, .. } = resolved {
            let opt = {
                let conn = state.subcast.db.lock();
                let ep = db::get_episode_resolved(&conn, episode_id).ok().flatten();
                let tr = db::get_transcript(&conn, episode_id).ok().flatten();
                let zh: Option<Vec<Option<String>>> = db::get_blob(&conn, episode_id, "zh")
                    .ok()
                    .flatten()
                    .and_then(|s| serde_json::from_str(&s).ok());
                (ep, tr, zh)
            };
            if let (Some(ep), Some(tr), zh) = opt {
                if let Some(fmt) = subexport::SubFormat::parse(&args.format) {
                    let cues = subexport::build_cues(&tr.segments, zh.as_deref(), subexport::SubContent::Bilingual);
                    let blocks = subexport::build_blocks(&tr.segments, zh.as_deref(), subexport::SubContent::Bilingual);
                    let meta = subexport::ExportMeta { title: ep.title, show: ep.show_title, url: ep.link };
                    let rendered = subexport::render(fmt, &cues, &blocks, &meta);
                    let p = out_dir.join(format!("{safe_base}.{}", fmt.ext()));
                    std::fs::write(&p, rendered)?;
                    manifest["stages"]["export"] = json!({ "path": p, "format": fmt.ext() });
                }
            }
        }
    }

    let manifest_path = out_dir.join("manifest.json");
    std::fs::write(&manifest_path, serde_json::to_string_pretty(&manifest)?)?;
    out.ok(&manifest, || {
        println!("✓ Pipeline 完成：{} -> {}", bundle.title, out_dir.display());
    });
    Ok(())
}
