//! [INPUT]: 简报的精读、速览和热点。本机文章、SubCast 译文缓存和免费翻译引擎。
//! [OUTPUT]: 按期次与选文识别补译版本。选中文标题与纯文本导读。按缺失原文去重，逐批补译。回传未译字段数。
//! [POS]: 新刊、旧刊与换篇共用。只补中文，不重排文章，不持有数据库锁等待网络。
//! [PROTOCOL]: Update this header on change, then check AGENTS.md
use super::{
    DailyBriefingPayload as Edition, RssArticle, SipState, has_cjk, overlay_live_read_state,
};
use crate::{ambient_brain::strip_markup_and_urls, walk_translation::cache_key};
use anyhow::Result;
use once_cell::sync::Lazy;
use regex::Regex;
use serde_json::Value;
use std::{collections::HashMap, time::Duration};
use subcast_core::{db, translate};
use tokio::task::JoinSet;

// 换篇等待期间可沿用刚刚补齐的中文。换刊、重编分组和文章变化仍然令旧请求失效。
pub(super) fn same_selection(old: &Edition, latest: &Edition) -> bool {
    old.date == latest.date
        && old.issue_number == latest.issue_number
        && old.generated_by_ai == latest.generated_by_ai
        && old
            .deep_reads
            .iter()
            .map(|d| &d.id)
            .eq(latest.deep_reads.iter().map(|d| &d.id))
        && old
            .briefs
            .iter()
            .map(|b| (&b.id, &b.group, &b.article_ids))
            .eq(latest
                .briefs
                .iter()
                .map(|b| (&b.id, &b.group, &b.article_ids)))
        && old
            .hot_news
            .iter()
            .map(|h| &h.id)
            .eq(latest.hot_news.iter().map(|h| &h.id))
}

pub(super) fn display_title(a: &RssArticle) -> String {
    let options = [
        a.rewrite_title.as_deref(),
        a.title_zh.as_deref(),
        Some(a.title.as_str()),
    ];
    let mut nonempty = options
        .into_iter()
        .flatten()
        .map(str::trim)
        .filter(|s| !s.is_empty());
    nonempty
        .clone()
        .find(|s| has_cjk(s))
        .or_else(|| nonempty.next())
        .unwrap_or("无标题")
        .replace('\n', " ")
}

fn excerpt(raw: &str, limit: usize) -> String {
    // 旧缓存可能截在图片地址中途，连右括号也没有。先去掉图片，再限制导读字数。
    static IMAGE: Lazy<Regex> = Lazy::new(|| {
        Regex::new(r"(?m)!\[[^\]\r\n]*\]\((?:[^()\r\n]|\([^()\r\n]*\))*(?:\)|$)").unwrap()
    });
    let prefix = if raw.len() > 8192 {
        &raw[..raw.floor_char_boundary(8192)]
    } else {
        raw
    };
    let clean = IMAGE.replace_all(prefix, " ");
    let text = strip_markup_and_urls(&clean, limit + 64);
    let text = text
        .trim_start_matches(['#', '>', ' ', '*'])
        .replace("**", "")
        .replace("__", "");
    let text = text.trim();
    if !text.chars().any(char::is_alphanumeric) {
        return String::new();
    }
    text.chars()
        .take(limit)
        .collect::<String>()
        .trim_end()
        .to_string()
}

pub(super) fn best_snippet(a: &RssArticle, limit: usize) -> String {
    let mut fallback = String::new();
    for raw in [
        a.rewrite_body.as_deref(),
        a.translation_md.as_deref(),
        Some(&a.summary),
        a.content_html.as_deref(),
    ]
    .into_iter()
    .flatten()
    {
        if raw.trim().is_empty() {
            continue;
        }
        let plain = excerpt(raw, limit);
        if has_cjk(&plain) {
            return plain;
        }
        if fallback.is_empty() {
            fallback = plain;
        }
    }
    fallback
}

fn missing(s: &str) -> bool {
    !has_cjk(s) && s.chars().any(char::is_alphabetic)
}

fn title_from(title: &mut String, original: &mut Option<String>, article: &RssArticle) {
    if has_cjk(title) {
        return;
    }
    let preferred = display_title(article);
    if has_cjk(&preferred) {
        if original.is_none() && missing(title) {
            *original = Some(title.clone());
        }
        *title = preferred;
    }
}

