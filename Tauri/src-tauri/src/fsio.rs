//! Safe file writing: write a temporary file next to the target, flush it to disk, then
//! rename it over the target. A crash, power cut or full disk never destroys the original.
use crate::error::{AppError, AppResult};
use std::fs::{self, File};
use std::io::{self, Write};
use std::path::{Path, PathBuf};
use std::thread;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

/// Quoted file name for messages.
pub fn label(p: &Path) -> String {
    format!(
        "\"{}\"",
        p.file_name()
            .map(|n| n.to_string_lossy().into_owned())
            .unwrap_or_else(|| p.to_string_lossy().into_owned())
    )
}

fn temp_name(target: &Path) -> PathBuf {
    let stamp = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let name = target
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_else(|| "file".into());
    target.with_file_name(format!(".{name}.{}.{stamp}.tmp", std::process::id()))
}

fn is_busy(e: &io::Error) -> bool {
    // Antivirus scanners and search indexers may hold a file for a moment.
    matches!(e.raw_os_error(), Some(5) | Some(32) | Some(33))
        || e.kind() == io::ErrorKind::PermissionDenied
}

/// Writes `data` to `target` atomically. With `keep_backup` the previous file is copied to `<name>.bak`.
pub fn write_atomic(target: &Path, data: &[u8], keep_backup: bool) -> AppResult<()> {
    let what = label(target);
    let tmp = temp_name(target);
    let result = (|| -> io::Result<()> {
        let mut f = File::create(&tmp)?;
        f.write_all(data)?;
        f.sync_all()?;
        drop(f);
        if fs::metadata(&tmp)?.len() != data.len() as u64 {
            return Err(io::Error::from(io::ErrorKind::StorageFull));
        }
        if keep_backup && target.exists() {
            let mut bak = target.as_os_str().to_owned();
            bak.push(".bak");
            let _ = fs::copy(target, PathBuf::from(bak));
        }
        let mut last = None;
        for i in 0..6u64 {
            match fs::rename(&tmp, target) {
                Ok(()) => return Ok(()),
                Err(e) if is_busy(&e) => {
                    last = Some(e);
                    thread::sleep(Duration::from_millis(150 * (i + 1)));
                }
                Err(e) => return Err(e),
            }
        }
        Err(last.unwrap_or_else(|| io::Error::from(io::ErrorKind::Other)))
    })();
    if let Err(e) = result {
        let _ = fs::remove_file(&tmp);
        return Err(AppError::io(&e, &what));
    }
    Ok(())
}

/// A name in `dir` that is not taken yet: `name.pdf`, `name (2).pdf`, `name (3).pdf` ...
pub fn free_name(dir: &Path, name: &str) -> PathBuf {
    let first = dir.join(name);
    if !first.exists() {
        return first;
    }
    let p = Path::new(name);
    let stem = p
        .file_stem()
        .map(|s| s.to_string_lossy().into_owned())
        .unwrap_or_default();
    let ext = p
        .extension()
        .map(|e| format!(".{}", e.to_string_lossy()))
        .unwrap_or_default();
    for n in 2..10_000 {
        let candidate = dir.join(format!("{stem} ({n}){ext}"));
        if !candidate.exists() {
            return candidate;
        }
    }
    first
}

/// Moves a file; falls back to copy + delete across drives.
pub fn move_file(from: &Path, to: &Path) -> io::Result<()> {
    if fs::rename(from, to).is_ok() {
        return Ok(());
    }
    fs::copy(from, to)?;
    fs::remove_file(from)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn writes_and_replaces_with_backup() -> Result<(), Box<dyn std::error::Error>> {
        let dir = tempfile::tempdir()?;
        let f = dir.path().join("a.json");
        write_atomic(&f, b"one", true)?;
        write_atomic(&f, b"two", true)?;
        assert_eq!(fs::read(&f)?, b"two");
        assert_eq!(fs::read(dir.path().join("a.json.bak"))?, b"one");
        // no temporary files left behind
        let left = fs::read_dir(dir.path())?.count();
        assert_eq!(left, 2);
        Ok(())
    }

    #[test]
    fn missing_folder_gives_clear_message() {
        let dir = std::env::temp_dir()
            .join("epe-no-such-folder-xyz")
            .join("x.pdf");
        let e = write_atomic(&dir, b"x", false)
            .err()
            .map(|e| e.0)
            .unwrap_or_default();
        assert!(e.contains("no longer exists"), "{e}");
    }

    #[test]
    fn free_name_counts_up() -> Result<(), Box<dyn std::error::Error>> {
        let dir = tempfile::tempdir()?;
        fs::write(dir.path().join("doc.pdf"), b"1")?;
        fs::write(dir.path().join("doc (2).pdf"), b"2")?;
        assert_eq!(
            free_name(dir.path(), "doc.pdf"),
            dir.path().join("doc (3).pdf")
        );
        Ok(())
    }

    #[test]
    fn move_file_moves() -> Result<(), Box<dyn std::error::Error>> {
        let dir = tempfile::tempdir()?;
        let a = dir.path().join("a.pdf");
        let b = dir.path().join("b.pdf");
        fs::write(&a, b"x")?;
        move_file(&a, &b)?;
        assert!(!a.exists() && b.exists());
        Ok(())
    }
}
