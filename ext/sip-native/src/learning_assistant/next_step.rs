//! [INPUT]: 本机书库、划线、生词、阅读画像与明确偏好。
//! [OUTPUT]: 为入选的文章提供完整原句。无可靠原句时给出内容预览。按本地日期解释阅读时间。转发划线原文定位。与主动划线练习共用排序和条目级反馈。文章偏好沿用读者看到的原句。用两篇共有的短语说明推荐理由。
//! [POS]: 学习助理的本地选编。通常保留已展示建议。关注或降权主题改变时重新选编。
//! [PROTOCOL]: Update this header on change, then check AGENTS.md
use super::{assistant_dir, atomic_write, load_messages, picks::collect_recently_pushed_ids};
#[path = "next_step_candidates.rs"]
mod candidates;
#[path = "highlight_practice.rs"]
mod practice;
use crate::ambient_brain::strip_markup_and_urls;
use crate::reading_preferences::{effective_events, normalize_ts_ms};
use crate::reading_profile::ReadingProfile;
use crate::recommend_terms::{cosine_sim, tokenize, tokenize_with_concepts};
use crate::rss_db::{BehaviorEvent, RssArticle};
use crate::state::SipState;
use anyhow::{Result, anyhow};
use candidates::{add_article, add_media, add_vocab, non_empty};
use parking_lot::Mutex;
pub use practice::{highlight_practice, highlight_source};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AssistantNextStep {
    pub key: String,
    pub mode: String,
    /// "due_vocab" | "highlight_review" | "unfinished_media" | "unfinished_book" | "recent_clipping" | "saved_unread" | "recent_highlight_match"
    pub signal_kind: String,
    pub target_kind: String,
    pub target_id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub revisit_kind: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub revisit_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub revisit_timestamp_sec: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub source_excerpt: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub start_quote: Option<String>,
    pub source_id: String,
    pub source_name: String,
    pub title: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub title_zh: Option<String>,
    pub reason_code: String,
    pub reason_count: i64,
    pub reason_days_ago: i64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reason_detail: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub recall_prompt: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub recall_answer: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub recall_answer_zh: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub recall_note: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub url: Option<String>,
    pub progress: f64,
    pub timestamp: i64,
}

impl AssistantNextStep {
    fn new(signal: &str, kind: &str, id: &str, title: &str, at: i64, now: i64) -> Self {
        Self {
            key: format!("{kind}:{id}"),
            mode: if matches!(kind, "vocab" | "highlight") {
                "review"
            } else {
                "read"
            }
            .into(),
            signal_kind: signal.into(),
            target_kind: kind.into(),
            target_id: id.into(),
            revisit_kind: Some(kind.into()),
            revisit_id: Some(id.into()),
            title: title.into(),
            reason_code: signal.into(),
            reason_days_ago: calendar_days_ago(now, at),
            timestamp: at,
            ..Self::default()
        }
    }
}

const HOUR: i64 = 3_600_000;
const DAY: i64 = 24 * HOUR;
const HOLD: i64 = 8 * HOUR;
static NEXT_STEP_STATE: Mutex<()> = Mutex::new(());

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ShownStep {
    key: String,
    signal: String,
    timestamp: i64,
}

#[derive(Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct NextStepState {
    #[serde(default)]
    snoozed_until: HashMap<String, i64>,
    #[serde(default)]
    dismissed_keys: HashSet<String>,
    #[serde(default)]
    shown: Vec<ShownStep>,
}

impl NextStepState {
    fn suppresses(&self, key: &str) -> bool {
        let blocked =
            |k: &str| self.dismissed_keys.contains(k) || self.snoozed_until.contains_key(k);
        blocked(key)
            || key
                .strip_prefix("article:")
                .is_some_and(|id| blocked(&format!("clipping:{id}")))
    }

    fn remember(&mut self, step: &AssistantNextStep, now: i64) -> bool {
        if self
            .shown
            .last()
            .is_some_and(|old| old.key == step.key && now - old.timestamp < HOLD)
        {
            return false;
        }
        self.shown.retain(|old| old.key != step.key);
        self.shown.push(ShownStep {
            key: step.key.clone(),
            signal: step.signal_kind.clone(),
            timestamp: now,
        });
        if self.shown.len() > 64 {
            self.shown.remove(0);
        }
        true
    }
}