fn snippet_from(s: &mut String, article: Option<&RssArticle>, limit: usize) {
    // 有效的中文精编已由编辑定稿。不截断，不把它替换成原文开头。
    if has_cjk(s) && !s.contains("![") && !s.contains("://") && !s.contains("<img") {
        return;
    }
    let plain = excerpt(s, limit);
    if !has_cjk(&plain) {
        if let Some(a) = article {
            let candidate = best_snippet(a, limit);
            if has_cjk(&candidate) || plain.is_empty() {
                *s = candidate;
                return;
            }
        }
    }
    *s = plain;
}

fn local_articles(state: &SipState, p: &mut Edition) {
    let mut ids = Vec::new();
    for d in &p.deep_reads {
        if !has_cjk(&d.title) || !has_cjk(&d.hook) || d.hook.contains("![") {
            ids.push(d.id.as_str());
        }
    }
    for b in &p.briefs {
        if !has_cjk(&b.headline) || !has_cjk(&b.summary) || b.summary.contains("![") {
            ids.push(b.id.as_str());
        }
    }
    for h in &p.hot_news {
        if !has_cjk(&h.headline) {
            ids.push(h.id.as_str());
        }
    }
    let mut articles = state.rss_read().briefing_sources(&ids).unwrap_or_default();
    for id in ids {
        if !articles.contains_key(id) {
            if let Some(a) = state.get_preview_article(id) {
                articles.insert(id.into(), a);
            }
        }
    }
    for d in &mut p.deep_reads {
        let a = articles.get(&d.id);
        if let Some(a) = a {
            title_from(&mut d.title, &mut d.title_orig, a);
        }
        snippet_from(&mut d.hook, a, 150);
    }
    for b in &mut p.briefs {
        let a = articles.get(&b.id);
        if let Some(a) = a {
            title_from(&mut b.headline, &mut b.headline_orig, a);
        }
        snippet_from(&mut b.summary, a, 180);
    }
    for h in &mut p.hot_news {
        if let Some(a) = articles.get(&h.id) {
            title_from(&mut h.headline, &mut h.headline_orig, a);
        }
    }
}

// 标题、摘要各自判断。相同原文只发一次。原题始终保留在专用字段。
fn visit(p: &mut Edition, mut lookup: impl FnMut(&str) -> Option<String>) -> usize {
    let mut left = 0;
    let mut fill = |text: &mut String, original: Option<&mut Option<String>>| {
        if !missing(text) {
            return;
        }
        if let Some(zh) = lookup(text.trim()).filter(|s| has_cjk(s)) {
            if let Some(original) = original {
                original.get_or_insert_with(|| text.clone());
            }
            *text = zh.trim().to_string();
        } else {
            left += 1;
        }
    };
    for d in &mut p.deep_reads {
        fill(&mut d.title, Some(&mut d.title_orig));
        fill(&mut d.hook, None);
        fill(&mut d.why, None);
    }
    for b in &mut p.briefs {
        fill(&mut b.headline, Some(&mut b.headline_orig));
        fill(&mut b.summary, None);
    }
    for h in &mut p.hot_news {
        fill(&mut h.headline, Some(&mut h.headline_orig));
    }
    left
}

async fn batches<F, Fut>(texts: Vec<String>, translate: F) -> HashMap<String, String>
where
    F: Fn(Vec<String>) -> Fut,
    Fut: Future<Output = Result<Vec<String>>> + Send + 'static,
{
    let mut work = JoinSet::new();
    let mut results = HashMap::new();
    let mut groups = translate::request_groups(
        &texts,
        translate::INDEX_TRANSLATE_BATCH_ITEMS,
        translate::INDEX_TRANSLATE_BATCH_CHARS,
    )
    .into_iter();
    // 先给首选引擎一次完整的请求时间，给备用引擎留出重试窗口。慢批次单独超时。
    loop {
        while work.len() < 3 {
            let Some(lines) = groups.next() else { break };
            let batch = lines.to_vec();
            let task = translate(batch.clone());
            work.spawn(async move {
                let res = tokio::time::timeout(Duration::from_secs(20), task).await;
                (batch, res)
            });
        }
        let Some(outcome) = work.join_next().await else {
            break;
        };
        if let Ok((batch, Ok(Ok(lines)))) = outcome {
            if batch.len() != lines.len() {
                continue;
            }
            for (raw, zh) in batch.into_iter().zip(lines) {
                if has_cjk(&zh) {
                    results.insert(raw, zh);
                }
            }
        }
    }
    results
}

