use std::{env, path::{Path, PathBuf}};

use super::Result;

pub const PRODUCT_NAME: &str = "Fleet Console Newer";
pub const BUNDLE_ID: &str = "com.dotobokuri.fleet-console-newer";
/// This app never shares the shipped Desktop's data root unless FLEET_DATA_DIR says so.
pub const DEFAULT_DATA_DIRECTORY: &str = ".fleet-newer";

/// Every path this app reads or writes. Nothing else may derive a location from HOME.
#[derive(Debug, Clone)]
pub struct DesktopEnv {
    pub packaged: bool,
    pub home: PathBuf,
    /// FLEET_DATA_DIR or ~/.fleet-newer
    pub data_dir: PathBuf,
    /// FLEET_CONSOLE_DATA_DIR (FLEET_CONSOLE_DIR when packaged) or <data_dir>/console
    pub console_dir: PathBuf,
    /// FLEET_DESKTOP_DATA_DIR or ~/Library/Application Support/Fleet Console Newer
    pub user_data: PathBuf,
    /// <data_dir>/desktop/runtime
    pub runtime_root: PathBuf,
    /// Contents/Resources when packaged, <package>/dist in development. Holds screen/, shim.js, entry/, build/, fleet-chrome/, fleet-chrome-extension/.
    pub resources: PathBuf,
    /// Contents/Helpers when packaged, <package>/dist/helpers in development.
    pub helpers: PathBuf,
    /// FLEET_E2E_DESKTOP_BACKGROUND=1: never take focus. Honored in every build so QA can run beside a person.
    pub start_inactive: bool,
    /// Data variables that pointed at the shipped Desktop's data and were not used.
    pub ignored_overrides: Vec<&'static str>,
}

fn absolute(name: &str) -> Result<Option<PathBuf>> {
    match env::var_os(name).filter(|value| !value.is_empty()) {
        None => Ok(None),
        Some(value) => {
            let path = PathBuf::from(value);
            if path.is_absolute() { Ok(Some(path)) } else { Err(format!("{name} must be an absolute path").into()) }
        }
    }
}

/// True for the shipped Desktop's data (~/.fleet, its user data) and anything inside.
fn belongs_to_shipped_desktop(home: &Path, path: &Path) -> bool {
    let real = |path: &Path| {
        // The folder may not exist yet: resolve the nearest ancestor that does, so a symlink cannot hide the target.
        let mut tail = Vec::new();
        let mut at = path;
        loop {
            if let Ok(found) = at.canonicalize() { return tail.iter().rev().fold(found, |path: PathBuf, part| path.join(part)) }
            match (at.parent(), at.file_name()) { (Some(parent), Some(name)) => { tail.push(name.to_owned()); at = parent } _ => return path.to_path_buf() }
        }
    };
    let path = real(path);
    [home.join(".fleet"), home.join("Library/Application Support/Fleet Console")].iter().any(|root| path.starts_with(real(root)))
}

impl DesktopEnv {
    pub fn resolve() -> Result<Self> {
        let home = PathBuf::from(env::var_os("HOME").ok_or("HOME is not set")?);
        let executable = env::current_exe()?;
        let contents = executable.parent().and_then(Path::parent).map(Path::to_path_buf).unwrap_or_default();
        let bundled = contents.ends_with("Contents");
        let packaged = bundled && !contents.join("Resources/development").exists();
        // A session or terminal started by the shipped Desktop can hand down variables that point at its live data. That
        // Console keeps its lock elsewhere, so both apps would write the same files without noticing each other.
        let mut ignored = Vec::new();
        let mut absolute = |name: &'static str| -> Result<Option<PathBuf>> {
            let value = absolute(name)?;
            if value.as_deref().is_some_and(|path| belongs_to_shipped_desktop(&home, path)) { ignored.push(name); return Ok(None) }
            Ok(value)
        };
        let data_dir = absolute("FLEET_DATA_DIR")?.unwrap_or_else(|| home.join(DEFAULT_DATA_DIRECTORY));
        let console_dir = match absolute("FLEET_CONSOLE_DATA_DIR")? {
            Some(path) => path,
            None => (if packaged { absolute("FLEET_CONSOLE_DIR")? } else { None }).unwrap_or_else(|| data_dir.join("console")),
        };
        let user_data = absolute("FLEET_DESKTOP_DATA_DIR")?
            .unwrap_or_else(|| home.join("Library/Application Support").join(PRODUCT_NAME));
        // A test run that asked for isolation must not fall back to the person's own ~/.fleet-newer.
        if !packaged && !ignored.is_empty() {
            return Err(format!("{} points at the shipped Desktop's data; use a folder outside ~/.fleet", ignored.join(", ")).into());
        }
        let dist = Path::new(env!("CARGO_MANIFEST_DIR")).join("../dist");
        Ok(Self {
            packaged,
            runtime_root: data_dir.join("desktop/runtime"),
            resources: if bundled { contents.join("Resources") } else { dist.clone() },
            helpers: if bundled { contents.join("Helpers") } else { dist.join("helpers") },
            start_inactive: env::var("FLEET_E2E_DESKTOP_BACKGROUND").as_deref() == Ok("1"),
            home,
            data_dir,
            console_dir,
            user_data,
            ignored_overrides: ignored,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::belongs_to_shipped_desktop;

    #[test]
    fn refuses_the_shipped_desktops_data_even_through_a_symlink() {
        let home = std::env::temp_dir().join(format!("fleet-env-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(home.join(".fleet/console")).unwrap();
        std::os::unix::fs::symlink(home.join(".fleet"), home.join("link")).unwrap();
        for path in [".fleet", ".fleet/console", ".fleet/not-yet/there", "link/console", "Library/Application Support/Fleet Console"] {
            assert!(belongs_to_shipped_desktop(&home, &home.join(path)), "{path}");
        }
        for path in [".fleet-newer", ".fleet-newer/console", "work/.fleet/isolated", "Library/Application Support/Fleet Console Newer"] {
            assert!(!belongs_to_shipped_desktop(&home, &home.join(path)), "{path}");
        }
        std::fs::remove_dir_all(home).unwrap();
    }
}
