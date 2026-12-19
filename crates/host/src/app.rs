//! The host process: one GPUI window showing one Effect UI application, with
//! the JS thread beside it.

#[cfg(target_os = "macos")]
mod panel;

use std::{
    borrow::Cow,
    cell::{Cell, RefCell},
    path::{Path, PathBuf},
    rc::Rc,
    sync::{Arc, Mutex, OnceLock, atomic::Ordering, mpsc::Sender},
    time::Duration,
};

use global_hotkey::{GlobalHotKeyEvent, GlobalHotKeyManager, HotKeyState};
use gpui_kit::{
    ActivationPolicy, AnyWindowHandle, App, AppContext as _, AssetSource, Bounds, Entity, KeyBinding,
    Menu, MenuItem, SharedString, TitlebarOptions, WindowBackgroundAppearance, WindowBounds,
    WindowKind as GpuiWindowKind, WindowOptions, px, size,
};
use serde_json::{Value as Json, json};

use crate::{
    config::{Activation, Background, Config, WindowKind},
    gate,
    protocol::Commit,
    registry::Registry,
    runtime::{self, JsThread, Message, Reply},
    services::{Services, UiOp},
    view::EffectView,
};

gpui_kit::actions!(effect_gpui, [Quit]);

/// What the JS thread and the services send to the UI thread.
pub enum UiMessage {
    Commit(Commit),
    Failed(Option<String>),
    Op(UiOp),
    #[cfg(target_os = "macos")]
    DismissPanel,
    /// The app answered the key press or click with this sequence number.
    Answered(u64),
}

/// The [`runtime::Host`] for a windowed application.
struct WindowHost {
    ui: async_channel::Sender<UiMessage>,
    services: Arc<Services>,
}

impl runtime::Host for WindowHost {
    fn commit(&self, commit: Commit) {
        let _ = self.ui.send_blocking(UiMessage::Commit(commit));
    }

    fn failed(&self, error: Option<String>) {
        let _ = self.ui.send_blocking(UiMessage::Failed(error));
    }

    fn answered(&self, seq: u64) {
        let _ = self.ui.send_blocking(UiMessage::Answered(seq));
    }

    fn call(&self, name: &str, args: Json) -> Result<Json, String> {
        self.services.call(name, args)
    }

    fn start(&self, name: &str, args: Json, reply: Reply) {
        self.services.start(name, args, reply);
    }
}

/// Serves an application's own files, such as icons, then the components'.
struct AppAssets {
    dir: PathBuf,
}

impl AssetSource for AppAssets {
    fn load(&self, path: &str) -> gpui_kit::Result<Option<Cow<'static, [u8]>>> {
        // `dir` is canonical. Resolving `..` and links keeps loads inside it.
        if let Ok(file) = self.dir.join(path).canonicalize() {
            if file.starts_with(&self.dir) && file.is_file() {
                return Ok(Some(Cow::Owned(std::fs::read(file)?)));
            }
        }
        gpui_kit::assets::Assets.load(path)
    }

    fn list(&self, path: &str) -> gpui_kit::Result<Vec<SharedString>> {
        gpui_kit::assets::Assets.list(path)
    }
}

pub struct RunOptions {
    pub dir: PathBuf,
    pub watch: bool,
    pub registry: Registry,
}

pub fn run(options: RunOptions) -> Result<(), String> {
    let RunOptions { dir, watch, registry } = options;
    let dir = dir.canonicalize().map_err(|error| format!("{}: {error}", dir.display()))?;
    let config = Config::read(&dir)?;
    let entry = dir.join("main.js");
    let source = std::fs::read_to_string(&entry).map_err(|error| format!("{}: {error}", entry.display()))?;

    gpui_kit::application()
        .with_assets(AppAssets { dir: dir.clone() })
        .run(move |cx| start(cx, config, dir, source, watch, registry));
    Ok(())
}

