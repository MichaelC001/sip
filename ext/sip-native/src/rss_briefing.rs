/**
 * [INPUT]: RssDb 的 SQLite 连接。简报提供本期文章 ID 和换篇前的缓存。
 * [OUTPUT]: 按 ID 读取和原子写入已读状态。换篇时校验原版并同时记录偏好。
 * [POS]: 简报包含未入库的公共通讯。直接查 read_state，避免受文章列表分页影响。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
use super::RssDb;
use anyhow::{ensure, Result};
use rusqlite::params;
use std::collections::HashSet;

impl RssDb {
    pub(crate) fn briefing_read_ids(&self, ids: &[&str]) -> Result<HashSet<String>> {
        if ids.is_empty() {
            return Ok(HashSet::new());
        }
        let mut stmt = self.conn.prepare_cached(
            "SELECT article_id FROM read_state WHERE article_id IN (SELECT value FROM json_each(?1))",
        )?;
        let rows = stmt.query_map([serde_json::to_string(ids)?], |row| row.get::<_, String>(0))?;
        Ok(rows.collect::<rusqlite::Result<HashSet<_>>>()?)
    }

    pub(crate) fn mark_briefing_ids(&self, ids: &[String], read: bool) -> Result<usize> {
        let ids: HashSet<&str> = ids
            .iter()
            .map(String::as_str)
            .filter(|id| !id.trim().is_empty())
            .collect();
        if ids.is_empty() {
            return Ok(0);
        }
        let values = serde_json::to_string(&ids)?;
        if read {
            self.conn.execute(
                "INSERT OR REPLACE INTO read_state(article_id,read_at) SELECT value,?2 FROM json_each(?1)",
                params![values, chrono::Utc::now().timestamp_millis()],
            )?;
        } else {
            self.conn.execute(
                "DELETE FROM read_state WHERE article_id IN (SELECT value FROM json_each(?1))",
                [values],
            )?;
        }
        Ok(ids.len())
    }

    pub(crate) fn replace_briefing_issue(
        &self,
        key: &str,
        expected: &str,
        updated: &str,
        item_id: &str,
        source_id: &str,
        meta: &str,
    ) -> Result<()> {
        // 选文期间不占用写锁。提交时再确认没有人换过这一期。
        let tx = self.conn.unchecked_transaction()?;
        let changed = tx.execute(
            "UPDATE kv_settings SET value=?3 WHERE key=?1 AND value=?2",
            params![key, expected, updated],
        )?;
        ensure!(changed == 1, "本期内容已更新，请重新打开简报");
        self.record_behavior_event(item_id, "article", source_id, "not_interested", 1.0, meta)?;
        tx.commit()?;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::Path;

    #[test]
    fn state_includes_archived_and_public_articles_and_deduplicates_ids() -> Result<()> {
        let db = RssDb::open(Path::new(":memory:"))?;
        let ids = ["archive", "external", "archive", " "].map(String::from);
        assert_eq!(db.mark_briefing_ids(&ids, true)?, 2);
        db.set_read("unrelated", true)?;
        let read = db.briefing_read_ids(&["external", "archive", "unknown"])?;
        assert_eq!(read, HashSet::from(["archive".into(), "external".into()]));
        assert_eq!(db.mark_briefing_ids(&ids, false)?, 2);
        assert_eq!(
            db.briefing_read_ids(&["archive", "external", "unrelated"])?,
            HashSet::from(["unrelated".into()])
        );
        Ok(())
    }

    #[test]
    fn failed_batch_never_marks_part_of_a_story() -> Result<()> {
        let db = RssDb::open(Path::new(":memory:"))?;
        db.conn.execute_batch(
            "CREATE TRIGGER fail_batch BEFORE INSERT ON read_state WHEN new.article_id='b'
             BEGIN SELECT RAISE(ABORT,'test'); END;",
        )?;
        assert!(db
            .mark_briefing_ids(&["a".into(), "b".into()], true)
            .is_err());
        assert!(db.briefing_read_ids(&["a", "b"])?.is_empty());
        Ok(())
    }

    #[test]
    fn stale_or_failed_swap_never_changes_preferences_or_drops_content() -> Result<()> {
        let db = RssDb::open(Path::new(":memory:"))?;
        db.set_kv("issue", "first")?;
        let swap =
            |old| db.replace_briefing_issue("issue", old, "next", "article", "source", "tag");
        assert!(swap("expired").is_err());
        assert_eq!(db.get_kv("issue").as_deref(), Some("first"));
        assert!(db.list_recent_behavior_events(1, 10)?.is_empty());
        db.conn.execute_batch(
            "CREATE TRIGGER fail_pref BEFORE INSERT ON behavior_events BEGIN SELECT RAISE(ABORT,'test'); END;",
        )?;
        assert!(swap("first").is_err());
        assert_eq!(db.get_kv("issue").as_deref(), Some("first"));
        db.conn.execute_batch("DROP TRIGGER fail_pref;")?;
        swap("first")?;
        assert_eq!(db.get_kv("issue").as_deref(), Some("next"));
        assert_eq!(db.list_recent_behavior_events(1, 10)?.len(), 1);
        Ok(())
    }
}
