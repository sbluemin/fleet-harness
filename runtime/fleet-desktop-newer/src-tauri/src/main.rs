#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]
//! Fleet Console Desktop (Tauri). See ../ARCHITECTURE.md for module ownership and boundaries.

mod agents;
mod companion;
mod compose;
mod connect;
mod core;
mod media;
mod shell;
mod update;

fn main() {
    compose::run();
}
