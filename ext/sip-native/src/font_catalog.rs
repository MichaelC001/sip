//! [INPUT]: SipState 提供 HTTP 客户端。book_fonts 保存导入副本。
//! [OUTPUT]: preview 只缓存已核验字节。add 按内容编号入库。
//! [POS]: 阅读字体目录只接受固定编号。回环服务只读缓存。
//! [PROTOCOL]: Update this header on change, then check AGENTS.md
use crate::{book_db::sha256_bytes, book_fonts, state::SipState};
use anyhow::{Result, anyhow, ensure};
use serde_json::{Value, json};
use std::{sync::Arc, time::Duration};
use tokio::sync::Mutex;

struct Font {
    id: &'static str,
    name: &'static str,
    repo: &'static str,
    revision: &'static str,
    file: &'static str,
    size: usize,
    digest: &'static str,
    preview: Mutex<Option<Arc<Vec<u8>>>>,
}

// OSFCC 收录的 ButTaiwan 2.100，TC 常规字重。上游各仓库附 OFL 1.1。
static FONTS: [Font; 3] = [
    Font {
        id: "genyo",
        name: "源样明体",
        repo: "genyo-font",
        revision: "880b7c9721b62ae813b737cdeca23fccba7d665b",
        file: "GenYoMin2TC-R.otf",
        size: 16_226_288,
        digest: "585606291e7b73a4fcee260d2da291568e1c87ce5b111e8486dee69110638c5f",
        preview: Mutex::const_new(None),
    },
    Font {
        id: "genyog",
        name: "源样黑体",
        repo: "genyog-font",
        revision: "1f06b99e2ca9ba1aa06dc26701e1a900ffa57a91",
        file: "GenYoGothic2TC-R.otf",
        size: 10_759_512,
        digest: "8f49bf82d2f47148eb54696c5c91dbe9d98d7f97f25e5a591dafab5ef8243f80",
        preview: Mutex::const_new(None),
    },
    Font {
        id: "gensen",
        name: "源泉圆体",
        repo: "gensen-font",
        revision: "d347d3fffcb45e08857052433a0b432ed4f7ace8",
        file: "GenSenRounded2TC-R.otf",
        size: 16_182_764,
        digest: "86b50c3309e232bf51e11c75dbd2f3b37f1efef7e1c02ed221e1d3387d6c38f1",
        preview: Mutex::const_new(None),
    },
];

fn lookup(id: &str) -> Result<&'static Font> {
    FONTS
        .iter()
        .find(|f| f.id == id)
        .ok_or_else(|| anyhow!("未知开源字体"))
}

impl Font {
    fn urls(&self) -> [String; 2] {
        let (repo, rev, file) = (self.repo, self.revision, self.file);
        [
            format!("https://raw.githubusercontent.com/ButTaiwan/{repo}/{rev}/otf/TC/{file}"),
            format!("https://cdn.jsdelivr.net/gh/ButTaiwan/{repo}@{rev}/otf/TC/{file}"),
        ]
    }

    fn custom_id(&self) -> String {
        format!("cf-{}", &self.digest[..10])
    }

    async fn download(&self, http: &reqwest::Client, url: &str) -> Result<Vec<u8>> {
        let mut response = http
            .get(url)
            .timeout(Duration::from_secs(75))
            .send()
            .await?
            .error_for_status()?;
        if let Some(size) = response.content_length() {
            ensure!(size == self.size as u64, "字体文件大小不符");
        }
        let mut bytes = Vec::with_capacity(self.size);
        while let Some(chunk) = response.chunk().await? {
            ensure!(
                chunk.len() <= self.size - bytes.len(),
                "字体文件超出预期大小"
            );
            bytes.extend_from_slice(&chunk);
        }
        ensure!(
            bytes.len() == self.size && sha256_bytes(&bytes) == self.digest,
            "字体校验失败"
        );
        Ok(bytes)
    }

    async fn load(&self, http: &reqwest::Client) -> Result<()> {
        // 同款请求共享下载。锁只覆盖本字体，不阻塞其他字体及书库读写。
        let mut preview = self.preview.lock().await;
        if preview.is_none() {
            let [official, mirror] = self.urls();
            let bytes = match self.download(http, &official).await {
                Ok(bytes) => bytes,
                Err(_) => self.download(http, &mirror).await?,
            };
            *preview = Some(Arc::new(bytes));
        }
        Ok(())
    }

