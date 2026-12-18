//! Host calls the JS thread makes: `__runtime.call(name, args)` and
//! `__runtime.start(name, args)`.
//!
//! Calls that only read or write process state answer on the JS thread.
//! Anything that touches the window or the platform becomes a [`UiOp`] that
//! the UI thread runs on its next turn; the script never waits for it.

use std::{
    collections::HashMap,
    sync::{
        Mutex,
        atomic::{AtomicBool, Ordering},
    },
};

use base64::{Engine as _, engine::general_purpose::STANDARD};
use global_hotkey::hotkey::HotKey;
use serde_json::{Value as Json, json};

use crate::runtime::Reply;

/// Work for the UI thread.
#[derive(Debug, Clone)]
pub enum UiOp {
    /// Bring the window forward and give it the keyboard.
    Show,
    /// Hide the application and return focus to the previous one.
    Hide,
    /// Zoom the window to fill the screen, unless it already does.
    Maximize,
    ToggleFullscreen,
    Minimize,
    Quit,
    RegisterHotkey(HotKey),
    UnregisterHotkey(HotKey),
}

pub struct Services {
    /// Strings that outlive a hot reload, for the root model and atoms.
    session: Mutex<HashMap<String, String>>,
    /// Whether the window should be on screen. The UI keeps it current.
    pub visible: AtomicBool,
    /// Counted, because a hot reload mounts the new application before the
    /// old one lets go of the same shortcut.
    hotkeys: Mutex<HashMap<u32, (HotKey, usize)>>,
    ui: Box<dyn Fn(UiOp) + Send + Sync>,
}

impl Services {
    pub fn new(visible: bool, ui: impl Fn(UiOp) + Send + Sync + 'static) -> Self {
        Self {
            session: Mutex::default(),
            visible: AtomicBool::new(visible),
            hotkeys: Mutex::default(),
            ui: Box::new(ui),
        }
    }

    pub fn call(&self, name: &str, args: Json) -> Result<Json, String> {
        match name {
            "crypto.random" => {
                let length = args.as_u64().unwrap_or(0).min(65536) as usize;
                let mut bytes = vec![0; length];
                getrandom::fill(&mut bytes).map_err(|error| error.to_string())?;
                Ok(Json::String(STANDARD.encode(bytes)))
            }
            "storage.snapshot" => Ok(json!(*self.session.lock().expect("session poisoned"))),
            "storage.get" => {
                let key = string(&args, 0)?;
                let session = self.session.lock().expect("session poisoned");
                Ok(session.get(&key).cloned().map_or(Json::Null, Json::String))
            }
            "storage.set" => {
                let key = string(&args, 0)?;
                let value = string(&args, 1)?;
                self.session.lock().expect("session poisoned").insert(key, value);
                Ok(Json::Null)
            }
            "storage.remove" => {
                let key = string(&args, 0)?;
                self.session.lock().expect("session poisoned").remove(&key);
                Ok(Json::Null)
            }
            "desktop.isVisible" => Ok(Json::Bool(self.visible.load(Ordering::SeqCst))),
            "desktop.show" => self.ui(UiOp::Show),
            "desktop.hide" => self.ui(UiOp::Hide),
            "window.maximize" => self.ui(UiOp::Maximize),
            "window.toggleFullscreen" => self.ui(UiOp::ToggleFullscreen),
            "window.minimize" => self.ui(UiOp::Minimize),
            "app.quit" => self.ui(UiOp::Quit),
            "desktop.registerHotkey" => {
                let accelerator = string(&args, 0)?;
                let hotkey: HotKey = accelerator
                    .parse()
                    .map_err(|error| format!("`{accelerator}`: {error}"))?;
                let mut hotkeys = self.hotkeys.lock().expect("hotkeys poisoned");
                let entry = hotkeys.entry(hotkey.id()).or_insert((hotkey, 0));
                entry.1 += 1;
                if entry.1 == 1 {
                    (self.ui)(UiOp::RegisterHotkey(hotkey));
                }
                Ok(json!(hotkey.id()))
            }
            "desktop.unregisterHotkey" => {
                let id = args.get(0).and_then(Json::as_u64).ok_or("expected a hotkey id")? as u32;
                let mut hotkeys = self.hotkeys.lock().expect("hotkeys poisoned");
                if let Some((hotkey, count)) = hotkeys.get_mut(&id) {
                    *count -= 1;
                    if *count == 0 {
                        let hotkey = *hotkey;
                        hotkeys.remove(&id);
                        (self.ui)(UiOp::UnregisterHotkey(hotkey));
                    }
                }
                Ok(Json::Null)
            }
            _ => Err(format!("Unknown host call `{name}`")),
        }
    }

    pub fn start(&self, name: &str, args: Json, reply: Reply) {
        match name {
            "http.fetch" => {
                std::thread::Builder::new()
                    .name("effect-http".into())
                    .spawn(move || match fetch(&args) {
                        Ok(response) => reply.ok(response),
                        Err(error) => reply.err(error),
                    })
                    .expect("failed to start an HTTP thread");
            }
            _ => reply.err(format!("Unknown host call `{name}`")),
        }
    }

    fn ui(&self, op: UiOp) -> Result<Json, String> {
        (self.ui)(op);
        Ok(Json::Null)
    }
}

fn string(args: &Json, index: usize) -> Result<String, String> {
    args.get(index)
        .and_then(Json::as_str)
        .map(str::to_string)
        .ok_or_else(|| format!("expected a string as argument {index}"))
}

/// Runs one request. The body travels as base64 both ways.
fn fetch(args: &Json) -> Result<Json, String> {
    let url = args.get("url").and_then(Json::as_str).ok_or("fetch needs a URL")?;
    let method = args.get("method").and_then(Json::as_str).unwrap_or("GET");
    let mut request = ureq::http::Request::builder().method(method).uri(url);
    if let Some(headers) = args.get("headers").and_then(Json::as_array) {
        for pair in headers {
            if let (Some(name), Some(value)) = (
                pair.get(0).and_then(Json::as_str),
                pair.get(1).and_then(Json::as_str),
            ) {
                request = request.header(name, value);
            }
        }
    }
    let body = match args.get("body").and_then(Json::as_str) {
        Some(body) => STANDARD.decode(body).map_err(|error| error.to_string())?,
        None => Vec::new(),
    };
    let request = request.body(body).map_err(|error| error.to_string())?;

    let agent: ureq::Agent = ureq::Agent::config_builder()
        .http_status_as_error(false)
        .build()
        .into();
    let response = agent.run(request).map_err(|error| error.to_string())?;
    let status = response.status();
    let headers: Vec<Json> = response
        .headers()
        .iter()
        .map(|(name, value)| json!([name.as_str(), value.to_str().unwrap_or_default()]))
        .collect();
    let bytes = response
        .into_body()
        .with_config()
        .limit(256 * 1024 * 1024)
        .read_to_vec()
        .map_err(|error| error.to_string())?;

    Ok(json!({
        "url": url,
        "status": status.as_u16(),
        "statusText": status.canonical_reason().unwrap_or_default(),
        "headers": headers,
        "body": STANDARD.encode(bytes),
    }))
}
