/**
 * [INPUT]: 日报放映室提交的原片、重用动作和单次风格。父模块负责解析日报预设。
 * [OUTPUT]: job_payload 将日报动作转成视频管线参数。缺少明确风格时拒绝重绘。
 * [POS]: 只构造任务，不调用模型或写入偏好。换画幅与单镜重做不继承重绘风格。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
use super::visual_style_prompt;
use anyhow::{Result, bail};
use serde_json::{Value, json};

fn restyle_hint(request: &Value) -> Result<&str> {
    if let Some(hint) = request["reuseAction"]["creativeHint"].as_str() {
        if hint.trim().is_empty() {
            bail!("请填写重绘提示，或选择一种风格");
        }
        return Ok(hint.trim());
    }
    // 兼容旧放映室的日报预设。只有明确选择导演自由时才允许自动匹配。
    match request["visualStyle"].as_str() {
        Some(style @ ("editorial_paper" | "editorial_ink" | "modern_news" | "auto")) => {
            Ok(visual_style_prompt(style))
        }
        _ => bail!("请选择重绘风格，或填写风格提示"),
    }
}

pub(super) fn job_payload(
    request: &Value,
    mode: &str,
    date: &str,
    fingerprint: &str,
) -> Result<Value> {
    let action = &request["reuseAction"];
    let ratio = action["aspectRatio"]
        .as_str()
        .or_else(|| request["aspectRatio"].as_str())
        .unwrap_or("9:16");
    let format = request["format"].as_str().unwrap_or(if ratio == "16:9" {
        "fast_landscape"
    } else {
        "fast_vertical"
    });
    let mut job = json!({
        "contentKind": "daily_briefing",
        "mode": mode,
        "sourceJobId": action["sourceJobId"].as_str().unwrap_or("").trim(),
        "aspectRatio": ratio,
        "quality": "1080p",
        "briefingMeta": {
            "date": date,
            "format": format,
            "briefingFingerprint": fingerprint,
            "singleItemId": request["singleItemId"],
            "selectedItemIds": request["selectedItemIds"],
        }
    });
    if mode == "restyle" {
        job["productionMode"] = json!("custom");
        job["creativeHint"] = json!(restyle_hint(request)?);
    }
    if let Some(idx) = action["sceneIndex"].as_u64() {
        job["sceneIndex"] = json!(idx);
    }
    if let Some(inst) = action["refineInstruction"].as_str() {
        job["refineInstruction"] = json!(inst);
    }
    Ok(job)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn job(request: Value) -> Result<Value> {
        job_payload(&request, "restyle", "2026-05-10", "tide")
    }

    #[test]
    fn restyle_preserves_source_and_explicit_direction() {
        let result = job(json!({
            "visualStyle": "modern_news",
            "format": "full_edition",
            "aspectRatio": "3:4",
            "singleItemId": "wind",
            "selectedItemIds": ["wind"],
            "reuseAction": { "sourceJobId":"vid-wind", "creativeHint":"  立体书｜纸页沿折痕展开  " }
        }))
        .unwrap();
        assert_eq!(result["mode"], "restyle");
        assert_eq!(result["sourceJobId"], "vid-wind");
        assert_eq!(result["creativeHint"], "立体书｜纸页沿折痕展开");
        assert_eq!(result["productionMode"], "custom");
        assert_eq!(result["aspectRatio"], "3:4");
        assert_eq!(
            result["briefingMeta"],
            json!({
                "date":"2026-05-10","format":"full_edition","briefingFingerprint":"tide",
                "singleItemId":"wind","selectedItemIds":["wind"]
            })
        );
    }

    #[test]
    fn only_explicit_choices_start_restyle() {
        for name in ["editorial_paper", "editorial_ink", "modern_news", "auto"] {
            let j = job(json!({"visualStyle": name})).unwrap();
            assert_eq!(j["creativeHint"], visual_style_prompt(name));
            assert_eq!(j["creativeHint"] == "auto", name == "auto");
        }
        assert!(job(json!({})).is_err());
        assert!(job(json!({"visualStyle":"unknown"})).is_err());
        assert!(job(json!({"visualStyle":"auto","reuseAction":{"creativeHint":"  "}})).is_err());
    }

    #[test]
    fn other_actions_keep_their_own_inputs() {
        let request = json!({
            "visualStyle": "editorial_paper", "aspectRatio":"9:16",
            "reuseAction": {"creativeHint":"旧草稿","aspectRatio":"16:9","sceneIndex":2,"refineInstruction":"改变景别"}
        });
        for mode in ["reframe", "reshoot", "refine"] {
            let j = job_payload(&request, mode, "2026-05-10", "tide").unwrap();
            assert!(j.get("creativeHint").is_none() && j.get("productionMode").is_none());
            assert_eq!(j["aspectRatio"], "16:9");
            assert_eq!(j["briefingMeta"]["format"], "fast_landscape");
            assert_eq!(j["sceneIndex"], 2);
            assert_eq!(j["refineInstruction"], "改变景别");
        }
    }
}
