/**
 * [INPUT]: 从媒体库和 media_titles 取原始标题、译名及节目状态。RSS 库提供频道别名。
 * [OUTPUT]: list 组合分组、合集、平台、标题和播放条件。按末集续查。命中的频道别名只在来源栏展示。
 * [POS]: /media/episodes 与 media 的 CLI 入口共用。所有筛选先于排序和分页。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
use crate::state::SipState;
use anyhow::Result;
use rusqlite::OptionalExtension;
use serde::Deserialize;
use serde_json::{Value, json};
use std::collections::HashMap;
#[cfg(test)]
use subcast_core::db;

#[derive(Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct EpisodeQuery {
    pub show_id: Option<String>,
    pub collection: Option<String>,
    pub platform: Option<String>,
    pub scope_show_ids: Option<Vec<String>>,
    pub title_query: Option<String>,
    pub playback_filter: Option<PlaybackFilter>,
    pub limit: Option<i64>,
    pub offset: Option<i64>,
    pub after_id: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
pub(super) enum PlaybackFilter {
    Unread,
    Transcribed,
}

impl EpisodeQuery {
    fn source(&self) -> (Option<&str>, Option<&str>) {
        match self.show_id.as_deref().map(str::trim) {
            Some("__link__") => (None, Some("link")),
            Some("__local__") => (None, Some("local")),
            id => (
                id.filter(|s| !s.is_empty()),
                self.collection
                    .as_deref()
                    .map(str::trim)
                    .filter(|s| !s.is_empty()),
            ),
        }
    }
}

enum MatchLabel {
    Original,
    Translation(String),
    Channel(String),
}

pub(super) fn list(state: &SipState, query: EpisodeQuery) -> Result<Value> {
    let term = query
        .title_query
        .as_deref()
        .unwrap_or_default()
        .trim()
        .to_lowercase();
    let aliases = (!term.is_empty()).then(|| state.rss_read().get_media_show_names());
    let mut page = {
        let conn = state.subcast.db.lock();
        let matches = if let Some(names) = aliases {
            let titles = state.media_titles.load(&conn)?;
            let mut result = HashMap::new();
            for ep in titles.iter() {
                let alias = names
                    .get(&ep.show_id)
                    .map(String::as_str)
                    .unwrap_or_default();
                let label = if ep.title.to_lowercase().contains(&term)
                    || ep.show_title.to_lowercase().contains(&term)
                {
                    MatchLabel::Original
                } else if let Some(translated) =
                    ep.translated.as_ref().filter(|_| ep.folded.contains(&term))
                {
                    MatchLabel::Translation(translated.clone())
                } else if alias.to_lowercase().contains(&term) {
                    MatchLabel::Channel(alias.to_owned())
                } else {
                    continue;
                };
                result.insert(ep.id.clone(), label);
            }
            Some(result)
        } else {
            None
        };
        page_from_db(&conn, &query, matches.as_ref())?
    };
    if let Some(sid) = query.source().0 {
        let (can_load, exhausted, total) = crate::show_history::show_history_status(state, sid);
        page["canLoadRemoteHistory"] = json!(can_load);
        page["remoteHistoryExhausted"] = json!(exhausted);
        page["totalEpisodes"] = json!(total);
    }
    Ok(page)
}

// recent_episodes 只含收听历史。此处还要包含未播放的单集。
fn page_from_db(
    conn: &rusqlite::Connection,
    query: &EpisodeQuery,
    matches: Option<&HashMap<String, MatchLabel>>,
) -> Result<Value> {
    let (show, collection) = query.source();
    let platform = query
        .platform
        .as_deref()
        .map(str::trim)
        .map(str::to_ascii_lowercase);
    let platform = platform.as_deref();
    let scope = query.scope_show_ids.as_deref();
    let limit = query.limit.unwrap_or(80).clamp(1, 200);
    let mut offset = query.offset.unwrap_or(0).max(0);
    // 只生成有效条件，让单频道查询直接使用 episodes_show。
    let mut filters = Vec::new();
    let mut values = Vec::<rusqlite::types::Value>::new();
    if let Some(id) = show.filter(|s| !s.is_empty()) {
        filters.push("e.show_id = ?");
        values.push(id.to_owned().into());
    } else if let Some(kind) = collection.filter(|s| !s.is_empty()) {
        if !matches!(kind, "link" | "local") {
            return Ok(json!({"episodes":[],"hasMore":false}));
        }
        filters.push("e.show_id = 'single' AND e.origin = ?");
        values.push(kind.to_owned().into());
    } else {
        filters.push("(s.id IS NOT NULL OR e.show_id = 'single')");
    }
    if let Some(platform) = platform.filter(|s| !s.is_empty()) {
        if platform == "other" {
            filters
                .push("LOWER(COALESCE(e.platform, '')) NOT IN ('youtube','bilibili','xiaoyuzhou')");
        } else {
            filters.push("LOWER(COALESCE(e.platform, '')) = ?");
            values.push(platform.to_owned().into());
        }
    }
    if let Some(ids) = scope {
        if ids.is_empty() {
            return Ok(json!({"episodes":[],"hasMore":false}));
        }
        // 只绑定一个 JSON 参数。超大分组也不受 SQL 变量数量上限影响。
        filters.push("e.show_id IN (SELECT value FROM json_each(?))");
        values.push(serde_json::to_string(ids)?.into());
    }
    if let Some(matches) = matches {
        if matches.is_empty() {
            return Ok(json!({"episodes":[],"hasMore":false}));
        }
        filters.push("e.id IN (SELECT value FROM json_each(?))");
        values.push(serde_json::to_string(&matches.keys().collect::<Vec<_>>())?.into());
    }
    match query.playback_filter {
        Some(PlaybackFilter::Transcribed) => {
            filters.push("EXISTS(SELECT 1 FROM transcripts t WHERE t.episode_id=e.id)")
        }
        Some(PlaybackFilter::Unread) => {
            // 与前端 isEpisodeWatched 一致。手动标记优先于播放进度。
            filters.push(
                "CASE e.watched_override WHEN 'done' THEN 0 WHEN 'unseen' THEN 1 ELSE
                COALESCE(e.duration,0) <= 0 OR (COALESCE(e.progress,0) < e.duration*0.95
                    AND (e.duration <= 300 OR e.duration-COALESCE(e.progress,0) > 90)) END",
            );
        }
        None => {}
    }
    // 已看状态和新增节目会使 OFFSET 漂移。按上一页末集续查，空发布时间排在最后。
    if let Some(id) = query.after_id.as_deref().filter(|id| !id.is_empty()) {
        let cursor = conn
            .prepare_cached("SELECT published, rowid FROM episodes WHERE id=?")?
            .query_row([id], |r| {
                Ok((r.get::<_, Option<i64>>(0)?, r.get::<_, i64>(1)?))
            })
            .optional()?;
        if let Some((published, row)) = cursor {
            if let Some(ts) = published {
                filters.push("((e.published,e.rowid) < (?,?) OR e.published IS NULL)");
                values.push(ts.into());
            } else {
                filters.push("(e.published IS NULL AND e.rowid < ?)");
            }
            values.push(row.into());
            offset = 0;
        }
    }
    values.push((limit + 1).into());
    values.push(offset.into());
    let mut stmt = conn.prepare_cached(&format!(
        "SELECT e.id,e.show_id,e.guid,COALESCE(NULLIF(e.user_title,''),e.title),e.published,e.duration,e.audio_url,e.video_id,e.link,
         COALESCE(NULLIF(e.cover,''),s.cover,(SELECT json_extract(b.data, '$.cover') FROM blobs b WHERE b.episode_id=e.show_id AND b.kind='show-json')),
         e.transcript_url,e.transcript_type,e.progress,
         EXISTS(SELECT 1 FROM transcripts t WHERE t.episode_id=e.id),
         CASE WHEN e.show_id='single' OR s.kind='single' THEN
           (SELECT b.data FROM blobs b WHERE b.episode_id=e.id AND b.kind='single-author')
           ELSE COALESCE(s.title,(SELECT json_extract(b.data, '$.title') FROM blobs b WHERE b.episode_id=e.show_id AND b.kind='show-json')) END,
         e.deep, e.watched_override, e.origin, e.platform, e.content_hash
         FROM episodes e LEFT JOIN shows s ON s.id=e.show_id
         WHERE {}
         ORDER BY e.published DESC,e.rowid DESC LIMIT ? OFFSET ?",
        filters.join(" AND ")
    ))?;
    let mut rows = stmt
        .query_map(rusqlite::params_from_iter(values), |r| {
            Ok(subcast_core::model::Episode {
                id: r.get(0)?,
                show_id: r.get(1)?,
                guid: r.get(2)?,
                title: r.get(3)?,
                published: r.get(4)?,
                duration: r.get(5)?,
                audio_url: r.get(6)?,
                video_id: r.get(7)?,
                link: r.get(8)?,
                cover: r.get(9)?,
                notes: None,
                transcript_url: r.get(10)?,
                transcript_type: r.get(11)?,
                progress: r.get(12)?,
                has_transcript: r.get(13)?,
                show_title: r.get(14)?,
                deep: r.get(15)?,
                watched_override: r.get(16)?,
                origin: r.get(17)?,
                platform: r.get(18)?,
                content_hash: r.get(19)?,
            })
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    let more = rows.len() > limit as usize;
    rows.truncate(limit as usize);
    let mut page = json!({"episodes":rows,"hasMore":more});
    if let Some(matches) = matches {
        for row in page["episodes"].as_array_mut().unwrap() {
            if let Some(label) = row["id"].as_str().and_then(|id| matches.get(id)) {
                match label {
                    MatchLabel::Translation(title) => row["matchedTitle"] = json!(title),
                    MatchLabel::Channel(name) => row["showTitle"] = json!(name),
                    MatchLabel::Original => {}
                }
            }
        }
    }
    Ok(page)
}

#[cfg(test)]
fn episode_page(
    conn: &rusqlite::Connection,
    show: Option<&str>,
    collection: Option<&str>,
    platform: Option<&str>,
    scope: Option<&[String]>,
    limit: i64,
    offset: i64,
) -> Result<Value> {
    page_from_db(
        conn,
        &EpisodeQuery {
            show_id: show.map(str::to_owned),
            collection: collection.map(str::to_owned),
            platform: platform.map(str::to_owned),
            scope_show_ids: scope.map(<[String]>::to_vec),
            limit: Some(limit),
            offset: Some(offset),
            ..Default::default()
        },
        None,
    )
}

#[test]
fn mixed_episode_page_includes_unplayed_and_preserves_ties() -> Result<()> {
    let conn = db::open(std::path::Path::new(":memory:"))?;
    conn.execute_batch("INSERT INTO shows(id,kind,title,feed_url) VALUES('a','podcast','A','a'),('b','youtube','B','b');
        INSERT INTO episodes(id,show_id,guid,title,published,origin,platform) VALUES
        ('1','a','1','earlier',1,'','podcast'),('2','b','2','new video',3,'','youtube'),('3','a','3','new podcast',3,'','podcast'),
        ('4','single','local:/tmp/a.mp3','local',2,'local','local'),('5','removed','5','unsubscribed',4,'','podcast'),
        ('6','single','yt:abc','link yt',5,'link','youtube');")?;
    let first = episode_page(&conn, None, None, None, None, 2, 0)?;
    assert_eq!(first["episodes"][0]["id"], "6");
    assert_eq!(first["episodes"][1]["id"], "3");
    assert_eq!(first["hasMore"], true);
    let links = episode_page(&conn, None, Some("link"), None, None, 20, 0)?;
    assert_eq!(links["episodes"].as_array().unwrap().len(), 1);
    assert_eq!(links["episodes"][0]["id"], "6");
    let locals = episode_page(&conn, None, Some("local"), None, None, 20, 0)?;
    assert_eq!(locals["episodes"].as_array().unwrap().len(), 1);
    assert_eq!(locals["episodes"][0]["id"], "4");
    assert_eq!(
        episode_page(&conn, Some("b"), None, None, None, 80, 0)?["episodes"]
            .as_array()
            .unwrap()
            .len(),
        1
    );
    Ok(())
}

#[test]
fn scoped_episode_page_filters_before_offset_and_keeps_historical_shows_out() -> Result<()> {
    let conn = db::open(std::path::Path::new(":memory:"))?;
    conn.execute_batch(
        "INSERT INTO shows(id,kind,title,feed_url)
             VALUES ('selected','podcast','已选','rss:a'),('others','podcast','其他','rss:b');
         WITH RECURSIVE n(x) AS (VALUES(1) UNION ALL SELECT x+1 FROM n WHERE x<245)
         INSERT INTO episodes(id,show_id,guid,title,published,origin,platform)
         SELECT 'ep-'||x, CASE WHEN x<=125 THEN 'selected' ELSE 'others' END,
                'guid-'||x, '节目'||x, x, '', 'podcast' FROM n;
         INSERT INTO episodes(id,show_id,guid,title,published,origin,platform)
             VALUES ('hidden','removed','archived','已退订',999,'','podcast');",
    )?;
    let ids = vec!["selected".into(), "removed".into(), "selected".into()];
    let first = episode_page(&conn, None, None, None, Some(&ids), 80, 0)?;
    assert_eq!(first["episodes"][0]["id"], "ep-125");
    assert_eq!(first["episodes"][79]["id"], "ep-46");
    assert_eq!(first["hasMore"], true);
    let rest = episode_page(&conn, None, None, None, Some(&ids), 80, 80)?;
    assert_eq!(rest["episodes"].as_array().unwrap().len(), 45);
    assert_eq!(rest["episodes"][0]["id"], "ep-45");
    assert_eq!(rest["episodes"][44]["id"], "ep-1");
    assert_eq!(rest["hasMore"], false);
    let empty = json!({"episodes":[],"hasMore":false});
    assert_eq!(
        episode_page(&conn, None, None, None, Some(&[]), 80, 0)?,
        empty
    );
    assert_eq!(
        episode_page(&conn, None, None, Some("youtube"), Some(&ids), 80, 0)?,
        empty
    );
    assert_eq!(
        episode_page(&conn, None, None, None, None, 1, 0)?["episodes"][0]["id"],
        "ep-245"
    );
    Ok(())
}

#[test]
fn episode_page_falls_back_to_show_json_for_deleted_show() -> Result<()> {
    let mut conn = db::open(std::path::Path::new(":memory:"))?;
    let show = subcast_core::model::Show {
        id: "del-show".into(),
        kind: "podcast".into(),
        title: "Archived Show".into(),
        cover: Some("https://example.com/archived.jpg".into()),
        feed_url: "https://example.com/archived.xml".into(),
        ..Default::default()
    };
    db::upsert_show(&conn, &show)?;
    db::upsert_episodes(
        &mut conn,
        &[subcast_core::model::Episode {
            id: "ep-surviving".into(),
            show_id: show.id.clone(),
            guid: "g1".into(),
            title: "Surviving Ep".into(),
            published: Some(1_000),
            ..Default::default()
        }],
    )?;
    db::save_transcript(
        &conn,
        &subcast_core::model::Transcript {
            episode_id: "ep-surviving".into(),
            source: "asr".into(),
            language: "zh".into(),
            segments: vec![subcast_core::model::Segment {
                speaker: None,
                start: 0.0,
                end: 1.0,
                text: "text".into(),
                words: None,
            }],
        },
    )?;
    db::delete_show(&conn, &show.id, None)?;
    let page = episode_page(&conn, Some(&show.id), None, None, None, 80, 0)?;
    let ep = &page["episodes"][0];
    assert_eq!(ep["showTitle"], "Archived Show");
    assert_eq!(ep["cover"], "https://example.com/archived.jpg");
    Ok(())
}

#[test]
fn filters_the_whole_library_before_paging_and_preserves_visible_matches() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let state = crate::test_state::make_test_state(dir.path());
    {
        let conn = state.subcast.db.lock();
        conn.execute_batch(
            "INSERT INTO shows(id,kind,title,feed_url) VALUES('scope','podcast','海岛电台','test:a'),('outside','podcast','外部电台','test:b');
             WITH RECURSIVE r(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM r WHERE n<285)
             INSERT INTO episodes(id,show_id,guid,title,published,progress,duration,watched_override)
             SELECT 'ep-'||n, CASE WHEN n=1 THEN 'outside' ELSE 'scope' END, 'g-'||n,'Nature '||n,n,
                    CASE n WHEN 6 THEN 905 ELSE 940 END,1000,CASE n WHEN 5 THEN 'unseen' WHEN 6 THEN 'done' END FROM r;
             UPDATE episodes SET user_title='远方的礁石' WHERE id='ep-3';
             UPDATE episodes SET progress=909 WHERE id='ep-7';
             INSERT INTO transcripts(episode_id,source,language,segments,created_at)
               VALUES('ep-1','test','zh','[]',1),('ep-2','test','zh','[]',1);
             INSERT INTO blobs(episode_id,kind,data) VALUES('ep-2','title-zh','退潮之后');")?;
    }
    let request = |filter: Value| -> Result<Value> {
        let mut q: EpisodeQuery = serde_json::from_value(filter)?;
        q.scope_show_ids = Some(vec!["scope".into()]);
        list(&state, q)
    };
    let old = request(json!({"titleQuery":"退潮", "playbackFilter":"transcribed"}))?;
    assert_eq!(old["episodes"][0]["id"], "ep-2");
    assert_eq!(old["episodes"][0]["matchedTitle"], "退潮之后");
    assert_eq!(old["hasMore"], false);
    let renamed = request(json!({"titleQuery":"礁石"}))?;
    assert_eq!(renamed["episodes"][0]["id"], "ep-3");
    let unread = request(json!({"playbackFilter":"unread","limit":1}))?;
    assert_eq!(unread["episodes"][0]["id"], "ep-7");
    assert_eq!(unread["hasMore"], true);
    let next = request(json!({"playbackFilter":"unread","limit":1, "offset":1}))?;
    assert_eq!(next["episodes"][0]["id"], "ep-5");
    assert_eq!(next["hasMore"], false);
    state
        .rss_db
        .lock()
        .set_media_show_name("scope", "自然观察")?;
    let by_alias = request(json!({"titleQuery":"自然观察","limit":2}))?;
    assert_eq!(by_alias["episodes"][0]["showTitle"], "自然观察");
    assert!(by_alias["episodes"][0].get("matchedTitle").is_none());
    assert_ne!(
        by_alias["episodes"][0]["title"],
        by_alias["episodes"][1]["title"]
    );
    assert_eq!(
        request(json!({"titleQuery":"外部电台"}))?["episodes"],
        json!([])
    );
    Ok(())
}

#[test]
fn cursor_paging_handles_equal_dates_new_episodes_and_missing_dates() -> Result<()> {
    let conn = db::open(std::path::Path::new(":memory:"))?;
    conn.execute_batch(
        "INSERT INTO shows(id,kind,title,feed_url) VALUES('a','podcast','A','a');
         INSERT INTO episodes(id,show_id,guid,title,published) VALUES
         ('1','a','1','无日期甲',NULL),('2','a','2','无日期乙',NULL),
         ('3','a','3','同日甲',3),('4','a','4','同日乙',3);",
    )?;
    let page = |id: &str| -> Result<Value> {
        page_from_db(
            &conn,
            &EpisodeQuery {
                show_id: Some("a".into()),
                after_id: Some(id.into()),
                offset: Some(1),
                limit: Some(1),
                ..Default::default()
            },
            None,
        )
    };
    conn.execute(
        "INSERT INTO episodes(id,show_id,guid,title,published) VALUES('5','a','5','新到',5)",
        [],
    )?;
    assert_eq!(page("4")?["episodes"][0]["id"], "3");
    assert_eq!(page("3")?["episodes"][0]["id"], "2");
    assert_eq!(page("2")?["episodes"][0]["id"], "1");
    assert_eq!(page("2")?["hasMore"], false);
    assert_eq!(page("1")?["episodes"], json!([]));
    assert_eq!(page("missing")?["episodes"][0]["id"], "4");
    Ok(())
}
