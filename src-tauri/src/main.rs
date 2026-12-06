// Prevents additional console window on Windows in release, DO NOT REMOVE!!
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    // Git starts this executable as its askpass to read HTTPS credentials (see credentials.rs).
    if let Some(code) = gitilla_lib::askpass_main() {
        std::process::exit(code);
    }
    gitilla_lib::run()
}
