fn main() {
    // gpui-kit enables windows-manifest-provided-by-host. Without Common
    // Controls v6 the loader cannot resolve GPUI's TaskDialogIndirect import,
    // even for headless commands that never open a dialog.
    if std::env::var("TARGET").unwrap().ends_with("-windows-msvc") {
        let root = std::env::var("CARGO_MANIFEST_DIR").unwrap();
        println!("cargo:rerun-if-changed=windows.manifest");
        println!("cargo:rustc-link-arg=/MANIFEST:EMBED");
        println!("cargo:rustc-link-arg=/MANIFESTINPUT:{root}/windows.manifest");
    }
}
