//! Bounded command output for probes, Unix process snapshots and job tests.
use super::*;

const QUERY_LIMIT: usize = 8 * 1024 * 1024;

impl Launch {
    pub async fn capture(&self, limit: Duration, input: Option<&[u8]>) -> Result<Output> {
        let (mut child, mut group) = self.spawn()?;
        let (mut stdin, stdout, stderr) = (
            child.stdin.take().unwrap(),
            child.stdout.take().unwrap(),
            child.stderr.take().unwrap(),
        );
        let pipes = async move {
            let feed = async move {
                if let Some(input) = input {
                    stdin.write_all(input).await?;
                }
                drop(stdin);
                Ok::<(), Error>(())
            };
            tokio::try_join!(read_capped(stdout), read_capped(stderr), feed)
        };
        let wait = async {
            let status = timeout(limit, child.wait())
                .await
                .map_err(|_| Error::timeout("runtime query"))??;
            group.kill();
            Ok(status)
        };
        match wait_with_pipes(wait, pipes).await {
            Ok((status, Some((stdout, _stderr, ())))) => Ok(Output {
                success: status.success(),
                #[cfg(feature = "sdk")]
                code: status.code(),
                stdout: self.redactor.diagnostic(&String::from_utf8_lossy(&stdout)),
                #[cfg(feature = "local")]
                stderr: self.redactor.diagnostic(&String::from_utf8_lossy(&_stderr)),
            }),
            Ok((status, None)) => Err(Error::protocol(format!(
                "OUTPUT_INCOMPLETE: runtime query {status}, {HELD_PIPES}"
            ))),
            Err(error) => {
                group.kill();
                let _ = child.start_kill();
                let _ = timeout(Duration::from_secs(2), child.wait()).await;
                Err(error)
            }
        }
    }
}

pub(crate) async fn wait_with_pipes<T, U>(
    wait: impl Future<Output = Result<T>>,
    pipes: impl Future<Output = Result<U>>,
) -> Result<(T, Option<U>)> {
    tokio::pin!(wait, pipes);
    tokio::select! {
        status = &mut wait => {
            let status = status?;
            Ok((status, timeout(PIPE_CLOSE, pipes).await.ok().transpose()?))
        }
        result = &mut pipes => {
            let result = result?;
            Ok((wait.await?, Some(result)))
        }
    }
}
async fn read_capped(reader: impl AsyncRead + Unpin) -> Result<Vec<u8>> {
    let mut bytes = Vec::new();
    reader
        .take(QUERY_LIMIT as u64 + 1)
        .read_to_end(&mut bytes)
        .await?;
    if bytes.len() > QUERY_LIMIT {
        return Err(Error::protocol("runtime query exceeded output limit"));
    }
    Ok(bytes)
}
pub(crate) struct Output {
    pub success: bool,
    #[cfg(feature = "sdk")]
    pub code: Option<i32>,
    pub stdout: String,
    #[cfg(feature = "local")]
    pub stderr: String,
}
