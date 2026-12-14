//! The `effect-gpui-desktop` module a script imports.
//!
//! A host function may not hold a script value, so the host can never call a
//! script back. Events travel the other way instead: the script subscribes,
//! then awaits `next_event(subscription)`, and the host resolves it when
//! something happens. Every subscription receives every event.
//!
//! Subscriptions rather than one shared queue because a hot reload leaves the
//! previous application generation's call pending: with one queue, that dead
//! call would take the next event from the live one.
//!
//! Window operations never run inside the script call that asks for them. They
//! change platform state that can call back into GPUI synchronously, so they
//! run on a later turn of the loop, the way the shell activates its own window.

use std::{
    cell::{Cell, RefCell},
    collections::HashMap,
    sync::{Mutex, OnceLock},
};

use global_hotkey::{GlobalHotKeyEvent, GlobalHotKeyManager, HotKeyState, hotkey::HotKey};
use gpui_shell::{
    HostError, HostModule, HostObject, HostValue,
    gpui::{AnyWindowHandle, App},
};

/// What the host reports to the script.
#[derive(Clone, Debug)]
pub enum Event {
    Hotkey { id: u32, pressed: bool },
    Window { visible: bool },
}

impl From<Event> for HostValue {
    fn from(event: Event) -> Self {
        match event {
            Event::Hotkey { id, pressed } => HostObject::new()
                .field("type", "hotkey")
                .field("id", id as f64)
                .field("state", if pressed { "pressed" } else { "released" })
                .into(),
            Event::Window { visible } => HostObject::new()
                .field("type", "window")
                .field("visible", visible)
                .into(),
        }
    }
}

/// Events a subscription keeps for a script that stopped reading, such as one
/// a reload replaced without unsubscribing. The oldest go first.
const BACKLOG: usize = 256;

struct Subscription {
    sender: async_channel::Sender<Event>,
    receiver: async_channel::Receiver<Event>,
}

#[derive(Default)]
struct Subscriptions {
    next: u32,
    open: HashMap<u32, Subscription>,
}

/// Locked rather than thread-local: the hotkey handler's thread is the
/// platform's choice.
fn subscriptions() -> &'static Mutex<Subscriptions> {
    static SUBSCRIPTIONS: OnceLock<Mutex<Subscriptions>> = OnceLock::new();
    SUBSCRIPTIONS.get_or_init(Mutex::default)
}

fn subscribe() -> u32 {
    let mut subscriptions = subscriptions().lock().expect("subscriptions poisoned");
    subscriptions.next += 1;
    let id = subscriptions.next;
    let (sender, receiver) = async_channel::bounded(BACKLOG);
    subscriptions.open.insert(id, Subscription { sender, receiver });
    id
}

fn unsubscribe(id: u32) {
    let removed = subscriptions()
        .lock()
        .expect("subscriptions poisoned")
        .open
        .remove(&id);
    // Closing settles a pending `next_event` with an error the script expects.
    if let Some(subscription) = removed {
        subscription.sender.close();
    }
}

fn receiver(id: u32) -> Result<async_channel::Receiver<Event>, HostError> {
    subscriptions()
        .lock()
        .expect("subscriptions poisoned")
        .open
        .get(&id)
        .map(|subscription| subscription.receiver.clone())
        .ok_or_else(|| HostError::new(format!("no desktop subscription {id}")))
}

/// `EFFECT_GPUI_HOST_DEBUG=1` traces desktop calls and events on stderr.
pub fn debug(message: impl FnOnce() -> String) {
    static ENABLED: OnceLock<bool> = OnceLock::new();
    if *ENABLED.get_or_init(|| std::env::var_os("EFFECT_GPUI_HOST_DEBUG").is_some()) {
        eprintln!("[effect-gpui-host] {}", message());
    }
}

pub fn emit(event: Event) {
    debug(|| format!("emit {event:?}"));
    let subscriptions = subscriptions().lock().expect("subscriptions poisoned");
    for subscription in subscriptions.open.values() {
        if subscription.sender.is_full() {
            let _ = subscription.receiver.try_recv();
        }
        let _ = subscription.sender.try_send(event.clone());
    }
}

thread_local! {
    /// The application window. One per process until the shell can mount an
    /// application more than once.
    static WINDOW: RefCell<Option<AnyWindowHandle>> = const { RefCell::new(None) };
    static HOTKEYS: RefCell<Option<Hotkeys>> = const { RefCell::new(None) };
    /// Whether the window should be on screen. The platform's own state lags
    /// behind it: the shell activates its window once on launch, whatever the
    /// window options said.
    static VISIBLE: Cell<bool> = const { Cell::new(true) };
}

pub fn set_visible(visible: bool) {
    VISIBLE.with(|cell| cell.set(visible));
}

pub fn set_window(handle: AnyWindowHandle) {
    WINDOW.with(|window| *window.borrow_mut() = Some(handle));
}

fn window() -> Result<AnyWindowHandle, HostError> {
    WINDOW
        .with(|window| *window.borrow())
        .ok_or_else(|| HostError::new("the application window is not open yet"))
}

/// Runs `f` on a later turn of the loop, outside the current script call.
fn later(f: impl FnOnce(&mut App) + 'static) -> Result<(), HostError> {
    gpui_shell::with_current_app(|cx| {
        cx.spawn(async move |cx| {
            let _ = cx.update(f);
        })
        .detach();
    })
    .ok_or_else(|| HostError::new("called outside a script call"))
}

