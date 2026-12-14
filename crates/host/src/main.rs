//! `gpui-shell` with desktop integration for effect-gpui applications.
//!
//! The command line, sandbox, hot reload, checks and bundling are the shell's
//! own: this binary runs `gpui_shell::host` with the stock component catalog
//! and changes three things.
//!
//! - The catalog's window opener applies `effect-gpui.json`: a panel instead
//!   of a normal window, its size, background, and whether it starts visible.
//! - The catalog's initializer applies the activation policy.
//! - The `effect-gpui-desktop` module lends the script window visibility,
//!   global hotkeys and an event queue.

mod config;
mod desktop;

use std::sync::OnceLock;

use config::{Activation, Background, Config, WindowKind};
use gpui_shell::{
    anyhow,
    gpui::{
        self, ActivationPolicy, AnyView, AnyWindowHandle, App, AppContext as _, Bounds, Task,
        Window, WindowBackgroundAppearance, WindowBounds, WindowKind as GpuiWindowKind,
        WindowOptions, px, size,
    },
    host::HostBrand,
};

static CONFIG: OnceLock<Config> = OnceLock::new();

fn config() -> &'static Config {
    CONFIG.get_or_init(Config::default)
}

fn main() {
    let arguments: Vec<String> = std::env::args().skip(1).collect();
    if let Some(app) = config::app_dir(&arguments) {
        match Config::read(&app) {
            Ok(config) => {
                let _ = CONFIG.set(config);
            }
            Err(error) => {
                eprintln!("effect-gpui-host: {error}");
                std::process::exit(1);
            }
        }
    }

    if let Err(error) = gpui_shell::export_module(desktop::module()) {
        eprintln!("effect-gpui-host: {}", error.message());
        std::process::exit(1);
    }

    let components = gpui_shell::components::registry()
        .and_then(|registry| {
            registry
                .with_initializer(initialize)
                .with_window_opener(open_window)
                .freeze()
        })
        .unwrap_or_else(|error| {
            eprintln!("effect-gpui-host: {error}");
            std::process::exit(1);
        });

    gpui_shell::host::main_with_brand_and_components(
        HostBrand::new("effect-gpui-host", env!("CARGO_PKG_VERSION")),
        components,
    );
}

fn initialize(cx: &mut App) {
    gpui_component::init(cx);
    if config().activation == Activation::Accessory {
        cx.set_activation_policy(ActivationPolicy::Accessory);
    }
}

type Build = Box<dyn FnOnce(&mut Window, &mut App) -> AnyView>;

/// Opens every window the shell asks for, rooted at `gpui_component::Root` as
/// the stock catalog does, so its overlays find their host.
fn open_window(
    cx: &mut App,
    options: WindowOptions,
    build: Build,
) -> Task<anyhow::Result<AnyWindowHandle>> {
    // `check` opens a hidden window; leave it exactly as the shell asked.
    let application = options.show;
    let window_config = &config().window;
    let options = if application {
        application_options(options, cx)
    } else {
        options
    };
    let panel = application && window_config.kind == WindowKind::Panel;
    let hide_on_blur = application && window_config.hide_on_blur;
    if application {
        desktop::set_visible(window_config.visible);
    }

    let opening = cx.open_window(options, move |window, cx| {
        if application {
            desktop::set_window(window.window_handle());
        }
        if panel {
            // No traffic lights, no title: the panel is all content.
            window.set_native_titlebar_visibility(false);
        }
        let inner = build(window, cx);
        cx.new(|cx| {
            if application {
                cx.observe_window_activation(window, move |_, window, cx| {
                    desktop::on_activation(window.is_window_active(), hide_on_blur, cx);
                })
                .detach();
            }
            gpui_component::Root::new(inner, window, cx)
        })
    });
    cx.spawn(async move |_| Ok(opening.await?.into()))
}

fn application_options(options: WindowOptions, cx: &App) -> WindowOptions {
    let window = &config().window;
    let background = match window.background {
        Background::Opaque => WindowBackgroundAppearance::Opaque,
        Background::Transparent => WindowBackgroundAppearance::Transparent,
        Background::Blurred => WindowBackgroundAppearance::Blurred,
    };

    match window.kind {
        WindowKind::Normal => {
            // The stock catalog's chrome: gpui-component's `TitleBar` draws the
            // title bar, keeping the host's bounds and title.
            let chrome = gpui_component::TitleBar::window_options();
            let title = options.titlebar.as_ref().and_then(|t| t.title.clone());
            let window_bounds = match (window.width, window.height) {
                (Some(width), Some(height)) => Some(WindowBounds::Windowed(Bounds::centered(
                    None,
                    size(px(width), px(height)),
                    cx,
                ))),
                _ => options.window_bounds,
            };
            WindowOptions {
                titlebar: chrome
                    .titlebar
                    .map(|titlebar| gpui::TitlebarOptions { title, ..titlebar }),
                app_owns_titlebar_drag: chrome.app_owns_titlebar_drag,
                window_bounds,
                window_background: background,
                show: window.visible,
                focus: window.visible,
                ..options
            }
        }
        WindowKind::Panel => WindowOptions {
            kind: GpuiWindowKind::PopUp,
            titlebar: None,
            window_bounds: Some(WindowBounds::Windowed(Bounds::centered(
                None,
                size(
                    px(window.width.unwrap_or(680.)),
                    px(window.height.unwrap_or(420.)),
                ),
                cx,
            ))),
            is_resizable: false,
            is_minimizable: false,
            window_background: background,
            show: window.visible,
            focus: window.visible,
            ..options
        },
    }
}
