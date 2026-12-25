use std::{env, path::{Path, PathBuf}};

use super::Result;

/// What a person sees: Fleet.app, Fleet.exe, shortcuts, menus.
pub const PRODUCT_NAME: &str = "Fleet";
pub const BUNDLE_ID: &str = "com.dotobokuri.fleet-desktop";
/// The Electron Desktop (Fleet Console). It shares ~/.fleet and its Console with this app, and this app's updates may
/// one day arrive under its id.
pub const ELECTRON_BUNDLE_ID: &str = "com.dotobokuri.fleet-console";
/// This app's own settings (window, connections, cookies), and the name its secrets are kept under.
pub const APP_DATA_DIRECTORY: &str = "Fleet Desktop";
/// Console data and the managed runtime, shared with the Electron Desktop.
pub const DEFAULT_DATA_DIRECTORY: &str = ".fleet";
/// Development and test bundles never reach the shared folders.
const DEVELOPMENT_DATA_DIRECTORY: &str = ".fleet-desktop-dev";
const DEVELOPMENT_APP_DATA_DIRECTORY: &str = "Fleet Desktop Dev";

/// Every path this app reads or writes. Nothing else may derive a location from HOME.
#[derive(Debug, Clone)]
pub struct DesktopEnv {
    pub packaged: bool,
    pub home: PathBuf,
    /// FLEET_DATA_DIR or ~/.fleet (~/.fleet-desktop-dev in development)
    pub data_dir: PathBuf,
    /// FLEET_CONSOLE_DATA_DIR (FLEET_CONSOLE_DIR when packaged) or <data_dir>/console
    pub console_dir: PathBuf,
    /// The Console's lock. Without a console folder override it is the slot every Fleet Desktop and terminal `fleet` share.
    pub console_lock: PathBuf,
    /// The Console must be told where its data and lock are, because they are not the shared slot.
    pub console_pinned: bool,
    /// FLEET_DESKTOP_DATA_DIR or Fleet Desktop in ~/Library/Application Support (macOS) or %APPDATA% (Windows)
    pub user_data: PathBuf,
    /// <data_dir>/desktop/runtime
    pub runtime_root: PathBuf,
    /// Contents/Resources (macOS) or resources\\ beside the executable (Windows) when packaged, <package>/dist in development. Holds screen/, shim.js, entry/, build/, fleet-chrome/, fleet-chrome-extension/.
    pub resources: PathBuf,
    /// Contents/Helpers (macOS) or helpers\\ beside the executable (Windows) when packaged, <package>/dist/helpers in development.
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

/// Where the system keeps per-user application data; the shipped Desktop's Electron uses the same parent.
fn application_data(home: &Path) -> PathBuf {
    #[cfg(windows)]
    return env::var_os("APPDATA").map(PathBuf::from).filter(|path| path.is_absolute()).unwrap_or_else(|| home.join("AppData/Roaming"));
    #[cfg(not(windows))]
    home.join("Library/Application Support")
}

/// `resolveCanonicalStableConsolePaths` in `@fleet-console/protocol/desktop`: `<os.tmpdir()>/fleet-console-<uid>-stable`.
fn shared_console_lock() -> PathBuf {
    let named = |names: &[&str]| names.iter().find_map(|name| env::var(name).ok().filter(|value| !value.is_empty()));
    #[cfg(windows)]
    let (temporary, uid) = {
        let mut folder = named(&["TEMP", "TMP"]).unwrap_or_else(|| format!("{}\\temp", named(&["SystemRoot", "windir"]).unwrap_or_default()));
        if folder.len() > 1 && folder.ends_with('\\') && !folder.ends_with(":\\") { folder.pop(); }
        (folder, 0)
    };
    #[cfg(not(windows))]
    let (temporary, uid) = {
        let mut folder = named(&["TMPDIR", "TMP", "TEMP"]).unwrap_or_else(|| "/tmp".into());
        if folder.len() > 1 && folder.ends_with('/') { folder.pop(); }
        (folder, unsafe { libc::getuid() })
    };
    Path::new(&temporary).join(format!("fleet-console-{uid}-stable")).join("console.lock")
}

/// The packaged layout around this executable: (resources, helpers). None for a binary run from the build folder.
fn bundle(executable: &Path) -> Option<(PathBuf, PathBuf)> {
    let folder = executable.parent()?;
    #[cfg(windows)]
    return folder.join("resources/screen").is_dir().then(|| (folder.join("resources"), folder.join("helpers")));
    #[cfg(not(windows))]
    {
        let contents = folder.parent()?;
        contents.ends_with("Contents").then(|| (contents.join("Resources"), contents.join("Helpers")))
    }
}

/// True for the shared data (~/.fleet), the Electron Desktop's own folder, and anything inside.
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
    [home.join(".fleet"), application_data(home).join("Fleet Console")].iter().any(|root| path.starts_with(real(root)))
}

