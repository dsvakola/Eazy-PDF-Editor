//! Files named on the command line: PDFs from Explorer (double-click, "Open with") and
//! documents printed to the "Eazy PDF Editor" printer (`--printed <file>`).
use std::path::{Path, PathBuf};

#[derive(Debug, Default, PartialEq, Eq)]
pub struct Launch {
    pub pdfs: Vec<String>,
    pub printed: Vec<String>,
}

fn is_pdf(p: &str) -> bool {
    Path::new(p)
        .extension()
        .is_some_and(|e| e.eq_ignore_ascii_case("pdf"))
}

fn same_dir(file: &Path, dir: &Path) -> bool {
    let a = file.parent().map(|p| p.to_string_lossy().to_lowercase());
    let b = dir.to_string_lossy().to_lowercase();
    a.is_some_and(|a| a.trim_end_matches(['\\', '/']) == b.trim_end_matches(['\\', '/']))
}

/// `argv` includes the program itself as the first entry.
pub fn parse(argv: &[String], cwd: &Path, incoming: &Path) -> Launch {
    let mut out = Launch::default();
    let rest = argv.get(1..).unwrap_or(&[]);
    let mut i = 0;
    while i < rest.len() {
        let a = &rest[i];
        if a == "--printed" {
            if let Some(f) = rest.get(i + 1) {
                let p = cwd.join(f);
                if is_pdf(f) && same_dir(&p, incoming) && p.is_file() {
                    out.printed.push(p.to_string_lossy().into_owned());
                }
            }
            i += 2;
            continue;
        }
        if !a.starts_with("--") && is_pdf(a) {
            let p: PathBuf = cwd.join(a);
            if p.is_file() {
                out.pdfs.push(p.to_string_lossy().into_owned());
            }
        }
        i += 1;
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    #[test]
    fn finds_pdfs_and_printed_files() -> Result<(), Box<dyn std::error::Error>> {
        let dir = tempfile::tempdir()?;
        let incoming = dir.path().join("incoming");
        fs::create_dir_all(&incoming)?;
        fs::write(dir.path().join("a.pdf"), "x")?;
        fs::write(dir.path().join("notes.txt"), "x")?;
        fs::write(incoming.join("Printed.PDF"), "x")?;
        fs::write(dir.path().join("elsewhere.pdf"), "x")?;
        let argv: Vec<String> = [
            "app.exe",
            "a.pdf",
            "notes.txt",
            "missing.pdf",
            "--flag",
            "--printed",
            incoming.join("Printed.PDF").to_str().unwrap_or_default(),
            "--printed",
            dir.path()
                .join("elsewhere.pdf")
                .to_str()
                .unwrap_or_default(),
        ]
        .iter()
        .map(|s| s.to_string())
        .collect();
        let l = parse(&argv, dir.path(), &incoming);
        assert_eq!(
            l.pdfs,
            vec![dir.path().join("a.pdf").to_string_lossy().into_owned()]
        );
        assert_eq!(
            l.printed,
            vec![incoming.join("Printed.PDF").to_string_lossy().into_owned()]
        );
        Ok(())
    }
}
