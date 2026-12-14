//! Holds keystrokes while the app answers a key press or click.
//!
//! The app runs on its own thread, so a shortcut that opens a dialog and
//! focuses its input lands a few milliseconds after the key press. Without
//! the gate, keys typed in between would reach the old focus. The gate holds
//! them until the JS thread answers the event that opened the gate, then
//! replays them in order.

use std::{
    cell::RefCell,
    collections::VecDeque,
    rc::Rc,
    time::{Duration, Instant},
};

use gpui_kit::{App, Keystroke, Window};

/// How long keys wait for an answer before they go through anyway.
const TIMEOUT: Duration = Duration::from_millis(150);

#[derive(Default)]
pub struct KeyGate {
    next: u64,
    /// The event the gate waits for, and when it opened.
    waiting: Option<(u64, Instant)>,
    held: VecDeque<Keystroke>,
    replaying: bool,
}

pub type Gate = Rc<RefCell<KeyGate>>;

impl KeyGate {
    /// Opens the gate for an event the app is about to receive. Returns
    /// the event's sequence number.
    pub fn hold(&mut self) -> u64 {
        self.next += 1;
        self.waiting = Some((self.next, Instant::now()));
        self.next
    }

    fn holding(&self) -> bool {
        self.waiting.is_some_and(|(_, since)| since.elapsed() < TIMEOUT)
    }

    /// Closes the gate if it waits for `seq`.
    pub fn answered(&mut self, seq: u64) -> bool {
        if self.waiting.is_some_and(|(waiting, _)| waiting == seq) {
            self.waiting = None;
            return true;
        }
        false
    }

    /// Whether to hold this keystroke. Keys queue behind held ones, so they
    /// stay in order.
    pub fn intercept(&mut self, keystroke: &Keystroke) -> bool {
        if self.replaying || (!self.holding() && self.held.is_empty()) {
            return false;
        }
        self.held.push_back(keystroke.clone());
        true
    }
}

/// Replays held keys while the gate is open. A replayed key that reaches
/// the app closes the gate again, and the rest keep waiting.
pub fn release(gate: &Gate, window: &mut Window, cx: &mut App) {
    loop {
        let keystroke = {
            let mut gate = gate.borrow_mut();
            if gate.holding() {
                return;
            }
            gate.waiting = None;
            match gate.held.pop_front() {
                Some(keystroke) => keystroke,
                None => return,
            }
        };
        gate.borrow_mut().replaying = true;
        window.dispatch_keystroke(keystroke, cx);
        gate.borrow_mut().replaying = false;
    }
}

/// Releases held keys once the timeout passes, in case no answer comes.
pub fn release_later(gate: &Gate, window: &mut Window, cx: &mut App) {
    let gate = gate.clone();
    window
        .spawn(cx, async move |cx| {
            cx.background_executor().timer(TIMEOUT).await;
            let _ = cx.update(|window, cx| release(&gate, window, cx));
        })
        .detach();
}
