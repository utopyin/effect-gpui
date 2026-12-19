//! AppKit panel behavior that GPUI's window options do not expose.
use block2::RcBlock;
use objc2::rc::Retained;
use objc2_app_kit::{
    NSApplicationDidResignActiveNotification, NSColor, NSEvent, NSEventMask, NSView, NSWindow,
    NSWindowDidResignKeyNotification, NSWindowStyleMask,
};
use objc2_foundation::NSNotificationCenter;
use objc2_quartz_core::kCACornerCurveContinuous;
use raw_window_handle::{HasWindowHandle, RawWindowHandle};

use super::{UiMessage, UiOp, is_visible};

fn native_window(window: &gpui_kit::Window) -> Option<Retained<NSWindow>> {
    let handle = HasWindowHandle::window_handle(window).ok()?;
    let RawWindowHandle::AppKit(handle) = handle.as_raw() else {
        return None;
    };
    // SAFETY: GPUI lends this NSView on the AppKit thread for the window's lifetime.
    let view = unsafe { handle.ns_view.cast::<NSView>().as_ref() };
    view.window()
}

pub(super) fn order_out(window: &gpui_kit::Window) {
    if let Some(panel) = native_window(window) {
        panel.orderOut(None);
    }
}

pub(super) fn round(window: &gpui_kit::Window, radius: f32) {
    let Some(panel) = native_window(window) else {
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

// A nonactivating panel can lose keyboard focus without its app deactivating.
// Conversely, another application can activate before GPUI updates the key
// window. This host has a single window, so either notification dismisses it.
fn observe_focus_loss(
    center: Retained<NSNotificationCenter>,
    ui: async_channel::Sender<UiMessage>,
) -> impl Fn() {
    let handler = RcBlock::new(move |_| {
        if is_visible() {
            let _ = ui.try_send(UiMessage::DismissPanel);
        }
    });
    // SAFETY: AppKit delivers both notifications on the main thread. The
    // center copies the block, and we unregister both tokens on shutdown.
    let tokens = unsafe {
        [
            NSWindowDidResignKeyNotification,
            NSApplicationDidResignActiveNotification,
        ]
        .map(|name| {
            center.addObserverForName_object_queue_usingBlock(Some(name), None, None, &handler)
        })
    };
    move || {
        for token in &tokens {
            // SAFETY: each token belongs to this notification center.
            unsafe { center.removeObserver((**token).as_ref()) };
        }
    }
}

// Events dispatched to other apps (e.g. scrolling or a right click) need
// not change the key window. AppKit excludes our own events from this monitor.
pub(super) fn dismiss_outside(ui: async_channel::Sender<UiMessage>, cx: &mut gpui_kit::App) {
    let stop = observe_focus_loss(NSNotificationCenter::defaultCenter(), ui.clone());
    cx.on_app_quit(move |_| {
        stop();
        async {}
    })
    .detach();

    let mask = NSEventMask::LeftMouseDown
        | NSEventMask::RightMouseDown
        | NSEventMask::OtherMouseDown
        | NSEventMask::ScrollWheel;
    let handler = RcBlock::new(move |_| {
        if is_visible() {
            let _ = ui.try_send(UiMessage::Op(UiOp::Hide));
        }
    });
    if let Some(token) = NSEvent::addGlobalMonitorForEventsMatchingMask_handler(mask, &handler) {
        cx.on_app_quit(move |_| {
            // SAFETY: this is the token returned above and we remove it once.
            unsafe { NSEvent::removeMonitor(&token) };
            async {}
        })
        .detach();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn losing_keyboard_focus_dismisses_without_pointer_input() {
        let center = NSNotificationCenter::new();
        let (ui, inbox) = async_channel::unbounded();
        let stop = observe_focus_loss(center.clone(), ui);
        // SAFETY: use an isolated center with only our payload-independent observer.
        unsafe {
            center.postNotificationName_object(NSWindowDidResignKeyNotification, None);
            assert!(matches!(inbox.try_recv(), Ok(UiMessage::DismissPanel)));
            center.postNotificationName_object(NSApplicationDidResignActiveNotification, None);
            assert!(matches!(inbox.try_recv(), Ok(UiMessage::DismissPanel)));
            stop();
            center.postNotificationName_object(NSWindowDidResignKeyNotification, None);
            assert!(inbox.try_recv().is_err());
        }
    }
}
