//! Exercise the actual CLI process with Sip's synthetic stdio peers.
//! A warm connection belongs to a static pool. Normal Rust drops in main
//! alone cannot reclaim its workspace at process exit.
#![cfg(unix)]

use serde_json::Value;
use std::{
    env, fs,
    io::Write,
    os::unix::fs::PermissionsExt,
    path::Path,
    process::{Command, Output, Stdio},
};

fn ask(home: &Path, kind: &str, mode: &str) -> Output {
    let script = home.join(kind);
    fs::write(
        &script,
        include_bytes!("../../subcast-core/tests/fixtures/agent.py"),
    )
    .unwrap();
    fs::set_permissions(&script, fs::Permissions::from_mode(0o700)).unwrap();
    fs::write(home.join("mode"), mode).unwrap();
    let path = env::join_paths(
        std::iter::once(home.to_owned())
            .chain(env::split_paths(&env::var_os("PATH").unwrap_or_default())),
    )
    .unwrap();
    let mut cli = Command::new(env!("CARGO_BIN_EXE_sip-cli"))
        .args([
            "--json",
            "ask",
            "-",
            "--no-enrich",
            "--provider",
            &format!("cli-{kind}"),
            "--model",
            "sample",
            "What?",
        ])
        .env_clear()
        .env("PATH", path)
        .env("HOME", home)
        .env("TMPDIR", home)
        .env("SIP_DATA_DIR", home.join("sip"))
        .env("SUBCAST_DATA_DIR", home.join("subcast"))
        .current_dir(home)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .unwrap();
    cli.stdin
        .take()
        .unwrap()
        .write_all(b"Local fixture only.")
        .unwrap();
    cli.wait_with_output().unwrap()
}

#[test]
fn a_disconnected_agent_is_not_a_network_failure() {
    let temp = tempfile::tempdir().unwrap();
    let output = ask(temp.path(), "gemini", "exit");
    assert_eq!(output.status.code(), Some(1));
    let report: Value = serde_json::from_slice(&output.stderr).unwrap();
    assert_eq!(report["error"]["kind"], "runtime_exited");
    assert_eq!(
        report["error"]["message"],
        "本机 AI 意外退出：fixture disconnected"
    );
}

#[test]
fn ask_reclaims_the_warm_workspace_and_system_prompt_on_exit() {
    let temp = tempfile::tempdir().unwrap();
    let home = temp.path().canonicalize().unwrap();
    let output = ask(&home, "claude", "normal");
    assert!(
        output.status.success(),
        "{}",
        String::from_utf8_lossy(&output.stderr)
    );
    assert_eq!(
        serde_json::from_slice::<Value>(&output.stdout).unwrap()["answer"],
        "claude"
    );

    let trace = fs::read_to_string(home.join("wire.jsonl")).unwrap();
    let launch: Value = serde_json::from_str(trace.lines().next().unwrap()).unwrap();
    let prompt = launch["argv"]
        .as_array()
        .unwrap()
        .windows(2)
        .find(|args| args[0] == "--system-prompt-file")
        .unwrap()[1]
        .as_str()
        .unwrap();
    for path in [launch["cwd"].as_str().unwrap(), prompt] {
        let path = Path::new(path);
        assert!(path.starts_with(&home));
        assert!(!path.try_exists().unwrap(), "left behind {path:?}");
    }
}
