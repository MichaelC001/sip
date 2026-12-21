/**
 * [INPUT]: desktop_files 转换本机路径与 file URL。depends on http_client::client, knowledge::lookup_local_dict, state::SipState, parking_lot::RwLock, serde_json
 * [OUTPUT]: exports lookup_word(), lookup_batch(), fetch_audio(), and fetch_sfx() backed by https://words.qiaomu.ai with persistent local disk cache
 * [POS]: Rich-media vocabulary enrichment layer (illustrations, thumbnails, UK/US/example audio, UI sfx, collocations, usage tips) for WordCard, VocabView, VocabDetailDialog, and VocabSpellingStage
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
use crate::{http_client, knowledge, state::SipState};
use anyhow::{anyhow, bail, Result};
use parking_lot::RwLock;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, OnceLock};
use std::time::{Duration, SystemTime};

const ATLAS_BASE_URL: &str = "https://words.qiaomu.ai";
const INDEX_REFRESH_TTL: Duration = Duration::from_secs(7 * 24 * 3600);

const MEDIA_IMG: u32 = 1;
const MEDIA_UK: u32 = 2;
const MEDIA_US: u32 = 4;
const MEDIA_EX: u32 = 8;
const MEDIA_EX2: u32 = 16;

#[derive(Clone, Debug)]
struct IndexRow {
    id: String,
    word: String,
    zh: String,
    ipa: String,
    cefr: String,
    topic: String,
    topic_zh: String,
    media: u32,
    chunk: usize,
    slot: usize,
}

struct AtlasIndex {
    by_key: HashMap<String, IndexRow>,
}

static INDEX_CACHE: OnceLock<RwLock<Option<Arc<AtlasIndex>>>> = OnceLock::new();

fn index_lock() -> &'static RwLock<Option<Arc<AtlasIndex>>> {
    INDEX_CACHE.get_or_init(|| RwLock::new(None))
}

fn cache_root(state: &SipState) -> PathBuf {
    state.data_dir.join("word-atlas-cache")
}

fn is_valid_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 80
        && id
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
}

fn normalize_key(raw: &str) -> String {
    let trimmed = raw
        .trim()
        .to_lowercase()
        .replace(['’', '‘'], "'");
    trimmed
        .trim_matches(|c: char| !c.is_ascii_alphanumeric() && c != '-' && c != '\'')
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
}

fn atomic_write(path: &Path, bytes: &[u8]) -> Result<()> {
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent)?;
    }
    let tmp = path.with_extension(format!(
        "{}.{}.tmp",
        path.extension().and_then(|s| s.to_str()).unwrap_or("bin"),
        std::process::id()
    ));
    std::fs::write(&tmp, bytes)?;
    std::fs::rename(&tmp, path)?;
    Ok(())
}

fn parse_index(raw: &[u8]) -> Result<AtlasIndex> {
    let root: Value = serde_json::from_slice(raw)?;
    let chunk_size = root
        .get("chunk")
        .and_then(Value::as_u64)
        .unwrap_or(100)
        .max(1) as usize;

    let cefrs: Vec<String> = root
        .get("cefr")
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .map(|v| v.as_str().unwrap_or("").to_string())
                .collect()
        })
        .unwrap_or_default();

    let topics: Vec<(String, String)> = root
        .get("topics")
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .map(|v| {
                    let pair = v.as_array();
                    let en = pair
                        .and_then(|p| p.first())
                        .and_then(Value::as_str)
                        .unwrap_or("")
                        .to_string();
                    let zh = pair
                        .and_then(|p| p.get(1))
                        .and_then(Value::as_str)
                        .unwrap_or("")
                        .to_string();
                    (en, zh)
                })
                .collect()
        })
        .unwrap_or_default();

    let words = root
        .get("words")
        .and_then(Value::as_array)
        .ok_or_else(|| anyhow!("word-atlas index 缺少 words 数组"))?;

    let mut by_key = HashMap::with_capacity(words.len() * 2);
    for (idx, item) in words.iter().enumerate() {
        let Some(arr) = item.as_array() else {
            continue;
        };
        let id = arr.first().and_then(Value::as_str).unwrap_or("").to_string();
        let word = arr.get(1).and_then(Value::as_str).unwrap_or("").to_string();
        if id.is_empty() || word.is_empty() {
            continue;
        }
        let zh = arr.get(2).and_then(Value::as_str).unwrap_or("").to_string();
        let ipa = arr.get(3).and_then(Value::as_str).unwrap_or("").to_string();
        let cefr_idx = arr.get(4).and_then(Value::as_u64).unwrap_or(0) as usize;
        let topic_idx = arr.get(5).and_then(Value::as_u64).unwrap_or(0) as usize;
        let media = arr.get(6).and_then(Value::as_u64).unwrap_or(0) as u32;

        let cefr = cefrs.get(cefr_idx).cloned().unwrap_or_default();
        let (topic, topic_zh) = topics
            .get(topic_idx)
            .cloned()
            .unwrap_or_else(|| (String::new(), String::new()));

        let row = IndexRow {
            id: id.clone(),
            word: word.clone(),
            zh,
            ipa,
            cefr,
            topic,
            topic_zh,
            media,
            chunk: idx / chunk_size,
            slot: idx % chunk_size,
        };
        let norm_word = normalize_key(&word);
        by_key.entry(id).or_insert_with(|| row.clone());
        if !norm_word.is_empty() {
            by_key.entry(norm_word).or_insert(row);
        }
    }

    Ok(AtlasIndex { by_key })
}

async fn download_bytes(url: &str) -> Result<Vec<u8>> {
    let resp = http_client::client()
        .get(url)
        .timeout(Duration::from_secs(12))
        .send()
        .await?;
    if !resp.status().is_success() {
        bail!("HTTP {} for {}", resp.status().as_u16(), url);
    }
    Ok(resp.bytes().await?.to_vec())
}

async fn ensure_cached_file(path: &Path, url: &str, max_age: Option<Duration>) -> Result<PathBuf> {
    if path.is_file() {
        let fresh = match max_age {
            None => true,
            Some(ttl) => path
                .metadata()
                .ok()
                .and_then(|m| m.modified().ok())
                .and_then(|t| SystemTime::now().duration_since(t).ok())
                .is_some_and(|age| age < ttl),
        };
        if fresh && path.metadata().is_ok_and(|m| m.len() > 0) {
            return Ok(path.to_path_buf());
        }
    }
    match download_bytes(url).await {
        Ok(bytes) if !bytes.is_empty() => {
            atomic_write(path, &bytes)?;
            Ok(path.to_path_buf())
        }
        Ok(_) => bail!("empty response for {url}"),
        Err(err) => {
            if path.is_file() && path.metadata().is_ok_and(|m| m.len() > 0) {
                Ok(path.to_path_buf())
            } else {
                Err(err)
            }
        }
    }
}

async fn load_index(state: &SipState) -> Result<Arc<AtlasIndex>> {
    if let Some(existing) = index_lock().read().clone() {
        return Ok(existing);
    }
    let idx_path = cache_root(state).join("index.json");
    let url = format!("{ATLAS_BASE_URL}/atlas/index.json");
    let path = ensure_cached_file(&idx_path, &url, Some(INDEX_REFRESH_TTL)).await?;
    let bytes = std::fs::read(&path)?;
    let parsed = Arc::new(parse_index(&bytes)?);
    *index_lock().write() = Some(parsed.clone());
    Ok(parsed)
}

fn find_row(state: &SipState, index: &AtlasIndex, raw_word: &str) -> Option<IndexRow> {
    let norm = normalize_key(raw_word);
    if norm.is_empty() {
        return None;
    }
    let mut candidates = vec![norm.clone(), norm.replace(' ', "-")];
    if let Some(base) = norm.strip_suffix("'s") {
        candidates.push(base.to_string());
    }
    if let Some(entry) = knowledge::lookup_local_dict(state, &norm) {
        let lemma = normalize_key(&entry.lemma);
        if !lemma.is_empty() {
            candidates.push(lemma.clone());
            candidates.push(lemma.replace(' ', "-"));
        }
    }
    for key in candidates {
        if let Some(row) = index.by_key.get(&key) {
            return Some(row.clone());
        }
    }
    None
}

async fn load_entry_detail(state: &SipState, chunk: usize, slot: usize) -> Option<Value> {
    let path = cache_root(state)
        .join("entries")
        .join(format!("{chunk}.json"));
    let url = format!("{ATLAS_BASE_URL}/atlas/entries/{chunk}.json");
    let cached = ensure_cached_file(&path, &url, None).await.ok()?;
    let bytes = std::fs::read(&cached).ok()?;
    let arr: Value = serde_json::from_slice(&bytes).ok()?;
    arr.as_array().and_then(|items| items.get(slot)).cloned()
}

async fn ensure_image(state: &SipState, id: &str) -> Option<String> {
    if !is_valid_id(id) {
        return None;
    }
    let path = cache_root(state).join("img").join(format!("{id}.webp"));
    let url = format!("{ATLAS_BASE_URL}/atlas/img/{id}.webp");
    let cached = ensure_cached_file(&path, &url, None).await.ok()?;
    Some(crate::desktop_files::file_url(&cached))
}

pub async fn lookup_word(state: &SipState, raw_word: &str) -> Result<Value> {
    let clean = raw_word.trim();
    if clean.is_empty() {
        return Ok(json!({ "found": false }));
    }
    let index = match load_index(state).await {
        Ok(idx) => idx,
        Err(_) => return Ok(json!({ "found": false })),
    };
    let Some(row) = find_row(state, &index, clean) else {
        return Ok(json!({ "found": false }));
    };

    let want_img = (row.media & MEDIA_IMG) != 0;
    let (detail, image_path) = tokio::join!(
        load_entry_detail(state, row.chunk, row.slot),
        async {
            if want_img {
                ensure_image(state, &row.id).await
            } else {
                None
            }
        }
    );

    let uk = detail
        .as_ref()
        .and_then(|d| d.get("uk"))
        .and_then(Value::as_str)
        .unwrap_or(&row.ipa);
    let us = detail
        .as_ref()
        .and_then(|d| d.get("us"))
        .and_then(Value::as_str)
        .unwrap_or(&row.ipa);
    let senses = detail
        .as_ref()
        .and_then(|d| d.get("senses"))
        .cloned()
        .unwrap_or_else(|| json!([]));
    let examples = detail
        .as_ref()
        .and_then(|d| d.get("ex"))
        .cloned()
        .unwrap_or_else(|| json!([]));
    let collocations = detail
        .as_ref()
        .and_then(|d| d.get("col"))
        .cloned()
        .unwrap_or_else(|| json!([]));
    let family = detail
        .as_ref()
        .and_then(|d| d.get("fam"))
        .cloned()
        .unwrap_or_else(|| json!([]));
    let tip = detail
        .as_ref()
        .and_then(|d| d.get("tip"))
        .and_then(Value::as_str)
        .unwrap_or("");

    Ok(json!({
        "found": true,
        "id": row.id,
        "word": row.word,
        "zh": row.zh,
        "uk": uk,
        "us": us,
        "cefr": row.cefr,
        "topic": row.topic,
        "topicZh": row.topic_zh,
        "imagePath": image_path,
        "hasUk": (row.media & MEDIA_UK) != 0,
        "hasUs": (row.media & MEDIA_US) != 0,
        "hasEx": (row.media & MEDIA_EX) != 0,
        "hasEx2": (row.media & MEDIA_EX2) != 0,
        "senses": senses,
        "examples": examples,
        "collocations": collocations,
        "family": family,
        "tip": tip,
    }))
}

pub async fn lookup_batch(state: &SipState, words: &[String]) -> Result<Value> {
    if words.is_empty() {
        return Ok(json!({ "items": {} }));
    }
    let index = match load_index(state).await {
        Ok(idx) => idx,
        Err(_) => return Ok(json!({ "items": {} })),
    };
    let mut items = serde_json::Map::new();
    for raw in words.iter().take(200) {
        let clean = raw.trim();
        if clean.is_empty() {
            continue;
        }
        let key = clean.to_lowercase();
        if items.contains_key(&key) {
            continue;
        }
        if let Some(row) = find_row(state, &index, clean) {
            let thumb_url = if (row.media & MEDIA_IMG) != 0 && is_valid_id(&row.id) {
                Some(format!("{ATLAS_BASE_URL}/atlas/thumb/{}.webp", row.id))
            } else {
                None
            };
            items.insert(
                key,
                json!({
                    "id": row.id,
                    "word": row.word,
                    "cefr": row.cefr,
                    "topicZh": row.topic_zh,
                    "thumbUrl": thumb_url,
                    "hasUk": (row.media & MEDIA_UK) != 0,
                    "hasUs": (row.media & MEDIA_US) != 0,
                    "hasEx": (row.media & MEDIA_EX) != 0,
                    "hasEx2": (row.media & MEDIA_EX2) != 0,
                }),
            );
        }
    }
    Ok(json!({ "items": items }))
}

pub async fn fetch_sfx(state: &SipState, name: &str) -> Result<Value> {
    let clean = match name.trim() {
        "key" | "tap" | "correct" | "streak" | "flip" | "complete" => name.trim(),
        other => bail!("不支持的音效：{other}"),
    };
    let path = cache_root(state)
        .join("sfx")
        .join(format!("{clean}.mp3"));
    let url = format!("{ATLAS_BASE_URL}/sfx/{clean}.mp3");
    let cached = ensure_cached_file(&path, &url, None).await?;
    Ok(json!({
        "filePath": cached.to_string_lossy(),
        "name": clean,
    }))
}

pub async fn fetch_audio(state: &SipState, id: &str, kind: &str) -> Result<Value> {
    let clean_id = id.trim().to_lowercase();
    if !is_valid_id(&clean_id) {
        bail!("无效的词条 ID");
    }
    let folder = match kind {
        "uk" | "us" | "ex" | "ex2" => kind,
        _ => bail!("不支持的音频类型：{kind}"),
    };
    let path = cache_root(state)
        .join("audio")
        .join(folder)
        .join(format!("{clean_id}.mp3"));
    let url = format!("{ATLAS_BASE_URL}/atlas/audio/{folder}/{clean_id}.mp3");
    let cached = ensure_cached_file(&path, &url, None).await?;
    Ok(json!({
        "filePath": cached.to_string_lossy(),
        "id": clean_id,
        "kind": folder,
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validates_ids_and_normalizes_keys() {
        assert!(is_valid_id("abandon"));
        assert!(is_valid_id("day-off"));
        assert!(!is_valid_id("../etc/passwd"));
        assert!(!is_valid_id("Abandon"));
        assert!(!is_valid_id(""));

        assert_eq!(normalize_key("  Day   Off! "), "day off");
        assert_eq!(normalize_key("“Principle”"), "principle");
    }

    #[test]
    fn parses_compact_index_and_bitmasks() {
        let sample = r#"{
            "chunk": 100,
            "cefr": ["A1", "B2"],
            "topics": [["education", "教育"], ["thinking", "思维"]],
            "words": [
                ["day-off", "day off", "n. 休息日", "/deɪ ɒf/", 0, 0, 15, ""],
                ["principle", "principle", "n. 原则", "/ˈprɪnsəpəl/", 1, 1, 31, ""]
            ]
        }"#
        .as_bytes();
        let idx = parse_index(sample).expect("parse sample index");
        let day_off = idx.by_key.get("day off").expect("lookup by normalized word");
        assert_eq!(day_off.id, "day-off");
        assert_eq!(day_off.cefr, "A1");
        assert_eq!(day_off.topic_zh, "教育");
        assert_eq!(day_off.chunk, 0);
        assert_eq!(day_off.slot, 0);
        assert_ne!(day_off.media & MEDIA_IMG, 0);
        assert_eq!(day_off.media & MEDIA_EX2, 0);

        let principle = idx.by_key.get("principle").expect("lookup principle");
        assert_eq!(principle.slot, 1);
        assert_ne!(principle.media & MEDIA_EX2, 0);
    }
}
