use super::*;
use futures_util::future::join_all;
use tokio::{
    sync::{Notify, watch},
    time::Instant,
};
use tokio_util::sync::{CancellationToken, DropGuard};
use worker::{Compatibility, Worker, cancelled};

/// Configuration shared by one host. The default gives Claude a new process
/// per turn. Increasing `claude_turns` explicitly shares conversational history
/// between matching requests on the same worker.
#[derive(Clone)]
pub struct PoolOptions {
    pub client_name: String,
    pub client_version: String,
    pub max_parallel: usize,
    pub idle_ttl: Duration,
    pub timeout: Duration,
    pub acp_idle_timeout: Option<Duration>,
    pub claude_turns: u32,
}

impl Default for PoolOptions {
    fn default() -> Self {
        Self {
            client_name: "oar".into(),
            client_version: env!("CARGO_PKG_VERSION").into(),
            max_parallel: 1,
            idle_ttl: Duration::from_secs(240),
            timeout: Duration::from_secs(600),
            acp_idle_timeout: Some(Duration::from_secs(240)),
            claude_turns: 1,
        }
    }
}

#[derive(Debug, Copy, Clone, PartialEq, Eq)]
pub struct Status {
    pub active: usize,
    pub queued: usize,
    pub idle: usize,
    pub max_parallel: usize,
}

#[derive(Debug, Copy, Clone, PartialEq, Eq)]
pub enum QueueEvent {
    Queued {
        position: usize,
        active: usize,
        limit: usize,
    },
    Started,
}

/// A cloneable handle to a bounded pool. Each profile has its own FIFO queue.
#[derive(Clone)]
pub struct Pool(Arc<Inner>);

struct Inner {
    options: PoolOptions,
    compatibility: Compatibility,
    state: Mutex<State>,
    changed: Notify,
    quit: watch::Sender<()>,
    shutdown: tokio::sync::Mutex<()>,
}

#[derive(Default)]
struct State {
    lanes: HashMap<Agent, Lane>,
    next: u64,
    limit: usize,
    draining: bool,
}

#[derive(Default)]
struct Lane {
    waiting: VecDeque<(u64, Arc<AtomicBool>)>,
    running: HashMap<u64, Arc<AtomicBool>>,
    idle: VecDeque<Idle>,
    reset: CancellationToken,
}

struct Idle {
    id: u64,
    expires: Instant,
    worker: Worker,
    _timer: DropGuard,
}

// A ticket exists from admission through queueing, launch, use and return.
// Dropping the caller's future removes either a queued or a running job.
// IDs remain unique across resets so an old drop cannot release a new job.
struct Ticket<'a> {
    pool: &'a Inner,
    agent: Agent,
    id: u64,
    cancel: Arc<AtomicBool>,
    reset: CancellationToken,
}

impl Drop for Ticket<'_> {
    fn drop(&mut self) {
        if let Some(lane) = self.pool.state.lock().lanes.get_mut(&self.agent)
            && lane.running.remove(&self.id).is_none()
        {
            lane.waiting.retain(|(id, _)| *id != self.id);
        }
        self.pool.changed.notify_waiters();
    }
}

impl Ticket<'_> {
    fn advance(&self) -> Result<QueueEvent> {
        let mut state = self.pool.state.lock();
        let limit = state.limit;
        let lane = state.lanes.get_mut(&self.agent).ok_or(Error::Cancelled)?;
        if self.cancel.load(Ordering::Acquire) || self.reset.is_cancelled() {
            return Err(Error::Cancelled);
        }
        let index = lane
            .waiting
            .iter()
            .position(|(id, _)| *id == self.id)
            .ok_or(Error::Cancelled)?;
        if index == 0 && lane.running.len() < limit {
            lane.waiting.pop_front();
            lane.running.insert(self.id, self.cancel.clone());
            drop(state);
            self.pool.changed.notify_waiters();
            return Ok(QueueEvent::Started);
        }
        Ok(QueueEvent::Queued {
            position: index + 1,
            active: lane.running.len(),
            limit,
        })
    }

    async fn wait(&self, mut report: impl FnMut(QueueEvent)) -> Result<()> {
        let mut reported = false;
        loop {
            let changed = self.pool.changed.notified();
            let event = self.advance()?;
            if event == QueueEvent::Started {
                report(event);
                return Ok(());
            }
            if !reported {
                report(event);
                reported = true;
            }
            tokio::select! {
                _ = changed => {}
                _ = cancelled(&self.cancel) => return Err(Error::Cancelled),
            }
        }
    }
}

