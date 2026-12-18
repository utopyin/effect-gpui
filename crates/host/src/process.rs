//! Bun and Node run the same application protocol as the embedded engine.
//! Only the supervisor touches the host. A blocked pipe cannot stall GPUI
//! or prevent shutdown, and stale records are ignored after reload.
use std::{
    collections::HashMap,
    io::{BufRead, BufReader, Write},
    path::Path,
    process::{Child, Command, Stdio},
    sync::{
        Arc,
        mpsc::{self, Receiver, Sender},
    },
    thread,
    time::{Duration, Instant},
};

use serde::Deserialize;
use serde_json::{Value as Json, json};

use crate::{
    protocol::Commit,
    runtime::{Host, Message, STARTUP_BUDGET, receive},
};

#[derive(Deserialize)]
#[serde(tag = "type", rename_all = "camelCase")]
enum Frame {
    Ready,
    Commit { value: Commit },
    Answered { seq: u64 },
    Register { accelerator: String, id: u64 },
    Call { name: String, args: Json },
    Failed { error: String },
}

struct Process {
    child: Child,
    startup: Option<Instant>,
    input: Sender<Json>,
    hotkeys: HashMap<u64, Json>,
}

impl Process {
    fn launch(
        engine: &str,
        dir: &Path,
        session: u64,
        inbox: Sender<Message>,
    ) -> std::io::Result<Self> {
        let executable = if crate::packaged()
            .and_then(|path| path.canonicalize().ok())
            .as_deref()
            == Some(dir)
        {
            std::env::current_exe()?.with_file_name(format!(
                "effect-gpui-{engine}{}",
                std::env::consts::EXE_SUFFIX
            ))
        } else {
            engine.into()
        };
        let mut child = Command::new(executable)
            .arg("-e")
            .arg(include_str!("js/process.js"))
            .env("EFFECT_GPUI_ENTRY", dir.join("main.js"))
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .spawn()?;
        let mut stdin = child.stdin.take().unwrap();
        let stdout = child.stdout.take().unwrap();
        let (input, writes) = mpsc::channel::<Json>();
        thread::spawn(move || {
            for frame in writes {
                if writeln!(stdin, "{frame}").is_err() {
                    break;
                }
            }
        });
        thread::spawn(move || {
            for line in BufReader::new(stdout).lines().map_while(Result::ok) {
                if let Some(record) = line.strip_prefix("\x1egpui:") {
                    if inbox
                        .send(Message::Frame(session, Some(record.into())))
                        .is_err()
                    {
                        return;
                    }
                } else if !line.is_empty() {
                    eprintln!("{line}");
                }
            }
            let _ = inbox.send(Message::Frame(session, None));
        });
        Ok(Self {
            child,
            startup: Some(Instant::now() + STARTUP_BUDGET),
            input,
            hotkeys: HashMap::new(),
        })
    }

    fn stop(mut self, host: &dyn Host) {
        drop(self.input);
        let deadline = Instant::now() + Duration::from_secs(2);
        while let Ok(None) = self.child.try_wait() {
            if Instant::now() >= deadline {
                let _ = self.child.kill();
                break;
            }
            thread::sleep(Duration::from_millis(5));
        }
        let _ = self.child.wait();
        for id in self.hotkeys.into_values() {
            let _ = host.call("desktop.unregisterHotkey", json!([id]));
        }
    }

    fn handle(&mut self, line: &str, host: &dyn Host) -> Result<(), String> {
        match serde_json::from_str(line).map_err(|e| format!("Invalid runtime frame: {e}"))? {
            Frame::Ready => {
                self.startup = None;
                host.failed(None);
            }
            Frame::Commit { value } => host.commit(value),
            Frame::Answered { seq } => host.answered(seq),
            Frame::Failed { error } => return Err(error),
            Frame::Register { accelerator, id } => {
                let native = host.call("desktop.registerHotkey", json!([accelerator]))?;
                self.hotkeys.insert(id, native);
            }
            Frame::Call { name, mut args } => {
                if name == "desktop.unregisterHotkey" {
                    let Some(native) = args[0].as_u64().and_then(|id| self.hotkeys.remove(&id))
                    else {
                        return Ok(());
                    };
                    args = json!([native]);
                }
                host.call(&name, args)?;
            }
        }
        Ok(())
    }
}

