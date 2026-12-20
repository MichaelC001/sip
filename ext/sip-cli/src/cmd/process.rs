/**
 * [INPUT]: content::{acquire_content_bundle, build_grounded_summary_prompt, smart_excerpt, SummaryStyle}, resolver::resolve_target, sip_native::{ambient_brain, daily_briefing, media, state::SipState}, subcast_core::{ai, db, llm, ops, settings}
 * [OUTPUT]: SummarizeArgs, AskArgs, TranslateArgs, TranscribeArgs, CardsArgs, BriefingArgs and streaming AI processing handlers
 * [POS]: Grounded, lightning-fast AI processing commands (summarize/ask/translate/transcribe/cards/briefing) for ext/sip-cli
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
use crate::content::{
    acquire_content_bundle, build_grounded_summary_prompt, smart_excerpt, AcquireOpts,
    SummaryStyle,
};
use crate::exit::CliError;
use crate::output::{write_output_or_stdout, CliProgressSink, Out};
use crate::resolver::ResolvedTarget;
use crate::resolver::resolve_target;
use clap::Args;
use serde_json::json;
use sip_native::{ambient_brain, daily_briefing, media, state::SipState};
use std::path::PathBuf;
use std::sync::Arc;
use subcast_core::{ai, ctx::ProgressSink, db, llm, ops, settings};

#[derive(Args)]
pub struct SummarizeArgs {
    /// Any target: `Show:latest`, URL, ID, local file, or `-` (stdin)
    pub target: String,
    /// Summary style: concise | deep | bullets | timeline
    #[arg(long, default_value = "concise")]
    pub style: String,
    /// Return cached local guide or deep-read immediately if available (0 LLM latency)
    #[arg(long)]
    pub cached: bool,
    /// Ignore existing guide/deep-read cache and regenerate fresh from primary source
    #[arg(long)]
    pub fresh: bool,
    /// Do not enrich prompt with existing deep-read/notes/comments
    #[arg(long)]
    pub no_enrich: bool,
    /// Force refreshing show feed or bypassing URL cache
    #[arg(long)]
    pub refresh: bool,
    /// Allow slow audio ASR if no captions exist
    #[arg(long)]
    pub transcribe: bool,
    /// Save generated summary back into Sip database (for episodes)
    #[arg(long)]
    pub save: bool,
    /// Pick first match on ambiguous fuzzy search
    #[arg(long)]
    pub first: bool,
    /// Override AI provider ID
    #[arg(long)]
    pub provider: Option<String>,
    /// Override model name
    #[arg(long)]
    pub model: Option<String>,
    /// Extra instruction appended to the prompt
    #[arg(long)]
    pub prompt: Option<String>,
    /// Write summary to file
    #[arg(short = 'o', long = "output")]
    pub output: Option<PathBuf>,
}

#[derive(Args)]
pub struct AskArgs {
    /// Target (`Show:latest`, URL, ID, file, `-`), or omit when using `--library`
    pub target: String,
    /// Question to ask
    pub question: Vec<String>,
    /// Search across entire Sip library with `[S1]` citations instead of a single target
    #[arg(long)]
    pub library: bool,
    #[arg(long)]
    pub no_enrich: bool,
    #[arg(long)]
    pub first: bool,
    #[arg(long)]
    pub provider: Option<String>,
    #[arg(long)]
    pub model: Option<String>,
    #[arg(short = 'o', long = "output")]
    pub output: Option<PathBuf>,
}

#[derive(Args)]
pub struct TranslateArgs {
    pub target: String,
    #[arg(long, default_value = "zh-CN")]
    pub to: String,
    #[arg(long)]
    pub force: bool,
    #[arg(long)]
    pub first: bool,
    #[arg(long)]
    pub provider: Option<String>,
    #[arg(long)]
    pub model: Option<String>,
    #[arg(short = 'o', long = "output")]
    pub output: Option<PathBuf>,
}

#[derive(Args)]
pub struct TranscribeArgs {
    pub target: String,
    #[arg(long)]
    pub model: Option<String>,
    #[arg(long, default_value = "auto")]
    pub lang: String,
    #[arg(long)]
    pub force: bool,
    #[arg(long)]
    pub first: bool,
    #[arg(short = 'o', long = "output")]
    pub output: Option<PathBuf>,
}

#[derive(Args)]
pub struct CardsArgs {
    pub target: String,
    #[arg(long)]
    pub ratio: Option<String>,
    #[arg(long)]
    pub count: Option<usize>,
    #[arg(long)]
    pub provider: Option<String>,
    #[arg(long)]
    pub model: Option<String>,
    #[arg(long)]
    pub first: bool,
    #[arg(short = 'o', long = "output")]
    pub output: Option<PathBuf>,
}

#[derive(Args)]
pub struct BriefingArgs {
    #[arg(long)]
    pub refresh: bool,
    #[arg(long)]
    pub ai: bool,
    #[arg(long)]
    pub date: Option<String>,
    #[arg(short = 'o', long = "output")]
    pub output: Option<PathBuf>,
}

pub fn resolve_ai(
    state: &SipState,
    provider_key: &str,
    model_key: &str,
    provider_ov: Option<&str>,
    model_ov: Option<&str>,
) -> Result<settings::ResolvedProvider, CliError> {
    let r = media::resolve_scenario_provider(&state.subcast, provider_key, model_key, provider_ov, model_ov)
        .or_else(|_| settings::resolve_chat_provider(&state.subcast, provider_ov, model_ov))
        .map_err(CliError::from_anyhow)?;
    if !settings::provider_ready(&r) {
        return Err(CliError::missing(
            "当前 AI 模型尚未就绪。请在 Sip「设置 → AI 模型与本地 Agent」配置 API Key 或启用本机 Claude/Codex/Gemini CLI。",
        ));
    }
    Ok(r)
}

pub async fn run_summarize(
    state: &Arc<SipState>,
    args: SummarizeArgs,
    out: Out,
) -> Result<(), CliError> {
    let style = SummaryStyle::parse(&args.style);
    let resolved_target = resolve_target(state, &args.target, args.refresh, args.first).await?;
    let sink_base: Arc<dyn ProgressSink> = Arc::new(CliProgressSink::new(out.mode, false));
    let bundle = acquire_content_bundle(
        state,
        &resolved_target,
        &AcquireOpts {
            no_enrich: args.no_enrich,
            transcribe: args.transcribe,
            save: false,
            max_chars: None,
        },
        &sink_base,
    )
    .await?;

    // Ultra-fast cached path when requested explicitly
    if args.cached && !args.fresh {
        let cached_text = if style == SummaryStyle::Deep {
            bundle.existing_deep_read.as_deref().or(bundle.existing_guide.as_deref())
        } else {
            bundle.existing_guide.as_deref().or(bundle.existing_deep_read.as_deref())
        };
        if let Some(txt) = cached_text.filter(|s| !s.trim().is_empty()) {
            let payload = json!({
                "id": bundle.id,
                "kind": bundle.kind,
                "title": bundle.title,
                "source": "cache",
                "primarySource": bundle.primary_source,
                "fetchMs": bundle.elapsed_ms,
                "summary": txt,
            });
            out.ok(&payload, || {
                let _ = write_output_or_stdout(args.output.as_deref(), txt);
            });
            return Ok(());
        }
    }

    if bundle.primary_text.trim().is_empty() && bundle.notes.as_deref().unwrap_or("").trim().is_empty() {
        return Err(CliError::missing(format!(
            "「{}」没有可总结的正文、字幕或简介。",
            bundle.title
        )));
    }

    let (p_key, m_key) = if style == SummaryStyle::Deep {
        ("articleProvider", "articleModel")
    } else {
        ("guideProvider", "guideModel")
    };
    let ai_cfg = resolve_ai(state, p_key, m_key, args.provider.as_deref(), args.model.as_deref())?;
    let (system, user) = build_grounded_summary_prompt(&bundle, style, args.prompt.as_deref());

    let stream_to_stdout = args.output.is_none() && !out.is_structured();
    let llm_sink = Arc::new(CliProgressSink::new(out.mode, stream_to_stdout));

    out.info(&format!(
        "[sip] 已获取素材：{}（{} · {}ms）→ 使用 {} 生成总结…",
        bundle.title, bundle.primary_source, bundle.elapsed_ms, ai_cfg.provider.model
    ));

    let max_tokens = match style {
        SummaryStyle::Deep => Some(8192),
        SummaryStyle::Bullets => Some(1200),
        _ => Some(4096),
    };
    let req_id = format!("cli-sum-{}", chrono::Utc::now().timestamp_millis());
    let summary = ops::llm_chat(
        &state.subcast,
        &req_id,
        &ai_cfg.provider,
        &system,
        &[llm::Message {
            role: "user".into(),
            content: user,
        }],
        max_tokens,
        None,
        Some(matches!(style, SummaryStyle::Bullets)),
        llm_sink.as_ref(),
    )
    .await
    .map_err(CliError::from_anyhow)?;

    if stream_to_stdout && llm_sink.did_stream_llm() && !summary.ends_with('\n') {
        println!();
    }

    if args.save {
        if let ResolvedTarget::Episode { ref episode_id, .. } = resolved_target {
            let blob_kind = if style == SummaryStyle::Deep {
                "article"
            } else {
                "summary"
            };
            let _ = db::set_blob(&state.subcast.db.lock(), episode_id, blob_kind, &summary);
        }
    }

    let payload = json!({
        "id": bundle.id,
        "kind": bundle.kind,
        "title": bundle.title,
        "url": bundle.url,
        "primarySource": bundle.primary_source,
        "enriched": !args.no_enrich && (bundle.notes.is_some() || bundle.existing_deep_read.is_some() || bundle.existing_guide.is_some() || !bundle.comments.is_empty()),
        "fetchMs": bundle.elapsed_ms,
        "model": ai_cfg.provider.model,
        "summary": summary,
    });
    if out.is_structured() {
        out.ok(&payload, || {});
    } else if !llm_sink.did_stream_llm() || args.output.is_some() {
        write_output_or_stdout(args.output.as_deref(), &summary)?;
    }
    Ok(())
}

pub async fn run_ask(state: &Arc<SipState>, args: AskArgs, out: Out) -> Result<(), CliError> {
    let (query, context_block, title, id) = if args.library {
        let mut q_parts = vec![args.target.clone()];
        q_parts.extend(args.question.clone());
        let q = q_parts.join(" ").trim().to_string();
        if q.is_empty() {
            return Err(CliError::usage("请输入要向知识库提问的内容"));
        }
        let res = ambient_brain::hybrid_search_knowledge(state, &q, None, 10)
            .map_err(CliError::from_anyhow)?;
        let hits = res["hits"].as_array().cloned().unwrap_or_default();
        let mut ctx = String::new();
        for (idx, h) in hits.iter().enumerate() {
            ctx.push_str(&format!(
                "[S{}] ({}) {}\n{}\n\n",
                idx + 1,
                h["sourceKind"].as_str().unwrap_or(""),
                h["sourceTitle"].as_str().unwrap_or(""),
                h["snippet"].as_str().unwrap_or("")
            ));
        }
        (q, ctx, "Sip Knowledge Library".to_string(), "library".to_string())
    } else {
        let q = args.question.join(" ").trim().to_string();
        if q.is_empty() {
            return Err(CliError::usage("用法：sip ask <目标> <问题>"));
        }
        let resolved = resolve_target(state, &args.target, false, args.first).await?;
        let sink_base: Arc<dyn ProgressSink> = Arc::new(CliProgressSink::new(out.mode, false));
        let bundle = acquire_content_bundle(
            state,
            &resolved,
            &AcquireOpts {
                no_enrich: args.no_enrich,
                transcribe: false,
                save: false,
                max_chars: None,
            },
            &sink_base,
        )
        .await?;
        let mut ctx = smart_excerpt(&bundle.primary_text, 55_000);
        if let Some(ref notes) = bundle.notes {
            ctx.push_str(&format!("\n\n## 简介\n{}", smart_excerpt(notes, 4_000)));
        }
        if let Some(ref deep) = bundle.existing_deep_read {
            ctx.push_str(&format!("\n\n## 精读参考\n{}", smart_excerpt(deep, 6_000)));
        }
        (q, ctx, bundle.title, bundle.id)
    };

    let ai_cfg = resolve_ai(state, "chatProvider", "chatModel", args.provider.as_deref(), args.model.as_deref())?;
    let system = if args.library {
        "你是 Sip（细品）个人知识库问答助手。请严格基于以下 `[S1]`、`[S2]`... 资料用简体中文回答，并在关键论断后标注来源编号（如 `[S1]`）。禁止编造资料中没有的内容。"
    } else {
        "你是 Sip（细品）内容精读问答助手。请严格基于以下素材用简体中文准确回答用户问题，必要时引用原时间戳或原话，不要编造。"
    };
    let stream_to_stdout = args.output.is_none() && !out.is_structured();
    let llm_sink = Arc::new(CliProgressSink::new(out.mode, stream_to_stdout));
    let req_id = format!("cli-ask-{}", chrono::Utc::now().timestamp_millis());
    let answer = ops::llm_chat(
        &state.subcast,
        &req_id,
        &ai_cfg.provider,
        system,
        &[llm::Message {
            role: "user".into(),
            content: format!("标题：{title}\n\n<context>\n{context_block}\n</context>\n\n问题：{query}"),
        }],
        Some(4096),
        None,
        None,
        llm_sink.as_ref(),
    )
    .await
    .map_err(CliError::from_anyhow)?;

    if stream_to_stdout && llm_sink.did_stream_llm() && !answer.ends_with('\n') {
        println!();
    }
    let payload = json!({ "id": id, "title": title, "question": query, "model": ai_cfg.provider.model, "answer": answer });
    if out.is_structured() {
        out.ok(&payload, || {});
    } else if !llm_sink.did_stream_llm() || args.output.is_some() {
        write_output_or_stdout(args.output.as_deref(), &answer)?;
    }
    Ok(())
}

pub async fn run_translate(
    state: &Arc<SipState>,
    args: TranslateArgs,
    out: Out,
) -> Result<(), CliError> {
    let resolved = resolve_target(state, &args.target, false, args.first).await?;
    let sink: Arc<dyn ProgressSink> = Arc::new(CliProgressSink::new(out.mode, false));
    if let ResolvedTarget::Episode { ref episode_id, .. } = resolved {
        let res = ai::translate_episode(
            &state.subcast,
            episode_id,
            "auto",
            None,
            args.provider.as_deref(),
            args.model.as_deref(),
            &args.to,
            args.force,
            true,
            sink.as_ref(),
        )
        .await
        .map_err(CliError::from_anyhow)?;
        out.ok(&res, || {
            println!("✓ 字幕翻译完成：{episode_id} -> {}", args.to);
        });
        return Ok(());
    }

    let bundle = acquire_content_bundle(
        state,
        &resolved,
        &AcquireOpts {
            no_enrich: true,
            ..Default::default()
        },
        &sink,
    )
    .await?;
    let ai_cfg = resolve_ai(state, "chatProvider", "chatModel", args.provider.as_deref(), args.model.as_deref())?;
    let stream_to_stdout = args.output.is_none() && !out.is_structured();
    let llm_sink = Arc::new(CliProgressSink::new(out.mode, stream_to_stdout));
    let translated = ops::llm_chat(
        &state.subcast,
        &format!("cli-tr-{}", chrono::Utc::now().timestamp_millis()),
        &ai_cfg.provider,
        &format!("你是专业译者，请将下文忠实流畅地翻译为 {}，保留原有 Markdown 结构、专有名词与数字，不要额外解释。", args.to),
        &[llm::Message {
            role: "user".into(),
            content: smart_excerpt(&bundle.primary_text, 45_000),
        }],
        Some(8192),
        None,
        None,
        llm_sink.as_ref(),
    )
    .await
    .map_err(CliError::from_anyhow)?;

    if stream_to_stdout && llm_sink.did_stream_llm() && !translated.ends_with('\n') {
        println!();
    }
    let payload = json!({ "id": bundle.id, "title": bundle.title, "targetLang": args.to, "translation": translated });
    if out.is_structured() {
        out.ok(&payload, || {});
    } else if !llm_sink.did_stream_llm() || args.output.is_some() {
        write_output_or_stdout(args.output.as_deref(), &translated)?;
    }
    Ok(())
}

pub async fn run_transcribe(
    state: &Arc<SipState>,
    args: TranscribeArgs,
    out: Out,
) -> Result<(), CliError> {
    let resolved = resolve_target(state, &args.target, false, args.first).await?;
    let sink: Arc<dyn ProgressSink> = Arc::new(CliProgressSink::new(out.mode, false));
    match resolved {
        ResolvedTarget::Episode { episode_id, .. } => {
            if !args.force {
                if let Ok(val) = media::fetch_official_or_shared_transcript(state, &episode_id).await {
                    let count = val["transcript"]["segments"].as_array().map(|a| a.len()).unwrap_or(0);
                    if count > 0 {
                        out.ok(&val, || println!("✓ 已快速获取官方/共享字幕：{count} 段"));
                        return Ok(());
                    }
                }
            }
            let eff = settings::load_effective(&state.subcast).unwrap_or_default();
            let model = args
                .model
                .as_deref()
                .or_else(|| eff["asrModel"].as_str())
                .unwrap_or("qwen3-asr");
            let tr = ops::transcribe(
                &state.subcast,
                &episode_id,
                model,
                &args.lang,
                None,
                false,
                false,
                sink,
            )
            .await
            .map_err(CliError::from_anyhow)?;
            let j = json!({ "episodeId": episode_id, "source": tr.source, "segments": tr.segments.len() });
            out.ok(&j, || println!("✓ 转写完成：{} 段（{}）", tr.segments.len(), tr.source));
            Ok(())
        }
        ResolvedTarget::LocalFile { path, .. } => {
            let eff = settings::load_effective(&state.subcast).unwrap_or_default();
            let model = args
                .model
                .as_deref()
                .or_else(|| eff["asrModel"].as_str())
                .unwrap_or("qwen3-asr");
            let (ep, tr) = ops::transcribe_local_file(&state.subcast, &path, model, &args.lang, None, sink.as_ref())
                .await
                .map_err(CliError::from_anyhow)?;
            let j = json!({ "id": ep.id, "path": path, "source": tr.source, "segments": tr.segments.len() });
            out.ok(&j, || println!("✓ 本地转写完成：{} 段（id: {}）", tr.segments.len(), ep.id));
            Ok(())
        }
        _ => Err(CliError::usage("transcribe 仅支持音视频单集或本地音视频文件")),
    }
}

pub async fn run_cards(state: &Arc<SipState>, args: CardsArgs, out: Out) -> Result<(), CliError> {
    let resolved = resolve_target(state, &args.target, false, args.first).await?;
    let sink: Arc<dyn ProgressSink> = Arc::new(CliProgressSink::new(out.mode, false));
    let bundle = acquire_content_bundle(
        state,
        &resolved,
        &AcquireOpts::default(),
        &sink,
    )
    .await?;
    let count = args.count.unwrap_or(6).clamp(3, 12);
    let ratio = args.ratio.as_deref().unwrap_or("3:4");
    let ai_cfg = resolve_ai(state, "xhsProvider", "xhsModel", args.provider.as_deref(), args.model.as_deref())?;
    let system = format!(
        "你是视觉知识卡片策划编辑。请将内容提炼为 {count} 张适合 {ratio} 比例分享的中文知识卡片，严格输出 JSON：{{\"title\":\"\",\"slides\":[{{\"index\":1,\"heading\":\"\",\"body\":\"\",\"quote\":\"\"}}]}}。"
    );
    let raw = ops::llm_chat(
        &state.subcast,
        &format!("cli-cards-{}", chrono::Utc::now().timestamp_millis()),
        &ai_cfg.provider,
        &system,
        &[llm::Message {
            role: "user".into(),
            content: format!(
                "标题：{}\n\n{}\n\n{}",
                bundle.title,
                smart_excerpt(&bundle.primary_text, 40_000),
                bundle.existing_deep_read.as_deref().map(|d| smart_excerpt(d, 8_000)).unwrap_or_default()
            ),
        }],
        Some(4096),
        Some(true),
        None,
        sink.as_ref(),
    )
    .await
    .map_err(CliError::from_anyhow)?;
    let parsed: serde_json::Value = serde_json::from_str(
        raw.trim()
            .trim_start_matches("```json")
            .trim_start_matches("```")
            .trim_end_matches("```")
            .trim(),
    )
    .unwrap_or_else(|_| json!({ "raw": raw }));
    let payload = json!({ "id": bundle.id, "title": bundle.title, "ratio": ratio, "deck": parsed });
    out.ok(&payload, || {
        let s = serde_json::to_string_pretty(&payload).unwrap_or_default();
        let _ = write_output_or_stdout(args.output.as_deref(), &s);
    });
    if out.is_structured() {
        if let Some(ref p) = args.output {
            let _ = std::fs::write(p, serde_json::to_string_pretty(&payload).unwrap_or_default());
        }
    }
    Ok(())
}

pub async fn run_briefing(
    state: &Arc<SipState>,
    args: BriefingArgs,
    out: Out,
) -> Result<(), CliError> {
    let val = daily_briefing::get_daily_briefing(state, args.refresh, args.ai, args.date.as_deref())
        .await
        .map_err(CliError::from_anyhow)?;
    out.ok(&val, || {
        let mut md = String::new();
        let date = val["date"].as_str().unwrap_or("");
        md.push_str(&format!("# Sip 每日早报 {date}\n\n"));
        if let Some(intro) = val["headline"].as_str().or_else(|| val["summary"].as_str()) {
            md.push_str(&format!("{intro}\n\n"));
        }
        if let Some(items) = val["items"].as_array() {
            for (i, it) in items.iter().enumerate() {
                let title = it["title"].as_str().unwrap_or("");
                let src = it["sourceName"].as_str().unwrap_or("");
                let reason = it["reason"].as_str().or_else(|| it["summary"].as_str()).unwrap_or("");
                md.push_str(&format!("{}. **{}** ({})\n   {}\n\n", i + 1, title, src, reason));
            }
        }
        let _ = write_output_or_stdout(args.output.as_deref(), &md);
    });
    Ok(())
}
