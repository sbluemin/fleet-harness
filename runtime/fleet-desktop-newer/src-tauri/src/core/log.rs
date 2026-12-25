use std::{fs, io::Write, path::{Path, PathBuf}, sync::Arc};

use parking_lot::Mutex;

/// File + stderr log. Never pass argument values, tokens, cookies, origins with credentials or fingerprints.
#[derive(Clone)]
pub struct Logger {
    file: Arc<Mutex<Option<fs::File>>>,
    pub directory: Arc<PathBuf>,
}

impl Logger {
    pub fn new(directory: &Path) -> Self {
        let _ = fs::create_dir_all(directory);
        let name = format!("desktop-{}.log", chrono::Local::now().format("%Y-%m-%d"));
        let file = fs::OpenOptions::new().create(true).append(true).open(directory.join(name)).ok();
        Self { file: Arc::new(Mutex::new(file)), directory: Arc::new(directory.to_path_buf()) }
    }
    fn write(&self, level: &str, message: &str) {
        let line = format!("{} {level} {message}\n", chrono::Utc::now().to_rfc3339());
        eprint!("{line}");
        if let Some(file) = self.file.lock().as_mut() {
            let _ = file.write_all(line.as_bytes());
        }
    }
    pub fn info(&self, message: impl AsRef<str>) { self.write("info", message.as_ref()) }
    pub fn error(&self, message: impl AsRef<str>) { self.write("error", message.as_ref()) }
}
