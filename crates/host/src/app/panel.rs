//! AppKit panel behavior that GPUI's window options do not expose.
use block2::RcBlock;
use objc2::{rc::Retained, runtime::AnyObject};
use objc2_app_kit::{
    NSColor, NSEvent, NSEventMask, NSView, NSWindow, NSWindowAnimationBehavior,
    NSWindowDidResignKeyNotification, NSWindowStyleMask, NSWorkspace,
    NSWorkspaceDidActivateApplicationNotification,
};
use objc2_foundation::{NSNotificationCenter, NSNotificationName, NSOperationQueue};
use objc2_quartz_core::kCACornerCurveContinuous;
use raw_window_handle::{HasWindowHandle, RawWindowHandle};

use super::{UiMessage, is_visible};
use std::cell::{Cell, OnceCell};

fn native_view(window: &gpui_kit::Window) -> Option<Retained<NSView>> {
    let handle = HasWindowHandle::window_handle(window).ok()?;
    let RawWindowHandle::AppKit(handle) = handle.as_raw() else {
        return None;
    };
    // SAFETY: GPUI lends this NSView on the AppKit thread for the window's lifetime.
    unsafe { Retained::retain(handle.ns_view.cast::<NSView>().as_ptr()) }
}

pub(super) fn round(window: &gpui_kit::Window, radius: f32) {
    let Some(panel) = native_view(window).and_then(|view| view.window()) else {
        return;
    };
    // Remove the standard frame. Clip the blur and Metal views together so
    // the highlight and the glass always follow the same curve.
    panel.setStyleMask(NSWindowStyleMask::NonactivatingPanel);
    let Some(content) = panel.contentView() else {
        return;
    };
    content.setWantsLayer(true);
    let Some(layer) = content.layer() else { return };
    layer.setMasksToBounds(true);
    layer.setCornerRadius(radius.into());
    // SAFETY: QuartzCore exports this constant on all supported macOS versions.
    layer.setCornerCurve(unsafe { kCACornerCurveContinuous });
    layer.setBorderWidth(1.);
    layer.setBorderColor(Some(
        &NSColor::whiteColor()
            .colorWithAlphaComponent(0.18)
            .CGColor(),
    ));
}

// AppKit routes text through GPUI's NSView, independently of which
// Effect input owns focus inside that view.
struct Panel {
    window: Retained<NSWindow>,
    view: Retained<NSView>,
    opening: Cell<u64>,
    frontmost: Cell<Option<i32>>,
}

thread_local! {
    static PANEL: OnceCell<Panel> = const { OnceCell::new() };
}

fn frontmost() -> Option<i32> {
    NSWorkspace::sharedWorkspace()
        .frontmostApplication()
        .map(|app| app.processIdentifier())
}

#[derive(Clone, Copy)]
enum Reason {
    ResignedKey,
    SwitchedApp,
    Pointer,
}

pub struct Dismissal {
    opening: u64,
    reason: Reason,
}

impl Dismissal {
    fn applies(&self, opening: u64, is_key: bool, switched: bool) -> bool {
        self.opening == opening
            && match self.reason {
                Reason::ResignedKey => !is_key,
                Reason::SwitchedApp => switched,
                Reason::Pointer => true,
            }
    }
}

pub(super) fn should_dismiss(request: Dismissal) -> bool {
    is_visible()
        && PANEL.with(|slot| {
            slot.get().is_some_and(|panel| {
                let current = frontmost();
                let switched =
                    current != panel.frontmost.get() && current != Some(std::process::id() as i32);
                request.applies(panel.opening.get(), panel.window.isKeyWindow(), switched)
            })
        })
}

pub(super) fn set_visible(visible: bool) -> bool {
    PANEL.with(|slot| {
        let Some(panel) = slot.get() else {
            return false;
        };
        if visible {
            panel.opening.set(panel.opening.get().wrapping_add(1));
            panel.frontmost.set(frontmost());
            panel.window.makeKeyAndOrderFront(None);
            panel.window.makeFirstResponder(Some(&panel.view));
        } else {
            panel.window.orderOut(None);
        }
        true
    })
}

fn dismiss(ui: &async_channel::Sender<UiMessage>, reason: Reason) {
    if is_visible() {
        PANEL.with(|slot| {
            if let Some(panel) = slot.get() {
                let opening = panel.opening.get();
                let _ = ui.try_send(UiMessage::DismissPanel(Dismissal { opening, reason }));
            }
        });
    }
}

