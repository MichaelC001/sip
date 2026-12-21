//! [INPUT]: 在中文临时目录写入 npm 风格的 Codex 启动文件和离线 Node 脚本。
//! [OUTPUT]: 验证 Windows 搜索路径、用户指定路径和参数传递。
//! [POS]: 在独立进程中覆盖 Sip 与 OAR 在 Windows 上的调用边界。
//! [PROTOCOL]: Update this header on change, then check AGENTS.md
#![cfg(windows)]

use oar::local::SearchPath;
use std::{env, fs};
use subcast_core::agents::{self, Kind};

#[tokio::test]
#[ignore = "需要 Node.js，在 Windows 构建任务中运行"]
async fn launches_npm_agent_from_a_unicode_folder() {
    let dir = tempfile::tempdir().unwrap();
    let bin = dir.path().join("测试工具 #1");
    fs::create_dir(&bin).unwrap();
    let shim = bin.join("codex.cmd");
    fs::write(&shim, "@node \"%~dp0agent.cjs\" %*\r\n").unwrap();
    fs::write(
        bin.join("agent.cjs"),
        "console.log(JSON.stringify(process.argv.slice(2)))",
    )
    .unwrap();

    let path = env::var_os("PATH").unwrap();
    let joined = env::join_paths(std::iter::once(bin).chain(env::split_paths(&path))).unwrap();
    let mut environment = oar::Environment::new();
    environment.insert("PATH".into(), Some(joined.into_string().unwrap()));
    let found = SearchPath::new(&environment).find(Kind::Codex.into());
    assert_eq!(found.as_ref(), Some(&shim));

    agents::set_path_overrides([(Kind::Codex, shim.clone())].into());
    let selected = agents::path_of(Kind::Codex).unwrap();
    assert_eq!(selected, shim);
    let args = ["--model", "测试模型 & 100% (beta)", "C:\\字幕 文件\\a.srt"];
    let (ok, output) = agents::run_cli(&selected, &args, 10).await.unwrap();
    assert!(ok, "{output}");
    assert_eq!(serde_json::from_str::<Vec<String>>(&output).unwrap(), args);
}
