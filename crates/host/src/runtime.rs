//! The JS thread.
//!
//! QuickJS runs on a thread of its own and never on the UI thread. The thread
//! owns the runtime: it evaluates the application bundle, runs microtasks and
//! timers, and waits on its inbox for native events, replies to asynchronous
//! host calls and reloads. Effect UI's commits leave through [`Host::commit`]
//! as owned data, so the UI thread never waits for JavaScript and JavaScript
//! never re-enters from a native callback.

use std::{
    cell::Cell,
    collections::VecDeque,
    rc::Rc,
    sync::{
        Arc,
        mpsc::{self, Receiver, RecvTimeoutError, Sender},
    },
    thread::JoinHandle,
    time::{Duration, Instant},
};

use rquickjs::{
    CatchResultExt, CaughtError, Context, Ctx, Function, Module, Object, Persistent, Promise, Runtime, Value, qjs,
};
use serde_json::Value as Json;

use crate::protocol::{Commit, Event};

const PRELUDE: &str = include_str!("js/prelude.js");
const WEB: &str = include_str!("js/web.js");

/// Longest a single entry into JavaScript may run before it is interrupted.
const BUDGET: Duration = Duration::from_secs(5);
/// One wall-clock deadline for module evaluation and application startup.
pub(crate) const STARTUP_BUDGET: Duration = Duration::from_secs(30);
/// How long `dispose` may take before a reload or shutdown goes ahead anyway.
const DISPOSE_BUDGET: Duration = Duration::from_secs(2);
/// How long jobs and due timers may run before the event loop reads its inbox.
const SLICE: Duration = Duration::from_millis(8);
const MEMORY_LIMIT: usize = 512 * 1024 * 1024;
const STACK_SIZE: usize = 8 * 1024 * 1024;

/// What the JS thread asks of the rest of the process.
pub trait Host: Send + Sync + 'static {
    /// One Effect UI flush.
    fn commit(&self, commit: Commit);
    /// The application failed to start or stopped with an error. `None`
    /// clears an earlier failure once the new application has started.
    fn failed(&self, error: Option<String>);
    /// A synchronous host call such as `storage.get`. Runs on the JS thread.
    fn call(&self, name: &str, args: Json) -> Result<Json, String>;
    /// An asynchronous host call such as `http.fetch`. Settle it with
    /// `reply` from any thread.
    fn start(&self, name: &str, args: Json, reply: Reply);
    /// The app has handled the event with this sequence number and run
    /// what it started, so the window can replay the keys it held.
    fn answered(&self, _seq: u64) {}
    /// A line from `console`.
    fn log(&self, level: &str, message: &str) {
        eprintln!("[{level}] {message}");
    }
}

pub enum Message {
    Event(Event),
    Settle {
        session: u64,
        id: u64,
        ok: bool,
        json: String,
    },
    /// A desktop or window event for `__runtime.event`.
    Push(Json),
    /// Evaluate a new bundle in a fresh runtime, keeping the session storage.
    Reload(String),
    /// An external engine record or EOF, tagged with the originating session.
    Frame(u64, Option<String>),
    Shutdown,
}

/// Settles one asynchronous host call.
pub struct Reply {
    session: u64,
    id: u64,
    inbox: Sender<Message>,
}

impl Reply {
    pub fn ok(self, value: Json) {
        let json = value.to_string();
        let _ = self.inbox.send(Message::Settle {
            session: self.session,
            id: self.id,
            ok: true,
            json,
        });
    }

    pub fn err(self, message: impl Into<String>) {
        let json = Json::String(message.into()).to_string();
        let _ = self.inbox.send(Message::Settle {
            session: self.session,
            id: self.id,
            ok: false,
            json,
        });
    }
}

/// The JS thread, from outside.
pub struct JsThread {
    inbox: Sender<Message>,
    thread: Option<JoinHandle<()>>,
    finished: async_channel::Receiver<()>,
}

impl JsThread {
    pub fn spawn(source: String, host: Arc<dyn Host>) -> Self {
        Self::configured(source, host, Default::default(), Default::default())
    }

