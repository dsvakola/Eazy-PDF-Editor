//! Converting documents to PDF.
//!
//! * Word, Excel and PowerPoint files are converted by Microsoft Office itself, driven through
//!   COM on a background thread (Windows only, see `office.rs`). A watchdog ends the hidden
//!   Office process when the conversion is cancelled or takes too long.
//! * Every other text format (and Office files on a computer without Office) is turned into an
//!   HTML page by the window; `print.rs` prints that page to PDF in a hidden, offline window.
//!
//! Both report progress through a channel and obey Pause and Cancel (`convert_control`).
mod jobs;
#[cfg(windows)]
mod office;
mod print;
#[cfg(windows)]
mod variant;

pub use jobs::{Jobs, Progress};
pub use print::{PAGE_SCHEME, Pages, serve_page};

use crate::error::{AppError, AppResult};
use crate::state::AppState;
use serde::Deserialize;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{SystemTime, UNIX_EPOCH};
use tauri::ipc::{Channel, Response};
use tauri::{AppHandle, State};

pub const CANCELLED: &str = "Conversion cancelled.";
pub const PASSWORD_PROTECTED: &str = "is protected with a password. Open it in Microsoft Office, remove the password (File > Info > Protect), save it, and convert it again.";

/// The Office program that converts a file, decided by its extension.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum OfficeApp {
    Word,
    Excel,
    PowerPoint,
}

impl OfficeApp {
    pub fn for_path(p: &Path) -> Option<Self> {
        let ext = p.extension()?.to_string_lossy().to_ascii_lowercase();
        Self::for_ext(&ext)
    }

    pub fn for_ext(ext: &str) -> Option<Self> {
        match ext {
            "docx" | "doc" | "dotx" | "dot" | "rtf" | "docm" => Some(Self::Word),
            "xlsx" | "xls" | "xlsm" | "xlsb" => Some(Self::Excel),
            "pptx" | "ppt" | "ppsx" | "pps" | "pptm" => Some(Self::PowerPoint),
            _ => None,
        }
    }

    pub fn name(self) -> &'static str {
        match self {
            Self::Word => "Microsoft Word",
            Self::Excel => "Microsoft Excel",
            Self::PowerPoint => "Microsoft PowerPoint",
        }
    }

    #[cfg_attr(not(windows), allow(dead_code))]
    pub fn prog_id(self) -> &'static str {
        match self {
            Self::Word => "Word.Application",
            Self::Excel => "Excel.Application",
            Self::PowerPoint => "PowerPoint.Application",
        }
    }

    #[cfg_attr(not(windows), allow(dead_code))]
    pub fn exe(self) -> &'static str {
        match self {
            Self::Word => "WINWORD.EXE",
            Self::Excel => "EXCEL.EXE",
            Self::PowerPoint => "POWERPNT.EXE",
        }
    }
}

/// Creator Studio options for spreadsheets.
#[derive(Clone, Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct OfficeOptions {
    /// "all" or "first".
    pub excel_sheets: Option<String>,
    pub excel_gridlines: Option<bool>,
    /// "fit-width", "fit-page" or "actual".
    pub excel_fit: Option<String>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(windows), allow(dead_code))]
pub enum ExcelFit {
    Width,
    Page,
    Actual,
}

#[cfg_attr(not(windows), allow(dead_code))]
impl OfficeOptions {
    pub fn first_sheet_only(&self) -> bool {
        self.excel_sheets.as_deref() == Some("first")
    }
    pub fn gridlines(&self) -> bool {
        self.excel_gridlines != Some(false)
    }
    pub fn fit(&self) -> ExcelFit {
        match self.excel_fit.as_deref() {
            Some("fit-page") => ExcelFit::Page,
            Some("actual") => ExcelFit::Actual,
            _ => ExcelFit::Width,
        }
    }
}

/// A file in the temporary folder that is deleted when this value goes out of scope.
pub struct TempFile(pub PathBuf);

