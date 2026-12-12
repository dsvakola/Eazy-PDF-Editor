//! Platform-neutral logic: naming printed files and taking a finished print job
//! out of the shared spool folder.

use std::fs;
use std::io;
use std::path::{Path, PathBuf};

/// Name of the printer shown in the Windows printer list.
pub const PRINTER_NAME: &str = "Eazy PDF Editor";
/// Windows' own PDF driver (present on Windows 10 and 11).
pub const DRIVER_NAME: &str = "Microsoft Print To PDF";
/// Folder under ProgramData that the printer port writes into.
pub const SPOOL_SUBDIR: &str = "EazyPDFEditor\\Print";
/// File the printer port writes each job to.
pub const SPOOL_FILE: &str = "job.pdf";

/// Local date and time used in the name of a printed file.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Stamp {
    pub year: u16,
    pub month: u16,
    pub day: u16,
    pub hour: u16,
    pub minute: u16,
    pub second: u16,
}

/// Returns a free file name such as `Printed 2026-12-12 10-30-05.pdf`,
/// adding ` (2)`, ` (3)` ... when that name is already taken.
pub fn unique_target(dir: &Path, s: Stamp) -> PathBuf {
    let base = format!(
        "Printed {:04}-{:02}-{:02} {:02}-{:02}-{:02}",
        s.year, s.month, s.day, s.hour, s.minute, s.second
    );
    let first = dir.join(format!("{base}.pdf"));
    if !first.exists() {
        return first;
    }
    (2..10_000)
        .map(|n| dir.join(format!("{base} ({n}).pdf")))
        .find(|p| !p.exists())
        .unwrap_or_else(|| dir.join(format!("{base} ({}).pdf", std::process::id())))
}

/// Size and modification time of the job file, used to see that the spooler has finished writing.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Snapshot {
    pub len: u64,
    pub modified: Option<std::time::SystemTime>,
}

pub fn snapshot(path: &Path) -> Option<Snapshot> {
    let m = fs::metadata(path).ok()?;
    if !m.is_file() {
        return None;
    }
    Some(Snapshot {
        len: m.len(),
        modified: m.modified().ok(),
    })
}

/// True when the file starts with the PDF signature.
pub fn looks_like_pdf(path: &Path) -> bool {
    use std::io::Read;
    let mut head = [0u8; 5];
    fs::File::open(path)
        .and_then(|mut f| f.read_exact(&mut head))
        .map(|_| &head == b"%PDF-")
        .unwrap_or(false)
}

/// Moves `job` to `target`. Rename first (same drive, atomic); if that is not possible,
/// copy then delete. Fails while the spooler still holds the file open.
pub fn take_job(job: &Path, target: &Path) -> io::Result<()> {
    if let Some(parent) = target.parent() {
        fs::create_dir_all(parent)?;
    }
    match fs::rename(job, target) {
        Ok(()) => Ok(()),
        Err(rename_err) => {
            if rename_err.kind() == io::ErrorKind::NotFound {
                return Err(rename_err);
            }
            fs::copy(job, target)?;
            if let Err(e) = fs::remove_file(job) {
                let _ = fs::remove_file(target);
                return Err(e);
            }
            Ok(())
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn stamp() -> Stamp {
        Stamp {
            year: 2026,
            month: 12,
            day: 12,
            hour: 9,
            minute: 5,
            second: 3,
        }
    }

    fn tmp(name: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("eazy-spool-test-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&d);
        fs::create_dir_all(&d).unwrap();
        d
    }

    #[test]
    fn names_are_unique() {
        let d = tmp("names");
        let a = unique_target(&d, stamp());
        assert_eq!(a.file_name().unwrap(), "Printed 2026-12-12 09-05-03.pdf");
        fs::write(&a, b"x").unwrap();
        let b = unique_target(&d, stamp());
        assert_eq!(
            b.file_name().unwrap(),
            "Printed 2026-12-12 09-05-03 (2).pdf"
        );
        fs::write(&b, b"x").unwrap();
        let c = unique_target(&d, stamp());
        assert_eq!(
            c.file_name().unwrap(),
            "Printed 2026-12-12 09-05-03 (3).pdf"
        );
        fs::remove_dir_all(&d).unwrap();
    }

    #[test]
    fn takes_a_finished_job() {
        let d = tmp("take");
        let job = d.join(SPOOL_FILE);
        fs::write(&job, b"%PDF-1.7\n%test\n").unwrap();
        assert!(looks_like_pdf(&job));
        let snap = snapshot(&job).unwrap();
        assert_eq!(snap.len, 15);
        let out = d.join("out").join("Printed.pdf");
        take_job(&job, &out).unwrap();
        assert!(!job.exists());
        assert!(looks_like_pdf(&out));
        assert!(snapshot(&job).is_none());
        assert!(take_job(&job, &out).is_err());
        fs::remove_dir_all(&d).unwrap();
    }

    #[test]
    fn rejects_non_pdf() {
        let d = tmp("nonpdf");
        let f = d.join("a.pdf");
        fs::write(&f, b"hello").unwrap();
        assert!(!looks_like_pdf(&f));
        assert!(!looks_like_pdf(&d.join("missing.pdf")));
        fs::remove_dir_all(&d).unwrap();
    }
}