fn start(cx: &mut App, config: Config, dir: PathBuf, source: String, watch: bool, registry: Registry) {
    gpui_kit::init(cx);
    // The component root otherwise paints an opaque surface over the native backdrop.
    if config.window.background != Background::Opaque {
        gpui_kit::component::Theme::global_mut(cx).tokens.background = gpui_kit::transparent_black().into();
    }
    if config.activation == Activation::Accessory {
        cx.set_activation_policy(ActivationPolicy::Accessory);
    }

    let name = config.name.clone().unwrap_or_else(|| "effect-gpui".into());
    cx.on_action(|_: &Quit, cx| cx.quit());
    let quit = if cfg!(target_os = "macos") { "cmd-q" } else { "ctrl-q" };
    cx.bind_keys([KeyBinding::new(quit, Quit, None)]);
    cx.set_menus([Menu::new(name.clone()).items([MenuItem::action(format!("Quit {name}"), Quit)])]);

    let (ui, inbox) = async_channel::unbounded::<UiMessage>();
    let visible = config.window.visible;
    let services = Arc::new(Services::new(visible, {
        let ui = ui.clone();
        move |op| {
            let _ = ui.send_blocking(UiMessage::Op(op));
        }
    }));
    let host = Arc::new(WindowHost {
        ui: ui.clone(),
        services: services.clone(),
    });
    let js = JsThread::configured(source, host, config.runtime, dir.clone());
    set_push(js.sender());
    DESKTOP.with(|desktop| desktop.services.replace(Some(services.clone())));

    let mut options = window_options(&config, cx);
    // Wayland needs an app ID to request activation when showing a window.
    options.app_id = config.id.clone().or(Some(name));
    let hide_on_blur = config.window.hide_on_blur;
    #[cfg(target_os = "macos")]
    let panel = config.window.kind == WindowKind::Panel;
    #[cfg(target_os = "macos")]
    if panel && hide_on_blur {
        panel::dismiss_outside(ui.clone(), cx);
    }
    // AppKit handles panel blur directly. Do not schedule a second app-wide
    // hide from GPUI after another window has taken keyboard focus.
    #[cfg(target_os = "macos")]
    let hide_on_blur = hide_on_blur && !panel;
    let events = js.sender();
    let registry = Rc::new(registry);

    let view: Rc<RefCell<Option<Entity<EffectView>>>> = Rc::default();
    let opened = cx.open_window(options, {
        let view = view.clone();
        move |window, cx| {
            #[cfg(target_os = "macos")]
            if panel {
                window.set_native_titlebar_visibility(false);
                if config.window.background != Background::Opaque
                    && let Some(radius) = config.window.corner_radius
                    && radius > 0.
                {
                    panel::round(window, radius);
                }
            }
            let effect = cx.new(|_| EffectView::new(events, registry));
            *view.borrow_mut() = Some(effect.clone());

            // Hold keys typed while the app answers a key press or click.
            let gate = effect.read(cx).gate.clone();
            cx.intercept_keystrokes(move |event, _, cx| {
                if gate.borrow_mut().intercept(&event.keystroke) {
                    cx.stop_propagation();
                }
            })
            .detach();
            cx.new(|cx| {
                cx.observe_window_activation(window, move |_, window, cx| {
                    on_activation(window.is_window_active(), hide_on_blur, cx);
                })
                .detach();
                gpui_kit::component::Root::new(effect, window, cx)
            })
        }
    });

    cx.on_window_closed(|cx, _| {
        if cx.windows().is_empty() {
            cx.quit();
        }
    })
    .detach();

    // The JS thread lives as long as the application.
    let js = Rc::new(js);
    cx.on_app_quit({
        let js = js.clone();
        // Run the app's finalizers before the process exits. Disposal has
        // its own budget, so a stuck finalizer can't hold the quit for long.
        move |_| {
            js.shutdown_within_budget();
            async {}
        }
    })
    .detach();

    if watch {
        watch_bundle(&dir, js.sender());
    }

    cx.spawn(async move |cx| {
        let handle: AnyWindowHandle = match opened.await {
            Ok(handle) => handle.into(),
            Err(error) => {
                eprintln!("[effect-gpui] failed to open the window: {error}");
                cx.update(|cx| cx.quit());
                return;
            }
        };
        DESKTOP.with(|desktop| desktop.window.set(Some(handle)));
        // GPUI's Linux backends map the window even when show is false.
        #[cfg(target_os = "linux")]
        if !visible {
            cx.update(hide);
        }
        let Some(view) = view.borrow().clone() else { return };

        while let Ok(message) = inbox.recv().await {
            let _ = &js;
            cx.update(|cx| match message {
                UiMessage::Commit(commit) => {
                    let _ = handle.update(cx, |_, window, cx| {
                        view.update(cx, |view, cx| view.apply(commit, window, cx));
                    });
                }
                UiMessage::Failed(failure) => {
                    view.update(cx, |view, cx| view.fail(failure, cx));
                }
                UiMessage::Op(op) => run_op(op, cx),
                #[cfg(target_os = "macos")]
                UiMessage::DismissPanel => {
                    // A nonactivating panel can remain onscreen when the app
                    // is already inactive. Remove the window from the screen
                    // directly and leave focus with the new key window.
                    if set_visible(false) {
                        with_window(cx, |window| panel::order_out(window));
                        push(json!({ "type": "window", "visible": false }));
                    }
                }
                UiMessage::Answered(seq) => {
                    let gate = view.read(cx).gate.clone();
                    if gate.borrow_mut().answered(seq) {
                        let _ = handle.update(cx, |_, window, cx| gate::release(&gate, window, cx));
                    }
                }
            });
        }
    })
    .detach();
}