impl TempFile {
    pub fn new(ext: &str) -> Self {
        static COUNTER: AtomicU64 = AtomicU64::new(0);
        let stamp = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0);
        let n = COUNTER.fetch_add(1, Ordering::Relaxed);
        TempFile(std::env::temp_dir().join(format!(
            "eazy_conv_{}_{stamp}_{n}.{ext}",
            std::process::id()
        )))
    }
}

impl Drop for TempFile {
    fn drop(&mut self) {
        let _ = fs::remove_file(&self.0);
    }
}

/// Reads the PDF a converter wrote; an empty or missing file is an error.
pub fn read_pdf(p: &Path, who: &str) -> AppResult<Vec<u8>> {
    let bytes = fs::read(p).map_err(|_| AppError::msg(format!("{who} did not produce a PDF.")))?;
    if bytes.len() < 8 || !bytes.starts_with(b"%PDF") {
        return Err(AppError::msg(format!("{who} did not produce a valid PDF.")));
    }
    Ok(bytes)
}

/// OOXML files (docx, xlsx, pptx...) are ZIP archives. A password-protected one is an OLE
/// compound file instead: it is recognised here, so no hidden password box can ever appear.
pub fn is_encrypted_ooxml(p: &Path) -> bool {
    let ext = p
        .extension()
        .map(|e| e.to_string_lossy().to_ascii_lowercase())
        .unwrap_or_default();
    if !ext.ends_with('x') && !ext.ends_with('m') {
        return false;
    }
    let mut head = [0u8; 8];
    match fs::File::open(p).and_then(|mut f| std::io::Read::read_exact(&mut f, &mut head)) {
        Ok(()) => head == [0xD0, 0xCF, 0x11, 0xE0, 0xA1, 0xB1, 0x1A, 0xE1],
        Err(_) => false,
    }
}

pub fn file_label(p: &Path) -> String {
    crate::fsio::label(p)
}

fn require_file(state: &AppState, p: &str) -> AppResult<()> {
    if state.approvals.is_file_approved(p) {
        Ok(())
    } else {
        Err(AppError::msg(
            "This file was not selected by you in this application, so it cannot be used. Please choose it again with Open.",
        ))
    }
}

fn joined<T>(r: Result<AppResult<T>, tauri::Error>) -> AppResult<T> {
    r.map_err(|e| AppError::msg(format!("The conversion stopped unexpectedly: {e}")))?
}

// ---------- commands ----------

/// Is Microsoft Office able to convert this kind of file on this computer?
#[tauri::command]
pub async fn office_available(ext: String) -> bool {
    let Some(app) = OfficeApp::for_ext(&ext.to_ascii_lowercase()) else {
        return false;
    };
    #[cfg(windows)]
    {
        tauri::async_runtime::spawn_blocking(move || office::is_installed(app))
            .await
            .unwrap_or(false)
    }
    #[cfg(not(windows))]
    {
        let _ = app;
        false
    }
}

/// Converts a Word, Excel or PowerPoint file with Microsoft Office.
#[tauri::command]
pub async fn convert_office(
    state: State<'_, AppState>,
    jobs: State<'_, Jobs>,
    path: String,
    options: OfficeOptions,
    job: u32,
    on_progress: Channel<Progress>,
) -> AppResult<Response> {
    require_file(&state, &path)?;
    let src = PathBuf::from(&path);
    let app = OfficeApp::for_path(&src)
        .ok_or_else(|| AppError::msg("Microsoft Office cannot convert this kind of file."))?;
    if is_encrypted_ooxml(&src) {
        return Err(AppError::msg(format!(
            "{} {PASSWORD_PROTECTED}",
            file_label(&src)
        )));
    }
    let flags = jobs.flags(job);
    #[cfg(windows)]
    {
        let r = tauri::async_runtime::spawn_blocking(move || {
            office::convert(app, &src, &options, &flags, &on_progress)
        })
        .await;
        Ok(Response::new(joined(r)?))
    }
    #[cfg(not(windows))]
    {
        let _ = (options, flags, on_progress, joined::<()>);
        Err(AppError::msg(format!(
            "{} is needed to convert this file, and it is only available on Windows.",
            app.name()
        )))
    }
}

