//! The custom element from the docs' custom-elements guide: a host build
//! that adds a `badge` tag. `cargo run --example custom_element -- run <app>`.

use effect_gpui::{
    Host,
    gpui_kit::{InteractiveElement, IntoElement, ParentElement, StatefulInteractiveElement, Styled, div},
};

fn main() {
    Host::new()
        .element("badge", |custom, _window, _cx| {
            let label = custom.record.string("label").unwrap_or_default().to_string();
            let emit = custom.emit.clone();
            custom
                .style(div().id(custom.id.clone()).px_2().rounded_md())
                .child(label)
                .on_click(move |_, _, _| emit.emit("click", serde_json::json!({ "click_count": 1 })))
                .into_any_element()
        })
        .main();
}
