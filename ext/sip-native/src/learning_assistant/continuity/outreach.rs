//! [INPUT]: 已通过安静时段和额度检查的心跳、带日期的本机材料、最近一次尝试。
//! [OUTPUT]: 生成可放弃的短聊请求。过滤复述、行动臆测、作品归属错误与命令。提交前重查原记录。
//! [POS]: 每个书库共享冷却时间。只保存尝试日期和摘要值，不缓存私密材料或模型推断。
//! [PROTOCOL]: Update this header on change, then check AGENTS.md
use super::super::{AssistantConfig, AssistantRequest, load_config, save_config};
use super::{AssistantMessage, Kind, SipState, Trace, clean, context, matching, timeline};
use chrono::{DateTime, Local};
use regex::Regex;
use sha2::{Digest, Sha256};
use std::sync::LazyLock;

const MINUTE: i64 = 60_000;

pub(in super::super) fn ready(
    cfg: &AssistantConfig,
    messages: &[AssistantMessage],
    now: &DateTime<Local>,
) -> bool {
    let elapsed = |at| now.timestamp_millis().saturating_sub(at);
    cfg.learning_history_enabled
        && cfg.unread_proactive_streak == 0
        && elapsed(cfg.last_learning_nudge_at) >= 72 * 60 * MINUTE
        && !messages.iter().any(|m| {
            m.unread
                || elapsed(m.created_at)
                    < if m
                        .kind
                        .as_deref()
                        .is_some_and(|s| s.starts_with("heartbeat_"))
                    {
                        120 * MINUTE
                    } else {
                        15 * MINUTE
                    }
        })
        && !messages
            .iter()
            .rev()
            .filter(|m| m.role == "user")
            .take(3)
            .any(|m| matching::refuses(&m.content))
}

pub(in super::super) struct Plan {
    key: String,
    rows: Vec<Trace>,
    pub prompt: String,
}

pub(super) fn sensitive(text: &str) -> bool {
    static HUSH: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(concat!(
        r"(?i)身份[证證]|住址|手机号|手机号码|银行卡|賬號|[账帳]号|病历|病歷|确诊|確診|抑郁|憂鬱|自杀|自殺|",
        r"私密|不要记录|不要記錄|保密|离婚|離婚|\b(?:diagnosis|suicide|self.harm|depression|divorce|private|confidential|passport)\b|",
        r"秘密|個人情報|診断|パスワード|(?:\d[\s-]?){10,}"
    )).unwrap()
    });
    HUSH.is_match(text)
}

