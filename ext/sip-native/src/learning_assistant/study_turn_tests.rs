//! [INPUT]: 本机临时资料库和临时会话。通过生产写入路径保存合成短答。
//! [OUTPUT]: 核对重试返回原消息和出处。覆盖旧练习摘要、材料冲突及历史回退。
//! [POS]: chat 的幂等用例。从本机书库解析原句。使用无法解析的模型配置校验回执早于模型请求。
//! [PROTOCOL]: Update this header on change, then check AGENTS.md
use super::*;
use crate::{
    learning_assistant::{heartbeat_md_path, messages_path, picks, rewind_chat},
    test_state::make_test_state,
};

fn passage(turn_id: &str, source: &str) -> Value {
    json!({
        "question": "How many people responded?",
        "language": "en",
        "studyTurnId": turn_id,
        "streamKey": "assistant:initial",
        "providerId": "fixture-provider-missing",
        "study": {
            "kind": "passage", "id": source, "title": "Field notes", "sourceId": "journal",
            "sourceName": "Journal", "quote": "Exactly 100 students answered."
        }
    })
}

fn record_completed(state: &SipState, payload: &Value, answer: &str) -> Result<AssistantMessage> {
    let question = payload["question"].as_str().unwrap();
    let turn = guided::StudyTurn::from_payload(payload, question)?;
    let ModelTurn { sources, .. } = guided::prepare(state, payload, "", question)?.unwrap();
    let request = begin_assistant_chat(state, payload["streamKey"].as_str());
    let _guard = request.activity.lock();
    request.require_active()?;
    let mut history = load_messages(&state.data_dir);
    save_turn(
        state,
        &mut history,
        question,
        CompletedTurn {
            persona: resolve_persona(&load_config(&state.data_dir), None),
            model_label: Some("Initial model".into()),
            clean_answer: answer.into(),
            picks: sources,
            executed_tools: vec![],
            diff_parts: vec![],
        },
        turn.as_ref(),
    )
}

#[test]
fn guided_replay_reuses_receipt_before_provider_resolution() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let state = Arc::new(make_test_state(dir.path()));
    let mut input = passage("1797981484551-3-f6a2gm1z", "story-one");
    let original = record_completed(&state, &input, "The denominator is 100 students.")?;
    let path = messages_path(dir.path());
    let history = fs::read_to_string(&path)? + "\n\n";
    fs::write(&path, &history)?;
    // 已有回执不应启动另一个模型，也不应取消与它无关的当前会话。
    let active = begin_assistant_chat(&state, Some("assistant:unrelated"));
    input["streamKey"] = json!("assistant:retry");
    input["providerId"] = json!("another-missing-provider");
    input["model"] = json!("another-model");
    input["personaId"] = json!("another-persona");
    let reply = state.rt.block_on(ask_assistant(&state, &input))?;
    assert_eq!(reply["model"], "Initial model");
    assert_eq!(reply["message"], json!(original));
    assert_eq!(reply["messages"].as_array().unwrap().len(), 2);
    let user_id = reply["messages"][0]["id"].as_str().unwrap();
    assert!(user_id.starts_with("u-study-1797981484551-3-f6a2gm1z:"));
    assert!(original.id.starts_with("a-study-1797981484551-3-f6a2gm1z:"));
    assert_eq!(reply["message"]["picks"][0]["id"], "story-one");
    assert_eq!(
        reply["message"]["picks"][0]["startQuote"],
        "Exactly 100 students answered."
    );
    assert_eq!(fs::read_to_string(path)?, history);
    assert!(!heartbeat_md_path(dir.path()).exists());
    assert!(!user_md_path(dir.path()).exists());
    assert!(active.active());
    Ok(())
}

#[test]
fn guided_replay_distinguishes_identical_questions_and_rejects_changed_material() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let state = Arc::new(make_test_state(dir.path()));
    let first = passage("local-1", "story-one");
    let second = passage("local-12", "story-two");
    let one = record_completed(&state, &first, "First answer.")?;
    let two = record_completed(&state, &second, "Second answer.")?;
    assert_ne!(one.id, two.id);
    for (input, answer) in [(first.clone(), one), (second, two)] {
        let reply = state.rt.block_on(ask_assistant(&state, &input))?;
        assert_eq!(reply["message"], json!(answer));
    }

    let mut changed_quote = first["study"].clone();
    changed_quote["quote"] = json!("Exactly 99 students answered.");
    for (field, value) in [
        ("question", json!("A different question")),
        ("language", json!("ja")),
        ("study", json!({"kind":"practice"})),
        ("study", passage("local-1", "story-two")["study"].clone()),
        ("study", changed_quote),
    ] {
        let mut conflicting = first.clone();
        conflicting[field] = value;
        let error = state
            .rt
            .block_on(ask_assistant(&state, &conflicting))
            .unwrap_err();
        assert!(error.to_string().contains("学习轮次已关联"), "{error}");
    }
    assert_eq!(load_messages(dir.path()).len(), 4);
    Ok(())
}

