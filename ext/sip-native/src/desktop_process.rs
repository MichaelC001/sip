/**
 * [INPUT]: 接收本地工具路径。调用方负责校验参数和设置输入输出。
 * [OUTPUT]: command 与 async_command 启动后台命令时不为 Windows 控制台程序弹窗。
 * [POS]: 供音视频、电子书和本机工具调用。系统文件管理器与登录窗口独立启动。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
use std::{ffi::OsStr, process::Command};

pub(crate) fn command(program: impl AsRef<OsStr>) -> Command {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        let mut cmd = Command::new(program);
        cmd.creation_flags(CREATE_NO_WINDOW);
        cmd
    }
    #[cfg(not(windows))]
    Command::new(program)
}

pub(crate) fn async_command(program: impl AsRef<OsStr>) -> tokio::process::Command {
    command(program).into()
}