/// Prints an HTML page made by the window to PDF in a hidden, offline window.
#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn html_to_pdf(
    app: AppHandle,
    jobs: State<'_, Jobs>,
    pages: State<'_, Pages>,
    html: String,
    landscape: bool,
    job: u32,
    on_progress: Channel<Progress>,
) -> AppResult<Response> {
    let flags = jobs.flags(job);
    let pages = pages.inner().clone();
    let r = tauri::async_runtime::spawn_blocking(move || {
        print::html_to_pdf(&app, &pages, html, landscape, &flags, &on_progress)
    })
    .await;
    Ok(Response::new(joined(r)?))
}

/// Pause, resume, cancel or end a conversion job.
#[tauri::command]
pub fn convert_control(jobs: State<'_, Jobs>, job: u32, action: String) -> AppResult<()> {
    match action.as_str() {
        "pause" => jobs.flags(job).set_paused(true),
        "resume" => jobs.flags(job).set_paused(false),
        "cancel" => jobs.flags(job).cancel(),
        "end" => jobs.end(job),
        _ => return Err(AppError::msg("Unknown conversion action.")),
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn office_app_by_extension() {
        assert_eq!(
            OfficeApp::for_path(Path::new("C:/a/Report.DOCX")),
            Some(OfficeApp::Word)
        );
        assert_eq!(OfficeApp::for_ext("xls"), Some(OfficeApp::Excel));
        assert_eq!(OfficeApp::for_ext("ppsx"), Some(OfficeApp::PowerPoint));
        assert_eq!(OfficeApp::for_ext("md"), None);
        assert_eq!(OfficeApp::for_path(Path::new("noext")), None);
    }

    #[test]
    fn excel_options_have_safe_defaults() {
        let o: OfficeOptions = serde_json::from_str("{}").unwrap_or_default();
        assert!(!o.first_sheet_only());
        assert!(o.gridlines());
        assert_eq!(o.fit(), ExcelFit::Width);
        let o: OfficeOptions = serde_json::from_str(
            r#"{"excelSheets":"first","excelGridlines":false,"excelFit":"fit-page"}"#,
        )
        .unwrap_or_default();
        assert!(o.first_sheet_only());
        assert!(!o.gridlines());
        assert_eq!(o.fit(), ExcelFit::Page);
    }

    #[test]
    fn recognises_password_protected_office_files() -> Result<(), Box<dyn std::error::Error>> {
        let dir = tempfile::tempdir()?;
        let locked = dir.path().join("locked.docx");
        fs::write(
            &locked,
            [0xD0, 0xCF, 0x11, 0xE0, 0xA1, 0xB1, 0x1A, 0xE1, 0, 0, 0],
        )?;
        let plain = dir.path().join("plain.xlsx");
        fs::write(&plain, b"PK\x03\x04rest of a zip")?;
        let legacy = dir.path().join("old.doc");
        fs::write(&legacy, [0xD0, 0xCF, 0x11, 0xE0, 0xA1, 0xB1, 0x1A, 0xE1])?;
        let tiny = dir.path().join("tiny.pptx");
        fs::write(&tiny, b"PK")?;
        assert!(is_encrypted_ooxml(&locked));
        assert!(!is_encrypted_ooxml(&plain));
        assert!(!is_encrypted_ooxml(&legacy), "old formats are always OLE");
        assert!(!is_encrypted_ooxml(&tiny));
        Ok(())
    }

    #[test]
    fn temp_files_are_removed_and_pdfs_checked() -> Result<(), Box<dyn std::error::Error>> {
        let kept;
        {
            let t = TempFile::new("pdf");
            kept = t.0.clone();
            fs::write(&t.0, b"%PDF-1.7\n%%EOF")?;
            assert!(read_pdf(&t.0, "Word").is_ok());
            fs::write(&t.0, b"<html>")?;
            assert!(read_pdf(&t.0, "Word").is_err());
        }
        assert!(!kept.exists());
        assert!(read_pdf(&kept, "Word").is_err());
        assert_ne!(TempFile::new("pdf").0, TempFile::new("pdf").0);
        Ok(())
    }
}
