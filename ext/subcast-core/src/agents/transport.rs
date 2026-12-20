//! Sip's text-only OAR clients. Keep launch policy and compatibility decisions
//! here. OAR owns stdio, reverse-call refusals, turn boundaries and process cleanup.
use super::*;
use oar::text::{self, AcpSession, Client};
use std::io::Write;
use tempfile::{NamedTempFile, TempDir};

pub(super) fn options(path: &Path, dir: &Path) -> text::Options {
    let mut opts = text::Options::new(path, dir);
    opts.client_name = "subcast".into();
    opts.client_version = env!("CARGO_PKG_VERSION").into();
    opts.env.insert(
        "PATH".into(),
        Some(child_path().to_string_lossy().into_owned()),
    );
    let proxy = crate::net::effective_proxy();
    if !proxy.is_empty() {
        opts.env.insert("HTTPS_PROXY".into(), Some(proxy.clone()));
        opts.env.insert("HTTP_PROXY".into(), Some(proxy));
    }
    opts
}

pub(super) fn write_system_prompt_file(system: &str) -> Result<NamedTempFile> {
    let mut file = tempfile::Builder::new()
        .prefix("subcast-claude-sys-")
        .suffix(".txt")
        .tempfile()?;
    file.write_all(system.as_bytes())?;
    Ok(file)
}

pub(super) async fn cancelled(flag: &AtomicBool) {
    while !flag.load(Ordering::Relaxed) {
        tokio::time::sleep(Duration::from_millis(150)).await;
    }
}

pub(super) async fn open_acp(kind: Kind, path: &Path, dir: &Path) -> Result<Client<text::Acp>> {
    let mut opts = options(path, dir);
    opts.idle_timeout = Some(Duration::from_secs(240));
    for &key in acp_scrub_env(kind) {
        opts.env.insert(key.into(), None);
    }
    for &(key, value) in acp_env(kind) {
        opts.env.insert(key.into(), Some(value.into()));
    }

    if uses_acp_flag(kind) {
        let known = ACP_FLAG.lock().get(path).copied();
        for flag in acp_flag_order(known) {
            match Client::acp(opts.clone(), [flag]).await {
                Ok(agent) => {
                    ACP_FLAG.lock().insert(path.to_owned(), flag);
                    return Ok(agent);
                }
                // Retry only a rejected launch flag. Never replay an actual prompt.
                Err(oar::Error::Rejected {
                    code: oar::RejectionCode::RuntimeExited,
                    reason,
                }) if is_unknown_acp_arg(&reason) => continue,
                Err(e) => return Err(e.into()),
            }
        }
        ACP_FLAG.lock().remove(path);
        return Err(too_old(kind, path));
    }

    let mut args = acp_args(kind).to_vec();
    if kind == Kind::Antigravity {
        opts.env
            .insert("AGY_CLI_DISABLE_AUTO_UPDATE".into(), Some("1".into()));
        args.extend(agy_flags(&agy_acp_help(path).await)?);
        let config = dir.join(".agents/agents/subcast");
        std::fs::create_dir_all(&config)?;
        std::fs::write(
            config.join("agent.md"),
            "---\nname: subcast\ndescription: Answers in text only\nmainAgent: true\nsubagent: false\ntools: []\ninheritMcp: false\ninheritCustomizations: false\nexcludeDefaultComponents: true\n---\nAnswer in text only. You have no tools.\n",
        )?;
    }
    Ok(Client::acp(opts, args).await?)
}

enum Engine {
    Claude(Client<text::Claude>, NamedTempFile),
    Codex(Client<text::Codex>),
    Acp(Client<text::Acp>),
}

pub(super) struct Conn {
    engine: Engine,
    // Keep the directory alive until the supervised process has shut down.
    _dir: TempDir,
}

impl Conn {
    pub(super) async fn open(
        kind: Kind,
        path: &Path,
        system: &str,
        model: Option<&str>,
    ) -> Result<Self> {
        let dir = work_dir()?;
        let engine = match kind {
            Kind::Claude => {
                let instructions = write_system_prompt_file(system)?;
                let agent = Client::claude(
                    options(path, dir.path()),
                    instructions.path(),
                    model.filter(|m| !m.is_empty()),
                )?;
                Engine::Claude(agent, instructions)
            }
            Kind::Codex => Engine::Codex(Client::codex(options(path, dir.path())).await?),
            _ => {
                let mut agent = open_acp(kind, path, dir.path()).await?;
                agent.prepare();
                Engine::Acp(agent)
            }
        };
        Ok(Self { engine, _dir: dir })
    }