    pub fn configured(
        source: String,
        host: Arc<dyn Host>,
        runtime: crate::config::Runtime,
        dir: std::path::PathBuf,
    ) -> Self {
        let (inbox, receiver) = mpsc::channel();
        let (done, finished) = async_channel::bounded(1);
        let sender = inbox.clone();
        let thread = std::thread::Builder::new()
            .name("effect-js".into())
            .stack_size(STACK_SIZE + 1024 * 1024)
            .spawn(move || {
                use crate::config::Runtime;
                match runtime {
                    Runtime::Quickjs => run(source, host, sender, receiver),
                    Runtime::Node => crate::process::run("node", &dir, host, sender, receiver),
                    Runtime::Bun => crate::process::run("bun", &dir, host, sender, receiver),
                }
                let _ = done.try_send(());
            })
            .expect("failed to start the JS thread");
        Self {
            inbox,
            thread: Some(thread),
            finished,
        }
    }

    pub fn sender(&self) -> Sender<Message> {
        self.inbox.clone()
    }

    pub fn send(&self, message: Message) {
        let _ = self.inbox.send(message);
    }

    /// GPUI awaits quit handlers with its own deadline. Never park its UI thread.
    pub fn request_shutdown(&self) -> impl Future<Output = ()> + use<> {
        self.send(Message::Shutdown);
        let finished = self.finished.clone();
        async move {
            let _ = finished.recv().await;
        }
    }

    /// Disposes the application and waits for the thread to finish.
    pub fn shutdown(mut self) {
        let _ = self.inbox.send(Message::Shutdown);
        if let Some(thread) = self.thread.take() {
            let _ = thread.join();
        }
    }
}

impl Drop for JsThread {
    fn drop(&mut self) {
        let _ = self.inbox.send(Message::Shutdown);
    }
}

fn run(source: String, host: Arc<dyn Host>, inbox: Sender<Message>, receiver: Receiver<Message>) {
    let mut command = Message::Reload(source);
    loop {
        let mut next = None;
        match command {
            Message::Shutdown => return,
            Message::Reload(source) => match Session::new(host.clone()) {
                Ok(mut session) => {
                    match session.drive(&source, inbox.clone(), &receiver, STARTUP_BUDGET) {
                        Ok(message) => next = Some(message),
                        Err(error) => {
                            host.log("error", &error);
                            host.failed(Some(error));
                        }
                    }
                    session.dispose(&receiver, &mut next);
                }
                Err(error) => host.failed(Some(error)),
            },
            // After a failure only a reload can create another session.
            _ => {}
        }
        command = next.unwrap_or_else(|| receiver.recv().unwrap_or(Message::Shutdown));
    }
}

/// A deadline is also a wakeup when a pending promise has no timers.
pub(crate) fn receive(receiver: &Receiver<Message>, deadline: Option<Instant>) -> Option<Message> {
    let Some(until) = deadline else {
        return Some(receiver.recv().unwrap_or(Message::Shutdown));
    };
    match receiver.recv_timeout(until.saturating_duration_since(Instant::now())) {
        Ok(message) => Some(message),
        Err(RecvTimeoutError::Timeout) => None,
        Err(RecvTimeoutError::Disconnected) => Some(Message::Shutdown),
    }
}

struct Session {
    number: u64,
    runtime: Runtime,
    context: Context,
    deadline: Rc<Cell<Option<Instant>>>,
    until: Option<Instant>,
    host: Arc<dyn Host>,
}

impl Session {
    fn new(host: Arc<dyn Host>) -> Result<Self, String> {
        // Node ids start at `session << 32`, so an event the UI sent for the
        // previous runtime's tree can't reach a node of this one.
        static SESSIONS: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
        let number = SESSIONS.fetch_add(1, std::sync::atomic::Ordering::Relaxed);

        let runtime = Runtime::new().map_err(|error| error.to_string())?;
        runtime.set_memory_limit(MEMORY_LIMIT);
        runtime.set_max_stack_size(STACK_SIZE);

        let deadline: Rc<Cell<Option<Instant>>> = Rc::new(Cell::new(None));
        let check = deadline.clone();
        runtime.set_interrupt_handler(Some(Box::new(move || {
            check.get().is_some_and(|deadline| Instant::now() > deadline)
        })));

        let context = Context::full(&runtime).map_err(|error| error.to_string())?;
        Ok(Self {
            number,
            runtime,
            context,
            deadline,
            until: None,
            host,
        })
    }

