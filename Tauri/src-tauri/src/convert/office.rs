//! Word, Excel and PowerPoint to PDF through Microsoft Office (COM automation).
//!
//! Office runs hidden on its own thread. Macros are switched off, no prompt can appear
//! (a dummy password makes a protected file fail at once instead of showing an invisible
//! password box), and the file is opened read-only. A watchdog ends the Office process that
//! this conversion started when the user cancels or when Office stops responding; an Office
//! that the user already had open is never closed.
use super::jobs::{JobFlags, Progress, report};
use super::variant::{ComError, Disp, Var};
use super::{
    CANCELLED, ExcelFit, OfficeApp, OfficeOptions, PASSWORD_PROTECTED, TempFile, file_label,
    read_pdf,
};
use crate::error::{AppError, AppResult};
use crate::state::lock;
use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::sync::mpsc::{self, RecvTimeoutError};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant};
use tauri::ipc::Channel;
use windows::Win32::Foundation::CloseHandle;
use windows::Win32::System::Com::{
    CLSCTX_LOCAL_SERVER, CLSIDFromProgID, COINIT_APARTMENTTHREADED, COINIT_DISABLE_OLE1DDE,
    CoCreateInstance, CoInitializeEx, CoUninitialize, IDispatch,
};
use windows::Win32::System::Diagnostics::ToolHelp::{
    CreateToolhelp32Snapshot, PROCESSENTRY32W, Process32FirstW, Process32NextW, TH32CS_SNAPPROCESS,
};
use windows::Win32::System::Threading::{OpenProcess, PROCESS_TERMINATE, TerminateProcess};
use windows::core::HSTRING;

/// Time Office may take for one file (time spent paused is not counted).
const TIME_LIMIT: Duration = Duration::from_secs(240);
/// Given to every password box: protected files fail at once with a clear message.
const DUMMY_PASSWORD: &str = "\u{1}eazy\u{1}";
/// msoAutomationSecurityForceDisable: no macros run while converting.
const MACROS_OFF: i32 = 3;

/// Runs `f` on a new thread with COM set up for Office (single-threaded apartment).
fn on_sta_thread<T: Send + 'static>(
    f: impl FnOnce() -> T + Send + 'static,
) -> thread::JoinHandle<Option<T>> {
    thread::spawn(move || {
        // SAFETY: COM is initialised once on this new thread and uninitialised at its end,
        // after every COM object made by `f` has been dropped.
        let hr = unsafe { CoInitializeEx(None, COINIT_APARTMENTTHREADED | COINIT_DISABLE_OLE1DDE) };
        if hr.is_err() {
            return None;
        }
        let r = f();
        unsafe { CoUninitialize() };
        Some(r)
    })
}

pub fn is_installed(app: OfficeApp) -> bool {
    on_sta_thread(move || {
        // SAFETY: reads the registration of the program id.
        unsafe { CLSIDFromProgID(&HSTRING::from(app.prog_id())) }.is_ok()
    })
    .join()
    .ok()
    .flatten()
    .unwrap_or(false)
}

/// Process ids of every running copy of `exe`.
fn process_ids(exe: &str) -> HashSet<u32> {
    let mut ids = HashSet::new();
    // SAFETY: a process snapshot walked with a correctly sized entry, then closed.
    unsafe {
        let Ok(snap) = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0) else {
            return ids;
        };
        let mut e = PROCESSENTRY32W {
            dwSize: std::mem::size_of::<PROCESSENTRY32W>() as u32,
            ..Default::default()
        };
        let mut more = Process32FirstW(snap, &mut e).is_ok();
        while more {
            let len = e
                .szExeFile
                .iter()
                .position(|&c| c == 0)
                .unwrap_or(e.szExeFile.len());
            if String::from_utf16_lossy(&e.szExeFile[..len]).eq_ignore_ascii_case(exe) {
                ids.insert(e.th32ProcessID);
            }
            more = Process32NextW(snap, &mut e).is_ok();
        }
        let _ = CloseHandle(snap);
    }
    ids
}

fn kill(pid: u32) {
    // SAFETY: ends one process this conversion started; the handle is closed.
    unsafe {
        if let Ok(h) = OpenProcess(PROCESS_TERMINATE, false, pid) {
            let _ = TerminateProcess(h, 1);
            let _ = CloseHandle(h);
        }
    }
}

/// Office handles some file names badly (very long paths; brackets in Excel): such a file
/// is converted from a short temporary copy.
fn needs_copy(p: &Path) -> bool {
    let name = p
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_default();
    p.as_os_str().len() > 200 || name.contains('[') || name.contains(']')
}

