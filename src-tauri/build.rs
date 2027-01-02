use std::{env, fs, path::Path};

/// Everything the page may call. `commands.rs` has them, `capabilities/main.json` allows them, and a test compares all three.
const COMMANDS: &[&str] = &[
    "start",
    "started",
    "asked",
    "answered",
    "painted",
    "closed",
    "saved",
    "colours",
    "pick_folder",
    "inspect_folder",
    "open_folder",
    "make_folder",
    "show_folder",
    "read",
    "pictures",
    "save_picture",
    "show_endings",
    "others",
    "read_other",
    "write_other",
    "move_other",
    "new_folder",
    "questions",
    "index",
    "gather",
    "search",
    "related",
    "write",
    "create",
    "rename",
    "remove",
    "set_parts",
    "forget",
    "draft",
    "changes",
    "picture_sides",
    "undo",
    "history",
    "version_text",
    "settings",
    "set_setting",
    "log_append",
    "log_read",
    "plugins",
    "plugin_allow",
    "plugin_deny",
    "plugin_make",
    "plugin_shot",
    "plugin_report",
    "http",
    "socket",
    "program",
    "file_read",
    "file_write",
    "file_list",
    "file_bin",
    "file_watch",
    "file_choose",
    "desktop_window",
    "desktop_key",
    "desktop_notify",
    "desktop_copy",
    "desktop_copied",
    "desktop_open",
    "web_open",
    "web_place",
    "web_act",
    "web_cover",
    "web_forget",
    "listen",
    "secret_get",
    "secret_set",
    "power_read",
    "power_write",
    "power_wait",
    "power_stop",
];

fn main() {
    bundled();
    let commands = tauri_build::AppManifest::new().commands(COMMANDS);
    tauri_build::try_build(tauri_build::Attributes::new().app_manifest(commands))
        .expect("tauri build");
}

/// The plugins whose code is part of the page, `src/plugins/<id>/plugin.json`, as (id, name, on from the start, powers), flashcards first.
fn bundled() {
    let dir = Path::new("../src/plugins");
    println!(
        "cargo:rerun-if-changed={}",
        if dir.exists() {
            "../src/plugins"
        } else {
            "../src"
        }
    );
    let mut all: Vec<(String, String, bool, String)> = vec![];
    for entry in fs::read_dir(dir).into_iter().flatten().flatten() {
        let Ok(text) = fs::read_to_string(entry.path().join("plugin.json")) else {
            continue;
        };
        let about: serde_json::Value =
            serde_json::from_str(&text).expect("src/plugins: plugin.json");
        let id = entry.file_name().to_string_lossy().into_owned();
        let name = about["name"].as_str().unwrap_or(&id).to_string();
        let powers = about["powers"].as_array().into_iter().flatten();
        let powers: Vec<_> = powers.filter_map(|p| p.as_str()).collect();
        all.push((id, name, about["on"] != false, powers.join(" ")));
    }
    all.sort_by_key(|p| (p.0 != "flashcards", p.0.clone()));
    let out = Path::new(&env::var("OUT_DIR").expect("cargo sets it")).join("bundled.rs");
    fs::write(out, format!("&{all:?}")).expect("the list of plugins");
}