pub fn show(handle: AnyWindowHandle, cx: &mut App) {
    debug(|| "show".into());
    let changed = !VISIBLE.with(|cell| cell.replace(true));
    cx.activate(true);
    let _ = handle.update(cx, |_, window, _| window.activate_window());
    if changed {
        emit(Event::Window { visible: true });
    }
}

pub fn hide(cx: &mut App) {
    debug(|| "hide".into());
    let changed = VISIBLE.with(|cell| cell.replace(false));
    // Hiding the application rather than ordering one window out returns
    // focus to whatever was in front before, which is what a launcher wants.
    // A per-window hide needs AppKit directly and comes with multiple windows.
    cx.hide();
    if changed {
        emit(Event::Window { visible: false });
    }
}

/// The application window became or stopped being the key window.
pub fn on_activation(active: bool, hide_on_blur: bool, cx: &mut App) {
    let visible = VISIBLE.with(Cell::get);
    debug(|| format!("activation active={active} visible={visible}"));
    // Activated while it should be hidden: the shell's launch activation.
    // Losing the keyboard with `hideOnBlur`: a launcher dismissed by a click
    // elsewhere.
    if (active && !visible) || (!active && visible && hide_on_blur) {
        cx.spawn(async move |cx| {
            let _ = cx.update(hide);
        })
        .detach();
    }
}

struct Hotkeys {
    manager: GlobalHotKeyManager,
    /// Counted, because a hot reload mounts the new application before it
    /// disposes the old one, and both hold the same shortcut for a moment.
    registered: HashMap<u32, (HotKey, usize)>,
}

fn with_hotkeys<R>(f: impl FnOnce(&mut Hotkeys) -> Result<R, HostError>) -> Result<R, HostError> {
    HOTKEYS.with(|hotkeys| {
        let mut hotkeys = hotkeys.borrow_mut();
        if hotkeys.is_none() {
            let manager = GlobalHotKeyManager::new()
                .map_err(|error| HostError::new(format!("global hotkeys: {error}")))?;
            GlobalHotKeyEvent::set_event_handler(Some(|event: GlobalHotKeyEvent| {
                emit(Event::Hotkey {
                    id: event.id,
                    pressed: event.state == HotKeyState::Pressed,
                });
            }));
            *hotkeys = Some(Hotkeys {
                manager,
                registered: HashMap::new(),
            });
        }
        f(hotkeys.as_mut().expect("initialized above"))
    })
}

const DECLARATIONS: &str = r#"
export type DesktopEvent =
  | { type: "hotkey"; id: number; state: "pressed" | "released" }
  | { type: "window"; visible: boolean };

/** Opens a subscription that receives every desktop event from now on. */
export function subscribe(): number;
/** Closes a subscription. Its pending `next_event` rejects. */
export function unsubscribe(subscription: number): void;
/** Resolves with the subscription's next event. */
export function next_event(subscription: number): Promise<DesktopEvent>;
/** Brings the application window forward and gives it the keyboard. */
export function show(): void;
/** Whether the application window should be on screen. */
export function is_visible(): boolean;
/** Hides the application and returns focus to the previous one. */
export function hide(): void;
/** Registers a system-wide shortcut such as "cmd+shift+space" and answers its id. */
export function register_hotkey(accelerator: string): number;
export function unregister_hotkey(id: number): void;
"#;

pub fn module() -> HostModule {
    HostModule::new("effect-gpui-desktop")
        .declarations(DECLARATIONS)
        .function("subscribe", |_| Ok(HostValue::from(subscribe() as f64)))
        .function("unsubscribe", |arguments| {
            unsubscribe(arguments.integer(0)? as u32);
            Ok(HostValue::Null)
        })
        .async_function("next_event", |arguments| {
            let id = arguments.integer(0)? as u32;
            debug(|| format!("next_event {id}"));
            let receiver = receiver(id)?;
            Ok(async move {
                receiver
                    .recv()
                    .await
                    .map(HostValue::from)
                    .map_err(|_| HostError::new(format!("desktop subscription {id} closed")))
            })
        })
        .function("show", |_| {
            let handle = window()?;
            later(move |cx| show(handle, cx))?;
            Ok(HostValue::Null)
        })
        .function("is_visible", |_| Ok(HostValue::from(VISIBLE.with(Cell::get))))
        .function("hide", |_| {
            later(hide)?;
            Ok(HostValue::Null)
        })
        .function("register_hotkey", |arguments| {
            let accelerator = arguments.string(0)?;
            debug(|| format!("register_hotkey {accelerator}"));
            let hotkey: HotKey = accelerator
                .parse()
                .map_err(|error| HostError::new(format!("`{accelerator}`: {error}")))?;
            with_hotkeys(|hotkeys| {
                if let Some((_, count)) = hotkeys.registered.get_mut(&hotkey.id()) {
                    *count += 1;
                } else {
                    hotkeys
                        .manager
                        .register(hotkey)
                        .map_err(|error| HostError::new(format!("`{accelerator}`: {error}")))?;
                    hotkeys.registered.insert(hotkey.id(), (hotkey, 1));
                }
                Ok(HostValue::from(hotkey.id() as f64))
            })
        })
        .function("unregister_hotkey", |arguments| {
            let id = arguments.integer(0)? as u32;
            with_hotkeys(|hotkeys| {
                let Some((hotkey, count)) = hotkeys.registered.get_mut(&id) else {
                    return Ok(HostValue::Null);
                };
                *count -= 1;
                if *count == 0 {
                    let hotkey = *hotkey;
                    hotkeys.registered.remove(&id);
                    hotkeys
                        .manager
                        .unregister(hotkey)
                        .map_err(|error| HostError::new(error.to_string()))?;
                }
                Ok(HostValue::Null)
            })
        })
}