impl DesktopEnv {
    pub fn resolve() -> Result<Self> {
        const HOME: &str = if cfg!(windows) { "USERPROFILE" } else { "HOME" };
        let home = PathBuf::from(env::var_os(HOME).ok_or_else(|| format!("{HOME} is not set"))?);
        let bundle = bundle(&env::current_exe()?);
        let packaged = bundle.as_ref().is_some_and(|(resources, _)| !resources.join("development").exists());
        // A session or terminal started by the Electron Desktop can hand down variables that name the shared folders. A
        // Console told such a folder keeps its lock inside it instead of the shared slot, so two Consoles would write the
        // same data without noticing each other.
        let mut ignored = Vec::new();
        let mut absolute = |name: &'static str| -> Result<Option<PathBuf>> {
            let value = absolute(name)?;
            if value.as_deref().is_some_and(|path| belongs_to_shipped_desktop(&home, path)) { ignored.push(name); return Ok(None) }
            Ok(value)
        };
        let data_dir = absolute("FLEET_DATA_DIR")?
            .unwrap_or_else(|| home.join(if packaged { DEFAULT_DATA_DIRECTORY } else { DEVELOPMENT_DATA_DIRECTORY }));
        let console_override = match absolute("FLEET_CONSOLE_DATA_DIR")? {
            Some(path) => Some(path),
            None if packaged => absolute("FLEET_CONSOLE_DIR")?,
            None => None,
        };
        let user_data = absolute("FLEET_DESKTOP_DATA_DIR")?
            .unwrap_or_else(|| application_data(&home).join(if packaged { APP_DATA_DIRECTORY } else { DEVELOPMENT_APP_DATA_DIRECTORY }));
        // A test run that asked for isolation must not fall back to other folders in the person's home.
        if !packaged && !ignored.is_empty() {
            return Err(format!("{} points at the person's Fleet data; use a folder outside ~/.fleet", ignored.join(", ")).into());
        }
        let console_pinned = !packaged || console_override.is_some();
        let console_dir = console_override.unwrap_or_else(|| data_dir.join("console"));
        let console_lock = if console_pinned { console_dir.join("console.lock") } else { shared_console_lock() };
        let dist = Path::new(env!("CARGO_MANIFEST_DIR")).join("../dist");
        Ok(Self {
            packaged,
            runtime_root: data_dir.join("desktop/runtime"),
            resources: bundle.as_ref().map_or_else(|| dist.clone(), |(resources, _)| resources.clone()),
            helpers: bundle.map_or_else(|| dist.join("helpers"), |(_, helpers)| helpers),
            start_inactive: env::var("FLEET_E2E_DESKTOP_BACKGROUND").as_deref() == Ok("1"),
            home,
            data_dir,
            console_dir,
            console_lock,
            console_pinned,
            user_data,
            ignored_overrides: ignored,
        })
    }
}

#[cfg(all(test, unix))]
mod tests {
    use super::{belongs_to_shipped_desktop, shared_console_lock, Path};

    #[test]
    fn refuses_the_shipped_desktops_data_even_through_a_symlink() {
        let home = std::env::temp_dir().join(format!("fleet-env-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(home.join(".fleet/console")).unwrap();
        std::os::unix::fs::symlink(home.join(".fleet"), home.join("link")).unwrap();
        for path in [".fleet", ".fleet/console", ".fleet/not-yet/there", "link/console", "Library/Application Support/Fleet Console"] {
            assert!(belongs_to_shipped_desktop(&home, &home.join(path)), "{path}");
        }
        for path in [".fleet-desktop-dev", ".fleet-desktop-dev/console", "work/.fleet/isolated", "Library/Application Support/Fleet Desktop"] {
            assert!(!belongs_to_shipped_desktop(&home, &home.join(path)), "{path}");
        }
        std::fs::remove_dir_all(home).unwrap();
    }

    #[test]
    fn the_shared_lock_is_the_one_node_resolves() {
        // os.tmpdir() drops one trailing slash; the Electron Desktop and `fleet` build the same path from it.
        let folder = std::env::temp_dir();
        let expected = Path::new(folder.to_str().unwrap().trim_end_matches('/')).join(format!("fleet-console-{}-stable/console.lock", unsafe { libc::getuid() }));
        assert_eq!(shared_console_lock(), expected);
    }
}