fn proposal(
    state: &SipState,
    messages: &[AssistantMessage],
    now: &DateTime<Local>,
) -> Option<Plan> {
    let history = timeline(state, messages, now);
    let chosen = matching::choose(
        state,
        &history,
        &matching::Intent::outreach(),
        now.date_naive(),
    );
    if chosen.len() < 2 {
        return None;
    }
    let memory = state.rss_read().get_sip_settings().ai_memory_markdown;
    let avoid = crate::reading_preferences::memory_sections(&memory)
        .1
        .to_lowercase();
    if chosen.iter().any(|t| {
        let words = t.words().to_lowercase();
        sensitive(&words)
            || sensitive(&t.reply)
            || avoid
                .split(['\n', '、', ',', '，'])
                .map(|s| s.trim_matches(['-', ' ', '*']))
                .any(|s| s.chars().count() >= 2 && words.contains(s))
    }) {
        return None;
    }
    let mut parts = Vec::new();
    let mut already_said = Vec::new();
    let mut hash = Sha256::new();
    for t in &chosen {
        hash.update(t.origin.as_bytes());
        let line = t.line(false);
        hash.update(line.as_bytes());
        if t.kind != Kind::Talk {
            parts.push(line);
            continue;
        }
        let label = if future(t) {
            "读者提过的计划（进展未知）"
        } else {
            "读者说"
        };
        parts.push(format!("{} {label}「{}」", t.day, t.detail));
        if !t.reply.is_empty() {
            already_said.push(t.reply.clone());
        }
        if t.day.succ_opt() == Some(now.date_naive()) {
            parts.push("这句话说于昨天，其中的“明天”指今天。".into());
        }
    }
    if future(&chosen[0]) {
        parts.push(
            "只知道他有这个打算。想象它还没开始，什么话在这时对他有用？不问结果，不替他想象现场。"
                .into(),
        );
    }
    // 不把其他助理的建议当成读者的计划。
    for m in messages
        .iter()
        .rev()
        .filter(|m| m.kind.as_deref() == Some("heartbeat_nudge"))
        .take(2)
    {
        already_said.push(clean(&m.content, 150));
    }
    if !already_said.is_empty() {
        // 先放去重材料，最后给原始证据。助理的话不参与证据匹配。
        parts.insert(0,format!("以下是助理以前给的建议。只用于去重。禁止复述、引用或当成读者的话。\n<already_said>{}</already_said>\n以下才是可用的记录。",already_said.join(" … ")));
    }
    let key = format!("{:x}", hash.finalize());
    let prompt = format!(
        r#"{}

他没问你什么。读到这些，你有没有一句话，格外想在今天说给他听？
可以从一个具体的细节说起，告诉他你自己想到的那一点。你也可以反驳他，或者只问一个你真想听他回答的问题。像平常聊天，一两句就好。别报日期、列记录，别揣摩他的职业、性格或一贯做法。
只输出要发的纯文本。如果只是词语碰巧重合，先前说过，或眼下不值得打扰，就只回 [SKIP]。"#,
        context(now, parts)
    );
    Some(Plan {
        key,
        rows: chosen,
        prompt,
    })
}

pub(in super::super) fn reserve(
    state: &SipState,
    request: &AssistantRequest<'_>,
    cfg: &AssistantConfig,
    messages: &[AssistantMessage],
    now: &DateTime<Local>,
) -> Option<Plan> {
    let date = now.date_naive().to_string();
    if !ready(cfg, messages, now) || cfg.last_learning_attempt_date == date {
        return None;
    }
    let plan = proposal(state, messages, now)?;
    let _guard = request.activity.lock();
    let mut latest = load_config(&state.data_dir);
    if !request.active()
        || !ready(&latest, messages, now)
        || latest.last_learning_attempt_date == date
        || latest.last_learning_attempt_key == plan.key
    {
        return None;
    }
    // 模型也可以拒绝开口。当天不因每次心跳重试同一话题；未发送不占提醒额度。
    latest.last_learning_attempt_date = date;
    latest.last_learning_attempt_key = plan.key.clone();
    save_config(&state.data_dir, &latest).ok()?;
    Some(plan)
}

pub(in super::super) fn current(
    state: &SipState,
    cfg: &AssistantConfig,
    messages: &[AssistantMessage],
    now: &DateTime<Local>,
) -> bool {
    ready(cfg, messages, now)
        && cfg.last_learning_attempt_date == now.date_naive().to_string()
        && proposal(state, messages, now).is_some_and(|p| p.key == cfg.last_learning_attempt_key)
}

fn repeated(answer: &str, prior: &str) -> bool {
    let chars: Vec<char> = answer.chars().filter(|c| c.is_alphanumeric()).collect();
    let text: String = prior.chars().filter(|c| c.is_alphanumeric()).collect();
    if chars.is_empty() || text.is_empty() {
        return false;
    }
    let n = chars.len().min(10);
    let windows = chars.windows(n);
    let total = windows.len();
    windows
        .filter(|chunk| text.contains(&chunk.iter().collect::<String>()))
        .count()
        * 2
        >= total
}

fn future(t: &Trace) -> bool {
    static PLANNED: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(
        r"(?i)明天|后天|下[周週月个個]|计划|計劃|打算|准备去|準備去|要去|想学|想學|\b(?:tomorrow|next (?:week|month)|plan to|going to|i will)\b|明日|予定|つもり"
    ).unwrap()
    });
    t.kind == Kind::Talk && PLANNED.is_match(&t.detail)
}

