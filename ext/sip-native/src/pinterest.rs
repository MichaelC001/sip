//! [INPUT]: social 解析外部链接。urlencoding 解码画板名。
//! [OUTPUT]: target 统一公开主页、画板和 RSS 地址。large_image 提供大图。
//! [POS]: 只构造 Pinterest 公开源。预览与订阅共用社交 RSS 请求。
//! [PROTOCOL]: Update this header on change, then check AGENTS.md
use crate::social::SocialTarget;

pub(crate) fn target(parts: &[&str]) -> Option<SocialTarget> {
    let user = parts.first()?.to_ascii_lowercase();
    if user.is_empty()
        || !user.chars().all(|c| c.is_ascii_alphanumeric() || c == '_')
        || matches!(
            user.as_str(),
            "pin"
                | "ideas"
                | "search"
                | "today"
                | "explore"
                | "settings"
                | "login"
                | "business"
                | "categories"
                | "shopping"
                | "videos"
                | "home"
                | "signup"
                | "boards"
                | "topics"
                | "discover"
        )
    {
        return None;
    }
    let (path, handle) = match parts {
        [_] | [_, "feed.rss"] => ("feed".to_string(), format!("@{user}")),
        [_, slug] => {
            let raw = slug.strip_suffix(".rss").unwrap_or(slug);
            let board = urlencoding::decode(raw).ok()?.to_lowercase();
            if board.is_empty()
                || board.starts_with('_')
                || board == "feed"
                || !board
                    .chars()
                    .all(|c| c.is_alphanumeric() || matches!(c, '-' | '_'))
            {
                return None;
            }
            (
                urlencoding::encode(&board).into_owned(),
                format!("@{user}/{board}"),
            )
        }
        _ => return None,
    };
    Some(SocialTarget::DirectFeed {
        url: format!("https://www.pinterest.com/{user}/{path}.rss"),
        platform: "pinterest".into(),
        handle,
    })
}

pub(crate) fn large_image(url: &str) -> String {
    url.strip_prefix("https://i.pinimg.com/236x/")
        .map(|path| format!("https://i.pinimg.com/736x/{path}"))
        .unwrap_or_else(|| url.to_owned())
}

#[cfg(test)]
mod tests {
    use crate::social::{preview_social, resolve_social_target, subscribe_social};

    #[test]
    fn pinterest_addresses_round_trip() {
        for (url, path) in [
            ("pinterest.com/Unsplash/?ref=home", "unsplash/feed.rss"),
            (
                "https://www.pinterest.com/Contemporist/Architecture/",
                "contemporist/architecture.rss",
            ),
            (
                "https://www.pinterest.com/joe/设计/",
                "joe/%E8%AE%BE%E8%AE%A1.rss",
            ),
        ] {
            let target = resolve_social_target(url).unwrap();
            assert_eq!(target.platform(), "pinterest");
            let canonical = format!("https://www.pinterest.com/{path}");
            assert_eq!(target.canonical_url(), canonical);
            assert_eq!(
                target.feed_identity(),
                resolve_social_target(&canonical).unwrap().feed_identity()
            );
        }
        for path in [
            "",
            "search/pins",
            "pin/12345",
            "ideas/art/123",
            "joe/_saved",
            "joe/a%2Fb",
        ] {
            assert!(resolve_social_target(&format!("https://pinterest.com/{path}")).is_none());
        }
        assert!(resolve_social_target("https://pinterest.com.example.org/user/").is_none());
        assert_eq!(
            super::large_image("https://i.pinimg.com/236x/a.jpg"),
            "https://i.pinimg.com/736x/a.jpg"
        );
    }

    #[test]
    #[ignore = "手动验收 Pinterest 公开源，需要联网"]
    fn pinterest_live_preview_and_subscription() {
        let dir = tempfile::tempdir().unwrap();
        let state = crate::test_state::make_test_state(dir.path());
        state.rt.block_on(async {
            let url = "https://www.pinterest.com/contemporist/architecture/";
            let preview = preview_social(&state, url, None).await.unwrap();
            assert_eq!(preview["platform"], "pinterest");
            let articles = preview["articles"].as_array().unwrap();
            assert!(!articles.is_empty());
            let first = &articles[0];
            assert!(first["link"]
                .as_str()
                .unwrap()
                .starts_with("https://www.pinterest.com/pin/"));
            let meta: serde_json::Value =
                serde_json::from_str(first["socialMetaJson"].as_str().unwrap()).unwrap();
            let src = meta["images"][0].as_str().unwrap();
            assert!(src.starts_with("https://i.pinimg.com/736x/"));
            let image = state
                .http()
                .get(src)
                .send()
                .await
                .unwrap()
                .error_for_status()
                .unwrap();
            assert!(image.headers()["content-type"]
                .to_str()
                .unwrap()
                .starts_with("image/"));
            let (feed, count) = subscribe_social(&state, url, None, None).await.unwrap();
            assert_eq!(feed.platform, "pinterest");
            assert_eq!(preview["feedUrl"], feed.url);
            assert!(count > 0);
            println!("Pinterest preview={} subscribed={count}", articles.len());
        });
    }
}
