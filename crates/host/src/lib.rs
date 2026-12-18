//! effect-gpui's native host.
//!
//! An Effect UI application runs in QuickJS on a thread of its own. At the
//! end of every Effect UI flush it commits the records of the nodes that
//! changed; the UI thread keeps those records and builds GPUI elements from
//! them. Native events travel back as messages. JavaScript never runs on the
//! UI thread.
//!
//! [`Host`] is the binary: the stock `effect-gpui-host` is `Host::new().main()`.
//! Build your own to register native elements with [`Host::element`].

pub mod app;
pub mod check;
pub mod config;
pub mod gate;
mod process;
pub mod protocol;
pub mod registry;
pub mod runtime;
pub mod services;
pub mod style;
pub mod view;

use std::path::PathBuf;

pub use gpui_kit;
pub use registry::{Custom, Emitter, Registry};

/// The host binary: a command line, a registry of native elements, a window.
#[derive(Default)]
pub struct Host {
    registry: Registry,
}

const USAGE: &str = "\
Usage:
  effect-gpui-host run <dir> [--watch]     Open the application built into <dir>
  effect-gpui-host check <dir> [--print-tree]
                                           Run it without a window and fail if it fails
With no arguments, runs the application packaged beside the executable.";

impl Host {
    pub fn new() -> Self {
        Self::default()
    }

    /// Registers a native element that views reach with `h.el(tag)`.
    pub fn element(
        mut self,
        tag: impl Into<String>,
        factory: impl Fn(Custom<'_>, &mut gpui_kit::Window, &mut gpui_kit::App) -> gpui_kit::AnyElement + 'static,
    ) -> Self {
        self.registry.insert(tag, factory);
        self
    }

    /// Runs the command line and exits.
    pub fn main(self) {
        let arguments: Vec<String> = std::env::args().skip(1).collect();
        if let Err(error) = self.run(&arguments) {
            eprintln!("effect-gpui-host: {error}");
            std::process::exit(1);
        }
    }

    pub fn run(self, arguments: &[String]) -> Result<(), String> {
        let flag = |name: &str| arguments.iter().any(|argument| argument == name);
        let positional = || {
            arguments
                .iter()
                .skip(1)
                .find(|argument| !argument.starts_with('-'))
                .map(PathBuf::from)
                .unwrap_or_else(|| PathBuf::from("."))
        };

        match arguments.first().map(String::as_str) {
            None => {
                let dir = packaged().ok_or(USAGE)?;
                app::run(app::RunOptions { dir, watch: false, registry: self.registry })
            }
            Some("run") => app::run(app::RunOptions {
                dir: positional(),
                watch: flag("--watch"),
                registry: self.registry,
            }),
            Some("check") => check::run(&positional(), flag("--print-tree")),
            Some("--help" | "-h" | "help") => {
                println!("{USAGE}");
                Ok(())
            }
            Some("--version" | "-V") => {
                println!("effect-gpui-host {}", env!("CARGO_PKG_VERSION"));
                Ok(())
            }
            Some(other) => Err(format!("unknown command `{other}`\n\n{USAGE}")),
        }
    }
}

/// macOS puts resources in Contents/Resources. Portable bundles keep them beside the binary.
fn packaged() -> Option<PathBuf> {
    let executable = std::env::current_exe().ok()?;
    let beside = executable.parent()?;
    #[cfg(target_os = "macos")]
    {
        let resources = beside.join("../Resources/app");
        if resources.join("main.js").is_file() {
            return Some(resources);
        }
    }
    let app = beside.join("app");
    app.join("main.js").is_file().then_some(app)
}
