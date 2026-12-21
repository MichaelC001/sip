/**
 * [INPUT]: 通过 http_client 获取 Sip 最近一次正式发布及其文件清单。
 * [OUTPUT]: latest_windows 返回有完整安装包的正式版本号和文件大小。
 * [POS]: 仅供设置页手动检查。应用不运行下载的文件，不改动 NSH 的安装逻辑。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
use anyhow::{Context, Result, ensure};
use serde_json::{Value, json};
use std::time::Duration;

pub(crate) async fn latest_windows() -> Result<Value> {
    let release = crate::http_client::client()
        .get("https://api.github.com/repos/joeseesun/sip/releases/latest")
        .header("User-Agent", "Sip-Desktop")
        .timeout(Duration::from_secs(12))
        .send()
        .await?
        .error_for_status()?
        .json::<Value>()
        .await?;
    windows_asset(&release)
}

fn windows_asset(release: &Value) -> Result<Value> {
    ensure!(
        release["draft"] == false && release["prerelease"] == false,
        "没有可用的正式版"
    );
    let version = release["tag_name"]
        .as_str()
        .and_then(|tag| tag.strip_prefix('v'))
        .context("无法读取正式版本号")?;
    ensure!(
        version.split('.').count() == 3
            && version.split('.').all(|part| {
                !part.is_empty()
                    && part.bytes().all(|b| b.is_ascii_digit())
                    && part.parse::<u32>().is_ok()
            }),
        "发布版本号异常"
    );
    let name = format!("Sip-{version}-windows-x86_64.zip");
    let url = format!("https://github.com/joeseesun/sip/releases/download/v{version}/{name}");
    let size = release["assets"]
        .as_array()
        .and_then(|a| {
            a.iter().find(|a| {
                a["name"] == name && a["state"] == "uploaded" && a["browser_download_url"] == url
            })
        })
        .and_then(|a| a["size"].as_u64())
        .filter(|&n| n > 0)
        .context("Windows 安装包仍在准备中，请稍后重新检查")?;
    Ok(json!({"version":version, "size": size}))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn windows_desktop_ignores_drafts_other_platforms_and_unrelated_downloads() -> Result<()> {
        let release = json!({
            "draft":false, "prerelease":false, "tag_name":"v1.2.3",
            "assets":[{"name":"Sip-1.2.3-windows-x86_64.zip","size":123,"state":"uploaded",
            "browser_download_url":"https://github.com/joeseesun/sip/releases/download/v1.2.3/Sip-1.2.3-windows-x86_64.zip"}]
        });
        assert_eq!(
            windows_asset(&release)?,
            json!({"version":"1.2.3","size":123})
        );
        for (field, value) in [
            ("draft", json!(true)),
            ("prerelease", json!(true)),
            ("assets", json!([])),
            ("tag_name", json!("v1.2.3/other")),
        ] {
            let mut changed = release.clone();
            changed[field] = value;
            assert!(windows_asset(&changed).is_err());
        }
        let mut redirected = release;
        redirected["assets"][0]["browser_download_url"] = json!("https://example.org/app.zip");
        assert!(windows_asset(&redirected).is_err());
        Ok(())
    }

    #[tokio::test]
    #[ignore = "发布前显式读取 GitHub 最新正式版"]
    async fn live_windows_release_manifest() -> Result<()> {
        let result = latest_windows().await?;
        println!("Current Windows release {result}");
        Ok(())
    }
}
