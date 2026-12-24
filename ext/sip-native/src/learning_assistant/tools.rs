//! [INPUT]: 解析对话里的工具请求，复用 capability 分派与设置白名单。
//! [OUTPUT]: 返回工具结果（附带 sipLink 内部预览/打开链接）、设置差异和订阅或书库刷新标识。
//! [POS]: 对话与本机功能的边界。单独维护可修改的设置项。
//! [PROTOCOL]: Update this header on change, then check AGENTS.md
use super::profile::{append_markdown_section, build_reader_dossier, merge_user_md, split_user_md};
use super::{
    SipState, assistant_activity, atomic_write, encode_query_value, is_media_url, is_raw_feed_url,
    is_social_profile_url, load_config, save_config, sip_open_link, sip_preview_link,
    truncate_chars, user_md_path,
};
use anyhow::Result;
use serde_json::{Value, json};
use std::{fs, sync::Arc};

pub(super) fn extract_tool_calls(raw: &str) -> Vec<(String, Value)> {
    let mut out = Vec::new();
    for line in raw.lines() {
        let t = line.trim();
        let Some(rest) = t.strip_prefix("[SIP_TOOL]") else {
            continue;
        };
        let rest = rest.trim();
        if rest.is_empty() {
            continue;
        }
        let (tool, args_str) = match rest.find(|c: char| c.is_whitespace()) {
            Some(idx) => (&rest[..idx], rest[idx..].trim()),
            None => (rest, "{}"),
        };
        let args = if args_str.is_empty() {
            json!({})
        } else {
            serde_json::from_str::<Value>(args_str).unwrap_or_else(|_| json!({}))
        };
        out.push((tool.trim().to_string(), args));
    }
    out
}

pub(super) fn tool_display_label(tool: &str) -> String {
    match tool {
        "sip_get_settings" => "读取 Sip 设置".to_string(),
        "sip_update_settings" => "修改 Sip 设置".to_string(),
        "sip_list_subscriptions" => "查看订阅与账号".to_string(),
        "sip_subscribe" | "sip_add_rss_subscription" => "添加订阅".to_string(),
        "sip_unsubscribe" => "取消订阅".to_string(),
        "sip_manage_subscription" => "整理订阅与分组".to_string(),
        "sip_refresh_feeds" => "刷新订阅内容".to_string(),
        "sip_discover_web" => "跨平台搜索发现".to_string(),
        "sip_preview_source" => "预览内容源".to_string(),
        "sip_search_knowledge" => "检索本机知识库".to_string(),
        "sip_list_highlights" => "读取划线笔记".to_string(),
        "sip_add_highlight" => "保存笔记".to_string(),
        "sip_save_url" => "剪藏网页".to_string(),
        "sip_clip_social" => "剪藏社交动态".to_string(),
        "sip_research" => "跨平台调研".to_string(),
        "sip_fetch_content" => "抓取内容详情".to_string(),
        "sip_update_user_profile" => "更新读者档案".to_string(),
        "sip_get_learning_stats" => "查看学习统计".to_string(),
        "sip_trigger_sync" => "触发云端同步".to_string(),
        other => other.to_string(),
    }
}

pub(super) struct ToolExecOutcome {
    pub(super) output: Value,
    pub(super) summary: String,
    pub(super) ok: bool,
    pub(super) settings_patch: Option<Value>,
    pub(super) refresh_subscriptions: bool,
    pub(super) refresh_books: bool,
    pub(super) refresh_highlights: bool,
}