    async fn add(&self, state: &SipState) -> Result<Value> {
        let mut preview = self.preview.lock().await;
        let db = state.book_db.lock();
        let result = if let Some(bytes) = preview.as_ref() {
            book_fonts::store(&db, self.name, "otf", bytes, false)?
        } else {
            // 首次提交已成功但回包丢失时，重试返回同一条目。
            let app = db.get_appearance();
            let id = self.custom_id();
            let font = app
                .custom_fonts
                .iter()
                .find(|f| {
                    f.id == id && book_fonts::managed_path(&db, f).is_some_and(|p| p.is_file())
                })
                .ok_or_else(|| anyhow!("请先预览字体"))?;
            json!({ "appearance": app, "font": font })
        };
        *preview = None;
        Ok(result)
    }
}

pub async fn preview(state: &SipState, id: &str) -> Result<Value> {
    let font = lookup(id)?;
    font.load(&state.http()).await?;
    let server = &state.book_server;
    Ok(
        json!({ "url": format!("{}/fonts/catalog/{}.otf?token={}", server.base_url(), font.id, server.token) }),
    )
}

pub async fn add(state: &SipState, id: &str) -> Result<Value> {
    lookup(id)?.add(state).await
}

pub fn cached(id: &str) -> Option<Arc<Vec<u8>>> {
    lookup(id).ok()?.preview.try_lock().ok()?.clone()
}

pub fn clear(custom_id: &str) {
    if let Some(font) = FONTS.iter().find(|f| f.custom_id() == custom_id) {
        if let Ok(mut preview) = font.preview.try_lock() {
            *preview = None;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_state::make_test_state;

    #[test]
    fn catalog_ids_are_closed_and_revisions_are_fixed() {
        for input in ["", "../genyo", "genyo.otf", "https://example.com/font.otf"] {
            assert!(lookup(input).is_err());
            assert!(cached(input).is_none());
        }
        for font in &FONTS {
            assert_eq!(hex::decode(font.digest).unwrap().len(), 32);
            assert_eq!(hex::decode(font.revision).unwrap().len(), 20);
            for url in font.urls() {
                assert!(url.starts_with("https://") && url.contains(font.revision));
                assert!(url.ends_with(font.file));
            }
        }
    }

    #[test]
    fn preview_never_fetches_from_loopback_and_checks_size_and_hash() -> Result<()> {
        let temp = tempfile::tempdir()?;
        let state = make_test_state(temp.path());
        let server = &state.book_server;
        let url = format!("{}/fonts/catalog/genyo.otf", server.base_url());
        let authed = format!("{url}?token={}", server.token);
        let client = reqwest::Client::builder().no_proxy().build()?;
        state.rt.block_on(async {
            assert_eq!(client.get(&url).send().await?.status(), 403);
            assert_eq!(client.get(&authed).send().await?.status(), 404);
            let font = lookup("genyo")?;
            let bytes = b"OTTO-test";
            *font.preview.lock().await = Some(Arc::new(bytes.to_vec()));
            let response = client.get(&authed).send().await?;
            assert_eq!(response.headers()["content-type"], "font/otf");
            assert_eq!(response.bytes().await?.as_ref(), bytes);
            assert!(font.download(&client, &authed).await.is_err());
            let bad_hash = Font {
                id: font.id,
                name: font.name,
                repo: font.repo,
                revision: font.revision,
                file: font.file,
                size: bytes.len(),
                digest: font.digest,
                preview: Mutex::new(None),
            };
            assert!(bad_hash.download(&client, &authed).await.is_err());
            clear(&font.custom_id());
            assert!(cached("genyo").is_none());
            Ok(())
        })
    }

    #[test]
    fn add_keeps_reader_settings_and_never_overwrites_a_namesake() -> Result<()> {
        let temp = tempfile::tempdir()?;
        let state = make_test_state(temp.path());
        let original = book_fonts::store(&state.book_db.lock(), "源样黑体", "otf", b"first", true)?;
        let font = lookup("genyog")?;
        assert!(state.rt.block_on(add(&state, font.id)).is_err());
        *font.preview.blocking_lock() = Some(Arc::new(b"second".to_vec()));
        let added = state.rt.block_on(add(&state, font.id))?;
        assert!(cached(font.id).is_none());
        assert_eq!(added["appearance"]["fontFamily"], "源样黑体");
        assert_eq!(added["font"]["name"], "源样黑体 (2)");
        let repeated =
            book_fonts::store(&state.book_db.lock(), "另一文件名", "otf", b"second", false)?;
        assert_eq!(repeated["font"], added["font"]);
        assert_eq!(
            repeated["appearance"]["customFonts"]
                .as_array()
                .unwrap()
                .len(),
            2
        );
        let path = added["font"]["filePath"].as_str().unwrap();
        assert_eq!(std::fs::read(path)?, b"second");
        book_fonts::delete(&state.book_db.lock(), added["font"]["id"].as_str().unwrap())?;
        assert!(!std::path::Path::new(path).exists());
        assert_eq!(
            std::fs::read(original["font"]["filePath"].as_str().unwrap())?,
            b"first"
        );
        Ok(())
    }
}
