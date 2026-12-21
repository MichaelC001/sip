//! Restricted stdio clients for hosts that need a warm process and plain text.
//!
//! The clients share OAR's subprocess supervisor, RPC dispatcher, deadlines and
//! diagnostic redaction. They do not keep a transcript or expose reverse tools.
//! ACP sessions and Codex threads are independent. A Claude process retains its
//! conversation until closed. Use separate processes for separate trust domains.
//!
//! A peer can still perform actions on its own. Use a trusted executable, a
//! private working directory and vendor-specific restrictions. Declining host
//! operations alone does not sandbox the executable.
//!
//! ```no_run
//! # async fn demo() -> oar::Result<()> {
//! use oar::text::{Client, Options};
//! let cwd = tempfile::tempdir()?;
//! let mut client = Client::acp(Options::new("opencode", cwd.path()), ["acp"]).await?;
//! client.prepare();
//! let session = client.session().await?;
//! let answer = session.prompt("Explain an iterator.", std::future::pending(), |s| {
//!     print!("{s}");
//! }).await?;
//! client.close().await?;
//! # Ok(())
//! # }
//! ```

use super::wire::{Codec, Packet, Wire, WireOptions};
use crate::{Environment, Error, Redactor, Result, process::Launch};
use parking_lot::Mutex;
use serde_json::{Value, json};
use std::{future::Future, path::PathBuf, sync::Arc, time::Duration};
use tokio::{sync::mpsc, time::timeout};

mod acp;
mod claude;
mod codex;
pub use acp::{Acp, AcpSession};
pub use claude::Claude;
pub use codex::{Codex, Prompt, Prompt as CodexPrompt};

/// The executable is run directly, never through an interactive shell.
#[derive(Clone)]
#[non_exhaustive]
pub struct Options {
    pub executable: PathBuf,
    pub cwd: PathBuf,
    /// Overrides inherited variables. A value of `None` removes the variable.
    pub env: Environment,
    pub client_name: String,
    pub client_version: String,
    /// Wall clock bound on a prompt, including writing it to the peer.
    pub timeout: Duration,
    /// Optional limit on silence from the selected session during generation.
    pub idle_timeout: Option<Duration>,
}

impl Options {
    pub fn new(executable: impl Into<PathBuf>, cwd: impl Into<PathBuf>) -> Self {
        Self {
            executable: executable.into(),
            cwd: cwd.into(),
            env: Environment::new(),
            client_name: "oar".into(),
            client_version: env!("CARGO_PKG_VERSION").into(),
            timeout: Duration::from_secs(600),
            idle_timeout: None,
        }
    }
    fn client_info(&self) -> Value {
        json!({"name": self.client_name, "version": self.client_version})
    }
}

/// One supervised subprocess. The protocol type determines which operations
/// are available. Exclusive prompt access prevents sharing one stream across
/// simultaneous callers. Use one client per concurrent request.
pub struct Client<P> {
    peer: Peer,
    protocol: P,
}

impl<P> Client<P> {
    #[cfg(feature = "local")]
    pub(crate) fn diagnostic(&self, message: &str) -> String {
        self.peer.redactor.diagnostic(message)
    }

    pub fn is_alive(&self) -> bool {
        self.peer.wire.is_alive()
    }

    /// Close stdin and wait for the child and its supervised descendants.
    pub async fn close(self) -> Result<()> {
        self.peer.wire.close().await?;
        Ok(())
    }
}

struct Peer {
    wire: Arc<Wire>,
    redactor: Redactor,
    output: Arc<Mutex<Option<mpsc::UnboundedSender<Packet>>>>,
    timeout: Duration,
    idle_timeout: Option<Duration>,
}

