//! Everything the commands share.
use crate::approvals::Approvals;
use crate::store::Store;
use std::path::PathBuf;
use std::sync::{Mutex, MutexGuard, PoisonError};

pub struct Pending {
    /// The page has asked for its first files; from now on files are sent as events.
    pub page_ready: bool,
    pub files: Vec<String>,
}

pub struct AppState {
    pub store: Store,
    pub approvals: Approvals,
    pub pending: Mutex<Pending>,
    /// One printed document at a time, so the folder question is asked only once.
    pub print_lock: Mutex<()>,
    /// Where the printer helper leaves printed documents.
    pub incoming: PathBuf,
    pub documents: PathBuf,
}

pub fn lock<T>(m: &Mutex<T>) -> MutexGuard<'_, T> {
    m.lock().unwrap_or_else(PoisonError::into_inner)
}
