/**
 * [INPUT]: 使用 RssDb、临时文件和固定的合成文章。
 * [OUTPUT]: 对比简报已读两种查询并验证往期召回。验证中英混排、检索字面量、跨页同步和重复内容的写入列。分别计时入库、重复同步、标题变更、单源统计和首页查询。
 * [POS]: 本地索引迁移、分页和性能回归。每次从空库开始。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
use crate::rss_db::{RssArticle, RssDb};
use anyhow::Result;
use std::time::Instant;

#[test]
#[ignore = "用 --release --ignored 单独运行，避免并发测试干扰计时"]
fn rss_library_scale() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let path = dir.path().join("library.db");
    let mut db = RssDb::open(&path)?;
    let conn = rusqlite::Connection::open(&path)?;
    conn.execute_batch(
        "WITH RECURSIVE i(n) AS (VALUES(0) UNION ALL SELECT n+1 FROM i WHERE n<199)
         INSERT INTO personal_feeds(id,title,url) SELECT 'f'||n, '频道'||n, 'test:'||n FROM i;",
    )?;
    drop(conn);
    let mut items: Vec<_> = (0..10000)
        .map(|i| RssArticle {
            id: format!("article-{i}"),
            source_id: format!("f{}", i % 200),
            source_name: format!("频道{}", i % 200),
            origin: "personal".to_owned(),
            title: format!("自然观察与城市笔记 · Riverwalk {i}"),
            summary: "清晨的河面上有几只白鹭，录音机留住了风和水的声音。".repeat(3),
            content_html: Some("<p>在地图上，这条河只是一条细线。</p>".repeat(30)),
            published_ts: 1_790_000_000 + i,
            ..Default::default()
        })
        .collect();
    let t = Instant::now();
    assert_eq!(db.upsert_articles(&items)?, items.len());
    println!("SIP_DB seed_ms={:.3}", t.elapsed().as_secs_f64() * 1000.0);
    for round in 0..6 {
        let news = &mut items[round * 120..][..120];
        let t = Instant::now();
        assert_eq!(db.upsert_articles(news)?, 0);
        let same = t.elapsed();
        for item in &mut *news {
            item.title_zh = Some(format!("晨间散步 {}", item.id));
        }
        let t = Instant::now();
        assert_eq!(db.upsert_articles(news)?, 0);
        let change = t.elapsed();
        let t = Instant::now();
        let feed = db.get_personal_feed("f15")?.unwrap();
        assert_eq!(feed.unread_count, 50);
        let single = t.elapsed();
        let t = Instant::now();
        let page = db.list_articles(Some("all"), None, None, None, false, false, None, 120)?;
        assert_eq!(page.len(), 120);
        let all = t.elapsed();
        let t = Instant::now();
        let hits = db.list_articles(None, None, None, None, false, false, Some("晨间散步"), 120)?;
        assert_eq!(hits.len(), 120);
        let search = t.elapsed();
        println!(
            "SIP_DB round={round} repeat_ms={:.3} translate_ms={:.3} feed_ms={:.3} all_ms={:.3} search_ms={:.3}",
            same.as_secs_f64() * 1000.0,
            change.as_secs_f64() * 1000.0,
            single.as_secs_f64() * 1000.0,
            all.as_secs_f64() * 1000.0,
            search.as_secs_f64() * 1000.0
        );
    }
    Ok(())
}

#[test]
#[ignore = "对比简报进度查询。使用 --ignored --nocapture 单独计时"]
fn briefing_read_progress_scale() -> Result<()> {
    use std::collections::HashSet;
    let dir = tempfile::tempdir()?;
    let db = RssDb::open(&dir.path().join("issues.db"))?;
    db.conn().execute_batch(
        "INSERT INTO personal_feeds(id,title,url) VALUES ('demo','城市通讯','test:demo');
         WITH RECURSIVE i(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM i WHERE n<10000)
         INSERT INTO articles(id,source_id,origin,title,published_ts,summary)
         SELECT 'a'||n,'demo','personal','本周散步 '||n,n,'从市集到河边的步行路线' FROM i;
         INSERT INTO read_state(article_id,read_at) SELECT id,12345 FROM articles WHERE published_ts%2=0;",
    )?;
    let targets: Vec<_> = (9988..=10000).map(|n| format!("a{n}")).collect();
    let ids: Vec<_> = targets.iter().map(String::as_str).collect();
    let old = || -> Result<HashSet<String>> {
        Ok(db.list_articles(None, None, None, None, false, false, None, 1000)?
            .into_iter().filter(|a| a.is_read).map(|a| a.id).collect())
    };
    let profile = |list: &HashSet<String>| ids.iter().map(|id| list.contains(*id)).collect::<Vec<_>>();
    let expected = profile(&old()?);
    assert_eq!(expected.iter().filter(|v| **v).count(), 7);
    assert_eq!(profile(&db.briefing_read_ids(&ids)?), expected);
    let mut previous = Vec::new();
    let mut current = Vec::new();
    // 奇偶轮次交换先后顺序。两条路径都读取同一库的 13 篇，核对每篇的结果。
    for round in 0..32 {
        for pass in 0..2 {
            let before = (round + pass) % 2 == 0;
            let start = Instant::now();
            let values = if before { old()? } else { db.briefing_read_ids(&ids)? };
            assert_eq!(profile(&values), expected);
            let micros = start.elapsed().as_secs_f64() * 1e6;
            if before { previous.push(micros); } else { current.push(micros); }
        }
    }
    previous.sort_by(f64::total_cmp);
    current.sort_by(f64::total_cmp);
    let median = |v: &[f64]| (v[15]+v[16])/2.0;
    println!("SIP_ISSUE n=32 rows=10000 ids=13 old_us={:.3} new_us={:.3} ratio={:.2} p95_old_us={:.3} p95_new_us={:.3}",
        median(&previous), median(&current), median(&previous)/median(&current), previous[30], current[30]);
    db.set_read("public", true)?;
    assert!(!old()?.contains("a2"));
    assert_eq!(db.briefing_read_ids(&["a2", "public"])?.len(), 2);
    Ok(())
}

#[test]
fn highlight_filters_apply_before_paging_and_ignore_removed_quotes() -> Result<()> {
    let db = RssDb::open(":memory:".as_ref())?;
    let conn = db.conn();
    conn.execute_batch(
        "WITH RECURSIVE i(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM i WHERE n<260)
         INSERT INTO articles(id,source_id,origin,title,published_ts)
         SELECT 'a'||n, 'demo','obsidian','河边散步 '||n,n FROM i;
         UPDATE articles SET title='河边散步 SparseResult' WHERE id='a1';
         INSERT INTO highlights(id,source_kind,source_id,quote_orig,created_at,deleted_at) VALUES
            ('ha','article','a1','原句甲',1,NULL),
            ('hb','article','a1','原句乙',2,NULL),
            ('hc','article','a3','原句丙',3,NULL),
            ('hd','article','a260','已删除',4,4);",
    )?;
    let page = |q: &str, offset| {
        db.list_articles_paged(
            Some("obsidian"),
            Some("demo"),
            None,
            None,
            false,
            false,
            Some(q),
            1,
            offset,
        )
    };
    assert_eq!(
        page("has:highlights", 0)?.first().map(|a| a.id.as_str()),
        Some("a3")
    );
    assert_eq!(
        page("has:hl 散步", 1)?.first().map(|a| a.highlight_count),
        Some(2)
    );
    assert!(page("has:highlights", 2)?.is_empty());
    assert_eq!(page("-has:highlights", 0)?[0].id, "a260");
    assert_eq!(page("-has:highlights", 257)?[0].id, "a2");
    // 先按复合条件匹配，再分页。结果不受靠前的 200 篇无关文章影响。
    assert_eq!(page("type:obsidian 散步", 259)?[0].id, "a1");
    assert_eq!(page("type:obsidian SparseResult", 0)?[0].id, "a1");
    Ok(())
}

#[test]
fn indexed_writes_cover_replacement_deletion_and_reopen() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let path = dir.path().join("index.db");
    let db = RssDb::open(&path)?;
    let conn = db.conn();
    conn.execute_batch(
        "INSERT INTO articles(id,source_id,origin,title) VALUES ('x','f','personal','Clearwater');
         INSERT INTO articles(id,source_id,origin,title) VALUES ('y','g','personal','Mountains');
         INSERT INTO highlights(id,source_kind,source_id,quote_orig,created_at)
         VALUES ('h','article','x','Summer days',1);",
    )?;
    let article_hits = |q: &str| -> Result<i64> {
        Ok(conn.query_row(
            "SELECT count(*) FROM articles_fts WHERE articles_fts MATCH ?1",
            [q],
            |r| r.get(0),
        )?)
    };
    let quote_hits = |q: &str| -> Result<i64> {
        Ok(conn.query_row(
            "SELECT count(*) FROM highlights_fts WHERE highlights_fts MATCH ?1",
            [q],
            |r| r.get(0),
        )?)
    };
    let writes = conn.total_changes();
    conn.execute(
        "UPDATE articles SET fetched_at=10, title=title WHERE id='x'",
        [],
    )?;
    assert_eq!(
        conn.total_changes() - writes,
        1,
        "未改动可搜索字段时不写索引"
    );
    conn.execute_batch(
        "INSERT OR REPLACE INTO articles(id,source_id,origin,title) VALUES ('x','f','personal','Spring');
         UPDATE articles SET title_zh='春山行记' WHERE id='x';
         DELETE FROM articles WHERE id='y';
         VACUUM;
         UPDATE articles SET id='z', title='Winter' WHERE id='x';
         UPDATE highlights SET deleted_at=2 WHERE id='h';",
    )?;
    assert_eq!(
        article_hits("Clearwater")? + article_hits("Mountains")? + article_hits("Spring")?,
        0
    );
    assert_eq!(article_hits("春山行")?, 1);
    assert_eq!(article_hits("Winter")?, 1);
    assert_eq!(quote_hits("Summer")?, 0);
    conn.execute("UPDATE highlights SET deleted_at=NULL WHERE id='h'", [])?;
    assert_eq!(quote_hits("Summer")?, 1);
    conn.execute_batch(
        "INSERT OR REPLACE INTO highlights(id,source_kind,source_id,quote_orig,created_at)
         VALUES ('h','article','z','Autumn leaves',3);",
    )?;
    assert_eq!(quote_hits("Summer")?, 0);
    assert_eq!(quote_hits("Autumn")?, 1);
    drop(db);
    let reopened = RssDb::open(&path)?;
    let conn = reopened.conn();
    assert_eq!(
        conn.query_row(
            "SELECT article_id FROM articles_fts WHERE articles_fts MATCH 'Winter'",
            [],
            |r| r.get::<_, String>(0)
        )?,
        "z"
    );
    conn.execute_batch("DELETE FROM articles; DELETE FROM highlights;")?;
    assert_eq!(
        conn.query_row(
            "SELECT (SELECT count(*) FROM articles_fts)+(SELECT count(*) FROM highlights_fts)",
            [],
            |r| r.get::<_, i64>(0)
        )?,
        0
    );
    Ok(())
}

#[test]
fn migrate_legacy_fts_without_changing_valid_document_numbers() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let path = dir.path().join("legacy.db");
    let db = RssDb::open(&path)?;
    // 旧版 FTS 独立分配文档号。模拟旧库完整的文章索引和漏写的划线。
    db.conn().execute_batch(
        "INSERT INTO articles(id,source_id,origin,title) VALUES('x','f','personal','Evergreen');
         INSERT INTO highlights(id,source_kind,source_id,quote_orig,created_at)
             VALUES('h','article','x','Northern valley',1);
         DROP TRIGGER trg_articles_fts_ai;
         DROP TRIGGER trg_articles_fts_au;
         DROP TRIGGER trg_articles_fts_ad;
         DROP TRIGGER trg_highlights_fts_ai;
         DROP TRIGGER trg_highlights_fts_au;
         DROP TRIGGER trg_highlights_fts_ad;
         DROP TABLE article_search_keys;
         DROP TABLE highlight_search_keys;
         UPDATE articles_fts SET rowid=315 WHERE article_id='x';
         DELETE FROM highlights_fts;
         DELETE FROM kv_settings WHERE key='fts5_document_keys_v2';
         CREATE TRIGGER trg_articles_fts_au AFTER UPDATE ON articles BEGIN
             DELETE FROM articles_fts WHERE article_id=OLD.id;
             INSERT INTO articles_fts(article_id,title) VALUES(NEW.id, NEW.title);
         END;",
    )?;
    drop(db);
    let db = RssDb::open(&path)?;
    let conn = db.conn();
    let scalar = |sql: &str| conn.query_row(sql, [], |r| r.get::<_, i64>(0));
    assert_eq!(
        scalar("SELECT rowid FROM articles_fts WHERE articles_fts MATCH 'Evergreen'")?,
        315
    );
    assert_eq!(
        scalar("SELECT count(*) FROM highlights_fts WHERE highlights_fts MATCH 'valley'")?,
        1
    );
    conn.execute_batch(
        "UPDATE articles SET title='Snowfall' WHERE id='x';
         UPDATE highlights SET note='Sunrise' WHERE id='h';
         INSERT INTO articles(id,source_id,origin,title) VALUES('y','g','personal','Evergreen');
         DELETE FROM articles WHERE id='y';",
    )?;
    assert_eq!(
        scalar("SELECT count(*) FROM articles_fts WHERE articles_fts MATCH 'Evergreen'")?,
        0
    );
    assert_eq!(
        scalar("SELECT count(*) FROM articles_fts WHERE articles_fts MATCH 'Snowfall'")?,
        1
    );
    assert_eq!(
        scalar("SELECT count(*) FROM highlights_fts WHERE highlights_fts MATCH 'Sunrise'")?,
        1
    );
    assert_eq!(db.get_kv("fts5_trigram_v1").as_deref(), Some("1"));
    Ok(())
}

#[test]
fn migration_failure_keeps_previous_triggers_and_is_retryable() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let path = dir.path().join("retry.db");
    let db = RssDb::open(&path)?;
    db.conn().execute_batch(
        "DELETE FROM kv_settings WHERE key='fts5_document_keys_v2';
         DROP TABLE highlight_search_keys;
         CREATE VIEW highlight_search_keys AS SELECT 1;
         DROP TRIGGER trg_articles_fts_ai;
         CREATE TRIGGER trg_articles_fts_ai AFTER INSERT ON articles BEGIN
             INSERT INTO kv_settings VALUES('old_trigger','1');
         END;",
    )?;
    drop(db);
    assert!(RssDb::open(&path).is_err());
    let conn = rusqlite::Connection::open(&path)?;
    conn.execute_batch(
        "INSERT INTO articles(id,source_id,origin,title) VALUES('legacy','f','personal','Legacy');
         DROP VIEW highlight_search_keys;",
    )?;
    assert_eq!(
        conn.query_row(
            "SELECT count(*) FROM kv_settings WHERE key='old_trigger'",
            [],
            |r| r.get::<_, i64>(0)
        )?,
        1
    );
    drop(conn);
    let db = RssDb::open(&path)?;
    assert_eq!(
        db.conn().query_row(
            "SELECT count(*) FROM articles_fts WHERE articles_fts MATCH 'Legacy'",
            [],
            |r| r.get::<_, i64>(0)
        )?,
        1
    );
    Ok(())
}

#[test]
fn single_feed_counts_match_all_feeds_and_exclude_other_sources() -> Result<()> {
    let db = RssDb::open(":memory:".as_ref())?;
    db.conn().execute_batch(
        "INSERT INTO personal_feeds(id,title,url) VALUES('a','频道一','test:1'),('b','频道二','test:2'),('c','空','test:3');
         INSERT INTO articles(id,source_id,origin,title,published_ts) VALUES
         ('a1','a','personal','甲',1),('a2','a','social','乙',2),('b1','b','personal','丙',6),('unrelated','a','obsidian','丁',8);
         INSERT INTO read_state(article_id,read_at) VALUES('a1',5);"
    )?;
    for feed in db.list_personal_feeds()? {
        assert_eq!(
            serde_json::to_value(&feed)?,
            serde_json::to_value(db.get_personal_feed(&feed.id)?.unwrap())?
        );
    }
    let a = db.get_personal_feed("a")?.unwrap();
    assert_eq!(
        (a.article_count, a.unread_count, a.latest_published_ts),
        (2, 1, 2)
    );
    assert!(db.get_personal_feed("missing")?.is_none());
    Ok(())
}

#[test]
fn cursor_paging_follows_unread_ties_during_sync_and_falls_back_after_deletion() -> Result<()> {
    let db = RssDb::open(":memory:".as_ref())?;
    let conn = db.conn();
    conn.execute_batch(
        "INSERT INTO articles(id,source_id,origin,title,published_ts,fetched_at) VALUES
            ('a','demo','personal','甲',4,8), ('b','demo','personal','乙',4,8),
            ('c','demo','personal','丙',4,8), ('d','demo','personal','丁',4,5),
            ('e','demo','personal','戊',3,9), ('f','demo','personal','己',2,10);",
    )?;
    let page = |id: Option<&str>, offset| -> Result<Vec<String>> {
        let list = db.list_articles_after(
            Some("all"),
            None,
            None,
            None,
            false,
            true,
            None,
            2,
            offset,
            id,
        )?;
        Ok(list.into_iter().map(|a| a.id).collect())
    };
    assert_eq!(page(None, 0)?, ["a", "b"]);
    conn.execute_batch(
        "INSERT INTO read_state(article_id,read_at) VALUES('a',1),('b',1);
         INSERT INTO articles(id,source_id,origin,title,published_ts)
         VALUES('new','demo','personal','新到',10);",
    )?;
    assert_eq!(page(Some("b"), 2)?, ["c", "d"]);
    assert_eq!(page(Some("d"), 4)?, ["e", "f"]);
    assert_eq!(page(Some("f"), 5)?, Vec::<String>::new());
    // 末行已经清除。此时前面还剩新到的一篇。
    conn.execute("DELETE FROM articles WHERE id='b'", [])?;
    assert_eq!(page(Some("b"), 1)?, ["c", "d"]);
    Ok(())
}

#[test]
fn repeat_sync_touches_only_the_fetch_time_and_still_merges_changes() -> Result<()> {
    let mut db = RssDb::open(":memory:".as_ref())?;
    let mut item = RssArticle {
        id: "repeat".into(),
        origin: "personal".into(),
        source_id: "s1".into(),
        title: "相同的标题".into(),
        summary: "原摘要".into(),
        content_html: Some("<p>原始内容</p>".into()),
        published_ts: 810,
        ..Default::default()
    };
    assert_eq!(db.upsert_articles(std::slice::from_ref(&item))?, 1);
    db.set_read("repeat", true)?;
    db.set_bookmark("repeat", true)?;
    // 捕获 SQL 更新的列，避免仅通过运行时间判断优化是否生效。
    db.conn().execute_batch(
        "UPDATE articles SET fetched_at=1 WHERE id='repeat';
         CREATE TEMP TABLE payload_updates (item TEXT);
         CREATE TEMP TRIGGER count_content_changes AFTER UPDATE OF title, content_html, published_ts ON articles
         BEGIN INSERT INTO payload_updates VALUES(NEW.id); END;",
    )?;
    assert_eq!(db.upsert_articles(std::slice::from_ref(&item))?, 0);
    let (ts, updates): (i64, i64) = db.conn().query_row(
        "SELECT fetched_at, (SELECT count(*) FROM payload_updates) FROM articles WHERE id='repeat'",
        [],
        |r| Ok((r.get(0)?, r.get(1)?)),
    )?;
    assert!(ts > 1);
    assert_eq!(updates, 0);
    item.content_html = Some("<p>补全正文</p>".into());
    item.title_zh = Some("更新后的译名".into());
    assert_eq!(db.upsert_articles(std::slice::from_ref(&item))?, 0);
    let stored = db.get_article("repeat")?.unwrap();
    assert_eq!(stored.content_html, item.content_html);
    assert_eq!(stored.title_zh, item.title_zh);
    assert!(stored.is_read && stored.is_bookmarked);
    db.record_sync_tombstone("article", "repeat", 2)?;
    item.title = "已删除的内容不再覆盖".into();
    assert_eq!(db.upsert_articles(&[item])?, 0);
    assert_eq!(db.get_article("repeat")?.unwrap().title, "相同的标题");
    Ok(())
}

#[test]
fn search_treats_wildcards_literally_in_short_terms_body_and_author() -> Result<()> {
    let db = RssDb::open(":memory:".as_ref())?;
    db.conn().execute_batch(
        "INSERT INTO articles(id,source_id,origin,title,content_html) VALUES
         ('a','s','personal','River','<p>水位🎧标定 观测Ai dev_api 99% !</p>'),
         ('b','s','personal','Sea','<p>水位变化 devXapi 990</p>');
         INSERT INTO highlights (id,source_kind,source_author,quote_orig,created_at) VALUES
         ('ha','article','dev_api','水位🎧标定 观测Ai 99% !',1),
         ('hb','article','devXapi','水位变化 990',2);",
    )?;
    for token in [
        "%",
        "_",
        "99%",
        "dev_api",
        "DEV_API",
        "观测AI",
        "测a",
        "!",
        "🎧",
        "标定",
        "水位🎧标定",
    ] {
        let articles = db.list_articles(None, None, None, None, false, false, Some(token), 10)?;
        assert_eq!(articles.len(), 1, "文章 {token}");
        assert_eq!(articles[0].id, "a");
        let highlights = db.list_highlights(None, Some(token))?;
        assert_eq!(highlights.len(), 1, "划线 {token}");
        assert_eq!(highlights[0].id, "ha");
    }
    Ok(())
}
