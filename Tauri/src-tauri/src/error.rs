//! One error type for every command: a message the user can read.
use serde::{Serialize, Serializer};
use std::fmt;
use std::io;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AppError(pub String);

pub type AppResult<T> = Result<T, AppError>;

impl AppError {
    pub fn msg(text: impl Into<String>) -> Self {
        AppError(text.into())
    }

    /// An input/output error explained in plain words; `what` names the file, e.g. `"report.pdf"`.
    pub fn io(e: &io::Error, what: &str) -> Self {
        AppError(friendly_io(e, what))
    }
}

impl fmt::Display for AppError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.0)
    }
}

impl std::error::Error for AppError {}

impl Serialize for AppError {
    fn serialize<S: Serializer>(&self, s: S) -> Result<S::Ok, S::Error> {
        s.serialize_str(&self.0)
    }
}

impl From<tauri::Error> for AppError {
    fn from(e: tauri::Error) -> Self {
        AppError(format!("The window could not do this: {e}"))
    }
}

impl From<serde_json::Error> for AppError {
    fn from(e: serde_json::Error) -> Self {
        AppError(format!("The data could not be read: {e}"))
    }
}

/// Windows error codes that need their own wording.
const ERROR_ACCESS_DENIED: i32 = 5;
const ERROR_SHARING_VIOLATION: i32 = 32;
const ERROR_LOCK_VIOLATION: i32 = 33;
const ERROR_HANDLE_DISK_FULL: i32 = 39;
const ERROR_DISK_FULL: i32 = 112;
const ERROR_WRITE_PROTECT: i32 = 19;

pub fn friendly_io(e: &io::Error, what: &str) -> String {
    match e.raw_os_error() {
        Some(ERROR_SHARING_VIOLATION) | Some(ERROR_LOCK_VIOLATION) => {
            return format!("{what} is open in another program. Close it there and try again.");
        }
        Some(ERROR_DISK_FULL) | Some(ERROR_HANDLE_DISK_FULL) => {
            return "The disk is full. Free some space and try again. Your original file was not changed.".into();
        }
        Some(ERROR_WRITE_PROTECT) => return format!("{what} is on a write-protected disk."),
        Some(ERROR_ACCESS_DENIED) => {
            return format!("{what} is read-only or you do not have permission to change it.");
        }
        _ => {}
    }
    match e.kind() {
        io::ErrorKind::NotFound => format!("{what} or its folder no longer exists."),
        io::ErrorKind::PermissionDenied | io::ErrorKind::ReadOnlyFilesystem => {
            format!("{what} is read-only or you do not have permission to change it.")
        }
        io::ErrorKind::StorageFull => {
            "The disk is full. Free some space and try again. Your original file was not changed."
                .into()
        }
        _ => format!("Could not use {what}: {e}"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn serializes_as_plain_text() {
        let s = serde_json::to_string(&AppError::msg("Oops")).unwrap_or_default();
        assert_eq!(s, "\"Oops\"");
    }

    #[test]
    fn explains_missing_file() {
        let e = io::Error::from(io::ErrorKind::NotFound);
        assert!(friendly_io(&e, "\"a.pdf\"").contains("no longer exists"));
    }
}