pub(super) async fn fill(state: &SipState, p: &mut Edition, online: bool) {
    local_articles(state, p);
    let mut todo: Vec<String> = Vec::new();
    {
        let conn = state.subcast.db.lock();
        visit(p, |text| {
            let hit = db::tr_get(&conn, &cache_key(text))
                .ok()
                .flatten()
                .filter(|s| has_cjk(s));
            if online && hit.is_none() && !todo.iter().any(|t| t == text) {
                todo.push(text.to_owned());
            }
            hit
        });
    }
    if todo.is_empty() {
        return;
    }
    let translated = batches(todo, |texts| async move {
        translate::translate_lines(&texts, "zh-CN").await
    })
    .await;
    if translated.is_empty() {
        return;
    }
    visit(p, |text| translated.get(text).cloned());
    let conn = state.subcast.db.lock();
    if let Ok(tx) = conn.unchecked_transaction() {
        for (text, zh) in translated {
            let _ = db::tr_put(&tx, &cache_key(&text), &zh);
        }
        let _ = tx.commit();
    }
}

pub(super) fn response(state: &SipState, mut p: Edition) -> Result<Value> {
    let remaining = visit(&mut p, |_| None);
    let mut value = serde_json::to_value(overlay_live_read_state(state, p)?)?;
    value["missingTranslations"] = remaining.into();
    Ok(value)
}

