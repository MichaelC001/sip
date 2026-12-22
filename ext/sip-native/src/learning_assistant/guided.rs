//! [INPUT]: 读者点击的原句或核对后的练习。界面提供语言和导读问题。
//! [OUTPUT]: 生成单轮短答请求。原句用已有选读卡保存定位信息。
//! [POS]: 返回 chat 的 ModelTurn。两类问答复用普通会话的流式生成和取消。原句问答只用读者选中的材料。
//! [PROTOCOL]: Update this header on change, then check AGENTS.md
use super::{AssistantPickCard, chat::ModelTurn};
use anyhow::{Result, ensure};
use serde::Deserialize;
use serde_json::Value;
use subcast_core::llm;

pub(super) const SOURCE: &str = "study_source";

#[derive(Deserialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
enum Study {
    Passage {
        id: String,
        title: String,
        source_name: String,
        source_id: String,
        quote: String,
    },
    Practice,
}

pub(super) fn language(payload: &Value) -> &'static str {
    match payload["language"].as_str().unwrap_or_default() {
        "en" => "English",
        "ja" => "日本語",
        "zh-TW" => "繁體中文",
        _ => "简体中文",
    }
}

pub(super) fn prepare(payload: &Value, voice: &str, question: &str) -> Result<Option<ModelTurn>> {
    let Some(input) = payload.get("study").filter(|v| !v.is_null()) else {
        return Ok(None);
    };
    let mut sources = Vec::new();
    let (instruction, content) = match serde_json::from_value::<Study>(input.clone())? {
        Study::Passage {
            id,
            title,
            source_name,
            source_id,
            quote,
        } => {
            ensure!(
                !id.trim().is_empty() && !quote.trim().is_empty(),
                "缺少导读原句或文章编号"
            );
            let content = format!("《{title}》 · {source_name}\n原句：{quote}\n问题：{question}");
            sources.push(AssistantPickCard {
                id,
                kind: "article".into(),
                source_id,
                source_name,
                title,
                start_quote: Some(quote),
                action_kind: Some(SOURCE.into()),
                ..Default::default()
            });
            (
                "读者只有几分钟。只根据引文回答问题，先点明决定答案的词或数字。区分原文事实和推断。说明结论适用的范围，证据不足时说尚不能确定，不要断言原结论错误。涉及比例要说清分母。未观测的数值不能当零，下限不能当总体比例。最后给一个可核对的具体问题。不要重抄整句。界面自带出处，无需再附链接。",
                content,
            )
        }
        Study::Practice => (
            "针对这一次练习给反馈。接受意思相同的表达。若有作答，就指出说对的一点和最值得改进的一点，已经答对就别硬挑错。最后只出一道换情境的练习，等读者回答，别揭晓答案。",
            question.to_owned(),
        ),
    };
    let locale = language(payload);
    let system = format!(
        "{voice}\n{instruction}\n用{locale}回答，保留必要的原文词语。写两三句，中文或日文约 120 字，英文约 65 词。直接开讲，省略标题、寒暄和工具调用。"
    );
    Ok(Some(ModelTurn {
        system,
        sources,
        messages: vec![llm::Message {
            role: "user".into(),
            content,
        }],
    }))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn study_only_uses_the_selected_passage_and_keeps_its_target() -> Result<()> {
        let quote = "Of the 100 respondents, 62% used flashcards.";
        for (lc, name) in [
            ("en", "English"),
            ("ja", "日本語"),
            ("zh-TW", "繁體中文"),
            ("zh-CN", "简体中文"),
        ] {
            let payload = json!({"language":lc,"study":{
                "kind":"passage","id":"file:1","title":"Survey","sourceName":"Lab","sourceId":"one","quote":quote
            }});
            let turn = prepare(&payload, "voice", "Which group?")?.unwrap();
            assert!(turn.system.contains(name) && !turn.system.contains(quote));
            assert!(turn.messages[0].content.contains("Which group?"));
            assert_eq!(turn.messages[0].content.matches(quote).count(), 1);
            let card = serde_json::to_value(&turn.sources[0])?;
            assert_eq!(card["actionKind"], "study_source");
            assert_eq!(card["id"], "file:1");
            assert_eq!(card["startQuote"], quote);
            assert_eq!(card["sourceId"], "one");
        }
        Ok(())
    }

    #[test]
    fn practice_does_not_turn_into_a_recommendation() -> Result<()> {
        let task = json!({"language":"en","study":{"kind":"practice"}});
        let practice = prepare(&task, "", "I answered A")?.unwrap();
        assert!(practice.sources.is_empty());
        assert_eq!(practice.messages[0].content, "I answered A");
        assert!(prepare(&json!({}), "", "ordinary chat")?.is_none());
        assert!(prepare(&json!({"study":{"kind":"passage"}}), "", "missing").is_err());
        Ok(())
    }
}
