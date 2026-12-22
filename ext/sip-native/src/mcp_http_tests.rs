//! [INPUT]: 独立书库、本地监听器和 HTTP 客户端。
//! [OUTPUT]: 核对长连接、分块消息、剪藏和扩展操作。
//! [POS]: 只在测试构建中装载。
//! [PROTOCOL]: Update this header on change, then check AGENTS.md
use super::*;
use std::sync::atomic::{AtomicUsize, Ordering};
use tokio::net::TcpListener;

#[test]
fn mcp_keeps_http_connections_but_not_the_previous_requests_permissions() -> anyhow::Result<()> {
    // 本用例会修改单词熟悉度。重复运行和并行的 UI 测试各自使用独立词库。
    let dir = tempfile::tempdir()?;
    let state = Arc::new(crate::test_state::make_test_state(dir.path()));
    crate::knowledge::add_highlight(
        &state,
        &json!({
            "quoteOrig": "Spaced repetition and ambient recall improve language learning.",
            "sourceTitle": "Learning in Context",
            "sourceUrl": "https://example.invalid/ambient-note"
        }),
    )?;
    let activity = Arc::new(Activity::default());
    let endpoint = Arc::new(Endpoint {
        activity: Arc::clone(&activity),
        state: state.clone(),
        tokens: PersistedMcpTokens {
            write_token: "write".into(),
            read_token: "read".into(),
        },
        legacy_token: String::new(),
    });
    state.rt.block_on(async move {
        let listener = TcpListener::bind("127.0.0.1:0").await?;
        let port = listener.local_addr()?.port();
        let accepted = Arc::new(AtomicUsize::new(0));
        let mut connections = tokio::task::JoinSet::new();
        let checks = timeout(Duration::from_secs(15), run_checks(port, &accepted));
        tokio::pin!(checks);
        let result = loop {
            tokio::select! {
                done = &mut checks => break done,
                incoming = listener.accept() => {
                    let (socket, _) = incoming?;
                    accepted.fetch_add(1, Ordering::Relaxed);
                    connections.spawn(Arc::clone(&endpoint).serve(socket));
                }
            }
        };
        // SipState 持有运行时。先释放连接任务的引用，再由测试线程回收运行时。
        connections.shutdown().await;
        assert_eq!(Arc::strong_count(&endpoint), 1);
        result??;
        assert_eq!(activity.posts.load(Relaxed), 7);
        assert_eq!(activity.initialize.load(Relaxed), 1);
        assert_eq!(activity.tools_list.load(Relaxed), 1);
        assert_eq!(activity.unauthorized.load(Relaxed), 1);
        assert_eq!(activity.incomplete.load(Relaxed), 1);
        assert_eq!(activity.invalid_json.load(Relaxed), 1);
        assert!(!activity.summary().contains("DEMO_PRIVATE"));
        Ok(())
    })
}