pub(super) async fn cached(
    state: &SipState,
    key: &str,
    original: &str,
    mut p: Edition,
    online: bool,
) -> Result<Value> {
    fill(state, &mut p, online).await;
    if online {
        let updated = serde_json::to_string(&p)?;
        if original != updated {
            // 翻译写入不能撤销换篇，写入失败也不妨碍阅读。
            let _ = state
                .rss_db
                .lock()
                .fill_briefing_if_unchanged(key, original, &updated);
        }
    }
    response(state, p)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_state::make_test_state;
    use serde_json::json;

    fn sample() -> Edition {
        serde_json::from_value(json!({
            "date":"2000-02-02", "weekday":"周三", "issueNumber":9,"headline":"今日细品","subhead":"",
            "scannedCount":24,"newsletterCount":1,"generatedByAi":true,"profileSummary":"",
            "deepReads":[{"id":"d","title":"Deep read","sourceName":"Magazine","sourceId":"m",
                "tag":"精读","slotNote":"头条","minutes":3,"hook":"Hello world","why":"本周推荐",
                "isRead":false,"publishedTs":1}],
            "briefs":[{"id":"b","articleIds":["b","c"],"group":"工程与评测",
               "headline":"Top papers of the week","summary":"![封面](https://cdn.example.org/image/fetch/too-long",
               "sources":["Newsletter"],"mergedCount":2,"isRead":false,"publishedTs":1}],
            "hotNews":[{"id":"n","headline":"Hello world","sourceName":"Magazine","publishedTs":2}]
        })).unwrap()
    }

    #[test]
    fn replacing_a_card_tolerates_translation_but_not_changed_stories() {
        let old = sample();
        let mut latest = old.clone();
        latest.briefs[0].headline = "每周论文精选".into();
        latest.deep_reads[0].title = "今日精读".into();
        assert!(same_selection(&old, &latest));
        latest.briefs[0].article_ids.push("extra".into());
        assert!(!same_selection(&old, &latest));
        latest.briefs[0].article_ids.pop();
        latest.deep_reads[0].id = "other".into();
        assert!(!same_selection(&old, &latest));
    }

    #[test]
    fn clean_before_clipping_and_prioritize_chinese() {
        let mut a = RssArticle {
            title: "Top papers of the week".into(),
            rewrite_title: Some("Top papers of the week".into()),
            title_zh: Some("本周论文精选".into()),
            summary: "Old English abstract".into(),
            rewrite_body: Some(format!(
                "![封面](https://images.test/{})\n\n**一个** [新想法](https://example.org)，用图验证。",
                "a".repeat(800)
            )),
            ..Default::default()
        };
        let mut edited = "已精编的完整中文，不应再次截短。".to_string();
        snippet_from(&mut edited, Some(&a), 3);
        assert_eq!(edited, "已精编的完整中文，不应再次截短。");
        assert_eq!(display_title(&a), "本周论文精选");
        assert_eq!(best_snippet(&a, 12), "一个 新想法，用图验证。");
        a.rewrite_title = Some("本周新研究".into());
        assert_eq!(display_title(&a), "本周新研究");
        a.rewrite_body = Some("An English paragraph".into());
        a.translation_md = Some("![图片](url)\n已翻译的正文。".into());
        assert_eq!(best_snippet(&a, 15), "已翻译的正文。");
        assert_eq!(excerpt("![image](https://a.test/123", 50), "");
        assert_eq!(
            excerpt("信号 <a href='link'>与噪声</a>。", 30),
            "信号 与噪声 。"
        );
        assert_eq!(
            excerpt("这是链接 https://a.test/123 -- 标题", 50),
            "这是链接 -- 标题"
        );
    }

    #[test]
    fn archived_ai_issue_uses_local_chinese_and_keeps_reads_and_origins() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let state = make_test_state(dir.path());
        let issue = sample();
        let raw = serde_json::to_string(&issue)?;
        let key = "daily_briefing_v5:2000-02-02";
        {
            let mut rss = state.rss_db.lock();
            rss.upsert_articles(&[RssArticle {
                id: "b".into(),
                source_id: "newsletter".into(),
                title: "Top papers of the week".into(),
                rewrite_title: Some("Top papers of the week".into()),
                title_zh: Some("本周顶级论文".into()),
                rewrite_body: Some("![图](https://cdn.test/a.jpg)\n\n测试正文。".into()),
                ..Default::default()
            }])?;
            rss.set_kv(key, &raw)?;
            rss.mark_briefing_ids(&["b".into(), "c".into()], true)?;
        }
        {
            let db = state.subcast.db.lock();
            db::tr_put(&db, &cache_key("Hello world"), "你好，世界")?;
            db::tr_put(&db, &cache_key("Deep read"), "Deep read")?;
        }
        let show = |online| {
            state.rt.block_on(super::super::load_briefing(
                &state,
                false,
                false,
                Some(&issue.date),
                online,
            ))
        };
        let view = show(false)?;
        assert_eq!(view["missingTranslations"], 1);
        assert_eq!(view["deepReads"][0]["title"], "Deep read");
        assert_eq!(view["deepReads"][0]["hook"], "你好，世界");
        assert_eq!(view["briefs"][0]["headline"], "本周顶级论文");
        assert_eq!(view["briefs"][0]["headlineOrig"], "Top papers of the week");
        assert_eq!(view["briefs"][0]["summary"], "测试正文。");
        assert_eq!(view["briefs"][0]["isRead"], true);
        assert_eq!(view["hotNews"][0]["headline"], "你好，世界");
        assert_eq!(state.rss_read().get_kv(key).as_deref(), Some(raw.as_str()));
        db::tr_put(
            &state.subcast.db.lock(),
            &cache_key("Deep read"),
            "一篇精读",
        )?;
        let fixed = show(true)?;
        assert_eq!(fixed["missingTranslations"], 0);
        assert_eq!(fixed["deepReads"][0]["titleOrig"], "Deep read");
        let saved = state.rss_read().get_kv(key).unwrap();
        assert!(saved.contains("一篇精读"));
        assert!(!saved.contains("cdn.example.org"));
        assert_eq!(fixed, show(false)?);
        // 原版已被替换时，旧请求只能改善译文缓存，不能覆盖当期。
        state.rss_db.lock().set_kv(key, "new")?;
        let _ = state
            .rt
            .block_on(cached(&state, key, &raw, issue.clone(), true))?;
        assert_eq!(state.rss_read().get_kv(key).as_deref(), Some("new"));
        Ok(())
    }

    #[tokio::test]
    async fn mismatched_or_failed_batch_cannot_discard_neighbors_or_shift_items() {
        let input = (0..33).map(|i| format!("line{i}")).collect();
        let out = batches(input, |texts| async move {
            if texts[0] == "line10" {
                anyhow::bail!("offline");
            }
            if texts[0] == "line20" {
                return Ok(vec!["数量不匹配".into()]);
            }
            if texts[0] == "line0" {
                tokio::time::sleep(Duration::from_millis(15)).await;
            }
            Ok(texts
                .iter()
                .map(|s| {
                    if s == "line2" {
                        s.clone()
                    } else {
                        format!("译文{s}")
                    }
                })
                .collect())
        })
        .await;
        assert_eq!(out.len(), 12);
        assert_eq!(out["line9"], "译文line9");
        assert_eq!(out["line32"], "译文line32");
        assert!(
            ["line2", "line10", "line20"]
                .iter()
                .all(|s| !out.contains_key(*s))
        );
    }
}
