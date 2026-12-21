/**
 * [INPUT]: 媒体库提供节目标题、作者、频道、译文和版本。退订后从 show-json 取频道名。
 * [OUTPUT]: TitleLookup 按键查译名。MediaTitles 提供只读标题快照。
 * [POS]: SipState 持有一个有界快照。全局搜索每次重读用户的频道别名和字幕命中。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
use parking_lot::Mutex;
use rusqlite::{CachedStatement, Connection, Result};
use std::sync::Arc;
use subcast_core::model::short_hash;

const MAX_SNAPSHOT_BYTES: usize = 12 * 1024 * 1024;

pub(crate) struct MediaTitle {
    pub id: String,
    pub show_id: String,
    pub title: String,
    pub translated: Option<String>,
    pub show_title: String,
    pub folded: String,
    pub duration: f64,
    pub is_video: bool,
    pub link: String,
    pub published: Option<i64>,
}

impl MediaTitle {
    fn bytes(&self) -> usize {
        self.id.capacity()
            + self.show_id.capacity()
            + self.title.capacity()
            + self.translated.as_ref().map_or(0, String::capacity)
            + self.show_title.capacity()
            + self.folded.capacity()
            + self.link.capacity()
    }
}

#[derive(PartialEq, Eq)]
struct Version {
    local: u64,
    external: i64,
}

impl Version {
    // total_changes 覆盖本连接写入。data_version 补足其他连接的提交。
    fn read(conn: &Connection) -> Result<Self> {
        Ok(Self {
            local: conn.total_changes(),
            external: conn.query_row("PRAGMA main.data_version", [], |row| row.get(0))?,
        })
    }
}

struct Snapshot {
    version: Version,
    rows: Arc<Vec<MediaTitle>>,
}

#[derive(Default)]
pub(crate) struct MediaTitles(Mutex<Option<Snapshot>>);

impl MediaTitles {
    pub(crate) fn load(&self, conn: &Connection) -> Result<Arc<Vec<MediaTitle>>> {
        if !conn.is_autocommit() {
            return read_titles(conn).map(Arc::new);
        }
        let version = Version::read(conn)?;
        let mut cache = self.0.lock();
        if let Some(snapshot) = cache
            .as_ref()
            .filter(|snapshot| snapshot.version == version)
        {
            return Ok(Arc::clone(&snapshot.rows));
        }
        *cache = None;
        let rows = Arc::new(read_titles(conn)?);
        let bytes = rows.capacity() * size_of::<MediaTitle>()
            + rows.iter().map(MediaTitle::bytes).sum::<usize>();
        // 超出预算仍检索全部标题。查询结束后立刻释放。
        if bytes <= MAX_SNAPSHOT_BYTES && Version::read(conn)? == version {
            *cache = Some(Snapshot {
                version,
                rows: Arc::clone(&rows),
            });
        }
        Ok(rows)
    }
}

// 全局检索和阅读关联共用优先级。每集只执行一次，跳过正文和逐句翻译。
pub(super) struct TitleLookup<'a>(CachedStatement<'a>);

impl<'a> TitleLookup<'a> {
    pub(super) fn new(conn: &'a Connection) -> Result<Self> {
        conn.prepare_cached(
            "SELECT COALESCE(
              NULLIF((SELECT value FROM tr_cache WHERE key=?1),''),
              NULLIF((SELECT value FROM tr_cache WHERE key=?2),'')
            )",
        )
        .map(Self)
    }

    pub(super) fn get(&mut self, title: &str, fallback: Option<String>) -> Result<Option<String>> {
        let keys = [
            short_hash(&format!("bilingual-ai-v2|zh-CN|{title}"), 24),
            short_hash(&format!("zh-CN|{title}"), 24),
        ];
        let translated: Option<String> = self.0.query_row(keys, |row| row.get(0))?;
        Ok(translated.or(fallback).and_then(|mut text| {
            let trimmed = text.trim();
            if trimmed.is_empty() || trimmed == title.trim() {
                return None;
            }
            if trimmed.len() != text.len() {
                text = trimmed.to_owned();
            }
            Some(text)
        }))
    }
}

fn read_titles(conn: &Connection) -> Result<Vec<MediaTitle>> {
    let mut translated = TitleLookup::new(conn)?;
    let mut statement = conn.prepare_cached(
        "SELECT e.id, e.show_id, COALESCE(NULLIF(e.user_title, ''), e.title),
                CASE WHEN e.show_id='single' OR s.kind='single' THEN COALESCE(
                   (SELECT data FROM blobs WHERE episode_id=e.id AND kind='single-author'), s.title, '')
                   ELSE COALESCE(s.title,
                     (SELECT json_extract(data, '$.title') FROM blobs
                      WHERE episode_id=e.show_id AND kind='show-json' AND json_valid(data)), '') END,
                COALESCE(e.duration, 0.0),
                (e.video_id IS NOT NULL AND e.video_id != ''), COALESCE(e.link, ''), e.published, b.data
         FROM episodes e LEFT JOIN shows s ON s.id=e.show_id
         LEFT JOIN blobs b ON b.episode_id=e.id AND b.kind='title-zh'
         ORDER BY e.published DESC, e.rowid ASC")?;
    let mut result = Vec::new();
    let mut rows = statement.query([])?;
    while let Some(row) = rows.next()? {
        let title: String = row.get(2)?;
        let zh = translated.get(&title, row.get(8)?)?;
        let folded = format!("{}\n{}", title, zh.as_deref().unwrap_or_default()).to_lowercase();
        result.push(MediaTitle {
            id: row.get(0)?,
            show_id: row.get(1)?,
            title,
            translated: zh,
            show_title: row.get(3)?,
            folded,
            duration: row.get(4)?,
            is_video: row.get(5)?,
            link: row.get(6)?,
            published: row.get(7)?,
        });
    }
    Ok(result)
}