fn next_step_state_path(data_dir: &Path) -> PathBuf {
    assistant_dir(data_dir).join("next_step_state.json")
}

fn load_next_step_state(data_dir: &Path, now: i64) -> NextStepState {
    let mut state: NextStepState = fs::read_to_string(next_step_state_path(data_dir))
        .ok()
        .and_then(|raw| serde_json::from_str(&raw).ok())
        .unwrap_or_default();
    state.snoozed_until.retain(|_, until| *until > now);
    state
        .shown
        .retain(|step| (0..4 * DAY).contains(&now.saturating_sub(step.timestamp)));
    // 旧版误把「少看这类」存成永久屏蔽来源。读取时仅保留条目级选择。
    state
}

fn save_next_step_state(data_dir: &Path, state: &NextStepState) -> Result<()> {
    atomic_write(
        &next_step_state_path(data_dir),
        &serde_json::to_string_pretty(state)?,
    )
}

// -- 主题变化后取消旧排序的八小时保留。保留此前轮换记录、稍后提醒和明确拒绝。 --
pub(super) fn release_topic_hold(data_dir: &Path) -> Result<()> {
    let _guard = NEXT_STEP_STATE.lock();
    let now = chrono::Utc::now().timestamp_millis();
    let mut preferences = load_next_step_state(data_dir, now);
    let before = preferences.shown.len();
    preferences
        .shown
        .retain(|step| now - step.timestamp >= HOLD);
    if preferences.shown.len() != before {
        save_next_step_state(data_dir, &preferences)?;
    }
    Ok(())
}

// “昨天”取本地日历。复习间隔和排序仍按实际经过的时间计算。
fn calendar_days_ago(now: i64, then: i64) -> i64 {
    if then <= 0 || then >= now {
        return 0;
    }
    let day = |ts| {
        chrono::DateTime::from_timestamp_millis(ts)
            .map(|at| at.with_timezone(&chrono::Local).date_naive())
    };
    day(now)
        .zip(day(then))
        .map(|(today, date)| (today - date).num_days().max(0))
        .unwrap_or(0)
}

fn days_elapsed(now: i64, then: i64) -> i64 {
    if then <= 0 {
        0
    } else {
        now.saturating_sub(then).max(0) / DAY
    }
}

fn recency(now: i64, then: i64) -> f64 {
    if then <= 0 {
        return 0.0;
    }
    10.0 / (1.0 + days_elapsed(now, then) as f64 / 4.0)
}

fn web_url(raw: &str) -> Option<String> {
    let raw = raw.trim();
    let (scheme, _) = raw.split_once("://")?;
    let url = reqwest::Url::parse(raw).ok()?;
    (matches!(url.scheme(), "http" | "https")
        && url.scheme().eq_ignore_ascii_case(scheme)
        && url.host_str().is_some()
        && url.username().is_empty()
        && url.password().is_none())
    .then(|| raw.to_string())
}

// 只使用真实阅读、划线和显式偏好。仅打开、快速切走或暂时降低来源权重不构成主题兴趣。
fn recent_interest(
    events: &[BehaviorEvent],
    titles: &HashMap<String, (String, String)>,
    now: i64,
) -> HashMap<String, f64> {
    let mut interest = HashMap::new();
    for event in effective_events(events)
        .into_iter()
        .filter(|e| {
            matches!(
                e.event_type.as_str(),
                "complete" | "highlight" | "more_like"
            ) || (e.event_type == "dwell" && e.value >= 30.0)
        })
        .take(60)
    {
        // 显式反馈保留读者看到的原句，避免同名专栏的不同主题混在一起。
        let evidence = if event.event_type == "more_like" && !event.meta_text.trim().is_empty() {
            event.meta_text.as_str()
        } else {
            titles
                .get(&event.item_id)
                .map(|(_, title)| title.as_str())
                .unwrap_or(&event.meta_text)
        };
        let weight = recency(now, normalize_ts_ms(event.created_at)) / 10.0;
        for (term, count) in tokenize(evidence) {
            *interest.entry(term).or_default() += count * weight;
        }
    }
    interest
}

fn strongest_overlap(
    tokens: &HashMap<String, f64>,
    target: &HashMap<String, f64>,
) -> Option<String> {
    tokens
        .iter()
        .filter_map(|(term, freq)| target.get(term).map(|weight| (term, freq * weight)))
        .max_by(|a, b| a.1.total_cmp(&b.1).then_with(|| b.0.cmp(a.0)))
        .map(|(term, _)| term.clone())
}

