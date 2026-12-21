//! [INPUT]: Windows 验收任务把本程序放在隔离工具目录的搜索首位。
//! [OUTPUT]: 每次被调用记录动作与控制台状态。不保存用户参数。
//! [POS]: 仅作启动对照。它不安装任何工具，也不进入发布包。
//! [PROTOCOL]: Update this header on change, then check AGENTS.md
#![cfg(windows)]
use std::{env, fs::OpenOptions, io::Write};

#[link(name = "kernel32")]
unsafe extern "system" {
    fn GetConsoleWindow() -> isize;
}
#[link(name = "user32")]
unsafe extern "system" {
    fn IsWindowVisible(window: isize) -> i32;
}

fn main() -> std::io::Result<()> {
    let path = env::current_exe()?;
    let args = env::args().skip(1).collect::<Vec<_>>();
    let action = if args == ["--version"] {
        "version"
    } else if args == ["auth", "status", "--json"] {
        "login"
    } else {
        "other"
    };
    // SAFETY: 只读本进程的控制台窗口，不保留窗口句柄。
    let console = unsafe { GetConsoleWindow() };
    let visible = console != 0 && unsafe { IsWindowVisible(console) } != 0;
    let mut log = OpenOptions::new()
        .append(true)
        .create(true)
        .open(path.with_extension("events"))?;
    writeln!(log, "{action} visible={visible}")?;
    if action == "version" {
        println!("1.0.0");
    } else {
        println!("{{\"loggedIn\":false}}");
    }
    Ok(())
}