    /// Keep a single promise for module evaluation and app.start(). It is
    /// local to drive and cannot outlive this session's QuickJS context.
    fn start(
        &self,
        source: &str,
        inbox: Sender<Message>,
        budget: Duration,
    ) -> Result<Persistent<Promise<'static>>, String> {
        self.enter(budget, |ctx| {
            install(&ctx, self.host.clone(), inbox, self.number).map_err(|error| error.to_string())?;
            ctx.eval::<(), _>(PRELUDE).catch(&ctx).map_err(describe)?;
            ctx.eval::<(), _>(WEB).catch(&ctx).map_err(describe)?;
            let evaluated = Module::evaluate(ctx.clone(), "main.js", source)
                .catch(&ctx)
                .map_err(describe)?;
            let boot: Function = ctx
                .globals()
                .get::<_, Object>("__runtime")
                .and_then(|runtime| runtime.get("boot"))
                .catch(&ctx)
                .map_err(describe)?;
            let promise: Promise = boot.call((evaluated,)).catch(&ctx).map_err(describe)?;
            Ok(Persistent::save(&ctx, promise))
        })
    }

    fn drive(
        &mut self,
        source: &str,
        inbox: Sender<Message>,
        receiver: &Receiver<Message>,
        budget: Duration,
    ) -> Result<Message, String> {
        let until = Instant::now() + budget;
        self.until = Some(until);
        let mut startup = Some(self.start(source, inbox, budget)?);
        let mut deferred = VecDeque::new();
        let mut answer = None;
        loop {
            let next = self.settle();
            if let Some(promise) = &startup {
                if Instant::now() >= until {
                    return Err("Application startup timed out".into());
                }
                let ready = self.enter(BUDGET, |ctx| {
                    let promise = promise.clone().restore(&ctx).map_err(|e| e.to_string())?;
                    promise
                        .result::<()>()
                        .map(|r| r.catch(&ctx).map_err(describe))
                        .transpose()
                })?;
                if ready.is_some() {
                    startup = None;
                    self.until = None;
                    self.host.failed(None);
                    if trace() {
                        eprintln!("[effect-gpui] started at {:.1}ms", elapsed_ms());
                    }
                }
            }
            // Commits and focus requests must reach the window before it replays held keys.
            if let Some(seq) = answer.take() {
                self.host.answered(seq);
            }
            let message = if startup.is_some() {
                receive(receiver, Some(next.unwrap_or(until).min(until)))
            } else {
                deferred.pop_front().or_else(|| receive(receiver, next))
            };
            let Some(message) = message else { continue };
            match message {
                Message::Reload(_) | Message::Shutdown => return Ok(message),
                Message::Settle { session, id, ok, json } => {
                    if session == self.number {
                        self.settle_call(id, ok, &json);
                    }
                }
                Message::Frame(..) => unreachable!("external runtime frame in QuickJS"),
                _ if startup.is_some() => deferred.push_back(message),
                Message::Event(event) => {
                    self.dispatch(&event);
                    answer = event.seq;
                }
                Message::Push(event) => self.push(&event),
            }
        }
    }

    /// Runs `f` with the interrupt deadline set to `budget` from now.
    fn enter<R>(&self, budget: Duration, f: impl FnOnce(Ctx<'_>) -> R) -> R {
        let limit = Instant::now() + budget;
        self.deadline
            .set(Some(self.until.map_or(limit, |until| until.min(limit))));
        let result = self.context.with(f);
        self.deadline.set(None);
        result
    }

    /// Runs microtasks and due timers until nothing is ready, or for at most
    /// a time slice. Answers the next timer's deadline, if any: `now` when the
    /// slice ran out, so the event loop reads its inbox before more timers.
    fn settle(&mut self) -> Option<Instant> {
        let host = self.host.clone();
        let slice = Instant::now() + SLICE;
        let slice = self.until.map_or(slice, |until| until.min(slice));
        loop {
            let next = self.enter(BUDGET, |ctx| {
                if !drain(&ctx, &*host, slice) {
                    return 0.0;
                }
                let now = elapsed_ms();
                let run: Option<Function> = runtime_object(&ctx).and_then(|runtime| runtime.get("runTimers").ok());
                let Some(run) = run else { return -1.0 };
                match run.call::<_, f64>((now,)).catch(&ctx) {
                    Ok(next) => next,
                    Err(error) => {
                        host.log("error", &describe(error));
                        -1.0
                    }
                }
            });
            if next == 0.0 {
                // A timer that keeps rescheduling itself must not starve
                // events, reloads and shutdown.
                if Instant::now() >= slice {
                    return Some(Instant::now());
                }
                continue;
            }
            if next < 0.0 {
                return None;
            }
            let wait = (next - elapsed_ms()).max(0.0);
            return Duration::try_from_secs_f64(wait / 1000.0)
                .ok()
                .and_then(|delay| Instant::now().checked_add(delay));
        }
    }

    fn dispatch(&mut self, event: &Event) {
        let json = serde_json::to_string(event).expect("events serialize");
        if trace() {
            eprintln!("[effect-gpui] event {json}");
        }
        self.call_app("dispatch", json);
    }

    fn push(&mut self, event: &Json) {
        let host = self.host.clone();
        let json = event.to_string();
        self.enter(BUDGET, |ctx| {
            let Some(runtime) = runtime_object(&ctx) else { return };
            let Ok(push) = runtime.get::<_, Function>("event") else {
                return;
            };
            if let Err(error) = push.call::<_, ()>((json,)).catch(&ctx) {
                host.log("error", &describe(error));
            }
        });
    }

    fn settle_call(&mut self, id: u64, ok: bool, json: &str) {
        let host = self.host.clone();
        self.enter(BUDGET, |ctx| {
            let Some(runtime) = runtime_object(&ctx) else { return };
            let Ok(settle) = runtime.get::<_, Function>("settle") else {
                return;
            };
            if let Err(error) = settle.call::<_, ()>((id as f64, ok, json)).catch(&ctx) {
                host.log("error", &describe(error));
            }
        });
    }

    fn call_app(&mut self, method: &str, json: String) {
        let host = self.host.clone();
        self.enter(BUDGET, |ctx| {
            let Some(app) = application(&ctx) else { return };
            let Ok(f) = app.get::<_, Function>(method) else { return };
            if let Err(error) = f.call::<_, ()>((rquickjs::function::This(app), json)).catch(&ctx) {
                host.log("error", &describe(error));
            }
        });
    }

    /// Closes the application's scope and waits, within a budget, for its
    /// finalizers, including asynchronous ones such as hot state saves.
    fn dispose(mut self, receiver: &Receiver<Message>, next: &mut Option<Message>) {
        let until = Instant::now() + DISPOSE_BUDGET;
        self.until = Some(until);
        let host = self.host.clone();
        let started = self.enter(BUDGET, |ctx| -> bool {
            let Some(app) = application(&ctx) else { return false };
            let Ok(dispose) = app.get::<_, Function>("dispose") else {
                return false;
            };
            match dispose.call::<_, Value>((rquickjs::function::This(app),)).catch(&ctx) {
                Ok(_) => true,
                Err(error) => {
                    host.log("error", &describe(error));
                    false
                }
            }
        });
        if !started {
            return;
        }
        while Instant::now() < until {
            let wake = self.settle().unwrap_or(until).min(until);
            let disposed = self.enter(BUDGET, |ctx| {
                application(&ctx)
                    .and_then(|app| app.get::<_, bool>("disposed").ok())
                    .unwrap_or(true)
            });
            if disposed {
                break;
            }
            // Finalizers can themselves make native calls. Keep the latest
            // reload, but never let a reload supersede shutdown.
            match receive(receiver, Some(wake)) {
                Some(Message::Settle { session, id, ok, json }) if session == self.number => {
                    self.settle_call(id, ok, &json);
                }
                Some(Message::Shutdown) => *next = Some(Message::Shutdown),
                Some(message @ Message::Reload(_)) if !matches!(next, Some(Message::Shutdown)) => {
                    *next = Some(message);
                }
                _ => {}
            }
        }
        if trace() {
            eprintln!(
                "[effect-gpui] disposed with {:?} to spare",
                until.saturating_duration_since(Instant::now())
            );
        }
        drop(self.context);
        self.runtime.run_gc();
    }
}

