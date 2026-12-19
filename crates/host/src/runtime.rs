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
    rc::Rc,
    sync::{
        Arc,
        mpsc::{self, Receiver, RecvTimeoutError, Sender},
    },
    thread::JoinHandle,
    time::{Duration, Instant},
};

use rquickjs::{
    CatchResultExt, CaughtError, Context, Ctx, Function, Module, Object, Promise, Runtime, Value,
    promise::PromiseState,
};
use serde_json::Value as Json;

use crate::protocol::{Commit, Event};

const PRELUDE: &str = include_str!("js/prelude.js");
const WEB: &str = include_str!("js/web.js");

/// Longest a single entry into JavaScript may run before it is interrupted.
const BUDGET: Duration = Duration::from_secs(5);
/// Evaluating a bundle parses and runs every module, so it gets longer.
const STARTUP_BUDGET: Duration = Duration::from_secs(30);
/// How long `dispose` may take before a reload or shutdown goes ahead anyway.
const DISPOSE_BUDGET: Duration = Duration::from_secs(2);
/// How long due timers may run before the event loop reads its inbox.
const SLICE: Duration = Duration::from_millis(8);
const MEMORY_LIMIT: usize = 512 * 1024 * 1024;
const STACK_SIZE: usize = 8 * 1024 * 1024;

/// What the JS thread asks of the rest of the process.
pub trait Host: Send + Sync + 'static {
    /// One Effect UI flush.
    fn commit(&self, commit: Commit);
    /// The application failed to start or stopped with an error. `None`
    /// clears an earlier failure, when a reload starts again.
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
    Settle { id: u64, ok: bool, json: String },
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
    id: u64,
    inbox: Sender<Message>,
}

impl Reply {
    pub fn ok(self, value: Json) {
        let json = value.to_string();
        let _ = self.inbox.send(Message::Settle { id: self.id, ok: true, json });
    }

    pub fn err(self, message: impl Into<String>) {
        let json = Json::String(message.into()).to_string();
        let _ = self.inbox.send(Message::Settle { id: self.id, ok: false, json });
    }
}

/// The JS thread, from outside.
pub struct JsThread {
    inbox: Sender<Message>,
    thread: Option<JoinHandle<()>>,
    finished: Receiver<()>,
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
        let (done, finished) = mpsc::channel();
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
                let _ = done.send(());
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

    /// Asks the application to dispose and waits until it has, or until
    /// the disposal budget and a margin have passed.
    pub fn shutdown_within_budget(&self) {
        let _ = self.inbox.send(Message::Shutdown);
        let _ = self.finished.recv_timeout(DISPOSE_BUDGET + BUDGET);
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
    let mut session = Session::start(&source, host.clone(), inbox.clone());
    let mut answer: Option<u64> = None;

    loop {
        let next = session.as_mut().map_or(None, Session::settle);
        // Answer after settling, so the commit and focus requests the event
        // caused reach the window before it replays held keys.
        if let Some(seq) = answer.take() {
            host.answered(seq);
        }
        let message = match next {
            Some(deadline) => {
                let wait = deadline.saturating_duration_since(Instant::now());
                match receiver.recv_timeout(wait) {
                    Ok(message) => message,
                    Err(RecvTimeoutError::Timeout) => continue,
                    Err(RecvTimeoutError::Disconnected) => Message::Shutdown,
                }
            }
            None => receiver.recv().unwrap_or(Message::Shutdown),
        };

        match message {
            Message::Frame(..) => unreachable!("external runtime frame in QuickJS"),
            Message::Event(event) => {
                if let Some(session) = &mut session {
                    session.dispatch(&event);
                }
                answer = event.seq.or(answer);
            }
            Message::Settle { id, ok, json } => {
                if let Some(session) = &mut session {
                    session.settle_call(id, ok, &json);
                }
            }
            Message::Push(event) => {
                if let Some(session) = &mut session {
                    session.push(&event);
                }
            }
            Message::Reload(source) => {
                if let Some(old) = session.take() {
                    old.dispose();
                }
                session = Session::start(&source, host.clone(), inbox.clone());
            }
            Message::Shutdown => {
                if let Some(session) = session.take() {
                    session.dispose();
                }
                return;
            }
        }
    }
}

/// One evaluated bundle: a runtime, its context and the deadline its
/// interrupt handler checks.
struct Session {
    runtime: Runtime,
    context: Context,
    deadline: Rc<Cell<Option<Instant>>>,
    host: Arc<dyn Host>,
}

impl Session {
    fn start(source: &str, host: Arc<dyn Host>, inbox: Sender<Message>) -> Option<Self> {
        match Self::try_start(source, host.clone(), inbox) {
            Ok(session) => {
                host.failed(None);
                Some(session)
            }
            Err(error) => {
                host.log("error", &error);
                host.failed(Some(error));
                None
            }
        }
    }

