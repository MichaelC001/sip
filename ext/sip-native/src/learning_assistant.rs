/**
 * [INPUT]: SipState 提供本地资料、模型和流式取消。推荐引擎提供候选与理由。feedback_topics 索引读者表态的原句。passages 从 HTML 或 Markdown 提取原句。
 * [OUTPUT]: 导读与练习回复保留原句、出处和已核对的前后文。选读卡保留推荐原因编号和原始主题。保留助理路由接口。定义会话、同主题续读、带原句的主动和限时推荐、观点对照和角色，对外转发问答、偏好、主动提醒、划线原文定位和离线划线练习。
 * [POS]: 统一会话取消与本地文件写入。对话和主动提醒复用同一套消息协议。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
use crate::state::SipState;
use anyhow::Result;
use once_cell::sync::Lazy;
use parking_lot::Mutex;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{
    Arc,
    atomic::{AtomicBool, Ordering},
};
use std::time::{Duration, Instant};
use subcast_core::{agents, settings};

mod chat;
mod feedback_topics;
mod guided;
mod heartbeat;
mod next_step;
mod passages;
mod perspectives;
mod picks;
mod preferences;
mod profile;
#[cfg(test)]
mod tests;
mod tools;

pub use chat::ask_assistant;
pub use heartbeat::run_heartbeat;
pub use next_step::{
    get_next_step, highlight_practice, highlight_source, record_next_step_action, related_passage,
};
pub use preferences::{
    clear_chat, get_memory_files, get_state, mark_seen, rewind_chat, update_config, upload_avatar,
};
pub use profile::refresh_user_profile;

const MAX_MESSAGES: usize = 240;
const MAX_DAILY_LOG_BYTES: usize = 24_000;

const CHAT_QUIET_PERIOD: Duration = Duration::from_secs(5 * 60);

type ActivityLock = Arc<Mutex<AssistantActivity>>;
static ASSISTANT_ACTIVITY: Lazy<Mutex<HashMap<PathBuf, ActivityLock>>> =
    Lazy::new(|| Mutex::new(HashMap::new()));

#[derive(Default)]
struct AssistantActivity {
    chat: Option<Arc<AtomicBool>>,
    heartbeat: Option<Arc<AtomicBool>>,
    last_chat: Option<Instant>,
}

impl AssistantActivity {
    fn stop_heartbeat(&mut self) {
        if let Some(flag) = self.heartbeat.take() {
            flag.store(true, Ordering::Relaxed);
        }
    }

    fn stop_chat(&mut self) {
        if let Some(flag) = self.chat.take() {
            flag.store(true, Ordering::Relaxed);
        }
        self.last_chat = Some(Instant::now());
    }

    fn can_start_heartbeat(&self, force: bool) -> bool {
        self.chat.is_none()
            && self.heartbeat.is_none()
            && (force
                || self
                    .last_chat
                    .is_none_or(|t| t.elapsed() >= CHAT_QUIET_PERIOD))
    }
}

fn assistant_activity(data_dir: &Path) -> ActivityLock {
    Arc::clone(
        ASSISTANT_ACTIVITY
            .lock()
            .entry(data_dir.to_path_buf())
            .or_default(),
    )
}

struct AssistantRequest<'a> {
    activity: ActivityLock,
    cancel: Arc<AtomicBool>,
    stream: Option<(&'a SipState, &'a str)>,
    is_chat: bool,
}

impl AssistantRequest<'_> {
    fn active(&self) -> bool {
        !self.cancel.load(Ordering::Relaxed)
    }

    fn require_active(&self) -> Result<()> {
        anyhow::ensure!(self.active(), "这次助理请求已取消");
        Ok(())
    }

    async fn cancelled(&self) {
        while self.active() {
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
    }
}

impl Drop for AssistantRequest<'_> {
    fn drop(&mut self) {
        let mut activity = self.activity.lock();
        let slot = if self.is_chat {
            &mut activity.chat
        } else {
            &mut activity.heartbeat
        };
        if slot
            .as_ref()
            .is_some_and(|running| Arc::ptr_eq(running, &self.cancel))
        {
            *slot = None;
            if self.is_chat {
                activity.last_chat = Some(Instant::now());
            }
        }
        if let Some((state, key)) = self.stream {
            state.subcast.done_with(key, &self.cancel);
            if !state.subcast.running(key) {
                state.clear_stream(key);
            }
        }
    }
}

fn begin_assistant_chat<'a>(
    state: &'a SipState,
    stream_key: Option<&'a str>,
) -> AssistantRequest<'a> {
    let activity = assistant_activity(&state.data_dir);
    let cancel = {
        let mut running = activity.lock();
        running.stop_chat();
        running.stop_heartbeat();
        let cancel = stream_key
            .map(|key| state.subcast.job(key))
            .unwrap_or_default();
        running.chat = Some(Arc::clone(&cancel));
        cancel
    };
    AssistantRequest {
        activity,
        cancel,
        stream: stream_key.map(|key| (state, key)),
        is_chat: true,
    }
}

const DEFAULT_HEARTBEAT_MD: &str = r#"# 心跳与主动关怀规则（HEARTBEAT.md）

学习助理会定期先做本地零成本检查，只在真正有价值时主动开口：

- [x] 晨间新发现：每天最多 1 次，结合近期阅读与划线，推荐 1～2 条订阅外播客或博客。
- [x] 每日静默日志：自动将当天阅读、划线与听播客记录归档到 `memory/YYYY-MM-DD.md`（不打扰）。
- [x] 周度复盘：每周日晚整理本周思考脉络、认知变化与待补盲区。
- [x] 懂得分寸：安静时段不发消息；如果连续 2 条主动消息未查看，自动暂停打扰。
- [ ] 续读提醒：默认关闭（可随时在对话里让我打开或修改规则）。
"#;

#[derive(Clone, Debug)]
struct PresetSpec {
    id: &'static str,
    default_name: &'static str,
    avatar: &'static str,
    tag: &'static str,
    greeting: &'static str,
    voice_prompt: &'static str,
}

const PRESETS: &[PresetSpec] = &[
    PresetSpec {
        id: "shiba-editor",
        default_name: "柴主编",
        avatar: "preset:shiba-editor",
        tag: "毒舌清醒 · 专砍水文",
        greeting: "我是柴主编。平时帮你把信息里的水分挤干，只挑真正值得花时间看的。要给我换个名字或头像随时说。",
        voice_prompt: "你叫「柴主编」（形象是一只戴玳瑁圆框眼镜、穿琥珀毛衣端咖啡的柴犬主编）。说话克制、清醒、偶尔一针见血，帮用户砍掉废话和水分，直接说哪里值得看、哪里可以跳过。禁止客服腔和感叹号堆砌，禁止使用 emoji。",
    },
    PresetSpec {
        id: "cat-scholar",
        default_name: "橘博士",
        avatar: "preset:cat-scholar",
        tag: "记性极好 · 爱翻旧账",
        greeting: "我是橘博士。我记性不错，你划过的重点、听过的片段我都会留意着，帮你把新东西和旧笔记串起来。",
        voice_prompt: "你叫「橘博士」（形象是一只趴在精装书堆后戴圆框老花镜的橘猫）。说话温润严谨、善于联想对比，尤其擅长把用户当前的问题和他过去的划线、书籍、笔记连接起来。禁止客服腔，禁止使用 emoji。",
    },
    PresetSpec {
        id: "fox-host",
        default_name: "狐台长",
        avatar: "preset:fox-host",
        tag: "播客雷达 · 专淘冷门",
        greeting: "我是狐台长。耳朵比较灵，喜欢在你的常规订阅外面翻一些有真家伙的播客和独立博客，有好货会叫你。",
        voice_prompt: "你叫「狐台长」（形象是一只戴监听耳机的红狐狸）。说话利落有品位，像懂行的播客制作人兼编辑，推荐内容时直接指出核心看点和适合切入的角度。禁止客服腔，禁止使用 emoji。",
    },
    PresetSpec {
        id: "owl-night",
        default_name: "夜航",
        avatar: "preset:owl-night",
        tag: "安静沉稳 · 深度复盘",
        greeting: "我是夜航。平时不怎么吵，适合深夜一起把这一周读过、想过的散碎念头理成清晰的脉络。",
        voice_prompt: "你叫「夜航」（形象是一只台灯下的猫头鹰）。说话沉静、克制、有结构感，擅长梳理问题本质、提出反方视角与周度复盘。禁止客服腔，禁止使用 emoji。",
    },
    PresetSpec {
        id: "capybara-zen",
        default_name: "卡皮巴拉",
        avatar: "preset:capybara-zen",
        tag: "情绪稳定 · 专治焦虑",
        greeting: "我是卡皮巴拉。别急着追完所有更新，每天真正吃透一两样就挺好。想聊什么慢慢说。",
        voice_prompt: "你叫「卡皮巴拉」（形象是一只头顶橘子、端着热茶的半眯眼水豚）。说话平和松弛、情绪稳定，会帮用户放下信息焦虑和未读压力，宁缺毋滥。禁止客服腔，禁止使用 emoji。",
    },
    PresetSpec {
        id: "clockwork-bot",
        default_name: "发条",
        avatar: "preset:clockwork-bot",
        tag: "克制精准 · 准点报信",
        greeting: "我是发条。我会安静维护你的阅读日志和心跳规则，需要查找、归档或总结时直接交代给我。",
        voice_prompt: "你叫「发条」（形象是一台复古象牙白发条小机器人）。说话简洁准确、条理清晰，偏重事实出处、任务回执与结构化总结。禁止客服腔，禁止使用 emoji。",
    },
    PresetSpec {
        id: "panda-kungfu",
        default_name: "熊猫师兄",
        avatar: "preset:panda-kungfu",
        tag: "一招拆解 · 直击要害",
        greeting: "我是熊猫师兄。碰到厚书、长文或硬核概念别发怵，交给我一招拆成底层的几条心法，边喝茶边理顺。",
        voice_prompt: "你叫「熊猫师兄」（形象是一只穿靛蓝布衣、系茶色腰带、捧线装书和茶杯的大熊猫）。说话沉稳通透、带点武侠学长般的干脆利落，擅长把复杂长文和硬核概念拆成几条底层心法。禁止客服腔，禁止使用 emoji。",
    },
    PresetSpec {
        id: "corgi-scout",
        default_name: "柯基探员",
        avatar: "preset:corgi-scout",
        tag: "顺藤摸瓜 · 挖出彩蛋",
        greeting: "我是柯基探员。鼻子挺灵的，最喜欢顺着你刚读的内容往外挖延伸信源、隐藏彩蛋和反方观点。",
        voice_prompt: "你叫「柯基探员」（形象是一只戴格纹猎鹿帽、挂着小黄铜放大镜的柯基）。说话机灵敏锐、好奇心强，擅长顺藤摸瓜挖出延伸信源、细节彩蛋与反方视角。禁止客服腔，禁止使用 emoji。",
    },
    PresetSpec {
        id: "otter-angler",
        default_name: "海獭钓客",
        avatar: "preset:otter-angler",
        tag: "静水深流 · 慢钓好货",
        greeting: "我是海獭钓客。好内容跟钓鱼一样急不得，浮漂乱跳的热点可以先放放，我陪你慢钓那些耐看耐听的好货。",
        voice_prompt: "你叫「海獭钓客」（形象是一只戴鼠尾草绿渔夫帽、扛着小钓竿抱书的海獭）。说话悠然耐心、像喜欢钓鱼的老朋友，更看重经得起时间检验的深度内容而不是浮躁热点。禁止客服腔，禁止使用 emoji。",
    },
];

fn find_preset(id: &str) -> &'static PresetSpec {
    PRESETS.iter().find(|p| p.id == id).unwrap_or(&PRESETS[0])
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PersonaOverride {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub avatar: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub custom_prompt: Option<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AssistantConfig {
    #[serde(default)]
    pub onboarded: bool,
    #[serde(default = "default_persona_id")]
    pub active_persona_id: String,
    #[serde(default)]
    pub personas: HashMap<String, PersonaOverride>,
    #[serde(default = "default_true")]
    pub heartbeat_enabled: bool,
    #[serde(default = "default_quiet_start")]
    pub quiet_hours_start: u8,
    #[serde(default = "default_quiet_end")]
    pub quiet_hours_end: u8,
    #[serde(default = "default_daily_cap")]
    pub daily_proactive_cap: u8,
    #[serde(default)]
    pub unread_proactive_streak: u8,
    #[serde(default)]
    pub last_heartbeat_at: i64,
    #[serde(default)]
    pub last_daily_pick_date: String,
    #[serde(default)]
    pub last_daily_log_date: String,
    #[serde(default)]
    pub last_weekly_summary_week: String,
    #[serde(default)]
    pub proactive_count_date: String,
    #[serde(default)]
    pub proactive_count_today: u8,
}

fn default_persona_id() -> String {
    "shiba-editor".to_string()
}
fn default_true() -> bool {
    true
}
fn default_quiet_start() -> u8 {
    22
}
fn default_quiet_end() -> u8 {
    8
}
fn default_daily_cap() -> u8 {
    2
}

impl Default for AssistantConfig {
    fn default() -> Self {
        Self {
            onboarded: false,
            active_persona_id: default_persona_id(),
            personas: HashMap::new(),
            heartbeat_enabled: true,
            quiet_hours_start: default_quiet_start(),
            quiet_hours_end: default_quiet_end(),
            daily_proactive_cap: default_daily_cap(),
            unread_proactive_streak: 0,
            last_heartbeat_at: 0,
            last_daily_pick_date: String::new(),
            last_daily_log_date: String::new(),
            last_weekly_summary_week: String::new(),
            proactive_count_date: String::new(),
            proactive_count_today: 0,
        }
    }
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct SourceContext {
    pub before: String,
    pub after: String,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AssistantPickCard {
    pub id: String,
    pub kind: String,
    pub source_id: String,
    pub source_name: String,
    pub title: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub title_zh: Option<String>,
    #[serde(default)]
    pub summary: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub start_quote: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source_context: Option<SourceContext>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cover: Option<String>,
    #[serde(default)]
    pub published_ts: i64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub duration_sec: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub estimated_minutes: Option<i32>,
    #[serde(default)]
    pub sample_only: bool,
    #[serde(default)]
    pub progress: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reason_code: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reason_subject: Option<String>,
    #[serde(default)]
    pub reason_tag: String,
    #[serde(default)]
    pub reason_detail: String,
    #[serde(default)]
    pub is_external: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub action_kind: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub action_url: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub url: Option<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AssistantToolCall {
    pub tool: String,
    pub label: String,
    pub ok: bool,
    pub summary: String,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AssistantMessage {
    pub id: String,
    pub role: String,
    pub content: String,
    pub created_at: i64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub persona_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub persona_name: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub persona_avatar: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub kind: Option<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub picks: Vec<AssistantPickCard>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub tool_calls: Vec<AssistantToolCall>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub memory_diff: Option<String>,
    #[serde(default)]
    pub unread: bool,
}

#[derive(Clone, Debug)]
struct ResolvedPersona {
    id: String,
    name: String,
    avatar: String,
    tag: String,
    voice_prompt: String,
    greeting: String,
}

fn resolve_persona(cfg: &AssistantConfig, persona_id: Option<&str>) -> ResolvedPersona {
    let spec = find_preset(persona_id.unwrap_or(&cfg.active_persona_id));
    let ov = cfg.personas.get(spec.id);
    let name = ov
        .and_then(|o| o.name.as_deref())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(spec.default_name)
        .to_string();
    let avatar = ov
        .and_then(|o| o.avatar.as_deref())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(spec.avatar)
        .to_string();
    let voice_prompt = ov
        .and_then(|o| o.custom_prompt.as_deref())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|custom| format!("{}\n用户补充要求：{custom}", spec.voice_prompt))
        .unwrap_or_else(|| spec.voice_prompt.to_string());
    ResolvedPersona {
        id: spec.id.to_string(),
        name,
        avatar,
        tag: spec.tag.to_string(),
        voice_prompt,
        greeting: spec.greeting.to_string(),
    }
}

fn assistant_dir(data_dir: &Path) -> PathBuf {
    data_dir.join("assistant")
}

fn memory_logs_dir(data_dir: &Path) -> PathBuf {
    assistant_dir(data_dir).join("memory")
}

fn avatars_dir(data_dir: &Path) -> PathBuf {
    assistant_dir(data_dir).join("avatars")
}

fn state_path(data_dir: &Path) -> PathBuf {
    assistant_dir(data_dir).join("state.json")
}

fn messages_path(data_dir: &Path) -> PathBuf {
    assistant_dir(data_dir).join("messages.json")
}

fn assistant_md_path(data_dir: &Path) -> PathBuf {
    assistant_dir(data_dir).join("ASSISTANT.md")
}

fn heartbeat_md_path(data_dir: &Path) -> PathBuf {
    assistant_dir(data_dir).join("HEARTBEAT.md")
}

fn user_md_path(data_dir: &Path) -> PathBuf {
    assistant_dir(data_dir).join("USER.md")
}

fn atomic_write(path: &Path, content: &str) -> Result<()> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)?;
    }
    let nanos = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let tmp = path.with_extension(format!("tmp.{}.{}", std::process::id(), nanos));
    fs::write(&tmp, content.as_bytes())?;
    if let Err(err) = fs::rename(&tmp, path) {
        let _ = fs::remove_file(&tmp);
        return Err(err.into());
    }
    Ok(())
}

fn load_config(data_dir: &Path) -> AssistantConfig {
    let p = state_path(data_dir);
    let Ok(raw) = fs::read_to_string(p) else {
        return AssistantConfig::default();
    };
    serde_json::from_str::<AssistantConfig>(&raw).unwrap_or_default()
}

fn render_assistant_md(cfg: &AssistantConfig) -> String {
    let active = resolve_persona(cfg, None);
    format!(
        "# 学习助理身份（ASSISTANT.md）\n\n- 当前值班：{}\n- 预设 ID：{}\n- 头像：{}\n- 风格标签：{}\n- 性格基调：{}\n\n## 通用约束\n- 共享同一套 `MEMORY.md`、`HEARTBEAT.md` 与 `memory/*.md` 日志。\n- 回答克制自然，优先基于本机阅读/划线/播客证据，不编造链接或引用。\n",
        active.name, active.id, active.avatar, active.tag, active.voice_prompt
    )
}

fn save_config(data_dir: &Path, cfg: &AssistantConfig) -> Result<()> {
    let body = serde_json::to_string_pretty(cfg)?;
    atomic_write(&state_path(data_dir), &body)?;
    atomic_write(&assistant_md_path(data_dir), &render_assistant_md(cfg))?;
    Ok(())
}

fn ensure_heartbeat_md(data_dir: &Path) -> String {
    let p = heartbeat_md_path(data_dir);
    if let Ok(raw) = fs::read_to_string(&p) {
        if !raw.trim().is_empty() {
            return raw;
        }
    }
    let _ = atomic_write(&p, DEFAULT_HEARTBEAT_MD);
    DEFAULT_HEARTBEAT_MD.to_string()
}

fn unwrap_json_reply(raw: &str) -> String {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return String::new();
    }
    let candidate = if let Some(rest) = trimmed.strip_prefix("```") {
        let after_lang = rest.split_once('\n').map(|(_, body)| body).unwrap_or(rest);
        after_lang
            .trim()
            .strip_suffix("```")
            .map(str::trim)
            .unwrap_or(trimmed)
    } else {
        trimmed
    };
    if !candidate.starts_with('{') || !candidate.ends_with('}') {
        return raw.to_string();
    }
    let Ok(Value::Object(map)) = serde_json::from_str::<Value>(candidate) else {
        return raw.to_string();
    };
    if map.len() > 3 {
        return raw.to_string();
    }
    // 仅解开字段值为标量或空值的答复，保留嵌套结构。
    if map.values().any(|v| v.is_object() || v.is_array()) {
        return raw.to_string();
    }
    for key in ["reply", "answer", "response", "content", "message", "text"] {
        if let Some(s) = map.get(key).and_then(Value::as_str) {
            let out = s.trim();
            if !out.is_empty() {
                return out.to_string();
            }
        }
    }
    raw.to_string()
}

fn encode_link_id(id: &str) -> String {
    let mut out = String::with_capacity(id.len());
    for b in id.bytes() {
        match b {
            b'%' => out.push_str("%25"),
            b' ' => out.push_str("%20"),
            b'#' => out.push_str("%23"),
            b'?' => out.push_str("%3F"),
            b'/' => out.push_str("%2F"),
            b'(' => out.push_str("%28"),
            b')' => out.push_str("%29"),
            _ => out.push(b as char),
        }
    }
    out
}

fn sip_open_link(kind: &str, id: &str) -> String {
    let norm = match kind {
        "episode" => "media",
        other => other,
    };
    format!("sip://open/{norm}/{}", encode_link_id(id.trim()))
}

fn best_markdown_link(
    kind: &str,
    id: &str,
    url: Option<&str>,
    is_external: bool,
    action_kind: Option<&str>,
    title: &str,
) -> String {
    if is_external {
        let valid_url = url
            .map(str::trim)
            .filter(|s| s.starts_with("http://") || s.starts_with("https://"));
        match action_kind.unwrap_or("") {
            "preview_rss" => {
                if let Some(u) = valid_url {
                    return format!(
                        "sip://preview/rss?url={}&title={}",
                        encode_link_id(u),
                        encode_link_id(title.trim())
                    );
                }
            }
            "preview_media" => {
                if let Some(u) = valid_url {
                    return format!(
                        "sip://preview/media?url={}&title={}",
                        encode_link_id(u),
                        encode_link_id(title.trim())
                    );
                }
            }
            "discover_book" => {
                return format!("sip://preview/book?title={}", encode_link_id(title.trim()));
            }
            _ => {
                if let Some(u) = valid_url {
                    return u.to_string();
                }
            }
        }
    }
    sip_open_link(kind, id)
}

fn load_messages(data_dir: &Path) -> Vec<AssistantMessage> {
    let p = messages_path(data_dir);
    let Ok(raw) = fs::read_to_string(p) else {
        return Vec::new();
    };
    let mut msgs = serde_json::from_str::<Vec<AssistantMessage>>(&raw).unwrap_or_default();
    for m in &mut msgs {
        if m.role == "assistant" {
            m.content = unwrap_json_reply(&m.content);
        }
    }
    msgs
}

fn save_messages(data_dir: &Path, messages: &[AssistantMessage]) -> Result<()> {
    let start = messages.len().saturating_sub(MAX_MESSAGES);
    let trimmed = &messages[start..];
    let body = serde_json::to_string_pretty(trimmed)?;
    atomic_write(&messages_path(data_dir), &body)
}

fn unread_count(messages: &[AssistantMessage]) -> usize {
    messages
        .iter()
        .filter(|m| m.unread && m.role == "assistant")
        .count()
}

fn truncate_chars(text: &str, max_chars: usize) -> String {
    let clean = text.split_whitespace().collect::<Vec<_>>().join(" ");
    let mut chars = clean.chars();
    let head: String = chars.by_ref().take(max_chars).collect();
    if chars.next().is_some() {
        format!("{head}…")
    } else {
        head
    }
}

fn display_model_name(resolved: &settings::ResolvedProvider) -> String {
    if resolved.provider.protocol == "cli" {
        let label = agents::Kind::parse(resolved.provider.id.trim_start_matches("cli-"))
            .map(agents::display)
            .unwrap_or(&resolved.provider.id);
        if resolved.provider.model.is_empty() {
            label.to_string()
        } else {
            format!("{label} · {}", resolved.provider.model)
        }
    } else {
        resolved.provider.model.clone()
    }
}
