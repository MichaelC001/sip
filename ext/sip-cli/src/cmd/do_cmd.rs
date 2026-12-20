/**
 * [INPUT]: clap::Parser, regex, sip_native::state::SipState, subcast_core::{llm, ops, NoopSink}
 * [OUTPUT]: DoArgs and run_do() with < 1ms deterministic omnichannel CN/EN router (search on Reddit/YouTube/Bilibili/HN/GitHub/Bluesky/WeChat/TED/X/Weibo/Zhihu/Jike, subscribe/unsubscribe, clip, research, sync, briefing, summarize, translate, fetch) before LLM planner fallback
 * [POS]: Natural-language command dispatcher for ext/sip-cli
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
use crate::cmd::process::resolve_ai;
use crate::cmd::{dispatch, Commands};
use crate::exit::CliError;
use crate::output::Out;
use clap::{Args, Parser};
use regex::Regex;
use serde_json::{json, Value};
use sip_native::state::SipState;
use std::sync::{Arc, OnceLock};
use subcast_core::{ctx::NoopSink, llm, ops};

#[derive(Args)]
pub struct DoArgs {
    /// Natural-language request (中文 or English), e.g. "搜 Reddit 上最新关于 Rust 的讨论"
    pub request: Vec<String>,
    #[arg(long)]
    pub provider: Option<String>,
    #[arg(long)]
    pub model: Option<String>,
    #[arg(long)]
    pub dry_run: bool,
}

#[derive(Parser)]
#[command(name = "sip", no_binary_name = true)]
struct Planned {
    #[command(subcommand)]
    cmd: Commands,
}

const PLAN_SYSTEM: &str = r#"You turn a user request into ONE `sip` CLI action. Reply with JSON only:
{"action":"search|research|summarize|fetch|translate|transcribe|cards|clip|sub_add|sub_remove|briefing|hn|sync|ask","target":"","query":"","on":"","kind":"all|posts|videos|channels|people|subreddits","sort":"relevance|latest|top","style":"concise|deep|bullets|timeline","question":""}"#;

fn normalize_platform_alias(raw: &str) -> Option<&'static str> {
    let l = raw.trim().to_ascii_lowercase();
    match l.as_str() {
        "reddit" => Some("reddit"),
        "youtube" | "yt" | "油管" => Some("youtube"),
        "bilibili" | "bili" | "b站" | "b 站" => Some("bilibili"),
        "hn" | "hacker news" | "hackernews" => Some("hn"),
        "github" | "gh" => Some("github"),
        "bluesky" | "bsky" => Some("bluesky"),
        "ted" => Some("ted"),
        "wechat" | "公众号" | "微信公众号" => Some("wechat"),
        "podcast" | "播客" => Some("podcast"),
        "x" | "twitter" => Some("x"),
        "weibo" | "微博" => Some("weibo"),
        "zhihu" | "知乎" => Some("zhihu"),
        "jike" | "即刻" => Some("jike"),
        "xhs" | "小红书" => Some("xhs"),
        "blogs" | "博客" => Some("blogs"),
        _ => None,
    }
}

/// Zero-latency (< 1ms) deterministic router for high-frequency CN/EN omnichannel intents.
pub fn fast_route_nl(raw: &str) -> Option<Vec<String>> {
    let text = raw.trim();
    if text.is_empty() {
        return None;
    }
    let low = text.to_lowercase();

    // 1. Daily briefing / Recommend / Vocab due / Digest EPUB / Capabilities / Obsidian export
    if low == "briefing" || text.contains("今日早报") || text.contains("每日早报") || text.contains("今天早报") {
        return Some(vec!["briefing".into()]);
    }
    if text.contains("今日推荐") || text.contains("推荐阅读") || text.contains("猜我喜欢") {
        return Some(vec!["recommend".into()]);
    }
    if text.contains("到期生词") || text.contains("复习生词") || text.contains("今天要背的单词") {
        return Some(vec!["vocab".into(), "due".into()]);
    }
    if (text.contains("今日") || text.contains("每日") || text.contains("生成")) && (low.contains("epub") || text.contains("电子书") || text.contains("晨报")) {
        let mut v = vec!["digest".into()];
        if low.contains("kindle") { v.push("--kindle".into()); }
        return Some(v);
    }
    if text.contains("导出到") && low.contains("obsidian") {
        return Some(vec!["export".into(), "obsidian".into()]);
    }
    if (text.contains("列出") || text.contains("查看")) && (text.contains("能力") || low.contains("mcp")) {
        return Some(vec!["cap".into(), "list".into()]);
    }

    // 1b. Quick article mark/bookmark intents: "把 <id> 标为已读" / "把 <id> 收藏"
    static RE_MARK: OnceLock<Regex> = OnceLock::new();
    let re_mark = RE_MARK.get_or_init(|| {
        Regex::new(r"^(?:请)?(?:把|将)\s*([^\s]+)\s*(标为已读|标记已读|已读|标为未读|收藏)$").unwrap()
    });
    if let Some(cap) = re_mark.captures(text) {
        let id = cap[1].trim();
        let flag = match &cap[2] {
            "收藏" => "--bookmark",
            "标为未读" => "--unread",
            _ => "--read",
        };
        return Some(vec!["mark".into(), id.into(), flag.into()]);
    }

    // 2. Sync intents
    if text.starts_with("同步") {
        if low.contains("weread") || text.contains("微信读书") {
            return Some(vec!["sync".into(), "weread".into()]);
        }
        if low.contains("obsidian") {
            return Some(vec!["sync".into(), "obsidian".into()]);
        }
        if low.contains('x') || text.contains("书签") {
            return Some(vec!["sync".into(), "x".into()]);
        }
        if low.contains("webdav") {
            return Some(vec!["sync".into(), "webdav".into()]);
        }
        return Some(vec!["sync".into(), "all".into()]);
    }

    // 3. HN frontpage
    if (low.contains("hn") || low.contains("hacker news")) && (text.contains("热门") || text.contains("最新") || text.contains("头条")) && !text.contains("搜") {
        let topic = if text.contains("最新") { "new" } else { "top" };
        return Some(vec!["hn".into(), topic.into()]);
    }

    // 4. Unsubscribe / Remove subscription
    static RE_UNSUB: OnceLock<Regex> = OnceLock::new();
    let re_unsub = RE_UNSUB.get_or_init(|| {
        Regex::new(r"^(?:请帮我|帮我|给我)?\s*(?:取消订阅|退订|删除订阅|unsubscribe|unsub)\s+(.+)$").unwrap()
    });
    if let Some(cap) = re_unsub.captures(text) {
        let t = cap[1].trim().trim_matches(|c| matches!(c, '"' | '\'' | '“' | '”'));
        if !t.is_empty() {
            return Some(vec!["sub".into(), "remove".into(), t.into()]);
        }
    }

    // 5. Subscribe
    static RE_SUB: OnceLock<Regex> = OnceLock::new();
    let re_sub = RE_SUB.get_or_init(|| {
        Regex::new(r"^(?:请帮我|帮我|给我)?\s*(?:订阅|关注|subscribe)\s+(.+)$").unwrap()
    });
    if let Some(cap) = re_sub.captures(text) {
        let t = cap[1].trim().trim_matches(|c| matches!(c, '"' | '\'' | '“' | '”'));
        if !t.is_empty() {
            return Some(vec!["sub".into(), "add".into(), t.into()]);
        }
    }

    // 6. Research (multi-platform)
    static RE_RESEARCH: OnceLock<Regex> = OnceLock::new();
    let re_research = RE_RESEARCH.get_or_init(|| {
        Regex::new(r"(?i)^(?:请帮我|帮我|给我)?\s*(?:全网调研|跨平台调研|跨平台研究|调研|研究|research)\s+(.+)$").unwrap()
    });
    if let Some(cap) = re_research.captures(text) {
        let t = cap[1].trim();
        if !t.is_empty() {
            return Some(vec!["research".into(), t.into()]);
        }
    }

    // 7. Platform-specific search: "搜索 Reddit 上最新关于 Rust 的讨论" / "搜 YouTube 上关于 Claude 的教程"
    static RE_PLAT_SEARCH: OnceLock<Regex> = OnceLock::new();
    let re_plat = RE_PLAT_SEARCH.get_or_init(|| {
        Regex::new(r"(?i)(?:请帮我|帮我|给我)?\s*(?:搜索|搜一下|搜|查找|找一下|search)\s*(Reddit|YouTube|YT|油管|B站|B\s*站|bilibili|bili|Hacker\s*News|HN|GitHub|GH|Bluesky|bsky|TED|微信公众号|公众号|wechat|播客|podcast|微博|知乎|即刻|小红书|X|Twitter|博客)\s*(?:上)?\s*(?:的)?\s*(?:(最新|热门|最热)\s*)?(?:的)?\s*(?:关于|有关|on|about)?\s*(.+?)\s*(?:的)?\s*(讨论|帖子|教程|视频|主播|频道|博主|UP\s*主|up主|文章|仓库|项目|话题|内容)?$").unwrap()
    });
    if let Some(cap) = re_plat.captures(text) {
        if let Some(plat) = normalize_platform_alias(&cap[1]) {
            let mut q = cap[3]
                .trim()
                .trim_end_matches("的")
                .trim_matches(|c| matches!(c, '"' | '\'' | '“' | '”'))
                .to_string();
            // Strip trailing noun if user put "最新" after platform
            for suffix in ["的讨论", "的帖子", "的教程", "的视频", "的主播", "的频道", "的博主", "的UP主", "的up主", "的文章"] {
                if let Some(stripped) = q.strip_suffix(suffix) {
                    q = stripped.trim().to_string();
                }
            }
            if !q.is_empty() {
                let mut argv = vec!["search".into(), q, "--on".into(), plat.into()];
                if let Some(s) = cap.get(2) {
                    let st = if s.as_str().contains("最新") { "latest" } else { "top" };
                    argv.extend(["--sort".into(), st.into()]);
                }
                if let Some(noun) = cap.get(4) {
                    let n = noun.as_str().to_lowercase();
                    let kind = if n.contains("主播") || n.contains("频道") || n.contains("博主") || n.contains("up") {
                        Some("channels")
                    } else if n.contains("教程") || n.contains("视频") {
                        Some("videos")
                    } else if n.contains("讨论") || n.contains("帖子") || n.contains("文章") {
                        Some("posts")
                    } else {
                        None
                    };
                    if let Some(k) = kind {
                        argv.extend(["--kind".into(), k.into()]);
                    }
                }
                return Some(argv);
            }
        }
    }

    // 8. Explicit URL inside request
    static RE_URL: OnceLock<Regex> = OnceLock::new();
    let re_url = RE_URL.get_or_init(|| Regex::new(r"https?://[^\s,，。；;]+").unwrap());
    if let Some(m) = re_url.find(text) {
        let url = m.as_str().trim_end_matches(|c| matches!(c, ')' | ']' | '"' | '\''));
        if text.contains("剪藏") || text.contains("收藏") || low.contains("clip") {
            let mut v = vec!["clip".into(), url.into()];
            if text.contains("总结") { v.push("--summarize".into()); }
            return Some(v);
        }
        if text.contains("卡片") || text.contains("小红书") || low.contains("card") {
            return Some(vec!["cards".into(), url.into()]);
        }
        if text.contains("翻译") || low.contains("translate") {
            return Some(vec!["translate".into(), url.into()]);
        }
        if text.contains("转写") || low.contains("transcribe") {
            return Some(vec!["transcribe".into(), url.into()]);
        }
        if text.contains("原文") || text.contains("抓取") || text.contains("字幕") || low.contains("fetch") || low.contains("transcript") {
            return Some(vec!["fetch".into(), url.into()]);
        }
        if text.contains("精读") || text.contains("深度") {
            return Some(vec!["summarize".into(), url.into(), "--style".into(), "deep".into()]);
        }
        return Some(vec!["summarize".into(), url.into()]);
    }

    // 9. Generic search
    static RE_SEARCH: OnceLock<Regex> = OnceLock::new();
    let re_search = RE_SEARCH.get_or_init(|| {
        Regex::new(r"^(?:请帮我|帮我|给我)?\s*(?:搜索|搜一下|搜|查找|找一下|search)\s+(.+)$").unwrap()
    });
    if let Some(cap) = re_search.captures(text) {
        let q = cap[1].trim().trim_matches(|c| matches!(c, '"' | '\'' | '“' | '”'));
        if !q.is_empty() {
            return Some(vec!["search".into(), q.into()]);
        }
    }

    // 10. "<Show> 最新(一期|播客|视频|单集)" or "<Show> 上一期"
    static RE_SHOW_LATEST: OnceLock<Regex> = OnceLock::new();
    let re_show = RE_SHOW_LATEST.get_or_init(|| {
        Regex::new(r"(?i)(?:请帮我|帮我|给我|用\s*sip\s*)?(?:获取|拉取|查看|看下|抓一下|读取|打开|找一下|听一下)?\s*([A-Za-z0-9\u4e00-\u9fa5 ._\-&']+?)\s*(?:的)?\s*(最新(?:一期|一集|播客|视频|单集|更新)?|上一期|上一集|latest|previous)").unwrap()
    });
    if let Some(cap) = re_show.captures(text) {
        let show = cap[1]
            .trim()
            .trim_start_matches("获取")
            .trim_start_matches("总结")
            .trim_start_matches("帮我")
            .trim();
        let which_raw = cap[2].to_lowercase();
        let sel = if which_raw.contains("上一") || which_raw.contains("prev") { "@2" } else { "latest" };
        if !show.is_empty() {
            let target = format!("{show}:{sel}");
            if text.contains("卡片") || text.contains("小红书") || low.contains("card") {
                return Some(vec!["cards".into(), target]);
            }
            if text.contains("翻译") || low.contains("translate") {
                return Some(vec!["translate".into(), target]);
            }
            if text.contains("转写") || low.contains("transcribe") {
                return Some(vec!["transcribe".into(), target]);
            }
            if text.contains("精读") || text.contains("深度") {
                return Some(vec!["summarize".into(), target, "--style".into(), "deep".into()]);
            }
            if text.contains("要点") || text.contains("速读") || low.contains("bullet") {
                return Some(vec!["summarize".into(), target, "--style".into(), "bullets".into()]);
            }
            if text.contains("时间轴") || low.contains("timeline") {
                return Some(vec!["summarize".into(), target, "--style".into(), "timeline".into()]);
            }
            if text.contains("总结") || text.contains("摘要") || text.contains("导读") || low.contains("summari") || low.contains("guide") {
                return Some(vec!["summarize".into(), target]);
            }
            return Some(vec!["fetch".into(), target]);
        }
    }

    None
}

pub async fn run_do(state: &Arc<SipState>, args: DoArgs, out: Out) -> Result<(), CliError> {
    let request = args.request.join(" ").trim().to_string();
    if request.is_empty() {
        return Err(CliError::usage(
            "说说你想做什么，例如：sip do \"搜 Reddit 上最新关于 Rust 的讨论\"",
        ));
    }

    let (router_kind, mut argv) = if let Some(fast) = fast_route_nl(&request) {
        ("rule", fast)
    } else {
        let ai_cfg = resolve_ai(state, "chatProvider", "chatModel", args.provider.as_deref(), args.model.as_deref())?;
        let reply = ops::llm_chat(
            &state.subcast,
            &format!("cli-do-{}", chrono::Utc::now().timestamp_millis()),
            &ai_cfg.provider,
            PLAN_SYSTEM,
            &[llm::Message { role: "user".into(), content: request.clone() }],
            Some(500),
            Some(true),
            Some(true),
            &NoopSink,
        )
        .await
        .map_err(CliError::from_anyhow)?;
        let plan = parse_plan(&reply).ok_or_else(|| {
            CliError::from_anyhow(anyhow::anyhow!(
                "没看懂这个请求，换个说法试试：{}",
                reply.chars().take(120).collect::<String>()
            ))
        })?;
        let planned_argv = plan_to_argv(&plan)
            .ok_or_else(|| CliError::usage("无法解析出可执行命令，请提供链接、节目名或关键词"))?;
        ("llm", planned_argv)
    };

    if matches!(argv.first().map(String::as_str), Some("summarize" | "ask" | "translate" | "cards" | "research")) {
        if let Some(ref p) = args.provider { argv.extend(["--provider".into(), p.clone()]); }
        if let Some(ref m) = args.model { argv.extend(["--model".into(), m.clone()]); }
    }

    if args.dry_run {
        let payload = json!({ "router": router_kind, "argv": argv, "command": format!("sip {}", shell_join(&argv)) });
        out.ok(&payload, || println!("sip {}", shell_join(&argv)));
        return Ok(());
    }

    out.info(&format!("→ sip {}", shell_join(&argv)));
    let parsed = Planned::try_parse_from(&argv)
        .map_err(|e| CliError::usage(format!("生成的命令无效：{e}")))?;
    Box::pin(dispatch(parsed.cmd, state, out)).await
}

fn parse_plan(reply: &str) -> Option<Value> {
    let t = reply.trim().trim_start_matches("```json").trim_start_matches("```").trim_end_matches("```").trim();
    let start = t.find('{')?;
    let end = t.rfind('}')?;
    serde_json::from_str::<Value>(&t[start..=end]).ok().filter(|v| v["action"].is_string())
}

fn plan_to_argv(plan: &Value) -> Option<Vec<String>> {
    let s = |k: &str| plan[k].as_str().map(str::trim).unwrap_or("").to_string();
    let action = s("action");
    let target = s("target");
    match action.as_str() {
        "briefing" => Some(vec!["briefing".into()]),
        "hn" => Some(vec!["hn".into(), if target.is_empty() { "top".into() } else { target }]),
        "sync" => Some(vec!["sync".into(), if target.is_empty() { "all".into() } else { target }]),
        "sub_add" => if target.is_empty() { None } else { Some(vec!["sub".into(), "add".into(), target]) },
        "sub_remove" => if target.is_empty() { None } else { Some(vec!["sub".into(), "remove".into(), target]) },
        "research" => {
            let q = if !s("query").is_empty() { s("query") } else { target };
            if q.is_empty() { None } else { Some(vec!["research".into(), q]) }
        }
        "search" => {
            let q = if !s("query").is_empty() { s("query") } else { target };
            if q.is_empty() { return None; }
            let mut v = vec!["search".into(), q];
            if !s("on").is_empty() { v.extend(["--on".into(), s("on")]); }
            if !s("kind").is_empty() { v.extend(["--kind".into(), s("kind")]); }
            if !s("sort").is_empty() { v.extend(["--sort".into(), s("sort")]); }
            Some(v)
        }
        "summarize" => {
            if target.is_empty() { return None; }
            let style = s("style");
            let mut v = vec!["summarize".into(), target];
            if !style.is_empty() && style != "concise" { v.extend(["--style".into(), style]); }
            Some(v)
        }
        "fetch" => if target.is_empty() { None } else { Some(vec!["fetch".into(), target]) },
        "translate" => if target.is_empty() { None } else { Some(vec!["translate".into(), target]) },
        "transcribe" => if target.is_empty() { None } else { Some(vec!["transcribe".into(), target]) },
        "cards" => if target.is_empty() { None } else { Some(vec!["cards".into(), target]) },
        "clip" => if target.is_empty() { None } else { Some(vec!["clip".into(), target]) },
        "ask" => {
            if target.is_empty() { return None; }
            let q = if s("question").is_empty() { "总结核心要点".into() } else { s("question") };
            Some(vec!["ask".into(), target, q])
        }
        _ => None,
    }
}

fn shell_join(argv: &[String]) -> String {
    argv.iter()
        .map(|a| if a.contains(' ') || a.is_empty() { format!("\"{a}\"") } else { a.clone() })
        .collect::<Vec<_>>()
        .join(" ")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn fast_routes_omnichannel_requests() {
        let cases = [
            ("获取 Lex Fridman 最新播客并总结", vec!["summarize", "Lex Fridman:latest"]),
            ("Lex Fridman 上一期深度精读", vec!["summarize", "Lex Fridman:@2", "--style", "deep"]),
            ("搜 Reddit 上最新关于 Rust 的讨论", vec!["search", "Rust", "--on", "reddit", "--sort", "latest", "--kind", "posts"]),
            ("搜索 YouTube 上关于 Claude Code 的教程", vec!["search", "Claude Code", "--on", "youtube", "--kind", "videos"]),
            ("搜 YouTube 上关于 AI 的主播", vec!["search", "AI", "--on", "youtube", "--kind", "channels"]),
            ("搜 B站 关于 Rust 的视频", vec!["search", "Rust", "--on", "bilibili", "--kind", "videos"]),
            ("订阅 https://example.com/rss.xml", vec!["sub", "add", "https://example.com/rss.xml"]),
            ("取消订阅 Lex Fridman", vec!["sub", "remove", "Lex Fridman"]),
            ("剪藏 https://example.com/post", vec!["clip", "https://example.com/post"]),
            ("全网调研 MCP 协议", vec!["research", "MCP 协议"]),
            ("把 https://example.com/post 翻译成中文", vec!["translate", "https://example.com/post"]),
            ("搜索 超级智能", vec!["search", "超级智能"]),
            ("同步 微信读书", vec!["sync", "weread"]),
            ("HN 最新", vec!["hn", "new"]),
            ("今日早报", vec!["briefing"]),
            ("今日推荐", vec!["recommend"]),
            ("到期生词", vec!["vocab", "due"]),
            ("今日 EPUB 发 Kindle", vec!["digest", "--kindle"]),
            ("导出到 Obsidian", vec!["export", "obsidian"]),
            ("查看 MCP 能力", vec!["cap", "list"]),
            ("把 art123 标为已读", vec!["mark", "art123", "--read"]),
            ("把 art123 收藏", vec!["mark", "art123", "--bookmark"]),
        ];
        for (req, expected) in cases {
            let argv = fast_route_nl(req).unwrap_or_else(|| panic!("no route for: {req}"));
            assert_eq!(argv, expected, "mismatch for: {req}");
            assert!(Planned::try_parse_from(&argv).is_ok(), "clap failed for {argv:?} (from: {req})");
        }
    }
}