struct Ranking<'a> {
    now: i64,
    preferences: &'a NextStepState,
    profile: ReadingProfile,
    recent: HashMap<String, f64>,
    pushed: HashSet<String>,
    ranked: Vec<(f64, AssistantNextStep)>,
}

impl Ranking<'_> {
    fn add(&mut self, mut step: AssistantNextStep, mut score: f64, evidence: &str) {
        if self.preferences.suppresses(&step.key)
            || self.profile.excludes(&step.target_kind, &step.target_id)
            || self.profile.muted_sources.contains(&step.source_id)
            || self.pushed.contains(&step.target_id)
        {
            return;
        }

        if !evidence.is_empty() {
            let literal = tokenize(evidence);
            let profile_match = self.profile.match_topic(&step.target_id, &literal);
            let recent = cosine_sim(&literal, &self.recent);
            let overall = cosine_sim(
                &tokenize_with_concepts(evidence),
                &self.profile.user_profile,
            );
            let recent_topic = (recent >= 0.16)
                .then(|| strongest_overlap(&literal, &self.recent))
                .flatten()
                .or_else(|| {
                    (profile_match.memory >= 0.2)
                        .then(|| strongest_overlap(&literal, &self.profile.memory_pos_vec))
                        .flatten()
                })
                .or_else(|| {
                    (overall >= 0.16 || profile_match.liked)
                        .then(|| strongest_overlap(&literal, &self.profile.user_profile))
                        .flatten()
                });
            if step.signal_kind == "recent_highlight_match"
                && ((recent_topic.is_none() && profile_match.saved_title.is_none())
                    || profile_match.factor < 0.9)
            {
                return;
            }
            score +=
                (recent * 20.0 + overall * 12.0) * if step.mode == "review" { 0.35 } else { 1.0 };
            score *= profile_match.factor;
            if step.target_kind == "article" {
                if let Some(title) = profile_match.saved_title {
                    step.reason_code = "related_saved".into();
                    step.reason_detail = Some(title.to_string());
                } else if let Some(topic) = recent_topic {
                    step.reason_code = "recent_learning_topic".into();
                    step.reason_detail = Some(topic);
                }
            }
        }
        self.ranked.push((score, step));
    }

    fn choose(self) -> Option<AssistantNextStep> {
        let last = self.preferences.shown.last();
        if let Some(last) = last.filter(|last| self.now - last.timestamp < HOLD)
            && let Some((_, step)) = self.ranked.iter().find(|(_, step)| step.key == last.key)
        {
            return Some(step.clone());
        }

        self.ranked
            .into_iter()
            .map(|(score, step)| {
                let item_penalty = self
                    .preferences
                    .shown
                    .iter()
                    .find(|shown| shown.key == step.key)
                    .map_or(0.0, |shown| {
                        34.0 / (1.0 + (self.now - shown.timestamp) as f64 / DAY as f64)
                    });
                let kind_penalty = if last.is_some_and(|last| {
                    last.signal == step.signal_kind && self.now - last.timestamp < 2 * DAY
                }) {
                    8.0
                } else {
                    0.0
                };
                (score - item_penalty - kind_penalty, step)
            })
            .max_by(|a, b| {
                a.0.total_cmp(&b.0)
                    .then_with(|| a.1.timestamp.cmp(&b.1.timestamp))
                    .then_with(|| b.1.key.cmp(&a.1.key))
            })
            .map(|(_, step)| step)
    }
}

fn explain_article_topic(step: &mut AssistantNextStep, topics: &str, events: &[BehaviorEvent]) {
    if step.reason_code != "recent_learning_topic" {
        return;
    }
    // 用户自己写下的主题优先。找不到共同短语时，沿用排序阶段的阅读线索。
    let excerpt = [step.start_quote.as_deref(), step.source_excerpt.as_deref()]
        .into_iter()
        .flatten()
        .collect::<Vec<_>>()
        .join("\n");
    if let Some(topic) =
        super::profile::matching_topic(topics, &step.title, step.title_zh.as_deref(), &excerpt)
    {
        step.reason_detail = Some(topic.to_string());
        return;
    }
    let Some(quote) = step.start_quote.as_deref() else {
        return;
    };
    let liked = effective_events(events)
        .into_iter()
        .filter(|event| {
            event.event_type == "more_like"
                && event.item_kind == "article"
                && event.item_id != step.target_id
        })
        .map(|event| event.meta_text.as_str());
    if let Some(phrase) = super::passages::shared_topic(quote, liked) {
        step.reason_code = "liked_passage".into();
        step.reason_detail = Some(phrase.to_string());
    }
}

