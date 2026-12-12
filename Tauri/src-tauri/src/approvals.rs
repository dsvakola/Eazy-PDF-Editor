//! The window may only read or write files the user chose (open / save dialog, drag and drop,
//! double-click in Explorer) and folders picked in the folder dialog.
use crate::fsio::write_atomic;
use std::collections::{HashSet, VecDeque};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard, PoisonError};

/// Remembered files are capped; the oldest are dropped first.
pub const MAX_APPROVED: usize = 5000;

#[derive(Default)]
struct Files {
    order: VecDeque<String>,
    set: HashSet<String>,
}

pub struct Approvals {
    files: Mutex<Files>,
    dirs: Mutex<HashSet<String>>,
    file: PathBuf,
}

fn lock<T>(m: &Mutex<T>) -> MutexGuard<'_, T> {
    m.lock().unwrap_or_else(PoisonError::into_inner)
}

/// Absolute, `\`-separated, lower-case form used for comparisons (Windows paths ignore case).
pub fn norm(p: &str) -> String {
    let abs = std::path::absolute(Path::new(p)).unwrap_or_else(|_| PathBuf::from(p));
    let s = abs.to_string_lossy().replace('/', "\\");
    let s = s.trim_end_matches('\\');
    s.to_lowercase()
}

impl Approvals {
    /// Loads the remembered list. On the first start the recent-files list is trusted once.
    pub fn load(file: PathBuf, recent: &[String]) -> Self {
        let mut files = Files::default();
        let saved: Option<Vec<String>> = fs::read_to_string(&file)
            .ok()
            .and_then(|t| serde_json::from_str(&t).ok());
        let list = saved.unwrap_or_else(|| recent.iter().map(|p| norm(p)).collect());
        for p in list {
            if files.set.insert(p.clone()) {
                files.order.push_back(p);
            }
        }
        while files.order.len() > MAX_APPROVED {
            if let Some(old) = files.order.pop_front() {
                files.set.remove(&old);
            }
        }
        Approvals {
            files: Mutex::new(files),
            dirs: Mutex::new(HashSet::new()),
            file,
        }
    }

    pub fn approve_files<S: AsRef<str>>(&self, paths: &[S]) {
        if paths.is_empty() {
            return;
        }
        let snapshot = {
            let mut f = lock(&self.files);
            for p in paths {
                let n = norm(p.as_ref());
                if f.set.contains(&n) {
                    // move to the end: recently used files are kept longest
                    f.order.retain(|x| x != &n);
                } else {
                    f.set.insert(n.clone());
                }
                f.order.push_back(n);
            }
            while f.order.len() > MAX_APPROVED {
                if let Some(old) = f.order.pop_front() {
                    f.set.remove(&old);
                }
            }
            serde_json::to_string(&f.order).unwrap_or_else(|_| "[]".into())
        };
        if let Some(dir) = self.file.parent() {
            let _ = fs::create_dir_all(dir);
        }
        let _ = write_atomic(&self.file, snapshot.as_bytes(), false);
    }

    pub fn approve_file(&self, p: &str) {
        self.approve_files(&[p]);
    }

    pub fn is_file_approved(&self, p: &str) -> bool {
        lock(&self.files).set.contains(&norm(p))
    }

    pub fn approve_dir(&self, p: &str) {
        lock(&self.dirs).insert(norm(p));
    }

    pub fn is_dir_approved(&self, p: &str) -> bool {
        lock(&self.dirs).contains(&norm(p))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn remembers_across_starts() -> Result<(), Box<dyn std::error::Error>> {
        let dir = tempfile::tempdir()?;
        let store = dir.path().join("approved-paths.json");
        let doc = dir.path().join("Report.PDF").to_string_lossy().into_owned();
        Approvals::load(store.clone(), &[]).approve_file(&doc);
        let again = Approvals::load(store, &[]);
        assert!(again.is_file_approved(&doc.to_lowercase()));
        assert!(!again.is_file_approved(&dir.path().join("other.pdf").to_string_lossy()));
        Ok(())
    }

    #[test]
    fn trusts_recent_list_on_first_start() -> Result<(), Box<dyn std::error::Error>> {
        let dir = tempfile::tempdir()?;
        let doc = dir.path().join("a.pdf").to_string_lossy().into_owned();
        let a = Approvals::load(dir.path().join("none.json"), std::slice::from_ref(&doc));
        assert!(a.is_file_approved(&doc));
        Ok(())
    }

    #[test]
    fn list_is_capped() -> Result<(), Box<dyn std::error::Error>> {
        let dir = tempfile::tempdir()?;
        let a = Approvals::load(dir.path().join("ap.json"), &[]);
        let many: Vec<String> = (0..MAX_APPROVED + 10)
            .map(|i| {
                dir.path()
                    .join(format!("{i}.pdf"))
                    .to_string_lossy()
                    .into_owned()
            })
            .collect();
        a.approve_files(&many);
        assert!(!a.is_file_approved(&many[0]));
        assert!(a.is_file_approved(&many[MAX_APPROVED + 9]));
        Ok(())
    }

    #[test]
    fn folders_are_session_only() {
        let a = Approvals::load(PathBuf::from("nowhere-approved.json"), &[]);
        a.approve_dir("C:/Out/");
        assert!(a.is_dir_approved("C:/Out"));
    }
}