fn window_options(config: &Config, cx: &App) -> WindowOptions {
    let window = &config.window;
    let background = match window.background {
        Background::Opaque => WindowBackgroundAppearance::Opaque,
        Background::Transparent => WindowBackgroundAppearance::Transparent,
        Background::Blurred => WindowBackgroundAppearance::Blurred,
    };
    let centered = |width: f32, height: f32| {
        Some(WindowBounds::Windowed(Bounds::centered(None, size(px(width), px(height)), cx)))
    };

    match window.kind {
        WindowKind::Normal => {
            // The app draws a draggable title area on macOS, where native traffic
            // lights remain visible. Elsewhere keep the system window controls.
            let chrome = if cfg!(target_os = "macos") {
                gpui_kit::component::TitleBar::window_options()
            } else {
                WindowOptions::default()
            };
            WindowOptions {
                titlebar: chrome.titlebar.map(|titlebar| TitlebarOptions {
                    title: config.name.clone().map(SharedString::from),
                    ..titlebar
                }),
                app_owns_titlebar_drag: chrome.app_owns_titlebar_drag,
                window_bounds: centered(window.width.unwrap_or(960.), window.height.unwrap_or(640.)),
                window_background: background,
                show: window.visible,
                focus: window.visible,
                ..WindowOptions::default()
            }
        }
        WindowKind::Panel => WindowOptions {
            kind: GpuiWindowKind::PopUp,
            titlebar: None,
            window_bounds: centered(window.width.unwrap_or(680.), window.height.unwrap_or(420.)),
            is_resizable: false,
            is_minimizable: false,
            window_background: background,
            show: window.visible,
            focus: window.visible,
            ..WindowOptions::default()
        },
    }
}

/// Reloads the bundle in a fresh runtime whenever `main.js` changes. The
/// build publishes it atomically, so a change is always a complete file.
fn watch_bundle(dir: &Path, js: Sender<Message>) {
    use notify::{RecursiveMode, Watcher};

    let entry = dir.join("main.js");
    let last = Arc::new(Mutex::new(std::fs::read_to_string(&entry).unwrap_or_default()));
    let watched = entry.clone();
    let watcher = notify::recommended_watcher(move |event: notify::Result<notify::Event>| {
        let Ok(event) = event else { return };
        if !event.paths.iter().any(|path| path.file_name() == watched.file_name()) {
            return;
        }
        // Let a burst of writes settle.
        std::thread::sleep(Duration::from_millis(30));
        let Ok(source) = std::fs::read_to_string(&watched) else { return };
        let mut last = last.lock().expect("watch state poisoned");
        if *last == source || source.is_empty() {
            return;
        }
        *last = source.clone();
        eprintln!("[effect-gpui] Reloading {}", watched.display());
        let _ = js.send(Message::Reload(source));
    });
    match watcher {
        Ok(mut watcher) => {
            if let Err(error) = watcher.watch(dir, RecursiveMode::NonRecursive) {
                eprintln!("[effect-gpui] cannot watch {}: {error}", dir.display());
            }
            // Watches for the life of the process.
            std::mem::forget(watcher);
        }
        Err(error) => eprintln!("[effect-gpui] cannot watch {}: {error}", entry.display()),
    }
}

// ---------------------------------------------------------------------------
// Desktop: visibility, window operations and global hotkeys.

/// UI-thread desktop state. One window per process.
#[derive(Default)]
struct Desktop {
    window: Cell<Option<AnyWindowHandle>>,
    services: RefCell<Option<Arc<Services>>>,
    hotkeys: RefCell<Option<GlobalHotKeyManager>>,
}

thread_local! {
    static DESKTOP: Desktop = Desktop::default();
}

/// Where desktop events go: the JS thread, which survives reloads.
fn push_target() -> &'static Mutex<Option<Sender<Message>>> {
    static PUSH: OnceLock<Mutex<Option<Sender<Message>>>> = OnceLock::new();
    PUSH.get_or_init(Mutex::default)
}

fn set_push(sender: Sender<Message>) {
    *push_target().lock().expect("push target poisoned") = Some(sender);
}