impl Default for Pool {
    fn default() -> Self {
        Self::new(PoolOptions::default())
    }
}

impl Pool {
    /// Does not require a running Tokio runtime until the first async call.
    pub fn new(options: PoolOptions) -> Self {
        Self(Arc::new(Inner {
            state: Mutex::new(State {
                limit: options.max_parallel.max(1),
                ..State::default()
            }),
            compatibility: Compatibility::default(),
            options,
            changed: Notify::new(),
            quit: watch::Sender::new(()),
            shutdown: tokio::sync::Mutex::new(()),
        }))
    }

    pub fn status(&self, agent: Agent) -> Status {
        let state = self.0.state.lock();
        let lane = state.lanes.get(&agent);
        Status {
            active: lane.map_or(0, |l| l.running.len()),
            queued: lane.map_or(0, |l| l.waiting.len()),
            idle: lane.map_or(0, |l| l.idle.len()),
            max_parallel: state.limit,
        }
    }

    pub fn max_parallel(&self) -> usize {
        self.0.state.lock().limit
    }

    /// A lower limit applies as work completes. Raising it wakes the queue.
    pub fn set_max_parallel(&self, limit: usize) {
        let mut state = self.0.state.lock();
        state.limit = limit.max(1);
        let mut surplus = Vec::new();
        for lane in state.lanes.values_mut() {
            let n = lane.idle.len().saturating_sub(limit.max(1));
            surplus.extend(lane.idle.drain(..n));
        }
        drop(state);
        self.0.changed.notify_waiters();
        drop(surplus);
    }

    // Subscription and admission share the shutdown lock. A successful drain
    // therefore covers probes, launches, model reads, prompts and retirements.
    pub(super) async fn run<T>(&self, work: impl Future<Output = Result<T>>) -> Result<T> {
        let mut quit = {
            let state = self.0.state.lock();
            if state.draining {
                return Err(Error::Cancelled);
            }
            self.0.quit.subscribe()
        };
        tokio::select! {
            biased;
            _ = quit.changed() => Err(Error::Cancelled),
            result = work => result,
        }
    }