fn apply_sip_settings_patch(state: &SipState, args: &Value) -> Result<(Value, Value)> {
    let mut s = state.rss_db.lock().get_sip_settings();
    let mut patch = serde_json::Map::new();

    if let Some(v) = args.get("themeId").and_then(Value::as_str) {
        if matches!(
            v,
            "frost-amber" | "pure-ink" | "cloud-indigo" | "bone-seal" | "celadon-rain"
        ) {
            s.theme_id = v.to_string();
            patch.insert("themeId".into(), json!(v));
        }
    }
    if let Some(v) = args.get("colorMode").and_then(Value::as_str) {
        if matches!(v, "system" | "light" | "dark") {
            s.color_mode = v.to_string();
            patch.insert("colorMode".into(), json!(v));
        }
    }
    if let Some(v) = args
        .get("fontFamily")
        .and_then(Value::as_str)
        .filter(|s| !s.trim().is_empty())
    {
        s.font_family = v.trim().to_string();
        patch.insert("fontFamily".into(), json!(s.font_family));
    }
    if let Some(v) = args.get("fontSize").and_then(Value::as_i64) {
        s.font_size = v.clamp(13, 28) as i32;
        patch.insert("fontSize".into(), json!(s.font_size));
    }
    if let Some(v) = args.get("lineHeight").and_then(Value::as_f64) {
        s.line_height = v.clamp(1.2, 2.4);
        patch.insert("lineHeight".into(), json!(s.line_height));
    }
    if let Some(v) = args.get("maxWidth").and_then(Value::as_i64) {
        s.max_width = v.clamp(560, 1100) as i32;
        patch.insert("maxWidth".into(), json!(s.max_width));
    }
    if let Some(v) = args.get("uiLanguage").and_then(Value::as_str) {
        if matches!(v, "system" | "zh-CN" | "zh-TW" | "en" | "ja") {
            s.ui_language = v.to_string();
            patch.insert("uiLanguage".into(), json!(v));
        }
    }
    if let Some(v) = args.get("listDensity").and_then(Value::as_str) {
        if matches!(v, "compact" | "comfortable" | "spacious") {
            s.list_density = v.to_string();
            patch.insert("listDensity".into(), json!(v));
        }
    }
    if let Some(v) = args.get("bilingualDefaultMode").and_then(Value::as_str) {
        if matches!(v, "original" | "bilingual" | "zh") {
            s.bilingual_default_mode = v.to_string();
            patch.insert("bilingualDefaultMode".into(), json!(v));
        }
    }
    if let Some(v) = args.get("bilingualOrder").and_then(Value::as_str) {
        if matches!(v, "orig-first" | "zh-first") {
            s.bilingual_order = v.to_string();
            patch.insert("bilingualOrder".into(), json!(v));
        }
    }
    if let Some(v) = args.get("subtitleMode").and_then(Value::as_str) {
        if matches!(v, "off" | "orig" | "zh" | "bilingual") {
            s.subtitle_mode = v.to_string();
            patch.insert("subtitleMode".into(), json!(v));
        }
    }
    if let Some(v) = args.get("subtitleOrder").and_then(Value::as_str) {
        if matches!(v, "orig-first" | "zh-first") {
            s.subtitle_order = v.to_string();
            patch.insert("subtitleOrder".into(), json!(v));
        }
    }
    macro_rules! bool_setting {
        ($key:literal, $field:ident) => {
            if let Some(v) = args.get($key).and_then(Value::as_bool) {
                s.$field = v;
                patch.insert($key.into(), json!(v));
            }
        };
    }
    bool_setting!("showImages", show_images);
    bool_setting!("showThumbnails", show_thumbnails);
    bool_setting!("showSummary", show_summary);
    bool_setting!("autoBilingual", auto_bilingual);
    bool_setting!("autoTranslateTitles", auto_translate_titles);
    bool_setting!("autoTranslateSubtitles", auto_translate_subtitles);
    bool_setting!("showForYou", show_for_you);
    bool_setting!("showAssistant", show_assistant);
    bool_setting!("showWalk", show_walk);
    bool_setting!("showDiscover", show_discover);
    bool_setting!("showBookshelf", show_bookshelf);
    bool_setting!("showClips", show_clips);
    bool_setting!("showSaved", show_saved);
    bool_setting!("showHighlights", show_highlights);
    bool_setting!("showVocab", show_vocab);
    bool_setting!("showStats", show_stats);
    bool_setting!("showSocial", show_social);
    bool_setting!("showAllSubs", show_all_subs);

    state.rss_db.lock().save_sip_settings(&s)?;

    // 同次设置请求也可更改提醒时段。
    let activity = assistant_activity(&state.data_dir);
    let mut activity = activity.lock();
    let mut cfg = load_config(&state.data_dir);
    let mut cfg_changed = false;
    if let Some(v) = args.get("heartbeatEnabled").and_then(Value::as_bool) {
        cfg.heartbeat_enabled = v;
        cfg_changed = true;
    }
    if let Some(v) = args.get("quietHoursStart").and_then(Value::as_u64) {
        cfg.quiet_hours_start = (v as u8).min(23);
        cfg_changed = true;
    }
    if let Some(v) = args.get("quietHoursEnd").and_then(Value::as_u64) {
        cfg.quiet_hours_end = (v as u8).min(23);
        cfg_changed = true;
    }
    if let Some(v) = args.get("dailyProactiveCap").and_then(Value::as_u64) {
        cfg.daily_proactive_cap = (v as u8).clamp(1, 6);
        cfg_changed = true;
    }
    if cfg_changed {
        save_config(&state.data_dir, &cfg)?;
        activity.stop_heartbeat();
    }

    let patch_val = Value::Object(patch);
    Ok((
        json!({ "ok": true, "applied": patch_val, "heartbeatEnabled": cfg.heartbeat_enabled }),
        patch_val,
    ))
}

