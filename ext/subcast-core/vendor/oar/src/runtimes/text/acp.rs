//! ACP conversations are single-use, even on a long-lived transport.
use super::*;
use tokio_util::task::AbortOnDropHandle;

pub struct Acp {
    cwd: PathBuf,
    prepared: Option<AbortOnDropHandle<Result<Value>>>,
}

/// A fresh ACP session. The prompt consumes the handle.
pub struct AcpSession<'a> {
    client: &'a mut Client<Acp>,
    id: String,
    metadata: Value,
}

fn new_session(cwd: &std::path::Path) -> Value {
    json!({"cwd":cwd,"mcpServers":[]})
}

impl Client<Acp> {
    /// Run a trusted ACP command with the host's exact CLI arguments. The
    /// handshake advertises neither filesystem nor terminal support.
    pub async fn acp(
        opts: Options,
        args: impl IntoIterator<Item = impl Into<String>>,
    ) -> Result<Self> {
        let peer = Peer::open(
            &opts,
            args.into_iter().map(Into::into).collect(),
            Codec::Rpc,
        )?;
        peer.wire.startup(peer.call("initialize", json!({
            "protocolVersion":1,
            "clientInfo":opts.client_info(),
            "clientCapabilities":{"fs":{"readTextFile":false,"writeTextFile":false},"terminal":false}
        }), 60)).await?;
        Ok(Self {
            peer,
            protocol: Acp {
                cwd: opts.cwd,
                prepared: None,
            },
        })
    }

    /// Start at most one session while the process is idle. The next caller
    /// claims it. Dropping the client aborts the pending RPC.
    pub fn prepare(&mut self) {
        if self.protocol.prepared.is_some() || !self.is_alive() {
            return;
        }
        let wire = self.peer.wire.clone();
        let params = new_session(&self.protocol.cwd);
        self.protocol.prepared = Some(AbortOnDropHandle::new(tokio::spawn(async move {
            Ok(wire
                .request("session/new", params, false, None, Duration::from_secs(60))
                .await?)
        })));
    }

    pub async fn session(&mut self) -> Result<AcpSession<'_>> {
        let metadata = match self.protocol.prepared.take() {
            Some(task) => task
                .await
                .map_err(|_| Error::protocol("ACP session preparation stopped"))??,
            None => {
                self.peer
                    .call("session/new", new_session(&self.protocol.cwd), 60)
                    .await?
            }
        };
        let id = metadata["sessionId"]
            .as_str()
            .filter(|s| !s.is_empty())
            .ok_or_else(|| Error::protocol("ACP session/new did not return a sessionId"))?
            .to_owned();
        Ok(AcpSession {
            client: self,
            id,
            metadata,
        })
    }
}

impl AcpSession<'_> {
    /// Native session/new result. This includes grouped model options, effort
    /// levels and extensions that vary by implementation.
    pub fn metadata(&self) -> &Value {
        &self.metadata
    }

    /// Return the native readback so the host can verify the selected option.
    pub async fn set_config_option(&self, key: &str, value: &str) -> Result<Value> {
        self.client
            .peer
            .call(
                "session/set_config_option",
                json!({"sessionId":self.id, "configId":key, "value":value}),
                15,
            )
            .await
    }

    /// Older agents select their model through the dedicated method.
    pub async fn set_model(&self, model: &str) -> Result<Value> {
        self.client
            .peer
            .call(
                "session/set_model",
                json!({"sessionId":self.id, "modelId":model}),
                15,
            )
            .await
    }

    /// Stream agent text up to the RPC response, preserving wire order when
    /// the last chunk and response arrive together. Reasoning is excluded.
    pub async fn prompt(
        self,
        text: &str,
        cancel: impl Future<Output = ()>,
        on_delta: impl FnMut(&str),
    ) -> Result<String> {
        let peer = &self.client.peer;
        let mut turn = peer.listen();
        let result = peer
            .run(
                async {
                    peer.wire
                        .start(
                            "session/prompt",
                            json!({
                                "sessionId":self.id,"prompt":[{"type":"text","text":text}]
                            }),
                            &self.id,
                        )
                        .await?;
                    turn.collect(
                        |p| {
                            let data = &p.native;
                            if p.method == "session/prompt"
                                && p.response_to.as_deref() == Some(&self.id)
                            {
                                return if p.error {
                                    Step::Failed(
                                        data["message"]
                                            .as_str()
                                            .or_else(|| data.as_str())
                                            .unwrap_or("ACP prompt failed"),
                                    )
                                } else if data["stopReason"] == "cancelled" {
                                    Step::Failed("ACP prompt cancelled")
                                } else {
                                    Step::Done
                                };
                            }
                            if p.method != "session/update" || data["sessionId"] != self.id {
                                return Step::Ignore;
                            }
                            let u = &data["update"];
                            if u["sessionUpdate"] == "agent_message_chunk"
                                && u["content"]["type"] == "text"
                                && let Some(delta) = u["content"]["text"].as_str()
                            {
                                return Step::Delta(delta);
                            }
                            Step::Progress
                        },
                        on_delta,
                    )
                    .await
                },
                cancel,
            )
            .await;
        if matches!(result, Err(Error::Cancelled | Error::Timeout(_)))
            && let Ok(Ok(())) = timeout(
                Duration::from_secs(1),
                peer.wire
                    .notify("session/cancel", json!({"sessionId":self.id})),
            )
            .await
        {
            // ACP cancellation is a notification. Let the peer drain stdin
            // before killing it, even on platforms with buffered pipe writes.
            // close() bounds the grace period and reaps unresponsive peers.
            let _ = peer.wire.close().await;
        }
        turn.finish(result)
    }
}