/// `EFFECT_GPUI_TRACE=1` traces startup, events and shutdown on stderr.
pub fn trace() -> bool {
    static TRACE: std::sync::OnceLock<bool> = std::sync::OnceLock::new();
    *TRACE.get_or_init(|| std::env::var_os("EFFECT_GPUI_TRACE").is_some())
}

fn elapsed_ms() -> f64 {
    static ORIGIN: std::sync::OnceLock<Instant> = std::sync::OnceLock::new();
    ORIGIN.get_or_init(Instant::now).elapsed().as_secs_f64() * 1000.0
}

fn runtime_object<'js>(ctx: &Ctx<'js>) -> Option<Object<'js>> {
    ctx.globals().get("__runtime").ok()
}

fn application<'js>(ctx: &Ctx<'js>) -> Option<Object<'js>> {
    runtime_object(ctx)?.get::<_, Option<Object>>("app").ok().flatten()
}

/// Yield to the inbox even when microtasks keep queuing more microtasks.
/// rquickjs's drain_jobs only returns once the queue is empty.
fn drain(ctx: &Ctx<'_>, host: &dyn Host, slice: Instant) -> bool {
    while Instant::now() < slice {
        let mut job_ctx = std::ptr::null_mut();
        // SAFETY: Context::with holds the runtime lock. This session has
        // exactly one context and it remains alive for the entire call.
        let status = unsafe { qjs::JS_ExecutePendingJob(qjs::JS_GetRuntime(ctx.as_raw().as_ptr()), &mut job_ctx) };
        if status == 0 {
            return true;
        }
        if status < 0 {
            let message = describe_value(ctx.catch());
            host.log("error", &format!("Uncaught error in a job: {message}"));
        }
    }
    false
}