fn select_next_step(
    state: &SipState,
    now: i64,
    preferences: &NextStepState,
) -> Option<AssistantNextStep> {
    let books = state.book_db.lock().list_books().unwrap_or_default();
    let profile = ReadingProfile::load(state, &books, now);
    let (highlights, clips, bookmarks, unread, events, titles, clip_times, save_times) = {
        let db = state.rss_read();
        let highlights = db.list_highlights_limit(120).unwrap_or_default();
        let clips = db
            .list_articles(Some("obsidian"), None, None, None, false, true, None, 50)
            .unwrap_or_default();
        let bookmarks = db
            .list_articles(None, None, None, None, true, true, None, 40)
            .unwrap_or_default();
        let unread = if profile.signal_count > 0 {
            db.list_articles(Some("all"), None, None, None, false, true, None, 70)
                .unwrap_or_default()
        } else {
            Vec::new()
        };
        let events = db.list_recent_behavior_events(30, 250).unwrap_or_default();
        let ids = highlights
            .iter()
            .map(|h| h.source_id.as_str())
            .chain(
                events
                    .iter()
                    .filter(|e| e.item_kind == "article")
                    .map(|e| e.item_id.as_str()),
            )
            .collect::<Vec<_>>();
        let titles = db.recommendation_articles(&ids).unwrap_or_default();
        let times = |statement: &str, articles: &[RssArticle]| -> HashMap<String, i64> {
            let Ok(mut query) = db.conn().prepare_cached(statement) else {
                return HashMap::new();
            };
            articles
                .iter()
                .filter_map(|article| {
                    query
                        .query_row([&article.id], |row| row.get(0))
                        .ok()
                        .map(|at| (article.id.clone(), at))
                })
                .collect()
        };
        let clip_times = times(
            "SELECT COALESCE(NULLIF(published_ts, 0), fetched_at) FROM articles WHERE id=?1",
            &clips,
        );
        let save_times = times(
            "SELECT saved_at FROM bookmarks WHERE article_id=?1",
            &bookmarks,
        );
        (
            highlights, clips, bookmarks, unread, events, titles, clip_times, save_times,
        )
    };
    let messages = load_messages(&state.data_dir);
    let mut rank = Ranking {
        now,
        preferences,
        profile,
        recent: recent_interest(&events, &titles, now),
        pushed: collect_recently_pushed_ids(&messages),
        ranked: Vec::new(),
    };
    add_vocab(state, &mut rank);
    add_media(state, &mut rank);
    for book in &books {
        if book.status == "finished"
            || !(0.02..0.95).contains(&book.progress_fraction)
            || book.last_read_at <= 0
        {
            continue;
        }
        let at = normalize_ts_ms(book.last_read_at);
        let mut step =
            AssistantNextStep::new("unfinished_book", "book", &book.id, &book.title, at, now);
        step.source_id = format!("book:{}", book.id);
        step.source_name = book.author.clone();
        step.reason_detail = non_empty(&book.current_chapter);
        step.progress = book.progress_fraction;
        step.reason_count = (step.progress * 100.0).round() as i64;
        rank.add(
            step,
            75.0 + recency(now, at),
            &format!("{} {}", book.title, book.current_chapter),
        );
    }
    practice::add_highlights(
        state,
        &mut rank,
        &highlights,
        &titles,
        practice::Review::Daily(&books),
    );
    let mut seen = HashSet::new();
    for article in clips.into_iter().chain(bookmarks).chain(unread) {
        if !article.is_read && seen.insert(article.id.clone()) {
            add_article(&mut rank, article, &clip_times, &save_times);
        }
    }
    let mut step = rank.choose()?;
    if step.target_kind == "article" {
        let topics = super::profile::preferred_topics(state);
        // 只解析排在第一的未读文章。推荐摘要不一定逐字出现在正文中。
        let article = state.rss_read().get_article(&step.target_id).ok().flatten();
        if let Some(article) = article.as_ref() {
            step.start_quote = super::passages::starting_quote(article, &topics);
        }
        explain_article_topic(&mut step, &topics, &events);
        if let Some(article) = article {
            if step.start_quote.is_some() {
                step.source_excerpt = None;
            } else if step.source_excerpt.is_none() {
                step.source_excerpt = article
                    .content_html
                    .as_deref()
                    .and_then(|body| non_empty(&strip_markup_and_urls(body, 180)));
            }
        }
        if let Some(text) = step.source_excerpt.as_mut()
            && text.chars().count() == 180
            && !text.ends_with(['。', '！', '？', '!', '?', '.', '…'])
        {
            if let Some((end, mark)) = text
                .char_indices()
                .rev()
                .find(|(_, c)| matches!(c, '。' | '！' | '？' | '!' | '?'))
                && text[..end].chars().count() >= 30
            {
                text.truncate(end + mark.len_utf8());
            } else {
                text.push('…');
            }
        }
    }
    Some(step)
}