fn treats_plan_as_fact(answer: &str) -> bool {
    static ASSERTION: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(
        r"(?i)(?:你|您)(?:今天|刚才|昨天|现在|已经|已經|这次|這次|当时|當時|在|正|准备的|準備的)|你[^，。！？]{0,8}(?:完了|过了|做了|去了|参加了|參加了)|\byou (?:have|already|went|did|just|finished|made)\b|しましたね|終わった"
    ).unwrap()
    });
    static CONDITIONAL: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(
        r"(?i)如果|假如|要是|倘若|原本|打算|计划|計劃|提过|提過|说过|說過|你说|你說|\bif\b|予定|もし"
    ).unwrap()
    });
    answer
        .split_inclusive(['。', '！', '？', '?', '!', '.'])
        .any(|line| ASSERTION.is_match(line) && !CONDITIONAL.is_match(line))
}

// 若一句话的具体细节只出现在助理旧答中，它既不是新发现，也不能归给读者。
fn from_old_advice(text: &str, rows: &[Trace]) -> bool {
    let plain = |s: &str| {
        s.chars()
            .filter(|c| c.is_alphanumeric())
            .collect::<String>()
            .to_lowercase()
    };
    let prior: Vec<_> = rows
        .iter()
        .filter(|t| !t.reply.is_empty())
        .map(|t| plain(&t.reply))
        .collect();
    if prior.is_empty() {
        return false;
    }
    let facts: Vec<_> = rows.iter().map(|t| plain(&t.words())).collect();
    let chars: Vec<_> = plain(text).chars().collect();
    chars.windows(7).any(|window| {
        let snippet = window.iter().collect::<String>();
        !snippet.is_ascii()
            && prior.iter().any(|s| s.contains(&snippet))
            && !facts.iter().any(|s| s.contains(&snippet))
    }) || chars.windows(24).any(|window| {
        let snippet = window.iter().collect::<String>();
        prior.iter().any(|s| s.contains(&snippet)) && !facts.iter().any(|s| s.contains(&snippet))
    })
}

impl Plan {
    pub(in super::super) fn accepts(&self, text: &str, messages: &[AssistantMessage]) -> bool {
        static INVALID: LazyLock<Regex> = LazyLock::new(|| {
            Regex::new(concat!(
            r"(?i)\bskip\b|\d{1,2}\s*(?:号|號|月|日)|\d{1,2}:\d{2}|\[sip_|://|www\.|\]\(|<[^>]+>|^#|^\{|^\[|^\s*[-*]\s|",
            r"你(?:上次|之前|那次|以前)?(?:播|主持|创作|創作|制作|製作|录制|錄製|撰写|撰寫)的(?:那|这|這|节目|節目|文章|播客)|",
            r"根据你的.{0,6}(记录|数据)|[你您].{0,10}(掌握了|读完了|听完了|聽完了|已經掌握|已经掌握|已经学会)|",
            r"you(?:'ve| have)? (?:mastered|finished|listened to the whole)|読み終え|聞き終え"
        )).unwrap()
        });
        let text = text.trim();
        let limit = if text.is_ascii() { 480 } else { 138 };
        if !(6..=limit).contains(&text.chars().count())
            || text.lines().count() > 3
            || INVALID.is_match(text)
            || from_old_advice(text, &self.rows)
            || (future(&self.rows[0]) && treats_plan_as_fact(text))
            || sensitive(text)
            || clean(text, limit).is_empty()
        {
            return false;
        }
        if self
            .rows
            .iter()
            .any(|t| t.kind == Kind::Talk && repeated(text, &t.reply))
            || messages
                .iter()
                .rev()
                .filter(|m| m.role == "assistant")
                .take(20)
                .any(|m| repeated(text, &m.content))
        {
            return false;
        }
        let said = matching::terms(text);
        // 允许跨语种保留一个明确专名，不能只有万能鼓励。
        let mut shared = matching::Terms::new();
        for t in &self.rows {
            let evidence = matching::terms(&t.words());
            shared.extend(said.intersection(&evidence).cloned());
        }
        shared.len() >= 2 || shared.iter().any(|s| s.is_ascii() && s.len() >= 7)
    }
}