/// The open program and document; closed (and the program quit, if we started it) on drop.
struct Session {
    app: OfficeApp,
    office: Disp,
    owned: bool,
    doc: Option<Disp>,
}

impl Drop for Session {
    fn drop(&mut self) {
        if let Some(doc) = self.doc.take() {
            let _ = match self.app {
                OfficeApp::Word => doc.call("Close", vec![Var::int(0)]),
                OfficeApp::Excel => doc.call("Close", vec![Var::bool(false)]),
                OfficeApp::PowerPoint => doc.call("Close", Vec::new()),
            };
        }
        if self.owned {
            let _ = match self.app {
                OfficeApp::Word => self.office.call("Quit", vec![Var::int(0)]),
                _ => self.office.call("Quit", Vec::new()),
            };
        }
    }
}

struct Work {
    app: OfficeApp,
    input: PathBuf,
    out: PathBuf,
    options: OfficeOptions,
    flags: Arc<JobFlags>,
    ch: Channel<Progress>,
    pid: Arc<Mutex<Option<u32>>>,
    label: String,
}

impl Work {
    fn check(&self) -> Result<(), ComError> {
        self.flags
            .checkpoint()
            .map_err(|e| ComError::new(windows::core::HRESULT(0), e.0))
    }

    fn start(&self) -> Result<Session, ComError> {
        report(&self.ch, 5, format!("Starting {}…", self.app.name()));
        let before = process_ids(self.app.exe());
        // SAFETY: COM is initialised on this thread; the object is used only here.
        let obj: IDispatch = unsafe {
            let clsid = CLSIDFromProgID(&HSTRING::from(self.app.prog_id()))?;
            CoCreateInstance(&clsid, None, CLSCTX_LOCAL_SERVER)?
        };
        let ours = process_ids(self.app.exe())
            .difference(&before)
            .next()
            .copied();
        *lock(&self.pid) = ours;
        Ok(Session {
            app: self.app,
            office: Disp(obj),
            owned: ours.is_some(),
            doc: None,
        })
    }