impl Peer {
    fn open(opts: &Options, args: Vec<String>, codec: Codec) -> Result<Self> {
        if !opts.cwd.is_absolute() {
            return Err(Error::invalid(
                "a text client requires an absolute working directory",
            ));
        }
        let launch = Launch::new(&opts.executable)
            .args(args)
            .cwd(&opts.cwd)
            .env(&opts.env);
        #[cfg(windows)]
        let launch = Launch {
            hide_console: true,
            ..launch
        };
        let redactor = launch.redactor.clone();
        let output = Arc::new(Mutex::new(None::<mpsc::UnboundedSender<Packet>>));
        let dest = output.clone();
        let mut wire_options = WireOptions::new(codec);
        wire_options.reply = Arc::new(move |method, _| match (codec, method) {
            (Codec::Rpc, "session/request_permission") => {
                Some(json!({"result":{"outcome":{"outcome":"cancelled"}}}))
            }
            (Codec::Stream, "can_use_tool") => Some(json!({
                "subtype":"success", "response":{"behavior":"deny","message":"Tools are disabled."}
            })),
            (Codec::Stream, "elicitation") => {
                Some(json!({"subtype":"success","response":{"action":"decline"}}))
            }
            (Codec::Stream, _) => Some(json!({"subtype":"error","error":"unsupported request"})),
            // Reject all other calls, including filesystem, terminal, MCP and
            // app-server approval requests. No caller-provided tool callbacks.
            _ => Some(json!({"error":{"code":-32601,"message":"unsupported request"}})),
        });
        let wire = Wire::stream_packets(launch, wire_options, move |packet| {
            if let Some(tx) = dest.lock().as_ref() {
                let _ = tx.send(packet);
            }
        })?;
        Ok(Self {
            wire,
            redactor,
            output,
            timeout: opts.timeout,
            idle_timeout: opts.idle_timeout,
        })
    }

    async fn call(&self, method: &str, params: Value, seconds: u64) -> Result<Value> {
        Ok(self
            .wire
            .request(method, params, false, None, Duration::from_secs(seconds))
            .await?)
    }

    fn listen(&self) -> Turn<'_> {
        let (tx, rx) = mpsc::unbounded_channel();
        *self.output.lock() = Some(tx);
        Turn {
            peer: self,
            rx,
            finished: false,
        }
    }

    async fn run(
        &self,
        work: impl Future<Output = Result<String>>,
        cancel: impl Future<Output = ()>,
    ) -> Result<String> {
        tokio::select! {
            biased;
            _ = cancel => Err(Error::Cancelled),
            result = timeout(self.timeout, work) => result.map_err(|_| Error::timeout("text response"))?,
        }
    }
}

// Subscribing before writing catches notifications that precede the RPC reply.
// Dropping an unfinished future must also invalidate the warm connection.
struct Turn<'a> {
    peer: &'a Peer,
    rx: mpsc::UnboundedReceiver<Packet>,
    finished: bool,
}

impl Drop for Turn<'_> {
    fn drop(&mut self) {
        self.peer.output.lock().take();
        if !self.finished {
            self.peer.wire.stop();
        }
    }
}

enum Step<'a> {
    Ignore,
    Progress,
    Delta(&'a str),
    Fallback(&'a str),
    Done,
    Failed(&'a str),
}

impl Turn<'_> {
    fn finish(mut self, result: Result<String>) -> Result<String> {
        self.finished = result.is_ok();
        result
    }

    async fn collect(
        &mut self,
        mut project: impl FnMut(&Packet) -> Step<'_>,
        mut on_delta: impl FnMut(&str),
    ) -> Result<String> {
        let mut text = String::new();
        let idle = self.peer.idle_timeout.unwrap_or(self.peer.timeout);
        let mut deadline = tokio::time::Instant::now() + idle;
        loop {
            let packet = tokio::select! {
                biased;
                _ = tokio::time::sleep_until(deadline) => return Err(Error::timeout("text activity")),
                message = self.rx.recv() => message.ok_or_else(|| Error::protocol("text stream closed"))?,
                error = self.peer.wire.exit_error() => return Err(error),
            };
            match project(&packet) {
                Step::Ignore => continue,
                Step::Progress => {}
                Step::Fallback(_) if !text.is_empty() => {}
                Step::Delta(delta) | Step::Fallback(delta) => {
                    text.push_str(delta);
                    on_delta(delta);
                }
                Step::Done => return Ok(text),
                Step::Failed(message) => {
                    return Err(Error::protocol(self.peer.redactor.diagnostic(message)));
                }
            }
            deadline = tokio::time::Instant::now() + idle;
        }
    }
}
