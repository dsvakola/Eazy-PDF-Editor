//! Small JSON stores (settings, recent files, last pages, notes, signatures, window, printer).
//! Reads come from memory; writes go to a background thread that keeps only the newest data
//! for each store, so typing or scrolling never waits for the disk.
use crate::fsio::write_atomic;
use serde_json::{Map, Value};
use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::mpsc::{self, Receiver, Sender};
use std::sync::{Mutex, MutexGuard, PoisonError};
use std::thread;
use std::time::{SystemTime, UNIX_EPOCH};

pub const STORE_NAMES: [&str; 7] = [
    "settings",
    "recent",
    "lastpages",
    "annots",
    "signatures",
    "window",
    "printer",
];

const MAX_STORE_BYTES: usize = 64 * 1024 * 1024;

enum Msg {
    Write(String, String),
    Flush(Sender<()>),
}

pub struct Store {
    dir: PathBuf,
    cache: Mutex<HashMap<String, Value>>,
    tx: Mutex<Sender<Msg>>,
}

fn lock<T>(m: &Mutex<T>) -> MutexGuard<'_, T> {
    m.lock().unwrap_or_else(PoisonError::into_inner)
}

pub fn is_store_name(name: &str) -> bool {
    STORE_NAMES.contains(&name)
}

fn read_json(file: &Path) -> Option<Value> {
    let text = fs::read_to_string(file).ok()?;
    serde_json::from_str(&text).ok()
}

fn writer(dir: PathBuf, rx: Receiver<Msg>) {
    while let Ok(first) = rx.recv() {
        // Keep only the newest data per store from everything that is waiting.
        let mut pending: Vec<(String, String)> = Vec::new();
        let mut flushes: Vec<Sender<()>> = Vec::new();
        let mut take = |m: Msg| match m {
            Msg::Write(name, text) => {
                pending.retain(|(n, _)| n != &name);
                pending.push((name, text));
            }
            Msg::Flush(done) => flushes.push(done),
        };
        take(first);
        while let Ok(m) = rx.try_recv() {
            take(m);
        }
        if !pending.is_empty() {
            let _ = fs::create_dir_all(&dir);
        }
        for (name, text) in pending {
            if let Err(e) = write_atomic(&dir.join(format!("{name}.json")), text.as_bytes(), true) {
                eprintln!("settings not saved ({name}): {e}");
            }
        }
        for done in flushes {
            let _ = done.send(());
        }
    }
}

impl Store {
    pub fn new(dir: PathBuf) -> Self {
        let (tx, rx) = mpsc::channel();
        let wdir = dir.clone();
        let _ = thread::Builder::new()
            .name("store-writer".into())
            .spawn(move || writer(wdir, rx));
        Store {
            dir,
            cache: Mutex::new(HashMap::new()),
            tx: Mutex::new(tx),
        }
    }

    /// The stored value, or an empty object. A damaged file is kept aside and the last good copy is used.
    pub fn get(&self, name: &str) -> Value {
        if !is_store_name(name) {
            return Value::Object(Map::new());
        }
        let mut cache = lock(&self.cache);
        if let Some(v) = cache.get(name) {
            return v.clone();
        }
        let file = self.dir.join(format!("{name}.json"));
        let value = if !file.exists() {
            Value::Object(Map::new())
        } else if let Some(v) = read_json(&file) {
            v
        } else {
            let stamp = SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .map(|d| d.as_millis())
                .unwrap_or(0);
            let _ = fs::rename(&file, self.dir.join(format!("{name}.json.damaged-{stamp}")));
            read_json(&self.dir.join(format!("{name}.json.bak")))
                .unwrap_or_else(|| Value::Object(Map::new()))
        };
        cache.insert(name.to_string(), value.clone());
        value
    }

    pub fn set(&self, name: &str, data: Value) {
        if !is_store_name(name) {
            return;
        }
        let text = data.to_string();
        lock(&self.cache).insert(name.to_string(), data);
        if text.len() > MAX_STORE_BYTES {
            return;
        }
        let _ = lock(&self.tx).send(Msg::Write(name.to_string(), text));
    }

    /// One field of an object store, e.g. `printer.folder`.
    pub fn get_str(&self, name: &str, key: &str) -> Option<String> {
        self.get(name)
            .get(key)
            .and_then(Value::as_str)
            .map(str::to_string)
    }

    pub fn set_field(&self, name: &str, key: &str, value: Value) {
        let mut obj = match self.get(name) {
            Value::Object(m) => m,
            _ => Map::new(),
        };
        obj.insert(key.to_string(), value);
        self.set(name, Value::Object(obj));
    }

    /// Waits until everything sent so far is on disk (used before the app closes).
    pub fn flush(&self) {
        let (done_tx, done_rx) = mpsc::channel();
        if lock(&self.tx).send(Msg::Flush(done_tx)).is_ok() {
            let _ = done_rx.recv_timeout(std::time::Duration::from_secs(10));
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn saves_and_reloads() -> Result<(), Box<dyn std::error::Error>> {
        let dir = tempfile::tempdir()?;
        let s = Store::new(dir.path().to_path_buf());
        s.set("settings", json!({"zoom": 1.5}));
        s.set("settings", json!({"zoom": 2}));
        s.set("bogus", json!({"x": 1}));
        s.flush();
        let again = Store::new(dir.path().to_path_buf());
        assert_eq!(again.get("settings"), json!({"zoom": 2}));
        assert!(!dir.path().join("bogus.json").exists());
        Ok(())
    }

    #[test]
    fn damaged_file_falls_back_to_backup() -> Result<(), Box<dyn std::error::Error>> {
        let dir = tempfile::tempdir()?;
        fs::write(dir.path().join("recent.json"), "{broken")?;
        fs::write(dir.path().join("recent.json.bak"), r#"{"list":["a.pdf"]}"#)?;
        let s = Store::new(dir.path().to_path_buf());
        assert_eq!(s.get("recent"), json!({"list": ["a.pdf"]}));
        let damaged = fs::read_dir(dir.path())?.filter_map(Result::ok).any(|e| {
            e.file_name()
                .to_string_lossy()
                .starts_with("recent.json.damaged-")
        });
        assert!(damaged);
        Ok(())
    }

    #[test]
    fn field_helpers() -> Result<(), Box<dyn std::error::Error>> {
        let dir = tempfile::tempdir()?;
        let s = Store::new(dir.path().to_path_buf());
        s.set_field("printer", "folder", json!("C:\\Out"));
        assert_eq!(s.get_str("printer", "folder").as_deref(), Some("C:\\Out"));
        Ok(())
    }
}
