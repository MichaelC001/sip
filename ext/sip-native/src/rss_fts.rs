/**
 * [INPUT]: 使用 articles、highlights 和已有的 trigram 索引。
 * [OUTPUT]: install 在单个事务中升级索引键与增删改触发器。
 * [POS]: RssDb 打开写连接时调用。查询仍使用原有 FTS 表和文本 ID。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
use anyhow::Result;
use rusqlite::{Connection, Transaction, TransactionBehavior};

// 主表使用文本主键。VACUUM 可改写它的隐式 rowid。
// 单独保存 FTS 文档号，沿用旧索引，避免重新分词。
const INDEX_VERSION: &str = "fts5_document_keys_v2";

fn installed(conn: &Connection) -> Result<bool> {
    Ok(conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM kv_settings WHERE key = ? AND value = '1')
          AND (SELECT count(*) FROM sqlite_schema WHERE name IN (
              'articles_fts', 'highlights_fts', 'article_search_keys', 'highlight_search_keys',
              'trg_articles_fts_ai', 'trg_articles_fts_au', 'trg_articles_fts_ad',
              'trg_highlights_fts_ai', 'trg_highlights_fts_au', 'trg_highlights_fts_ad')) = 10",
        [INDEX_VERSION],
        |r| r.get(0),
    )?)
}

pub(super) fn install(conn: &Connection) -> Result<()> {
    if installed(conn)? {
        return Ok(());
    }
    let tx = Transaction::new_unchecked(conn, TransactionBehavior::Immediate)?;
    // 另一个 Sip 进程在等待写锁期间也能完成升级。
    if !installed(&tx)? {
        install_index(
            &tx,
            "article",
            &["title", "title_zh", "summary", "source_name"],
            false,
        )?;
        install_index(
            &tx,
            "highlight",
            &[
                "quote_orig",
                "quote_zh",
                "note",
                "source_title",
                "tags_json",
            ],
            true,
        )?;
        // 保留旧版本的初始化标志，回退后不会覆盖文档号。
        tx.execute(
            "INSERT OR REPLACE INTO kv_settings(key,value) VALUES
            ('fts5_trigram_v1','1'), (?1,'1')",
            [INDEX_VERSION],
        )?;
    }
    tx.commit()?;
    Ok(())
}

// 表名和字段名仅取自上方两个常量调用。文章与划线共用一套更新规则。
fn install_index(
    tx: &Transaction<'_>,
    kind: &str,
    fields: &[&str],
    soft_delete: bool,
) -> Result<()> {
    let table = format!("{kind}s");
    let fts = format!("{table}_fts");
    let keys = format!("{kind}_search_keys");
    let id = format!("{kind}_id");
    let columns = fields.join(", ");
    let values = |prefix: &str| {
        fields
            .iter()
            .map(|f| {
                let empty = if *f == "tags_json" { "[]" } else { "" };
                format!("COALESCE({prefix}{f},'{empty}')")
            })
            .collect::<Vec<_>>()
            .join(", ")
    };
    let eligible = if soft_delete {
        "deleted_at IS NULL"
    } else {
        "1"
    };
    let active = if soft_delete {
        "NEW.deleted_at IS NULL"
    } else {
        "1"
    };
    let mut watched = vec!["id"];
    watched.extend_from_slice(fields);
    if soft_delete {
        watched.push("deleted_at");
    }
    let changed = watched
        .iter()
        .map(|f| format!("OLD.{f} IS NOT NEW.{f}"))
        .collect::<Vec<_>>()
        .join(" OR ");

    tx.execute_batch(&format!(
        "
        CREATE VIRTUAL TABLE IF NOT EXISTS {fts} USING fts5(
            {id} UNINDEXED, {columns}, tokenize='trigram'
        );
        DROP TRIGGER IF EXISTS trg_{fts}_ai;
        DROP TRIGGER IF EXISTS trg_{fts}_au;
        DROP TRIGGER IF EXISTS trg_{fts}_ad;
        CREATE TABLE IF NOT EXISTS {keys} (
            docid INTEGER PRIMARY KEY, item_id TEXT NOT NULL UNIQUE
        );
        DELETE FROM {keys};
        INSERT OR IGNORE INTO {keys}(docid, item_id) SELECT rowid, {id} FROM {fts};
    "
    ))?;

    // 冷启动前已有不完整旧索引时，仅重建失配的派生表。
    let inconsistent: bool = tx.query_row(&format!("
        SELECT (SELECT count(*) FROM {keys}) != (SELECT count(*) FROM {fts})
            OR (SELECT count(*) FROM {keys}) != (SELECT count(*) FROM {table} WHERE {eligible})
            OR EXISTS(SELECT 1 FROM {table} WHERE {eligible} AND id NOT IN (SELECT item_id FROM {keys}))"),
        [], |r| r.get(0))?;
    if inconsistent {
        tx.execute_batch(&format!(
            "
            DELETE FROM {fts};
            DELETE FROM {keys};
            INSERT INTO {fts}({id}, {columns}) SELECT id, {} FROM {table} WHERE {eligible};
            INSERT INTO {keys}(docid, item_id) SELECT rowid, {id} FROM {fts};
        ",
            values("")
        ))?;
    }

    // REPLACE 不保证触发主表的删除触发器，写入前按文本 ID 清掉旧文档。
    let remove = |prefix: &str| {
        format!(
            "
        DELETE FROM {fts} WHERE rowid = (SELECT docid FROM {keys} WHERE item_id = {prefix}.id);
        DELETE FROM {keys} WHERE item_id = {prefix}.id;"
        )
    };
    let insert = format!(
        "
        INSERT INTO {keys}(item_id) SELECT NEW.id WHERE {active};
        INSERT INTO {fts}(rowid, {id}, {columns})
            SELECT docid, NEW.id, {} FROM {keys} WHERE item_id = NEW.id;",
        values("NEW.")
    );
    tx.execute_batch(&format!(
        "
        CREATE TRIGGER trg_{fts}_ai AFTER INSERT ON {table} BEGIN
            {replace}
            {insert}
        END;
        CREATE TRIGGER trg_{fts}_au AFTER UPDATE OF {watched} ON {table}
        WHEN {changed} BEGIN
            {remove_old}
            DELETE FROM {fts} WHERE OLD.id IS NOT NEW.id
                AND rowid = (SELECT docid FROM {keys} WHERE item_id = NEW.id);
            DELETE FROM {keys} WHERE OLD.id IS NOT NEW.id AND item_id = NEW.id;
            {insert}
        END;
        CREATE TRIGGER trg_{fts}_ad AFTER DELETE ON {table} BEGIN
            {remove_old}
        END;
    ",
        watched = watched.join(", "),
        replace = remove("NEW"),
        remove_old = remove("OLD")
    ))?;
    Ok(())
}
