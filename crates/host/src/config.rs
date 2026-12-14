//! `effect-gpui.json`: the desktop choices that must be known before any
//! script runs, because the window exists before the entry module is loaded.
//!
//! It sits next to `gpui-shell.json`, which refuses unknown fields.

use std::path::{Path, PathBuf};

use serde::Deserialize;

pub const FILE: &str = "effect-gpui.json";

#[derive(Debug, Default, Deserialize)]
#[serde(default, rename_all = "camelCase", deny_unknown_fields)]
pub struct Config {
    pub activation: Activation,
    pub window: WindowConfig,
}

#[derive(Debug, Default, Deserialize, Clone, Copy, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum Activation {
    /// A Dock icon and a menu bar, like any application.
    #[default]
    Regular,
    /// No Dock icon: a menu bar utility or a launcher.
    Accessory,
}

#[derive(Debug, Deserialize)]
#[serde(default, rename_all = "camelCase", deny_unknown_fields)]
pub struct WindowConfig {
    pub kind: WindowKind,
    pub width: Option<f32>,
    pub height: Option<f32>,
    /// Show the window as soon as it opens.
    pub visible: bool,
    /// Hide the window when it stops being the key window.
    pub hide_on_blur: bool,
    pub background: Background,
}

impl Default for WindowConfig {
    fn default() -> Self {
        Self {
            kind: WindowKind::Normal,
            width: None,
            height: None,
            visible: true,
            hide_on_blur: false,
            background: Background::Opaque,
        }
    }
}

#[derive(Debug, Default, Deserialize, Clone, Copy, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum WindowKind {
    #[default]
    Normal,
    /// A panel above other windows, on every Space and over full-screen apps,
    /// without a title bar.
    Panel,
}

#[derive(Debug, Default, Deserialize, Clone, Copy, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum Background {
    #[default]
    Opaque,
    Transparent,
    Blurred,
}

impl Config {
    pub fn read(app: &Path) -> Result<Self, String> {
        let path = app.join(FILE);
        match std::fs::read_to_string(&path) {
            Ok(text) => {
                serde_json::from_str(&text).map_err(|error| format!("{}: {error}", path.display()))
            }
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(Self::default()),
            Err(error) => Err(format!("{}: {error}", path.display())),
        }
    }
}

/// The application directory a `gpui-shell` command line names.
///
/// Mirrors the shell's own rules closely enough to find the config: `--dir`,
/// then a positional path, then the current directory; with no arguments, the
/// application packaged beside the executable.
pub fn app_dir(arguments: &[String]) -> Option<PathBuf> {
    if arguments.is_empty() {
        let executable = std::env::current_exe().ok()?;
        let beside = executable.parent()?;
        return [beside.join("app"), beside.join("../Resources/app")]
            .into_iter()
            .find(|candidate| candidate.is_dir());
    }

    let mut rest = arguments.iter().skip(1);
    let mut positional = None;
    while let Some(argument) = rest.next() {
        if argument == "--dir" || argument == "-d" {
            positional = rest.next().cloned();
            break;
        }
        if !argument.starts_with('-') && positional.is_none() {
            positional = Some(argument.clone());
        }
    }

    let path = PathBuf::from(positional.unwrap_or_else(|| ".".to_owned()));
    // `--dir` accepts the entry file as well as its directory.
    if path.is_file() { path.parent().map(Path::to_path_buf) } else { Some(path) }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn args(list: &[&str]) -> Vec<String> {
        list.iter().map(|it| (*it).to_owned()).collect()
    }

    #[test]
    fn finds_the_application_directory_the_shell_runs() {
        assert_eq!(app_dir(&args(&["run", "dist/dev", "--watch"])), Some("dist/dev".into()));
        assert_eq!(app_dir(&args(&["run", "--dir", "dist/app"])), Some("dist/app".into()));
        assert_eq!(app_dir(&args(&["check", "--print-spec"])), Some(".".into()));
    }

    #[test]
    fn reads_the_desktop_config() {
        let config: Config = serde_json::from_str(
            r#"{ "activation": "accessory",
                 "window": { "kind": "panel", "width": 640, "visible": false, "hideOnBlur": true } }"#,
        )
        .unwrap();
        assert_eq!(config.activation, Activation::Accessory);
        assert_eq!(config.window.kind, WindowKind::Panel);
        assert!(!config.window.visible && config.window.hide_on_blur);
        assert_eq!(config.window.height, None);
    }

    #[test]
    fn refuses_unknown_fields() {
        assert!(serde_json::from_str::<Config>(r#"{ "window": { "kind": "panel", "blur": 1 } }"#).is_err());
    }
}