    /// Converts the file; the open session is returned so Office closes after the result
    /// has been passed on.
    fn run(&self) -> Result<Session, ComError> {
        self.check()?;
        let mut s = self.start()?;
        self.check()?;
        let input = self.input.to_string_lossy().into_owned();
        let out = self.out.to_string_lossy().into_owned();
        let o = s.office.clone();
        match self.app {
            OfficeApp::Word => {
                let _ = o.put("Visible", Var::bool(false));
                let _ = o.put("DisplayAlerts", Var::int(0));
                let _ = o.put("AutomationSecurity", Var::int(MACROS_OFF));
                report(&self.ch, 20, format!("Opening {}…", self.label));
                let doc = o
                    .obj("Documents")?
                    .call(
                        "Open",
                        vec![
                            Var::str(&input),         // FileName
                            Var::bool(false),         // ConfirmConversions
                            Var::bool(true),          // ReadOnly
                            Var::bool(false),         // AddToRecentFiles
                            Var::str(DUMMY_PASSWORD), // PasswordDocument
                            Var::str(DUMMY_PASSWORD), // PasswordTemplate
                            Var::bool(false),         // Revert
                            Var::missing(),           // WritePasswordDocument
                            Var::missing(),           // WritePasswordTemplate
                            Var::missing(),           // Format
                            Var::missing(),           // Encoding
                            Var::missing(),           // Visible
                            Var::bool(false),         // OpenAndRepair
                            Var::missing(),           // DocumentDirection
                            Var::bool(true),          // NoEncodingDialog
                        ],
                    )?
                    .into_disp()
                    .ok_or_else(|| {
                        ComError::new(windows::core::HRESULT(0), "Word could not open the file.")
                    })?;
                s.doc = Some(doc.clone());
                self.check()?;
                report(&self.ch, 55, "Saving as PDF…");
                doc.call(
                    "ExportAsFixedFormat",
                    vec![
                        Var::str(&out),   // OutputFileName
                        Var::int(17),     // wdExportFormatPDF
                        Var::bool(false), // OpenAfterExport
                        Var::int(0),      // wdExportOptimizeForPrint
                        Var::int(0),      // wdExportAllDocument
                        Var::int(1),      // From
                        Var::int(1),      // To
                        Var::int(0),      // wdExportDocumentContent
                        Var::bool(true),  // IncludeDocProps
                        Var::bool(true),  // KeepIRM
                        Var::int(1),      // wdExportCreateHeadingBookmarks
                        Var::bool(true),  // DocStructureTags
                        Var::bool(true),  // BitmapMissingFonts
                        Var::bool(false), // UseISO19005_1
                    ],
                )?;
            }
            OfficeApp::Excel => {
                let _ = o.put("Visible", Var::bool(false));
                let _ = o.put("DisplayAlerts", Var::bool(false));
                let _ = o.put("AutomationSecurity", Var::int(MACROS_OFF));
                let _ = o.put("AskToUpdateLinks", Var::bool(false));
                let _ = o.put("EnableEvents", Var::bool(false));
                let _ = o.put("ScreenUpdating", Var::bool(false));
                report(&self.ch, 20, format!("Opening {}…", self.label));
                let wb = o
                    .obj("Workbooks")?
                    .call(
                        "Open",
                        vec![
                            Var::str(&input),         // Filename
                            Var::int(0),              // UpdateLinks: never
                            Var::bool(true),          // ReadOnly
                            Var::missing(),           // Format
                            Var::str(DUMMY_PASSWORD), // Password
                            Var::str(DUMMY_PASSWORD), // WriteResPassword
                            Var::bool(true),          // IgnoreReadOnlyRecommended
                            Var::missing(),           // Origin
                            Var::missing(),           // Delimiter
                            Var::bool(false),         // Editable
                            Var::bool(false),         // Notify
                            Var::missing(),           // Converter
                            Var::bool(false),         // AddToMru
                        ],
                    )?
                    .into_disp()
                    .ok_or_else(|| {
                        ComError::new(windows::core::HRESULT(0), "Excel could not open the file.")
                    })?;
                s.doc = Some(wb.clone());
                self.check()?;
                report(&self.ch, 35, "Fitting the sheets to the page…");
                let sheets = wb.obj("Worksheets")?;
                let count = sheets.get("Count")?.as_i32().unwrap_or(0);
                let last = if self.options.first_sheet_only() {
                    count.min(1)
                } else {
                    count
                };
                // Page setup is much faster while Excel does not talk to the printer.
                let _ = o.put("PrintCommunication", Var::bool(false));
                for i in 1..=last {
                    self.check()?;
                    if let Ok(ps) = sheets.item(i).and_then(|ws| ws.obj("PageSetup")) {
                        self.page_setup(&ps);
                    }
                    let pct = 35 + (20 * i / last.max(1)) as u8;
                    report(
                        &self.ch,
                        pct,
                        format!("Fitting sheet {i} of {last} to the page…"),
                    );
                }
                let _ = o.put("PrintCommunication", Var::bool(true));
                self.check()?;
                report(&self.ch, 60, "Saving as PDF…");
                let target = if self.options.first_sheet_only() {
                    sheets.item(1)?
                } else {
                    wb
                };
                target.call(
                    "ExportAsFixedFormat",
                    vec![
                        Var::int(0),      // xlTypePDF
                        Var::str(&out),   // Filename
                        Var::int(0),      // xlQualityStandard
                        Var::bool(true),  // IncludeDocProperties
                        Var::bool(false), // IgnorePrintAreas
                    ],
                )?;
            }
            OfficeApp::PowerPoint => {
                // PowerPoint does not allow hiding its main window; the presentation itself
                // opens without a window.
                let _ = o.put("DisplayAlerts", Var::int(1));
                let _ = o.put("AutomationSecurity", Var::int(MACROS_OFF));
                report(&self.ch, 20, format!("Opening {}…", self.label));
                let legacy = matches!(
                    self.input
                        .extension()
                        .map(|e| e.to_string_lossy().to_ascii_lowercase())
                        .as_deref(),
                    Some("ppt") | Some("pps")
                );
                // "file::password::" opens without a password box (old .ppt/.pps files only:
                // protected .pptx files are recognised before Office starts).
                let name = if legacy {
                    format!("{input}::{DUMMY_PASSWORD}::")
                } else {
                    input
                };
                let pres = o
                    .obj("Presentations")?
                    .call(
                        "Open",
                        vec![
                            Var::str(&name), // FileName
                            Var::int(-1),    // ReadOnly: msoTrue
                            Var::int(0),     // Untitled: msoFalse
                            Var::int(0),     // WithWindow: msoFalse
                        ],
                    )?
                    .into_disp()
                    .ok_or_else(|| {
                        ComError::new(
                            windows::core::HRESULT(0),
                            "PowerPoint could not open the file.",
                        )
                    })?;
                s.doc = Some(pres.clone());
                self.check()?;
                report(&self.ch, 55, "Saving as PDF…");
                pres.call("SaveAs", vec![Var::str(&out), Var::int(32)])?; // ppSaveAsPDF
            }
        }
        Ok(s)
    }