fn push(event: Json) {
    debug(|| format!("push {event}"));
    if let Some(sender) = push_target().lock().expect("push target poisoned").as_ref() {
        let _ = sender.send(Message::Push(event));
    }
}

/// `EFFECT_GPUI_HOST_DEBUG=1` traces desktop operations and events.
fn debug(message: impl FnOnce() -> String) {
    static ENABLED: OnceLock<bool> = OnceLock::new();
    if *ENABLED.get_or_init(|| std::env::var_os("EFFECT_GPUI_HOST_DEBUG").is_some()) {
        eprintln!("[effect-gpui-host] {}", message());
    }
}

fn set_visible(visible: bool) -> bool {
    DESKTOP.with(|desktop| {
        desktop
            .services
            .borrow()
            .as_ref()
            .map(|services| services.visible.swap(visible, Ordering::SeqCst) != visible)
            .unwrap_or(false)
    })
}

fn is_visible() -> bool {
    DESKTOP.with(|desktop| {
        desktop
            .services
            .borrow()
            .as_ref()
            .is_none_or(|services| services.visible.load(Ordering::SeqCst))
    })
}

fn window() -> Option<AnyWindowHandle> {
    DESKTOP.with(|desktop| desktop.window.get())
}

fn run_op(op: UiOp, cx: &mut App) {
    debug(|| format!("{op:?}"));
    match op {
        UiOp::Show => show(cx),
        UiOp::Hide => hide(cx),
        UiOp::Maximize => with_window(cx, |window| {
            if !window.is_maximized() && !window.is_fullscreen() {
                window.zoom_window();
            }
        }),
        UiOp::ToggleFullscreen => with_window(cx, |window| window.toggle_fullscreen()),
        UiOp::Minimize => with_window(cx, |window| window.minimize_window()),
        UiOp::Quit => cx.quit(),
        UiOp::RegisterHotkey(hotkey) => with_hotkeys(|manager| manager.register(hotkey)),
        UiOp::UnregisterHotkey(hotkey) => with_hotkeys(|manager| manager.unregister(hotkey)),
    }
}

fn with_window(cx: &mut App, f: impl FnOnce(&mut gpui_kit::Window)) {
    if let Some(handle) = window() {
        let _ = handle.update(cx, |_, window, _| f(window));
    }
}

fn show(cx: &mut App) {
    let changed = set_visible(true);
    cx.activate(true);
    with_window(cx, |window| window.activate_window());
    if changed {
        push(json!({ "type": "window", "visible": true }));
    }
}

fn hide(cx: &mut App) {
    let changed = set_visible(false);
    if cfg!(target_os = "macos") {
        // Hiding the application returns focus to the previous app.
        cx.hide();
    } else {
        // GPUI's application-level hide is a no-op on Windows and Linux.
        with_window(cx, |window| window.minimize_window());
    }
    if changed {
        push(json!({ "type": "window", "visible": false }));
    }
}

/// The window became or stopped being the key window.
fn on_activation(active: bool, hide_on_blur: bool, cx: &mut App) {
    let visible = is_visible();
    debug(|| format!("activation active={active} visible={visible}"));
    // A window minimized by hide() can be restored via the taskbar.
    if !cfg!(target_os = "macos") && active && !visible {
        if window().is_some() && set_visible(true) {
            push(json!({ "type": "window", "visible": true }));
        }
        return;
    }
    // Activated while it should be hidden: the platform's launch activation.
    // Losing the keyboard with `hideOnBlur`: dismiss the window.
    if (active && !visible) || (!active && visible && hide_on_blur) {
        cx.spawn(async move |cx| {
            let _ = cx.update(hide);
        })
        .detach();
    }
}

fn with_hotkeys(f: impl FnOnce(&GlobalHotKeyManager) -> global_hotkey::Result<()>) {
    DESKTOP.with(|desktop| {
        let mut manager = desktop.hotkeys.borrow_mut();
        if manager.is_none() {
            match GlobalHotKeyManager::new() {
                Ok(created) => {
                    GlobalHotKeyEvent::set_event_handler(Some(|event: GlobalHotKeyEvent| {
                        push(json!({
                            "type": "hotkey",
                            "id": event.id,
                            "state": if event.state == HotKeyState::Pressed { "pressed" } else { "released" },
                        }));
                    }));
                    *manager = Some(created);
                }
                Err(error) => {
                    eprintln!("[effect-gpui] global hotkeys are unavailable: {error}");
                    return;
                }
            }
        }
        if let Err(error) = f(manager.as_ref().expect("created above")) {
            eprintln!("[effect-gpui] global hotkey: {error}");
        }
    });
}