    pub(super) fn is_alive(&self) -> bool {
        match &self.engine {
            Engine::Claude(c, _) => c.is_alive(),
            Engine::Codex(c) => c.is_alive(),
            Engine::Acp(c) => c.is_alive(),
        }
    }

    pub(super) async fn close(self) {
        let _ = match self.engine {
            Engine::Claude(c, _file) => c.close().await,
            Engine::Codex(c) => c.close().await,
            Engine::Acp(c) => c.close().await,
        };
    }

    pub(super) async fn ask(
        &mut self,
        kind: Kind,
        req: &Request<'_>,
        cancel: &AtomicBool,
        on_delta: impl Fn(&str) + Send,
    ) -> Result<String> {
        let effort = req
            .effort
            .map(str::trim)
            .filter(|e| !matches!(*e, "" | "auto" | "default"));
        let model = req.model.filter(|m| !m.is_empty());
        let response = match &mut self.engine {
            Engine::Claude(c, _) => c.prompt(req.user, cancelled(cancel), on_delta).await,
            Engine::Codex(c) => {
                // Short answers default to low effort. Honor explicit native levels.
                let prompt = text::CodexPrompt {
                    text: req.user,
                    instructions: req.system,
                    model,
                    effort: effort.or(Some("low")),
                };
                c.prompt(prompt, cancelled(cancel), on_delta).await
            }
            Engine::Acp(c) => {
                let session = tokio::select! {
                    biased;
                    _ = cancelled(cancel) => return Err(anyhow!("已取消")),
                    r = configure(c, kind, model, effort) => r?,
                };
                // ACP has no separate system role. Preserve Sip's prompt boundary.
                let combined;
                let text = if req.system.is_empty() {
                    req.user
                } else {
                    combined = format!("{}\n\n---\n\n{}", req.system, req.user);
                    &combined
                };
                let answer = session.prompt(text, cancelled(cancel), on_delta).await;
                if let Ok(text) = &answer {
                    if kind == Kind::Antigravity
                        && let Some(line) = agy_error_line(text)
                    {
                        return Err(anyhow!("{line}"));
                    }
                    c.prepare();
                }
                answer
            }
        };
        response.map_err(|e| match e {
            oar::Error::Cancelled => anyhow!("已取消"),
            oar::Error::Timeout(ref what) if what == "text activity" => {
                anyhow!("本机 AI 超过 4 分钟没有新响应")
            }
            oar::Error::Timeout(_) => anyhow!("本机 AI 超过 10 分钟没有答完"),
            oar::Error::Rejected {
                code: oar::RejectionCode::RuntimeExited,
                reason,
            } => anyhow!("本机 AI 意外退出：{reason}"),
            _ => e.into(),
        })
    }
}

async fn configure<'a>(
    agent: &'a mut Client<text::Acp>,
    kind: Kind,
    model: Option<&str>,
    effort: Option<&str>,
) -> Result<AcpSession<'a>> {
    let session = agent.session().await?;
    if let Some(model) = model {
        let selected = select_model(&session, model, effort).await;
        if !selected && kind == Kind::Antigravity {
            return Err(anyhow!(
                "Antigravity CLI 现在不提供所选的模型「{model}」，请在设置里重新选一个模型"
            ));
        }
    } else if let Some(level) = effort {
        let _ = session.set_config_option("thought_level", level).await;
    }
    Ok(session)
}

/// Prefer ACP config options, then the older set_model RPC. Some agy model
/// names can only be applied as a model family followed by a thinking level.
async fn select_model(session: &AcpSession<'_>, model: &str, effort: Option<&str>) -> bool {
    let first = session.set_config_option("model", model).await;
    if first
        .as_ref()
        .is_ok_and(|r| config_applied(r, "model", model))
        || session.set_model(model).await.is_ok()
    {
        if let Some(level) = effort {
            let _ = session.set_config_option("thought_level", level).await;
        }
        return true;
    }
    let Some((family, level)) = first
        .ok()
        .and_then(|r| split_leveled(&r["configOptions"], model))
    else {
        return false;
    };
    let level = effort.unwrap_or(&level);
    session
        .set_config_option("model", &family)
        .await
        .is_ok_and(|r| config_applied(&r, "model", &family))
        && session
            .set_config_option("thought_level", level)
            .await
            .is_ok_and(|r| config_applied(&r, "thought_level", level))
}
