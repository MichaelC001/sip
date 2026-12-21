//! One-shot Codex image generation uses a dedicated process. It must never
//! change the tool or sandbox policy of a pooled text thread.
use super::*;
use crate::text::Codex;

pub struct ImageRequest<'a> {
    /// A trusted output directory. The CLI receives workspace write access.
    pub cwd: &'a Path,
    pub text: &'a str,
    pub model: Option<&'a str>,
    pub service_name: Option<&'a str>,
    pub timeout: Duration,
}

/// The last completed image and the accompanying text. Base64 is passed
/// through for the host's decoder. The SDK never reads a peer-supplied path.
#[derive(Default)]
pub struct ImageResponse {
    pub base64: Option<String>,
    pub saved_path: Option<PathBuf>,
    pub revised_prompt: Option<String>,
    pub message: String,
}

fn field<'a>(value: &'a Value, key: &str) -> Option<&'a str> {
    value[key].as_str().filter(|s| !s.is_empty())
}

fn inline(raw: &str) -> String {
    raw.split_once(";base64,")
        .map_or(raw, |(_, body)| body)
        .to_owned()
}

fn local_path(raw: &str) -> Option<PathBuf> {
    if raw.starts_with("file://") {
        url::Url::parse(raw).ok()?.to_file_path().ok()
    } else {
        Some(PathBuf::from(raw))
    }
}

pub(super) async fn generate(
    options: &PoolOptions,
    target: &Target,
    request: ImageRequest<'_>,
) -> Result<ImageResponse> {
    target.validate()?;
    let mut opts = Options::new(&target.executable, request.cwd);
    opts.env.clone_from(&target.env);
    opts.client_name.clone_from(&options.client_name);
    opts.client_version.clone_from(&options.client_version);
    opts.timeout = request.timeout;
    let mut client = Client::<Codex>::codex(opts).await?;
    let mut image = ImageResponse::default();
    let mut deferred = None;
    let mut start = serde_json::json!({
        "cwd":request.cwd, "ephemeral":true, "approvalPolicy":"never",
        "sandbox":"workspace-write", "environments":[], "dynamicTools":[],
        // Some app-server/provider pairs emit only the raw generation item.
        "experimentalRawEvents":true
    });
    if let Some(name) = request.service_name {
        start["serviceName"] = Value::from(name);
    }
    let prompt = Prompt {
        text: request.text,
        model: request.model,
        ..Prompt::default()
    };
    let result = client
        .turn(
            start,
            prompt,
            std::future::pending(),
            |_| {},
            |thread, turn, item| {
                if !matches!(
                    item["type"].as_str(),
                    Some("imageGeneration" | "imageView" | "image_generation_call")
                ) || item["status"] == "failed"
                    || !item["failure"].is_null()
                {
                    return;
                }
                let data = field(item, "result").map(inline);
                let path = field(item, "savedPath")
                    .or_else(|| field(item, "path"))
                    .and_then(local_path);
                // Newer servers sometimes return just an attachment identity. Request
                // that specific generated item from the same thread before closing it.
                let read = if data.is_none() && path.is_none() && field(item, "fileId").is_some() {
                    turn.zip(field(item, "id")).map(|(turn, id)| {
                        serde_json::json!({
                            "threadId":thread,"turnId":turn,"itemId":id,"index":0
                        })
                    })
                } else {
                    None
                };
                // Prefer an inline result to the projected attachment that
                // can follow it. No second RPC or file read is needed then.
                if data.is_none() && image.base64.is_some() {
                    return;
                }
                if data.is_some() || path.is_some() || read.is_some() {
                    deferred = read;
                    image.base64 = data;
                    image.saved_path = path;
                    image.revised_prompt = field(item, "revisedPrompt")
                        .or_else(|| field(item, "revised_prompt"))
                        .map(str::to_owned);
                }
            },
        )
        .await;
    let result = async {
        image.message = result?;
        if let Some(params) = deferred {
            let reply = client.read_image(params).await?;
            image.base64 = field(&reply, "result").map(inline);
        }
        Ok(image)
    }
    .await;
    let _ = client.close().await;
    result
}