async fn run_checks(port: u16, accepted: &AtomicUsize) -> anyhow::Result<()> {
    assert!(probe(port, "read").await? > 0);
    assert!(probe(port, "write").await? > 0);
    let base = format!("http://127.0.0.1:{port}");
    let client = reqwest::Client::builder().no_proxy().build()?;
    let request = || {
        client
            .post(format!("{base}/mcp"))
            .json(&json!({"id":3,"jsonrpc":"2.0","method":"ping"}))
    };
    let ok = request().bearer_auth("write").send().await?;
    let connection = accepted.load(Ordering::Relaxed);
    assert_eq!(ok.status(), StatusCode::OK);
    assert_eq!(ok.json::<Value>().await?["id"], 3);
    let unauthed = request().send().await?;
    assert_eq!(unauthed.status(), StatusCode::UNAUTHORIZED);
    assert_eq!(connection, accepted.load(Ordering::Relaxed));
    assert!(unauthed.json::<Value>().await?["error"].is_string());
    let clip = client
        .get(format!("{base}/api/clip/handshake"))
        .bearer_auth("read")
        .send()
        .await?;
    assert_eq!(clip.status(), StatusCode::FORBIDDEN);
    let options = client
        .request(reqwest::Method::OPTIONS, format!("{base}/mcp"))
        .send()
        .await?;
    assert_eq!(options.status(), StatusCode::NO_CONTENT);
    assert!(
        options.headers()[header::ACCESS_CONTROL_ALLOW_HEADERS]
            .to_str()?
            .contains("MCP-Protocol-Version")
    );
    let get = client.get(format!("{base}/mcp?token=read")).send().await?;
    assert_eq!(get.status(), StatusCode::METHOD_NOT_ALLOWED);
    assert_eq!(get.headers()[header::ALLOW], "POST, OPTIONS");
    let too_large = client
        .post(format!("{base}/mcp"))
        .bearer_auth("write")
        .body(reqwest::Body::wrap_stream(
            Full::new(Bytes::from(vec![b' '; MAX_BODY + 1])).into_data_stream(),
        ))
        .send()
        .await?;
    assert_eq!(too_large.status(), StatusCode::PAYLOAD_TOO_LARGE);
    let invalid = client
        .post(format!("{base}/mcp"))
        .bearer_auth("read")
        .body("DEMO_PRIVATE")
        .send()
        .await?
        .json::<Value>()
        .await?;
    assert_eq!(invalid["error"]["code"], -32700);
    for method in ["initialize", "tools/list"] {
        let response = client
            .post(format!("{base}/mcp"))
            .bearer_auth("read")
            .json(&json!({"id":4,"jsonrpc":"2.0","method":method}))
            .send()
            .await?;
        assert_eq!(response.status(), StatusCode::OK);
    }
    assert_eq!(
        request().bearer_auth("read").send().await?.status(),
        StatusCode::OK
    );

    // Extension auto-pair origin guard & full vocab/lookup workflow
    let bad_pair = client
        .post(format!("{base}/api/ext/auto-pair"))
        .header("Origin", "https://evil.example.com")
        .header("X-Sip-Extension", "1")
        .send()
        .await?;
    assert_eq!(bad_pair.status(), StatusCode::FORBIDDEN);

    let good_pair = client
        .post(format!("{base}/api/ext/auto-pair"))
        .header("Origin", "safari-web-extension://test-uuid")
        .header("X-Sip-Extension", "1")
        .send()
        .await?;
    assert_eq!(good_pair.status(), StatusCode::OK);
    let pair_json = good_pair.json::<Value>().await?;
    assert_eq!(pair_json["ok"], true);
    assert_eq!(pair_json["token"], "write");

    let handshake = client
        .get(format!("{base}/api/ext/handshake"))
        .bearer_auth("read")
        .send()
        .await?;
    assert_eq!(handshake.status(), StatusCode::OK);
    let hs_json = handshake.json::<Value>().await?;
    assert_eq!(hs_json["protocolVersion"], 4);
    assert_eq!(pair_json["protocolVersion"], hs_json["protocolVersion"]);
    assert_eq!(pair_json["capabilities"], hs_json["capabilities"]);

    let read_denied = client
        .post(format!("{base}/api/ext/vocab/add"))
        .bearer_auth("read")
        .json(&json!({ "word": "running" }))
        .send()
        .await?;
    assert_eq!(read_denied.status(), StatusCode::FORBIDDEN);

    let add1 = client
        .post(format!("{base}/api/ext/vocab/add"))
        .bearer_auth("write")
        .json(&json!({
            "word": "running",
            "sentence": "She was running fast.",
            "sourceKind": "web",
            "episodeTitle": "Demo Web",
            "sourceUrl": "https://example.com/1"
        }))
        .send()
        .await?;
    assert_eq!(add1.status(), StatusCode::OK);

    let add2 = client
        .post(format!("{base}/api/ext/vocab/add"))
        .bearer_auth("write")
        .json(&json!({
            "word": "ran",
            "sentence": "He ran across the field.",
            "sourceKind": "youtube",
            "episodeTitle": "Demo Video",
            "sourceUrl": "https://www.youtube.com/watch?v=abc&t=12s",
            "thumbnail": "data:image/webp;base64,UklGRh4AAABXRUJQVlA4TBEAAAAvAAAAAAfQ//73v/+BiOh/AAA="
        }))
        .send()
        .await?;
    assert_eq!(add2.status(), StatusCode::OK);

    let idx_res = client
        .get(format!("{base}/api/ext/vocab/index"))
        .bearer_auth("read")
        .send()
        .await?
        .json::<Value>()
        .await?;
    let items = idx_res["items"].as_array().expect("items array");
    let run_item = items
        .iter()
        .find(|it| it["word"].as_str() == Some("run"))
        .expect("lemmatized run item");
    assert!(run_item["contextsCount"].as_u64().unwrap_or(0) >= 2);
    let run_id = run_item["id"].as_str().unwrap().to_string();

    let lookup_res = client
        .post(format!("{base}/api/ext/lookup"))
        .bearer_auth("read")
        .json(&json!({ "text": "running", "offlineOnly": true }))
        .send()
        .await?
        .json::<Value>()
        .await?;
    assert_eq!(lookup_res["ok"], true);
    assert_eq!(lookup_res["dict"]["lemma"], "run");
    assert_eq!(lookup_res["vocab"]["word"], "run");
    let ctxs = lookup_res["vocab"]["contexts"]
        .as_array()
        .expect("contexts array");
    assert!(ctxs.iter().any(|c| {
        c["thumbnail"]
            .as_str()
            .is_some_and(|t| t.starts_with("data:image/webp;base64,"))
    }));

    let fam_res = client
        .post(format!("{base}/api/ext/vocab/familiarity"))
        .bearer_auth("write")
        .json(&json!({ "id": run_id, "level": 5 }))
        .send()
        .await?
        .json::<Value>()
        .await?;
    assert_eq!(fam_res["ok"], true);
    assert_eq!(fam_res["updated"]["familiarity"], 5);

    let idx_after = client
        .get(format!("{base}/api/ext/vocab/index"))
        .bearer_auth("read")
        .send()
        .await?
        .json::<Value>()
        .await?;
    assert!(
        !idx_after["items"]
            .as_array()
            .unwrap()
            .iter()
            .any(|it| it["word"].as_str() == Some("run"))
    );

    let idx_all = client
        .get(format!("{base}/api/ext/vocab/index?includeMastered=1"))
        .bearer_auth("read")
        .send()
        .await?
        .json::<Value>()
        .await?;
    assert!(
        idx_all["items"]
            .as_array()
            .unwrap()
            .iter()
            .any(|it| it["word"].as_str() == Some("run"))
    );

    let scan_res = client
        .post(format!("{base}/api/ext/study/scan-words"))
        .bearer_auth("read")
        .json(&json!({
            "text": "Pure serendipity and ubiquitous heuristics.",
            "level": "cet4"
        }))
        .send()
        .await?
        .json::<Value>()
        .await?;
    assert_eq!(scan_res["ok"], true);
    let scanned_words = scan_res["words"].as_array().expect("words array");
    assert!(scanned_words.iter().any(|w| {
        w["lemma"]
            .as_str()
            .is_some_and(|l| l.eq_ignore_ascii_case("serendipity"))
    }));

    let amb_res = client
        .post(format!("{base}/api/ext/ambient"))
        .bearer_auth("read")
        .json(&json!({
            "title": "Learning in Context",
            "text": "Spaced repetition and ambient recall improve language learning."
        }))
        .send()
        .await?;
    assert_eq!(amb_res.status(), StatusCode::OK);
    let amb_json = amb_res.json::<Value>().await?;
    assert_eq!(amb_json["ok"], true);
    assert_eq!(
        amb_json["connections"][0]["sourceUrl"],
        "https://example.invalid/ambient-note"
    );
    assert!(amb_json["hits"].is_array());

    let bad_pdf = client
        .post(format!("{base}/api/ext/pdf/import-url"))
        .bearer_auth("write")
        .json(&json!({ "url": "file:///etc/passwd" }))
        .send()
        .await?;
    assert_eq!(bad_pdf.status(), StatusCode::BAD_REQUEST);

    // Highlights sync roundtrip (add -> by-url -> update -> delete)
    let hl_add = client
        .post(format!("{base}/api/ext/highlight/add"))
        .bearer_auth("write")
        .json(&json!({
            "quoteOrig": "Context turns reading into intuition.",
            "sourceUrl": "https://example.com/essay#top",
            "sourceTitle": "Essay",
            "color": "green"
        }))
        .send()
        .await?
        .json::<Value>()
        .await?;
    assert_eq!(hl_add["ok"], true);
    let hl_id = hl_add["highlight"]["id"].as_str().unwrap().to_string();

    let hl_list = client
        .get(format!(
            "{base}/api/ext/highlights/by-url?url=https%3A%2F%2Fexample.com%2Fessay%2F"
        ))
        .bearer_auth("read")
        .send()
        .await?
        .json::<Value>()
        .await?;
    assert_eq!(hl_list["ok"], true);
    assert!(
        hl_list["highlights"]
            .as_array()
            .unwrap()
            .iter()
            .any(|h| h["id"].as_str() == Some(hl_id.as_str()))
    );

    let hl_upd = client
        .post(format!("{base}/api/ext/highlight/update"))
        .bearer_auth("write")
        .json(&json!({ "id": hl_id, "note": "Updated note" }))
        .send()
        .await?
        .json::<Value>()
        .await?;
    assert_eq!(hl_upd["ok"], true);

    let hl_del = client
        .post(format!("{base}/api/ext/highlight/delete"))
        .bearer_auth("write")
        .json(&json!({ "id": hl_id }))
        .send()
        .await?
        .json::<Value>()
        .await?;
    assert_eq!(hl_del["ok"], true);

    // Spotlight search
    let search_res = client
        .post(format!("{base}/api/ext/search"))
        .bearer_auth("read")
        .json(&json!({ "query": "Context", "limit": 5 }))
        .send()
        .await?
        .json::<Value>()
        .await?;
    assert_eq!(search_res["ok"], true);
    assert!(search_res["hits"].is_array());

    // EPUB export
    let epub_res = client
        .post(format!("{base}/api/ext/export/epub"))
        .bearer_auth("write")
        .json(&json!({
            "title": "Sip Test Bilingual Essay",
            "author": "Test",
            "url": "https://example.com/essay",
            "html": "<p>Original paragraph.</p><p class=\"sip-ext-tr\">中文译文段落。</p>",
            "addToBookshelf": false
        }))
        .send()
        .await?
        .json::<Value>()
        .await?;
    assert_eq!(epub_res["ok"], true);
    let epub_path = epub_res["path"].as_str().expect("epub path");
    assert!(std::path::Path::new(epub_path).is_file());
    let _ = std::fs::remove_file(epub_path);

    Ok(())
}