fn observe<F: Fn() + 'static>(
    center: Retained<NSNotificationCenter>,
    name: &NSNotificationName,
    source: Option<&AnyObject>,
    queue: Option<&NSOperationQueue>,
    callback: F,
) -> impl Fn() + use<F> {
    let block = RcBlock::new(move |_| callback());
    // SAFETY: AppKit delivers window notifications on the main thread.
    // Workspace events explicitly use the main queue. Both sources outlive
    // the observer, and the block ignores the notification payload.
    let token = unsafe {
        center.addObserverForName_object_queue_usingBlock(Some(name), source, queue, &block)
    };
    move || {
        // SAFETY: the token belongs to this notification center.
        unsafe { center.removeObserver((*token).as_ref()) };
    }
}

pub(super) fn install(
    window: &gpui_kit::Window,
    ui: async_channel::Sender<UiMessage>,
    cx: &mut gpui_kit::App,
) -> bool {
    let Some(view) = native_view(window) else {
        return false;
    };
    let Some(window) = view.window() else {
        return false;
    };
    // Changing the frame style can clear the responder GPUI set at creation.
    window.setInitialFirstResponder(Some(&view));
    window.makeFirstResponder(Some(&view));
    // GPUI defaults popups to the utility window fade on orderOut.
    window.setAnimationBehavior(NSWindowAnimationBehavior::None);
    PANEL.with(|slot| {
        let _ = slot.set(Panel {
            window: window.clone(),
            view,
            opening: Cell::new(0),
            frontmost: Cell::new(frontmost()),
        });
    });

    // A nonactivating panel can lose the keyboard without its app
    // deactivating. Also watch the workspace when switching applications.
    let stop_key = observe(
        NSNotificationCenter::defaultCenter(),
        unsafe { NSWindowDidResignKeyNotification },
        Some(&window),
        None,
        {
            let ui = ui.clone();
            move || dismiss(&ui, Reason::ResignedKey)
        },
    );
    let stop_app = observe(
        NSWorkspace::sharedWorkspace().notificationCenter(),
        unsafe { NSWorkspaceDidActivateApplicationNotification },
        None,
        Some(&NSOperationQueue::mainQueue()),
        {
            let ui = ui.clone();
            move || dismiss(&ui, Reason::SwitchedApp)
        },
    );
    let mask = NSEventMask::LeftMouseDown
        | NSEventMask::RightMouseDown
        | NSEventMask::OtherMouseDown
        | NSEventMask::ScrollWheel;
    let handler = RcBlock::new(move |_| dismiss(&ui, Reason::Pointer));
    let mouse = NSEvent::addGlobalMonitorForEventsMatchingMask_handler(mask, &handler);
    cx.on_app_quit(move |_| {
        stop_key();
        stop_app();
        if let Some(token) = &mouse {
            // SAFETY: this is the token returned by the event monitor above.
            unsafe { NSEvent::removeMonitor(token) };
        }
        async {}
    })
    .detach();
    true
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_the_launcher_resigning_key_triggers_its_observer() {
        let center = NSNotificationCenter::new();
        let launcher = objc2_foundation::NSObject::new();
        let other = objc2_foundation::NSObject::new();
        let (send, receive) = std::sync::mpsc::channel();
        // SAFETY: stand-in senders on a private center, with no window or UI.
        unsafe {
            let name = NSWindowDidResignKeyNotification;
            let stop = observe(center.clone(), name, Some(&launcher), None, move || {
                let _ = send.send(());
            });
            center.postNotificationName_object(name, Some(&other));
            assert!(receive.try_recv().is_err());
            center.postNotificationName_object(name, Some(&launcher));
            assert!(receive.try_recv().is_ok());
            stop();
            center.postNotificationName_object(name, Some(&launcher));
            assert!(receive.try_recv().is_err());
        }
    }

    #[test]
    fn rapid_reopen_ignores_dismissals_from_the_previous_opening() {
        for reason in [Reason::ResignedKey, Reason::SwitchedApp, Reason::Pointer] {
            let previous = Dismissal { opening: 2, reason };
            assert!(previous.applies(2, false, true));
            assert!(!previous.applies(3, false, true));
            assert!(!previous.applies(3, true, false));
        }
    }

    #[test]
    fn focus_handoff_without_a_click() {
        let resign = Dismissal {
            opening: 3,
            reason: Reason::ResignedKey,
        };
        // A second nonactivating panel can take the keyboard without switching apps.
        assert!(resign.applies(3, false, false));
        assert!(!resign.applies(3, true, false));
        let activate = Dismissal {
            opening: 3,
            reason: Reason::SwitchedApp,
        };
        // AppKit may still report this window as key when the workspace changes.
        assert!(activate.applies(3, true, true));
        assert!(!activate.applies(3, true, false));
    }
}