pub(super) fn annotate_tool_output_sip_links(val: &mut Value) {
    annotate_sip_links_recursive(val, 0);
}

fn annotate_sip_links_recursive(val: &mut Value, depth: usize) {
    if depth > 8 {
        return;
    }
    match val {
        Value::Array(items) => {
            for item in items {
                annotate_sip_links_recursive(item, depth + 1);
            }
        }
        Value::Object(map) => {
            for v in map.values_mut() {
                annotate_sip_links_recursive(v, depth + 1);
            }
            if map.contains_key("sipLink") {
                return;
            }
            let title = ["titleZh", "title", "name"]
                .iter()
                .find_map(|k| {
                    map.get(*k)
                        .and_then(Value::as_str)
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                })
                .unwrap_or("")
                .to_string();
            let action_kind = map
                .get("actionKind")
                .and_then(Value::as_str)
                .unwrap_or("")
                .trim()
                .to_string();
            let kind = map
                .get("kind")
                .and_then(Value::as_str)
                .unwrap_or("")
                .trim()
                .to_ascii_lowercase();
            let is_external = map
                .get("isExternal")
                .and_then(Value::as_bool)
                .unwrap_or(false);
            let url = ["actionUrl", "feedUrl", "url", "inputUrl"]
                .iter()
                .find_map(|k| {
                    map.get(*k)
                        .and_then(Value::as_str)
                        .map(str::trim)
                        .filter(|s| s.starts_with("http://") || s.starts_with("https://"))
                })
                .map(str::to_string);

            let sip_link = if !is_external {
                if matches!(
                    kind.as_str(),
                    "article" | "media" | "episode" | "book" | "highlight"
                ) {
                    map.get("id")
                        .and_then(Value::as_str)
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                        .map(|id| sip_open_link(&kind, id))
                } else if map.contains_key("showId") && map.contains_key("id") {
                    map.get("id")
                        .and_then(Value::as_str)
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                        .map(|id| sip_open_link("media", id))
                } else {
                    None
                }
            } else {
                None
            }
            .or_else(|| {
                let u = url.as_deref()?;
                if action_kind == "preview_rss"
                    || matches!(kind.as_str(), "feed" | "rss")
                    || is_raw_feed_url(u)
                {
                    Some(sip_preview_link("rss", u, &title))
                } else if action_kind == "preview_media" || is_media_url(u) {
                    Some(sip_preview_link("media", u, &title))
                } else if is_social_profile_url(u) {
                    Some(sip_preview_link("social", u, &title))
                } else {
                    None
                }
            })
            .or_else(|| {
                if action_kind == "discover_book" && !title.is_empty() {
                    Some(format!("sip://preview/book?title={}", encode_query_value(&title)))
                } else {
                    None
                }
            });

            if let Some(link) = sip_link {
                map.insert("sipLink".to_string(), json!(link));
            }
        }
        _ => {}
    }
}