fn describe(error: CaughtError<'_>) -> String {
    match error {
        CaughtError::Exception(exception) => {
            let message = exception.message().unwrap_or_default();
            match exception.stack() {
                Some(stack) if !stack.is_empty() => format!("{message}\n{stack}"),
                _ => message,
            }
        }
        CaughtError::Value(value) => describe_value(value),
        CaughtError::Error(error) => error.to_string(),
    }
}

fn describe_value(value: Value<'_>) -> String {
    if let Some(object) = value.as_object() {
        let message: Option<String> = object.get("message").ok();
        let stack: Option<String> = object.get("stack").ok();
        if let Some(message) = message {
            return match stack {
                Some(stack) if !stack.is_empty() => format!("{message}\n{stack}"),
                _ => message,
            };
        }
    }
    if let Some(string) = value.as_string() {
        return string.to_string().unwrap_or_default();
    }
    format!("{value:?}")
}

/// Installs `__native`, which the prelude wraps.
fn install(ctx: &Ctx<'_>, host: Arc<dyn Host>, inbox: Sender<Message>, session: u64) -> rquickjs::Result<()> {
    let native = Object::new(ctx.clone())?;
    native.set("session", session as f64)?;

    let log_host = host.clone();
    native.set(
        "log",
        Function::new(ctx.clone(), move |level: String, message: String| {
            log_host.log(&level, &message);
        })?,
    )?;

    native.set("now", Function::new(ctx.clone(), elapsed_ms)?)?;

    let commit_host = host.clone();
    native.set(
        "commit",
        Function::new(ctx.clone(), move |ctx: Ctx<'_>, json: String| -> rquickjs::Result<()> {
            match serde_json::from_str::<Commit>(&json) {
                Ok(commit) => {
                    commit_host.commit(commit);
                    Ok(())
                }
                Err(error) => Err(rquickjs::Exception::throw_message(
                    &ctx,
                    &format!("effect-gpui sent an invalid commit: {error}"),
                )),
            }
        })?,
    )?;

    let call_host = host.clone();
    native.set(
        "call",
        Function::new(
            ctx.clone(),
            move |ctx: Ctx<'_>, name: String, json: String| -> rquickjs::Result<String> {
                let args = serde_json::from_str(&json).unwrap_or(Json::Null);
                match call_host.call(&name, args) {
                    Ok(value) => Ok(value.to_string()),
                    Err(message) => Err(rquickjs::Exception::throw_message(&ctx, &message)),
                }
            },
        )?,
    )?;

    let start_host = host;
    native.set(
        "start",
        Function::new(ctx.clone(), move |name: String, id: f64, json: String| {
            let args = serde_json::from_str(&json).unwrap_or(Json::Null);
            let reply = Reply {
                session,
                id: id as u64,
                inbox: inbox.clone(),
            };
            start_host.start(&name, args, reply);
        })?,
    )?;

    ctx.globals().set("__native", native)?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    enum Update {
        Call(String, Reply),
        Startup(Option<String>),
        Log(String),
    }

    struct Probe(Sender<Update>);

    impl Host for Probe {
        fn commit(&self, _: Commit) {
            panic!("unexpected commit")
        }

        fn failed(&self, error: Option<String>) {
            self.0.send(Update::Startup(error)).unwrap();
        }

        fn call(&self, name: &str, _: Json) -> Result<Json, String> {
            Err(name.into())
        }

        fn start(&self, name: &str, _: Json, reply: Reply) {
            self.0.send(Update::Call(name.into(), reply)).unwrap();
        }

        fn log(&self, level: &str, message: &str) {
            if level == "info" {
                self.0.send(Update::Log(message.into())).unwrap();
            }
        }
    }

    fn read(updates: &Receiver<Update>) -> Update {
        updates.recv_timeout(Duration::from_secs(3)).expect("JS thread stalled")
    }

    fn call(updates: &Receiver<Update>, expected: &str) -> Reply {
        let Update::Call(name, reply) = read(updates) else {
            panic!("expected native call {expected}");
        };
        assert_eq!(name, expected);
        reply
    }

    #[test]
    fn startup_waits_for_module_timers_and_replies_before_delivering_events() {
        let (tx, updates) = mpsc::channel();
        let js = JsThread::spawn(
            r#"
            const r = globalThis.__runtime;
            await new Promise(resolve => setTimeout(resolve, 1));
            r.listen(event => console.log(event.value));
            r.app = {
                disposed: false,
                async start() {
                    const value = await r.start("acquire");
                    await new Promise(resolve => setTimeout(resolve, 1));
                    if (value !== "service") throw Error("missing service");
                },
                async dispose() {
                    await r.start("release");
                    this.disposed = true;
                    console.log("disposed");
                }
            };
        "#
            .into(),
            Arc::new(Probe(tx)),
        );
        let reply = call(&updates, "acquire");
        js.send(Message::Push(serde_json::json!({"value":"event"})));
        reply.ok(Json::from("service"));
        assert!(matches!(read(&updates), Update::Startup(None)));
        assert!(matches!(read(&updates), Update::Log(s) if s == "event"));
        js.send(Message::Shutdown);
        call(&updates, "release").ok(Json::Null);
        assert!(matches!(read(&updates), Update::Log(s) if s == "disposed"));
        js.shutdown();
    }

    #[test]
    fn reload_cancels_pending_startup_and_ignores_stale_replies() {
        let (tx, updates) = mpsc::channel();
        let source = r#"
            const r = globalThis.__runtime;
            r.app = {
                disposed: false,
                async start() { await r.start("service"); },
                dispose() { console.log("disposed"); this.disposed = true; }
            };
        "#;
        let js = JsThread::spawn(source.into(), Arc::new(Probe(tx)));
        let stale = call(&updates, "service");
        js.send(Message::Reload(source.into()));
        assert!(matches!(read(&updates), Update::Log(s) if s == "disposed"));
        let current = call(&updates, "service");
        stale.ok(Json::Null);
        current.err("acquisition failed");
        assert!(matches!(read(&updates), Update::Startup(Some(s)) if s.contains("acquisition failed")));
        assert!(matches!(read(&updates), Update::Log(s) if s == "disposed"));
        js.send(Message::Reload(source.into()));
        call(&updates, "service").ok(Json::Null);
        assert!(matches!(read(&updates), Update::Startup(None)));
        js.shutdown();
    }

    #[test]
    fn startup_deadline_wakes_an_idle_session_and_bounds_busy_jobs() {
        for start in ["new Promise(() => {})", "(async () => { while (true) await 0; })()"] {
            let (tx, _updates) = mpsc::channel();
            let (inbox, receiver) = mpsc::channel();
            let mut session = Session::new(Arc::new(Probe(tx))).unwrap();
            let source = format!("__runtime.app = {{ start: () => {start} }};");
            let result = session.drive(&source, inbox, &receiver, Duration::from_millis(50));
            assert!(matches!(result, Err(s) if s.contains("timed out")));
        }
    }
}