    async fn acquire(
        &self,
        agent: Agent,
        cancel: Arc<AtomicBool>,
        report: impl FnMut(QueueEvent),
    ) -> Result<Ticket<'_>> {
        let ticket = {
            let mut state = self.0.state.lock();
            if state.draining || cancel.load(Ordering::Acquire) {
                return Err(Error::Cancelled);
            }
            state.next += 1;
            let id = state.next;
            let lane = state.lanes.entry(agent).or_default();
            lane.waiting.push_back((id, cancel.clone()));
            Ticket {
                pool: &self.0,
                agent,
                id,
                cancel,
                reset: lane.reset.clone(),
            }
        };
        ticket.wait(report).await?;
        Ok(ticket)
    }

    async fn start(&self, target: &Target, prompt: Prompt<'_>) -> Result<Worker> {
        Worker::start(target, &self.0.options, &self.0.compatibility, prompt).await
    }

    pub(super) async fn catalog(&self, target: &Target) -> Result<Vec<Model>> {
        if target.agent == Agent::Claude {
            return Ok(Vec::new());
        }
        self.start(target, Prompt::default()).await?.models().await
    }

    /// Query a fresh peer. Claude does not expose model/list.
    pub async fn models(&self, target: &Target) -> Result<Vec<Model>> {
        self.run(self.catalog(target)).await
    }

    async fn checkout(
        &self,
        target: &Target,
        prompt: Prompt<'_>,
        ticket: &Ticket<'_>,
    ) -> Result<Worker> {
        loop {
            let candidate = {
                let mut state = self.0.state.lock();
                let lane = state.lanes.get_mut(&ticket.agent).ok_or(Error::Cancelled)?;
                if !lane.running.contains_key(&ticket.id) {
                    return Err(Error::Cancelled);
                }
                lane.idle
                    .iter()
                    .position(|e| e.worker.matches(target, prompt))
                    .and_then(|i| lane.idle.remove(i))
            };
            let Some(entry) = candidate else {
                return self.start(target, prompt).await;
            };
            if entry.expires > Instant::now() && entry.worker.reusable(&self.0.options) {
                return Ok(entry.worker);
            }
            entry.worker.close().await;
        }
    }

    async fn recycle(&self, ticket: &Ticket<'_>, mut worker: Worker) {
        let ttl = self.0.options.idle_ttl;
        if ttl.is_zero() || !worker.reusable(&self.0.options) {
            worker.close().await;
            return;
        }
        let (agent, id) = (ticket.agent, ticket.id);
        let retire = {
            let mut state = self.0.state.lock();
            let limit = state.limit;
            if let Some(lane) = state.lanes.get_mut(&agent)
                && lane.running.contains_key(&id)
                && !ticket.cancel.load(Ordering::Acquire)
            {
                worker.prepare();
                let expires = Instant::now() + ttl;
                let timer = self.expiration(agent, id, expires);
                lane.idle.push_back(Idle {
                    id,
                    expires,
                    worker,
                    _timer: timer,
                });
                if lane.idle.len() > limit {
                    lane.idle.pop_front().map(|e| e.worker)
                } else {
                    None
                }
            } else {
                Some(worker)
            }
        };
        if let Some(old) = retire {
            old.close().await;
        }
    }

    // Every idle interval has one cancellable timer. No permanent task or
    // strong reference keeps a host or a previous runtime alive.
    fn expiration(&self, agent: Agent, id: u64, when: Instant) -> DropGuard {
        let weak = Arc::downgrade(&self.0);
        let cancel = CancellationToken::new();
        let timer = cancel.clone().drop_guard();
        tokio::spawn(async move {
            tokio::select! {
                _ = cancel.cancelled() => return,
                _ = tokio::time::sleep_until(when) => {}
            }
            let Some(pool) = weak.upgrade().map(Pool) else {
                return;
            };
            let _ = pool
                .run(async {
                    let expired = pool.0.state.lock().lanes.get_mut(&agent).and_then(|lane| {
                        let index = lane.idle.iter().position(|e| e.id == id)?;
                        lane.idle.remove(index)
                    });
                    if let Some(e) = expired {
                        e.worker.close().await;
                    }
                    Ok(())
                })
                .await;
        });
        timer
    }

    /// Prepare a process and, for ACP, the next session. Claude binds its
    /// instructions at launch, so warming it without a prompt is a no-op.
    pub async fn warm(&self, target: &Target) -> Result<()> {
        self.run(async {
            if target.agent == Agent::Claude {
                return Ok(());
            }
            let ticket = self
                .acquire(target.agent, Default::default(), |_| {})
                .await?;
            tokio::select! {
                biased;
                _ = ticket.reset.cancelled() => Err(Error::Cancelled),
                result = self.checkout(target, Prompt::default(), &ticket) => {
                    self.recycle(&ticket, result?).await;
                    Ok(())
                }
            }
        })
        .await
    }

    /// Stream one response. Set `cancel` to interrupt a request at any stage.
    /// A reset also sets this flag for queued and running requests. A failed
    /// or abandoned prompt always retires its worker.
    pub async fn complete(
        &self,
        target: &Target,
        mut prompt: Prompt<'_>,
        cancel: Arc<AtomicBool>,
        report: impl FnMut(QueueEvent),
        delta: impl FnMut(&str),
    ) -> Result<String> {
        self.run(async {
            prompt.model = prompt.model.filter(|s| !s.is_empty());
            let ticket = self.acquire(target.agent, cancel, report).await?;
            let work = async {
                let mut worker = tokio::select! {
                    biased;
                    _ = cancelled(&ticket.cancel) => return Err(Error::Cancelled),
                    result = self.checkout(target, prompt, &ticket) => result?,
                };
                let answer = worker.ask(prompt, &ticket.cancel, delta).await;
                if answer.is_ok() {
                    self.recycle(&ticket, worker).await;
                } else {
                    worker.close().await;
                }
                answer
            };
            tokio::select! {
                biased;
                _ = ticket.reset.cancelled() => Err(Error::Cancelled),
                result = work => result,
            }
        })
        .await
    }

    /// Create a one-shot Codex thread with built-in tools and workspace
    /// write access. Use a dedicated output directory. This operation shares
    /// the Codex concurrency limit and host shutdown, never a text worker.
    /// Dropping the future cancels the process.
    pub async fn codex_image(
        &self,
        target: &Target,
        request: ImageRequest<'_>,
    ) -> Result<ImageResponse> {
        if target.agent != Agent::Codex {
            return Err(Error::unsupported("image", "requires the Codex profile"));
        }
        self.run(async {
            let ticket = self
                .acquire(target.agent, Default::default(), |_| {})
                .await?;
            tokio::select! {
                biased;
                _ = ticket.reset.cancelled() => Err(Error::Cancelled),
                reply = image::generate(&self.0.options, target, request) => reply,
            }
        })
        .await
    }

    fn invalidate(&self, target: Option<Agent>) -> Vec<Worker> {
        let mut state = self.0.state.lock();
        let mut idle = Vec::new();
        state.lanes.retain(|&agent, lane| {
            if target.is_some_and(|wanted| agent != wanted) {
                return true;
            }
            for flag in lane
                .running
                .values()
                .chain(lane.waiting.iter().map(|(_, flag)| flag))
            {
                flag.store(true, Ordering::Release);
            }
            lane.reset.cancel();
            idle.extend(lane.idle.drain(..).map(|e| e.worker));
            false
        });
        drop(state);
        self.0.changed.notify_waiters();
        idle
    }

    /// Cancel queued and active turns, then close matching idle processes.
    pub async fn reset(&self, target: Option<Agent>) {
        let _ = self
            .run(async {
                join_all(self.invalidate(target).into_iter().map(Worker::close)).await;
                Ok(())
            })
            .await;
    }

    /// Refuse new operations while draining all outstanding work. Returns
    /// false on timeout. The pool accepts new work again after this call.
    pub async fn shutdown(&self, budget: Duration) -> bool {
        struct Drain<'a>(&'a Inner);
        impl Drop for Drain<'_> {
            fn drop(&mut self) {
                self.0.state.lock().draining = false;
            }
        }
        tokio::time::timeout(budget, async {
            let _lock = self.0.shutdown.lock().await;
            self.0.state.lock().draining = true;
            let _drain = Drain(&self.0);
            let workers = self.invalidate(None);
            self.0.quit.send_replace(());
            join_all(workers.into_iter().map(Worker::close)).await;
            self.0.quit.closed().await;
        })
        .await
        .is_ok()
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    use futures_util::poll;

    #[tokio::test]
    async fn dropped_waiters_and_limit_changes_preserve_order() {
        let pool = Pool::default();
        let agent = Agent::Omp;
        let ticket = || pool.acquire(agent, Default::default(), |_| {});
        let first = ticket().await.unwrap();
        let mut discarded = Box::pin(ticket());
        let mut second = Box::pin(ticket());
        let mut third = Box::pin(ticket());
        assert!(poll!(&mut discarded).is_pending());
        assert!(poll!(&mut second).is_pending());
        assert!(poll!(&mut third).is_pending());
        assert_eq!(pool.status(agent).queued, 3);
        drop(discarded);
        pool.set_max_parallel(2);
        assert!(poll!(&mut third).is_pending());
        let second = second.await.unwrap();
        assert_eq!(pool.status(agent).active, 2);
        pool.set_max_parallel(0);
        drop(first);
        assert!(poll!(&mut third).is_pending());
        drop(second);
        drop(third.await.unwrap());
        assert_eq!(
            pool.status(agent),
            Status {
                active: 0,
                idle: 0,
                queued: 0,
                max_parallel: 1
            }
        );
    }

    #[tokio::test]
    async fn late_release_after_reset_cannot_free_a_new_slot() {
        let pool = Pool::default();
        let agent = Agent::Kiro;
        let active = Arc::<AtomicBool>::default();
        let waiting = Arc::<AtomicBool>::default();
        let old = pool.acquire(agent, active.clone(), |_| {}).await.unwrap();
        let mut queued = Box::pin(pool.acquire(agent, waiting.clone(), |_| {}));
        assert!(poll!(&mut queued).is_pending());
        let other = pool
            .acquire(Agent::Omp, Default::default(), |_| {})
            .await
            .unwrap();
        pool.reset(Some(agent)).await;
        assert!(matches!(queued.await, Err(Error::Cancelled)));
        assert!(active.load(Ordering::Relaxed) && waiting.load(Ordering::Relaxed));
        assert!(!other.cancel.load(Ordering::Relaxed));
        let new = pool
            .acquire(agent, Default::default(), |_| {})
            .await
            .unwrap();
        drop(old);
        assert_eq!(pool.status(agent).active, 1);
        drop(new);
        assert_eq!(pool.status(agent).active, 0);
    }
}
