//! Pause and Cancel for running conversions, and the progress they report.
use super::CANCELLED;
use crate::error::{AppError, AppResult};
use crate::state::lock;
use serde::Serialize;
use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::Duration;
use tauri::ipc::Channel;

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Progress {
    /// 0 to 100 for the current file.
    pub percent: u8,
    pub message: String,
}

pub fn report(ch: &Channel<Progress>, percent: u8, message: impl Into<String>) {
    let _ = ch.send(Progress {
        percent: percent.min(100),
        message: message.into(),
    });
}

#[derive(Default)]
pub struct JobFlags {
    paused: AtomicBool,
    cancelled: AtomicBool,
}

impl JobFlags {
    pub fn set_paused(&self, on: bool) {
        self.paused.store(on, Ordering::SeqCst);
    }
    pub fn cancel(&self) {
        self.cancelled.store(true, Ordering::SeqCst);
    }
    pub fn is_cancelled(&self) -> bool {
        self.cancelled.load(Ordering::SeqCst)
    }
    pub fn is_paused(&self) -> bool {
        self.paused.load(Ordering::SeqCst)
    }

    /// Waits here while the job is paused; fails once it is cancelled.
    pub fn checkpoint(&self) -> AppResult<()> {
        while self.is_paused() && !self.is_cancelled() {
            thread::sleep(Duration::from_millis(100));
        }
        if self.is_cancelled() {
            Err(AppError::msg(CANCELLED))
        } else {
            Ok(())
        }
    }
}

/// The running jobs, by the number the window gave them.
#[derive(Default)]
pub struct Jobs(Mutex<HashMap<u32, Arc<JobFlags>>>);

impl Jobs {
    /// The flags of a job; a new job starts running (not paused, not cancelled).
    pub fn flags(&self, job: u32) -> Arc<JobFlags> {
        let mut map = lock(&self.0);
        if map.len() > 256 {
            // Jobs the window never ended (for example after a reload).
            map.retain(|_, f| Arc::strong_count(f) > 1);
        }
        map.entry(job).or_default().clone()
    }

    pub fn end(&self, job: u32) {
        lock(&self.0).remove(&job);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::Instant;

    #[test]
    fn pause_waits_and_cancel_stops() {
        let jobs = Jobs::default();
        let f = jobs.flags(7);
        assert!(f.checkpoint().is_ok());
        f.set_paused(true);
        let g = jobs.flags(7);
        let t = thread::spawn(move || {
            thread::sleep(Duration::from_millis(250));
            g.set_paused(false);
        });
        let start = Instant::now();
        assert!(f.checkpoint().is_ok());
        assert!(start.elapsed() >= Duration::from_millis(200));
        let _ = t.join();
        jobs.flags(7).cancel();
        assert_eq!(f.checkpoint(), Err(AppError::msg(CANCELLED)));
        jobs.end(7);
        assert!(jobs.flags(7).checkpoint().is_ok(), "a new job starts fresh");
    }
}