pub fn run(
    engine: &str,
    dir: &Path,
    host: Arc<dyn Host>,
    inbox: Sender<Message>,
    receiver: Receiver<Message>,
) {
    let mut session = 0;
    'launch: loop {
        let mut process = match Process::launch(engine, dir, session, inbox.clone()) {
            Ok(child) => {
                let _ = child.input.send(json!({
                    "type":"init", "session":session,
                    "visible":host.call("desktop.isVisible", json!([])).unwrap_or(Json::Bool(true)),
                    "storage":host.call("storage.snapshot", json!([])).unwrap_or(json!({})),
                }));
                Some(child)
            }
            Err(error) => {
                host.failed(Some(format!("Cannot start {engine}: {error}")));
                None
            }
        };
        loop {
            let until = process.as_ref().and_then(|child| child.startup);
            let message = if until.is_some_and(|deadline| Instant::now() >= deadline) {
                None
            } else {
                receive(&receiver, until)
            };
            let Some(message) = message else {
                host.failed(Some("Application startup timed out".into()));
                process.take().unwrap().stop(&*host);
                continue;
            };
            match message {
                Message::Reload(_) => {
                    if let Some(child) = process.take() {
                        child.stop(&*host);
                    }
                    session += 1;
                    continue 'launch;
                }
                Message::Shutdown => break,
                _ => {}
            }
            let Some(child) = process.as_mut() else {
                continue;
            };
            match message {
                Message::Frame(n, record) if n == session => {
                    let result = match record {
                        Some(line) => child.handle(&line, &*host),
                        None => Err(format!("{engine} exited unexpectedly")),
                    };
                    if let Err(error) = result {
                        host.failed(Some(error));
                        process.take().unwrap().stop(&*host);
                    }
                }
                Message::Event(event) => {
                    let _ = child
                        .input
                        .send(json!({"type":"event","seq":event.seq,"event":event}));
                }
                Message::Push(mut event) => {
                    if event["type"] == "hotkey" {
                        let Some((id, _)) = child
                            .hotkeys
                            .iter()
                            .find(|(_, native)| **native == event["id"])
                        else {
                            continue;
                        };
                        event["id"] = json!(id);
                    }
                    let _ = child.input.send(json!({"type":"push","event":event}));
                }
                _ => {}
            }
        }
        if let Some(child) = process {
            child.stop(&*host);
        }
        return;
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{
        check::Headless,
        config::{Config, Runtime},
    };
    use std::fs;

    #[test]
    fn external_engines_dispatch_restore_and_dispose() {
        for (engine, runtime) in [("node", Runtime::Node), ("bun", Runtime::Bun)] {
            if Command::new(engine).arg("--version").output().is_err() {
                eprintln!("Skipping unavailable {engine}");
                continue;
            }
            let dir = std::env::temp_dir().join(format!("gpui-{engine}-{}", std::process::id()));
            fs::create_dir_all(&dir).unwrap();
            fs::write(dir.join("package.json"), r#"{"type":"module"}"#).unwrap();
            fs::write(
                dir.join("main.js"),
                r##"
                import { writeFileSync } from 'node:fs';
                const r = globalThis.__runtime;
                const render = text => r.commit(JSON.stringify({ reset:true, root:[1],
                  upsert:[{id:1, tag:"#text", props:{id:"target"}, text}] }));
                console.log("ordinary output");
                r.listen(event => render(String(event.visible)));
                r.app = {
                  async start() {
                    await new Promise(resolve => setTimeout(resolve, 1));
                    if (r.session === 2) {
                      render("pending");
                      await new Promise(() => {});
                    }
                    render(r.call("storage.get", ["value"]) ?? "initial");
                  },
                  dispatch(raw) {
                    const { payload } = JSON.parse(raw);
                    r.call("storage.set", ["value", payload]);
                    render(payload);
                  },
                  dispose() {
                    writeFileSync(new URL("./closed", import.meta.url), String(r.session));
                    this.disposed = true;
                  }
                };
            "##,
            )
            .unwrap();
            let config = Config {
                runtime,
                ..Default::default()
            };
            let mut app = Headless::configured(String::new(), config, dir.clone());
            let expect_text = |app: &mut Headless, expected: &str| {
                let deadline = Instant::now() + Duration::from_secs(5);
                while app.tree.text() != [expected]
                    && app.failure.is_none()
                    && Instant::now() < deadline
                {
                    app.settle(Duration::from_millis(20), Duration::from_millis(50));
                }
                assert_eq!(app.failure, None);
                assert_eq!(app.tree.text(), [expected]);
            };
            expect_text(&mut app, "initial");
            app.send("target", "click", json!("saved")).unwrap();
            expect_text(&mut app, "saved");
            app.js
                .send(Message::Push(json!({"type":"window","visible":false})));
            expect_text(&mut app, "false");
            app.js.send(Message::Reload(String::new()));
            expect_text(&mut app, "saved");
            app.js.send(Message::Reload(String::new()));
            expect_text(&mut app, "pending");
            app.js.shutdown();
            assert_eq!(fs::read_to_string(dir.join("closed")).unwrap(), "2");
            fs::remove_dir_all(dir).unwrap();
        }
    }
}