    fn try_start(source: &str, host: Arc<dyn Host>, inbox: Sender<Message>) -> Result<Self, String> {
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
        let session = Self {
            runtime,
            context,
            deadline,
            host: host.clone(),
        };

        session.enter(STARTUP_BUDGET, |ctx| -> Result<(), String> {
            install(&ctx, host.clone(), inbox, number).map_err(|error| error.to_string())?;
            ctx.eval::<(), _>(PRELUDE).catch(&ctx).map_err(describe)?;
            ctx.eval::<(), _>(WEB).catch(&ctx).map_err(describe)?;
            let evaluated = Module::evaluate(ctx.clone(), "main.js", source)
                .catch(&ctx)
                .map_err(describe)?;
            drain(&ctx, &*host);
            check_promise(&ctx, &evaluated)?;
            Ok(())
        })?;

        session.enter(STARTUP_BUDGET, |ctx| -> Result<(), String> {
            let app = application(&ctx)
                .ok_or("The bundle did not register an application. Default-export `app(...)` from the entry.")?;
            let start: Function = app.get("start").map_err(|error| error.to_string())?;
            start.call::<_, ()>(()).catch(&ctx).map_err(describe)?;
            drain(&ctx, &*host);
            Ok(())
        })?;

        if trace() {
            eprintln!("[effect-gpui] started at {:.1}ms", elapsed_ms());
        }
        Ok(session)
    }

    /// Runs `f` with the interrupt deadline set to `budget` from now.
    fn enter<R>(&self, budget: Duration, f: impl FnOnce(Ctx<'_>) -> R) -> R {
        self.deadline.set(Some(Instant::now() + budget));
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
        loop {
            let next = self.enter(BUDGET, |ctx| {
                drain(&ctx, &*host);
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
            self.enter(BUDGET, |ctx| drain(&ctx, &*host));
            if next < 0.0 {
                return None;
            }
            let wait = (next - elapsed_ms()).max(0.0);
            return Some(Instant::now() + Duration::from_secs_f64(wait / 1000.0));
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
            let Ok(push) = runtime.get::<_, Function>("event") else { return };
            if let Err(error) = push.call::<_, ()>((json,)).catch(&ctx) {
                host.log("error", &describe(error));
            }
        });
    }

    fn settle_call(&mut self, id: u64, ok: bool, json: &str) {
        let host = self.host.clone();
        self.enter(BUDGET, |ctx| {
            let Some(runtime) = runtime_object(&ctx) else { return };
            let Ok(settle) = runtime.get::<_, Function>("settle") else { return };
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
            if let Err(error) = f.call::<_, ()>((json,)).catch(&ctx) {
                host.log("error", &describe(error));
            }
        });
    }

    /// Closes the application's scope and waits, within a budget, for its
    /// finalizers, including asynchronous ones such as hot state saves.
    fn dispose(mut self) {
        let host = self.host.clone();
        let started = self.enter(BUDGET, |ctx| -> bool {
            let Some(app) = application(&ctx) else { return false };
            let Ok(dispose) = app.get::<_, Function>("dispose") else { return false };
            match dispose.call::<_, Value>(()).catch(&ctx) {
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
        let until = Instant::now() + DISPOSE_BUDGET;
        while Instant::now() < until {
            let disposed = self.enter(BUDGET, |ctx| {
                application(&ctx)
                    .and_then(|app| app.get::<_, bool>("disposed").ok())
                    .unwrap_or(true)
            });
            if disposed {
                break;
            }
            match self.settle() {
                Some(deadline) => std::thread::sleep(
                    deadline
                        .min(until)
                        .saturating_duration_since(Instant::now())
                        .min(Duration::from_millis(10)),
                ),
                None => std::thread::sleep(Duration::from_millis(1)),
            }
        }
        if trace() {
            eprintln!("[effect-gpui] disposed with {:?} to spare", until.saturating_duration_since(Instant::now()));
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

/// Runs every pending job, logging the ones that throw.
fn drain(ctx: &Ctx<'_>, host: &dyn Host) {
    loop {
        match ctx.drain_jobs() {
            Ok(()) => return,
            Err(error) => {
                let message = error
                    .into_value(ctx)
                    .map(describe_value)
                    .unwrap_or_else(|error| error.to_string());
                host.log("error", &format!("Uncaught error in a job: {message}"));
            }
        }
    }
}

fn check_promise<'js>(ctx: &Ctx<'js>, promise: &Promise<'js>) -> Result<(), String> {
    match promise.state() {
        PromiseState::Rejected => match promise.result::<Value>() {
            Some(Err(_)) => Err(describe_value(ctx.catch())),
            _ => Err("The bundle failed to evaluate".into()),
        },
        PromiseState::Pending => Err("The bundle awaits at the top level and never finished".into()),
        PromiseState::Resolved => Ok(()),
    }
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
                id: id as u64,
                inbox: inbox.clone(),
            };
            start_host.start(&name, args, reply);
        })?,
    )?;

    ctx.globals().set("__native", native)?;
    Ok(())
}
