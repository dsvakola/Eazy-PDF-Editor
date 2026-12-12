//! First start after the update: bring the user's settings, recent files, notes and
//! signatures over from the earlier version's folder (%APPDATA%\Eazy PDF Editor).
use std::fs;
use std::path::Path;

const FILES: [&str; 8] = [
    "settings.json",
    "recent.json",
    "lastpages.json",
    "annots.json",
    "signatures.json",
    "window.json",
    "printer.json",
    "approved-paths.json",
];
const MARKER: &str = ".migrated-from-2x";

/// Copies the earlier files that do not exist yet in `new_dir`. Runs once; returns how many were copied.
pub fn migrate(old_dir: &Path, new_dir: &Path) -> usize {
    let marker = new_dir.join(MARKER);
    if marker.exists() {
        return 0;
    }
    let _ = fs::create_dir_all(new_dir);
    let mut copied = 0;
    if old_dir.is_dir() {
        for name in FILES {
            let from = old_dir.join(name);
            let to = new_dir.join(name);
            if from.is_file() && !to.exists() && fs::copy(&from, &to).is_ok() {
                copied += 1;
            }
        }
    }
    let _ = fs::write(&marker, format!("copied {copied} file(s)\n"));
    copied
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn copies_once_and_keeps_new_files() -> Result<(), Box<dyn std::error::Error>> {
        let old = tempfile::tempdir()?;
        let new = tempfile::tempdir()?;
        fs::write(old.path().join("settings.json"), r#"{"theme":"dark"}"#)?;
        fs::write(old.path().join("recent.json"), r#"{"list":[]}"#)?;
        fs::write(old.path().join("Cookies"), "x")?;
        fs::write(new.path().join("recent.json"), r#"{"list":["new"]}"#)?;
        assert_eq!(migrate(old.path(), new.path()), 1);
        assert_eq!(
            fs::read_to_string(new.path().join("settings.json"))?,
            r#"{"theme":"dark"}"#
        );
        assert_eq!(
            fs::read_to_string(new.path().join("recent.json"))?,
            r#"{"list":["new"]}"#
        );
        assert!(!new.path().join("Cookies").exists());
        // second start: nothing happens even if the old files change
        fs::write(old.path().join("signatures.json"), "{}")?;
        assert_eq!(migrate(old.path(), new.path()), 0);
        Ok(())
    }

    #[test]
    fn no_old_folder_is_fine() -> Result<(), Box<dyn std::error::Error>> {
        let new = tempfile::tempdir()?;
        assert_eq!(migrate(&new.path().join("missing"), new.path()), 0);
        assert!(new.path().join(MARKER).exists());
        Ok(())
    }
}
