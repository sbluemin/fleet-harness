fn main() {
    println!("cargo:rerun-if-changed=gen/bridge-catalog.json");
    tauri_build::build()
}
