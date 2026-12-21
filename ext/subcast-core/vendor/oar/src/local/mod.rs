//! Managed local agents (feature `local`).
//!
//! A [Pool] belongs to one host and one trust domain. Only launch trusted
//! executables. Each text worker runs in a private temporary directory with host
//! tools disabled. These precautions cannot sandbox the executable itself.
//! [SearchPath] only enumerates files. Calling [Pool::inspect] or [Pool::probe]
//! can run a CLI, but never submits a prompt.
//! [Agent::setup] and [Agent::maintenance] return offline setup and upgrade
//! information. Neither makes network requests or runs commands.
//! [Pool::codex_image] is a separate, opt-in operation with built-in tools
//! and write access to the specified workspace. Text workers remain read-only.
//!
//! ```no_run
//! # async fn example(executable: std::path::PathBuf) -> oar::Result<()> {
//! use oar::local::{Agent, Pool, Prompt, Target};
//! let pool = Pool::default();
//! let target = Target::new(Agent::Codex, executable);
//! let prompt = Prompt { text: "Define a closure in one sentence.", ..Prompt::default() };
//! let result = pool.complete(&target, prompt, Default::default(), |_| {}, |s| print!("{s}")).await;
//! pool.shutdown(std::time::Duration::from_secs(3)).await;
//! let answer = result?;
//! # Ok(())
//! # }
//! ```

pub use crate::text::Prompt;
use crate::text::{Acp, AcpSession, Claude, Client, Codex, Options};
use crate::{
    Environment, Error, RejectionCode, Result,
    executable::{env_value, set_env_value},
    process::Launch,
};
use parking_lot::Mutex;
use serde::Serialize;
use serde_json::Value;
use std::{
    collections::{HashMap, HashSet, VecDeque},
    future::Future,
    path::{Path, PathBuf},
    sync::{
        Arc,
        atomic::{AtomicBool, Ordering},
    },
    time::Duration,
};
use tempfile::TempDir;

mod discovery;
mod image;
pub mod maintenance;
mod models;
mod pool;
mod profiles;
mod setup;
mod worker;

pub use discovery::{CommandResult, Inspection, Login, SearchPath, run_command};
pub use image::{ImageRequest, ImageResponse};
pub use models::Model;
pub use pool::{Pool, PoolOptions, QueueEvent, Status};
pub use profiles::Agent;
pub use setup::Setup;
pub use worker::antigravity_error;

/// The exact CLI and environment overlay for an operation. The executable
/// must be an absolute path. Different overlays never share a worker.
/// Changes to inherited variables require an explicit [Pool::reset].
#[derive(Clone, PartialEq, Eq)]
pub struct Target {
    pub agent: Agent,
    pub executable: PathBuf,
    pub env: Environment,
}

impl Target {
    pub fn new(agent: Agent, executable: impl Into<PathBuf>) -> Self {
        Self {
            agent,
            executable: executable.into(),
            env: Environment::new(),
        }
    }
    fn validate(&self) -> Result<()> {
        if self.executable.is_absolute() {
            Ok(())
        } else {
            Err(Error::invalid(
                "local agents require an absolute executable path",
            ))
        }
    }
}

fn workspace() -> Result<TempDir> {
    let mut builder = tempfile::Builder::new();
    builder.prefix("oar-agent-");
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        builder.permissions(std::fs::Permissions::from_mode(0o700));
    }
    Ok(builder.tempdir()?)
}