pub(super) fn execute_assistant_tool(
    state: &Arc<SipState>,
    tool: &str,
    args: &Value,
) -> ToolExecOutcome {
    match tool {
        "sip_get_settings" => {
            let s = state.rss_db.lock().get_sip_settings();
            let cfg = load_config(&state.data_dir);
            let dossier = build_reader_dossier(state);
            ToolExecOutcome {
                ok: true,
                summary: "已读取当前设置与账号状态".to_string(),
                output: json!({
                    "themeId": s.theme_id,
                    "colorMode": s.color_mode,
                    "fontFamily": s.font_family,
                    "fontSize": s.font_size,
                    "lineHeight": s.line_height,
                    "maxWidth": s.max_width,
                    "uiLanguage": s.ui_language,
                    "listDensity": s.list_density,
                    "bilingualDefaultMode": s.bilingual_default_mode,
                    "bilingualOrder": s.bilingual_order,
                    "subtitleMode": s.subtitle_mode,
                    "subtitleOrder": s.subtitle_order,
                    "showForYou": s.show_for_you,
                    "showAssistant": s.show_assistant,
                    "showWalk": s.show_walk,
                    "showDiscover": s.show_discover,
                    "showBookshelf": s.show_bookshelf,
                    "showClips": s.show_clips,
                    "showSaved": s.show_saved,
                    "showHighlights": s.show_highlights,
                    "showVocab": s.show_vocab,
                    "showStats": s.show_stats,
                    "showSocial": s.show_social,
                    "heartbeatEnabled": cfg.heartbeat_enabled,
                    "quietHoursStart": cfg.quiet_hours_start,
                    "quietHoursEnd": cfg.quiet_hours_end,
                    "dailyProactiveCap": cfg.daily_proactive_cap,
                    "dossier": dossier,
                }),
                settings_patch: None,
                refresh_subscriptions: false,
                refresh_books: false,
                refresh_highlights: false,
            }
        }
        "sip_update_settings" => match apply_sip_settings_patch(state, args) {
            Ok((out, patch)) => {
                let keys_count = patch.as_object().map(|m| m.len()).unwrap_or(0);
                ToolExecOutcome {
                    ok: true,
                    summary: format!("已更新 {keys_count} 项设置"),
                    output: out,
                    settings_patch: if keys_count > 0 { Some(patch) } else { None },
                    refresh_subscriptions: false,
                    refresh_books: false,
                    refresh_highlights: false,
                }
            }
            Err(e) => ToolExecOutcome {
                ok: false,
                summary: format!("修改设置失败：{e}"),
                output: json!({ "error": e.to_string() }),
                settings_patch: None,
                refresh_subscriptions: false,
                refresh_books: false,
                refresh_highlights: false,
            },
        },
        "sip_update_user_profile" => {
            let p = user_md_path(&state.data_dir);
            let existing = fs::read_to_string(&p).unwrap_or_default();
            let (mut head, _) = split_user_md(&existing);
            if let Some(append) = args
                .get("append")
                .and_then(Value::as_str)
                .filter(|s| !s.trim().is_empty())
            {
                head = append_markdown_section(&head, "补充档案", append);
            }
            let dossier = build_reader_dossier(state);
            let merged = merge_user_md(&head, &dossier);
            match atomic_write(&p, &merged) {
                Ok(_) => ToolExecOutcome {
                    ok: true,
                    summary: "已更新读者档案 USER.md".to_string(),
                    output: json!({ "ok": true, "userProfileMarkdown": truncate_chars(&merged, 1200) }),
                    settings_patch: None,
                    refresh_subscriptions: false,
                    refresh_books: false,
                    refresh_highlights: false,
                },
                Err(e) => ToolExecOutcome {
                    ok: false,
                    summary: format!("更新档案失败：{e}"),
                    output: json!({ "error": e.to_string() }),
                    settings_patch: None,
                    refresh_subscriptions: false,
                    refresh_books: false,
                    refresh_highlights: false,
                },
            }
        }
        other => match crate::capabilities::execute_capability(state, other, args, true) {
            Ok(val) => {
                let refresh_subscriptions = matches!(
                    other,
                    "sip_subscribe"
                        | "sip_unsubscribe"
                        | "sip_manage_subscription"
                        | "sip_add_rss_subscription"
                        | "sip_refresh_feeds"
                );
                let refresh_books = matches!(other, "sip_download_book" | "sip_export_epub");
                let refresh_highlights = matches!(
                    other,
                    "sip_add_highlight"
                        | "sip_manage_highlight"
                        | "sip_save_url"
                        | "sip_clip_social"
                );
                ToolExecOutcome {
                    ok: true,
                    summary: "执行成功".to_string(),
                    output: val,
                    settings_patch: None,
                    refresh_subscriptions,
                    refresh_books,
                    refresh_highlights,
                }
            }
            Err(e) => ToolExecOutcome {
                ok: false,
                summary: truncate_chars(&e.to_string(), 80),
                output: json!({ "error": e.to_string() }),
                settings_patch: None,
                refresh_subscriptions: false,
                refresh_books: false,
                refresh_highlights: false,
            },
        },
    }
}