pub(super) fn compute_next_step(state: &SipState, now: i64) -> Option<AssistantNextStep> {
    select_next_step(state, now, &load_next_step_state(&state.data_dir, now))
}

fn emit_next_step(
    state: &SipState,
    now: i64,
    preferences: &mut NextStepState,
    record: bool,
) -> Result<Value> {
    let step = select_next_step(state, now, preferences);
    if record
        && let Some(step) = &step
        && preferences.remember(step, now)
    {
        save_next_step_state(&state.data_dir, preferences)?;
    }
    Ok(json!({ "ok": true, "nextStep": step }))
}

pub fn get_next_step(state: &SipState) -> Result<Value> {
    let _guard = NEXT_STEP_STATE.lock();
    let now = chrono::Utc::now().timestamp_millis();
    emit_next_step(
        state,
        now,
        &mut load_next_step_state(&state.data_dir, now),
        true,
    )
}

pub fn record_next_step_action(state: &SipState, payload: &Value) -> Result<Value> {
    let _guard = NEXT_STEP_STATE.lock();
    let now = chrono::Utc::now().timestamp_millis();
    let value = |field: &str| {
        payload
            .get(field)
            .and_then(Value::as_str)
            .unwrap_or("")
            .trim()
    };
    let action = value("action");
    let raw_key = value("key");
    let (kind, id) = raw_key
        .split_once(':')
        .filter(|(_, id)| !id.is_empty())
        .ok_or_else(|| anyhow!("缺少内容编号"))?;
    let kind = if kind == "clipping" { "article" } else { kind };
    if !matches!(kind, "article" | "media" | "book" | "highlight" | "vocab") {
        return Err(anyhow!("无法识别此学习内容"));
    }
    let key = format!("{kind}:{id}");
    let mut preferences = load_next_step_state(&state.data_dir, now);
    let delay = match action {
        "snooze" => {
            payload
                .get("snoozeHours")
                .and_then(Value::as_i64)
                .unwrap_or(24)
                .clamp(1, 24 * 30)
                * HOUR
        }
        "skip" => 7 * DAY,
        "recalled" => 4 * DAY,
        "open" => 12 * HOUR,
        "not_interested" => {
            preferences.dismissed_keys.insert(key.clone());
            0
        }
        "more_like" => {
            preferences.dismissed_keys.remove(&key);
            if kind == "article" {
                preferences.dismissed_keys.remove(&format!("clipping:{id}"));
            }
            0
        }
        _ => return Err(anyhow!("不支持的操作：{action}")),
    };
    if delay > 0 {
        preferences.snoozed_until.insert(key, now + delay);
    }
    if matches!(action, "more_like" | "not_interested") {
        let text = if kind == "highlight" {
            state
                .rss_read()
                .get_highlight(id)?
                .map(|h| format!("{} {} {}", h.source_title, h.quote_orig, h.note))
        } else if kind == "article" && !value("startQuote").is_empty() {
            Some(format!(
                "{} {}",
                value("title"),
                value("startQuote")
                    .chars()
                    .take(super::passages::MAX_QUOTE_CHARS)
                    .collect::<String>()
            ))
        } else {
            None
        };
        crate::recommender::record_event(
            state,
            id,
            kind,
            value("sourceId"),
            action,
            1.0,
            text.as_deref().unwrap_or_else(|| value("title")),
        )?;
    }
    save_next_step_state(&state.data_dir, &preferences)?;
    emit_next_step(state, now, &mut preferences, action != "more_like")
}

#[cfg(test)]
#[path = "next_step_tests.rs"]
mod tests;