    /// Creator Studio options: fit, orientation and gridlines. A sheet that refuses a
    /// setting (for example a protected sheet) keeps its own.
    fn page_setup(&self, ps: &Disp) {
        match self.options.fit() {
            ExcelFit::Width => {
                let _ = ps.put("Zoom", Var::bool(false));
                let _ = ps.put("FitToPagesWide", Var::int(1));
                let _ = ps.put("FitToPagesTall", Var::bool(false));
                let _ = ps.put("Orientation", Var::int(2)); // xlLandscape
            }
            ExcelFit::Page => {
                let _ = ps.put("Zoom", Var::bool(false));
                let _ = ps.put("FitToPagesWide", Var::int(1));
                let _ = ps.put("FitToPagesTall", Var::int(1));
            }
            ExcelFit::Actual => {
                let _ = ps.put("Zoom", Var::int(100));
            }
        }
        let _ = ps.put("PrintGridlines", Var::bool(self.options.gridlines()));
    }
}

/// A message the user can act on.
fn explain(app: OfficeApp, label: &str, e: &ComError) -> String {
    let text = e.text.trim();
    if text == CANCELLED {
        return CANCELLED.into();
    }
    if text.to_lowercase().contains("password") {
        return format!("{label} {PASSWORD_PROTECTED}");
    }
    if text.is_empty() {
        format!(
            "{} could not convert {label} (error 0x{:08X}).",
            app.name(),
            e.code.0
        )
    } else {
        format!("{} could not convert {label}: {text}", app.name())
    }
}

/// Converts `src` with Office; blocks until done, cancelled or timed out.
pub fn convert(
    app: OfficeApp,
    src: &Path,
    options: &OfficeOptions,
    flags: &Arc<JobFlags>,
    ch: &Channel<Progress>,
) -> AppResult<Vec<u8>> {
    flags.checkpoint()?;
    let label = file_label(src);
    let ext = src
        .extension()
        .map(|e| e.to_string_lossy().to_ascii_lowercase())
        .unwrap_or_default();
    let copy = if needs_copy(src) {
        let t = TempFile::new(&ext);
        std::fs::copy(src, &t.0).map_err(|e| AppError::io(&e, &label))?;
        Some(t)
    } else {
        None
    };
    let out = TempFile::new("pdf");
    let pid = Arc::new(Mutex::new(None));
    let work = Work {
        app,
        input: copy
            .as_ref()
            .map_or_else(|| src.to_path_buf(), |t| t.0.clone()),
        out: out.0.clone(),
        options: options.clone(),
        flags: flags.clone(),
        ch: ch.clone(),
        pid: pid.clone(),
        label: label.clone(),
    };
    let (tx, rx) = mpsc::channel();
    let worker = on_sta_thread(move || match work.run() {
        Ok(session) => {
            let _ = tx.send(Ok(()));
            drop(session);
        }
        Err(e) => {
            let _ = tx.send(Err(e));
        }
    });

    let stop = |why: String| -> AppResult<Vec<u8>> {
        if let Some(p) = *lock(&pid) {
            kill(p);
        }
        Err(AppError::msg(why))
    };
    let mut active = Duration::ZERO;
    let mut tick = Instant::now();
    let result = loop {
        match rx.recv_timeout(Duration::from_millis(150)) {
            Ok(r) => break r,
            Err(RecvTimeoutError::Disconnected) => {
                return Err(AppError::msg(format!(
                    "{} could not be started for {label}.",
                    app.name()
                )));
            }
            Err(RecvTimeoutError::Timeout) => {}
        }
        if flags.is_cancelled() {
            // The worker thread ends by itself once Office is gone.
            return stop(CANCELLED.into());
        }
        if !flags.is_paused() {
            active += tick.elapsed();
        }
        tick = Instant::now();
        if active > TIME_LIMIT {
            return stop(format!(
                "{} did not finish converting {label} in time and was closed. Open the file in {} to check it, then try again.",
                app.name(),
                app.name()
            ));
        }
    };
    // Office may still be closing: make sure it does not stay behind, hidden.
    thread::spawn(move || {
        let start = Instant::now();
        while !worker.is_finished() && start.elapsed() < Duration::from_secs(20) {
            thread::sleep(Duration::from_millis(200));
        }
        if !worker.is_finished()
            && let Some(p) = *lock(&pid)
        {
            kill(p);
        }
    });
    result.map_err(|e| AppError::msg(explain(app, &label, &e)))?;
    report(ch, 92, "Reading the PDF…");
    let bytes = read_pdf(&out.0, app.name())?;
    drop(copy);
    report(ch, 100, "Done");
    Ok(bytes)
}