#[test]
fn practice_retry_preserves_the_attempt_and_rejects_conflicting_running_turns() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let state = Arc::new(make_test_state(dir.path()));
    let mut input = json!({
        "question": "My answer was 62 students", "language": "en", "study": {"kind": "practice"},
        "studyTurnId": "practice-1", "providerId": "fixture-provider-missing"
    });
    let turn =
        guided::StudyTurn::from_payload(&input, input["question"].as_str().unwrap())?.unwrap();
    let pending = turn.reserve(dir.path())?;
    let same = turn.reserve(dir.path())?;
    drop(same);
    input["question"] = json!("My answer was 63 students");
    let error = state
        .rt
        .block_on(ask_assistant(&state, &input))
        .unwrap_err();
    assert!(error.to_string().contains("学习轮次已关联"), "{error}");
    drop(pending);

    input["question"] = json!("My answer was 62 students");
    let answer = record_completed(&state, &input, "You identified the correct group.")?;
    // 旧 unit 变体生成的消息编号。新增可选字段后，既有轮次仍命中。
    use sha2::{Digest, Sha256};
    let old_bytes = br#"["My answer was 62 students",{"kind":"practice"},"English"]"#;
    assert_eq!(
        answer.id,
        format!("a-study-practice-1:{:x}", Sha256::digest(old_bytes))
    );
    let reply = state.rt.block_on(ask_assistant(&state, &input))?;
    assert_eq!(reply["message"], json!(answer));
    assert_eq!(reply["messages"][0]["content"], "My answer was 62 students");
    rewind_chat(&state, 1)?;
    let error = state
        .rt
        .block_on(ask_assistant(&state, &input))
        .unwrap_err();
    assert!(error.to_string().contains("历史记录不完整"), "{error}");
    assert_eq!(load_messages(dir.path()).len(), 1);
    Ok(())
}

#[test]
fn structured_practice_persists_short_question_and_reuses_only_the_same_material() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let state = Arc::new(make_test_state(dir.path()));
    let question = "我的回答『主动复述』\n我理解得准确吗？";
    let mut input = json!({
        "question":question, "language":"zh-CN", "studyTurnId":"highlight-round-2",
        "providerId":"fixture-provider-missing", "study":{"kind":"practice","material":{
            "kind":"highlight", "id":"hl:7", "title":"读书笔记", "sourceId":"reader:32",
            "sourceName":"阅读课程", "quote":"Retrieval helps learners make material their own.",
            "translation":"提取练习能帮助读者内化材料。", "attempt":"主动复述"
        }}
    });
    let answer = record_completed(&state, &input, "主动复述是一个不错的例子。")?;
    input["streamKey"] = json!("assistant:other-attempt");
    let replayed = state.rt.block_on(ask_assistant(&state, &input))?;
    assert_eq!(replayed["message"], json!(answer));
    assert_eq!(replayed["messages"][0]["content"], question);
    assert_eq!(replayed["message"]["picks"][0]["id"], "hl:7");
    assert_eq!(
        replayed["message"]["picks"][0]["actionKind"],
        "study_source"
    );
    assert_eq!(
        replayed["message"]["picks"][0]["startQuote"],
        input["study"]["material"]["quote"]
    );
    assert!(picks::collect_recently_pushed_ids(&load_messages(dir.path())).is_empty());
    for (field, changed) in [
        ("id", "hl:8"),
        ("quote", "A different original passage."),
        ("translation", "另一条翻译"),
        ("attempt", "另一种回答"),
    ] {
        let mut other = input.clone();
        other["study"]["material"][field] = json!(changed);
        let error = state
            .rt
            .block_on(ask_assistant(&state, &other))
            .unwrap_err();
        assert!(error.to_string().contains("学习轮次已关联"), "{error}");
    }
    assert_eq!(load_messages(dir.path()).len(), 2);
    Ok(())
}
