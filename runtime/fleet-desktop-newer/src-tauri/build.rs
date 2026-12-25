use std::{env, fs, path::Path};

fn main() {
    let manifest_dir = env::var("CARGO_MANIFEST_DIR").expect("CARGO_MANIFEST_DIR");
    let package_json_path = Path::new(&manifest_dir).join("../package.json");
    println!("cargo:rerun-if-changed=../package.json");
    let package_raw = fs::read_to_string(&package_json_path)
        .unwrap_or_else(|e| panic!("failed to read {}: {e}", package_json_path.display()));
    let package_json: serde_json::Value = serde_json::from_str(&package_raw)
        .unwrap_or_else(|e| panic!("failed to parse {}: {e}", package_json_path.display()));
    let version = package_json
        .get("version")
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|v| !v.is_empty())
        .unwrap_or_else(|| panic!("missing non-empty string `version` in {}", package_json_path.display()));
    println!("cargo:rustc-env=FLEET_DESKTOP_VERSION={version}");

    println!("cargo:rerun-if-changed=gen/bridge-catalog.json");
    println!("cargo:rerun-if-changed=windows-app-manifest.xml");
    let windows = tauri_build::WindowsAttributes::new().app_manifest(include_str!("windows-app-manifest.xml"));
    tauri_build::try_build(tauri_build::Attributes::new().windows_attributes(windows)).expect("tauri build script");
}
