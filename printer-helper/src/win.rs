//! Windows side: printer installation through the spooler API and the job watcher.

use crate::spool::{self, Snapshot, Stamp};
use std::fs;
use std::io::Write;
use std::os::windows::ffi::OsStrExt;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::time::Duration;

use windows::core::{w, PCWSTR, PWSTR};
use windows::Win32::Foundation::{GetLastError, LocalFree, ERROR_ALREADY_EXISTS, HANDLE, HLOCAL};
use windows::Win32::Graphics::Printing::{
    AddPrinterW, ClosePrinter, DeletePrinter, OpenPrinterW, XcvDataW, PRINTER_ACCESS_ADMINISTER,
    PRINTER_ALL_ACCESS, PRINTER_ATTRIBUTE_LOCAL, PRINTER_DEFAULTSW, PRINTER_HANDLE,
    PRINTER_INFO_2W, SERVER_ACCESS_ADMINISTER,
};
use windows::Win32::Security::Authorization::{
    ConvertStringSecurityDescriptorToSecurityDescriptorW, SDDL_REVISION_1,
};
use windows::Win32::Security::{SetFileSecurityW, DACL_SECURITY_INFORMATION, PSECURITY_DESCRIPTOR};
use windows::Win32::System::Com::CoTaskMemFree;
use windows::Win32::System::SystemInformation::GetLocalTime;
use windows::Win32::System::Threading::CreateMutexW;
use windows::Win32::UI::Shell::{FOLDERID_Documents, SHGetKnownFolderPath, KF_FLAG_DEFAULT};

/// Exit codes reported to the installer.
const OK: i32 = 0;
const FAILED: i32 = 1;
const NO_DRIVER: i32 = 2;
/// Win32 error returned by AddPrinter when the driver is not installed.
const ERROR_UNKNOWN_PRINTER_DRIVER: u32 = 1797;
const ERROR_PRINTER_ALREADY_EXISTS: u32 = 1802;

pub fn run(args: &[String]) -> i32 {
    match args.first().map(String::as_str) {
        Some("--install") => report("install", install()),
        Some("--uninstall") => report("uninstall", uninstall()),
        _ => {
            watch();
            OK
        }
    }
}

fn wide(s: &str) -> Vec<u16> {
    s.encode_utf16().chain(std::iter::once(0)).collect()
}

fn wide_path(p: &Path) -> Vec<u16> {
    p.as_os_str()
        .encode_wide()
        .chain(std::iter::once(0))
        .collect()
}

fn program_data() -> PathBuf {
    std::env::var_os("ProgramData")
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from("C:\\ProgramData"))
}

fn spool_dir() -> PathBuf {
    program_data().join(spool::SPOOL_SUBDIR)
}

fn port_name() -> String {
    spool_dir()
        .join(spool::SPOOL_FILE)
        .to_string_lossy()
        .into_owned()
}

fn log_file() -> PathBuf {
    program_data()
        .join("EazyPDFEditor")
        .join("printer-setup.log")
}

/// Writes the outcome of install/uninstall to a small log, because this helper has no window.
fn report(action: &str, result: Result<(), (i32, String)>) -> i32 {
    let (code, text) = match result {
        Ok(()) => (OK, format!("{action}: done")),
        Err((code, msg)) => (code, format!("{action}: {msg}")),
    };
    if let Some(dir) = log_file().parent() {
        let _ = fs::create_dir_all(dir);
    }
    if let Ok(mut f) = fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(log_file())
    {
        let _ = writeln!(f, "{text}");
    }
    code
}

fn fail(msg: impl Into<String>) -> (i32, String) {
    (FAILED, msg.into())
}

// ---------------------------------------------------------------- install

fn install() -> Result<(), (i32, String)> {
    let dir = spool_dir();
    fs::create_dir_all(&dir).map_err(|e| fail(format!("cannot create {}: {e}", dir.display())))?;
    allow_users(&dir)?;
    xcv_port("AddPort")?;
    add_printer()
}

/// SYSTEM and Administrators: full control. Users: modify, so each user's watcher
/// can take the printed file out of the folder.
fn allow_users(dir: &Path) -> Result<(), (i32, String)> {
    let sddl = w!("D:PAI(A;OICI;FA;;;SY)(A;OICI;FA;;;BA)(A;OICI;0x1301bf;;;BU)");
    let mut sd = PSECURITY_DESCRIPTOR::default();
    unsafe {
        ConvertStringSecurityDescriptorToSecurityDescriptorW(sddl, SDDL_REVISION_1, &mut sd, None)
            .map_err(|e| fail(format!("security descriptor: {e}")))?;
        let path = wide_path(dir);
        let ok = SetFileSecurityW(PCWSTR(path.as_ptr()), DACL_SECURITY_INFORMATION, sd);
        let _ = LocalFree(Some(HLOCAL(sd.0)));
        if !ok.as_bool() {
            return Err(fail(format!(
                "cannot set folder permissions: {:?}",
                GetLastError()
            )));
        }
    }
    Ok(())
}

/// Adds or deletes the local file port through the Local Port monitor.
fn xcv_port(command: &str) -> Result<(), (i32, String)> {
    let defaults = PRINTER_DEFAULTSW {
        pDatatype: PWSTR::null(),
        pDevMode: std::ptr::null_mut(),
        DesiredAccess: SERVER_ACCESS_ADMINISTER,
    };
    let mut h = PRINTER_HANDLE::default();
    unsafe {
        OpenPrinterW(w!(",XcvMonitor Local Port"), &mut h, Some(&defaults))
            .map_err(|e| fail(format!("cannot open the port monitor: {e}")))?;
        let port = wide(&port_name());
        let cmd = wide(command);
        let mut needed = 0u32;
        let mut status = 0u32;
        let bytes: Vec<u8> = port.iter().flat_map(|c| c.to_le_bytes()).collect();
        let called = XcvDataW(
            HANDLE(h.Value),
            PCWSTR(cmd.as_ptr()),
            Some(&bytes),
            None,
            &mut needed,
            Some(&mut status),
        );
        let _ = ClosePrinter(h);
        if !called.as_bool() {
            return Err(fail(format!("{command} failed: {:?}", GetLastError())));
        }
        if status != 0 && status != ERROR_ALREADY_EXISTS.0 && command == "AddPort" {
            return Err(fail(format!("{command} failed with code {status}")));
        }
    }
    Ok(())
}

fn add_printer() -> Result<(), (i32, String)> {
    let name = wide(spool::PRINTER_NAME);
    unsafe {
        let mut existing = PRINTER_HANDLE::default();
        if OpenPrinterW(PCWSTR(name.as_ptr()), &mut existing, None).is_ok() {
            let _ = ClosePrinter(existing);
            return Ok(());
        }
    }
    let mut port = wide(&port_name());
    let mut pname = name.clone();
    let mut driver = wide(spool::DRIVER_NAME);
    let mut processor = wide("winprint");
    let mut datatype = wide("RAW");
    let mut comment = wide("Prints any document to PDF and opens it in Eazy PDF Editor");
    let info = PRINTER_INFO_2W {
        pPrinterName: PWSTR(pname.as_mut_ptr()),
        pPortName: PWSTR(port.as_mut_ptr()),
        pDriverName: PWSTR(driver.as_mut_ptr()),
        pPrintProcessor: PWSTR(processor.as_mut_ptr()),
        pDatatype: PWSTR(datatype.as_mut_ptr()),
        pComment: PWSTR(comment.as_mut_ptr()),
        Attributes: PRINTER_ATTRIBUTE_LOCAL,
        Priority: 1,
        DefaultPriority: 1,
        ..Default::default()
    };
    unsafe {
        match AddPrinterW(PCWSTR::null(), 2, std::ptr::from_ref(&info).cast()) {
            Ok(h) => {
                let _ = ClosePrinter(PRINTER_HANDLE { Value: h.0 });
                Ok(())
            }
            Err(e) => {
                let code = (e.code().0 as u32) & 0xFFFF;
                if code == ERROR_PRINTER_ALREADY_EXISTS {
                    Ok(())
                } else if code == ERROR_UNKNOWN_PRINTER_DRIVER {
                    Err((
                        NO_DRIVER,
                        "the Microsoft Print To PDF driver is not installed".into(),
                    ))
                } else {
                    Err(fail(format!("cannot add the printer: {e}")))
                }
            }
        }
    }
}

// ---------------------------------------------------------------- uninstall

fn uninstall() -> Result<(), (i32, String)> {
    let name = wide(spool::PRINTER_NAME);
    let defaults = PRINTER_DEFAULTSW {
        pDatatype: PWSTR::null(),
        pDevMode: std::ptr::null_mut(),
        DesiredAccess: PRINTER_ALL_ACCESS | PRINTER_ACCESS_ADMINISTER,
    };
    unsafe {
        let mut h = PRINTER_HANDLE::default();
        if OpenPrinterW(PCWSTR(name.as_ptr()), &mut h, Some(&defaults)).is_ok() {
            let deleted = DeletePrinter(h);
            let _ = ClosePrinter(h);
            deleted.map_err(|e| fail(format!("cannot remove the printer: {e}")))?;
        }
    }
    // The port can only go once the printer is gone; a leftover port is harmless.
    let _ = xcv_port("DeletePort");
    let _ = fs::remove_dir_all(spool_dir());
    Ok(())
}

// ---------------------------------------------------------------- watcher

fn app_exe() -> Option<PathBuf> {
    // The helper lives in <install dir>\resources\, the editor in <install dir>\.
    let me = std::env::current_exe().ok()?;
    Some(me.parent()?.parent()?.join("Eazy PDF Editor.exe"))
}

fn documents() -> PathBuf {
    unsafe {
        if let Ok(p) = SHGetKnownFolderPath(&FOLDERID_Documents, KF_FLAG_DEFAULT, None) {
            let path = p.to_string().ok().map(PathBuf::from);
            CoTaskMemFree(Some(p.0 as *const _));
            if let Some(path) = path {
                return path;
            }
        }
    }
    std::env::var_os("USERPROFILE")
        .map(|u| PathBuf::from(u).join("Documents"))
        .unwrap_or_else(std::env::temp_dir)
}

fn now() -> Stamp {
    let t = unsafe { GetLocalTime() };
    Stamp {
        year: t.wYear,
        month: t.wMonth,
        day: t.wDay,
        hour: t.wHour,
        minute: t.wMinute,
        second: t.wSecond,
    }
}

fn watch() {
    // One watcher per signed-in user.
    let mutex = unsafe { CreateMutexW(None, true, w!("Local\\EazyPDFEditorPrintWatcher")) };
    if mutex.is_err() || unsafe { GetLastError() } == ERROR_ALREADY_EXISTS {
        return;
    }
    let Some(app) = app_exe() else { return };
    let job = spool_dir().join(spool::SPOOL_FILE);
    let mut last: Option<Snapshot> = None;
    let mut steady = 0u8;
    loop {
        std::thread::sleep(Duration::from_millis(700));
        if !app.exists() {
            return; // the editor was uninstalled
        }
        let snap = spool::snapshot(&job);
        match snap {
            Some(s) if s.len > 0 && Some(s) == last => steady = steady.saturating_add(1),
            _ => steady = 0,
        }
        last = snap;
        if steady < 2 {
            continue;
        }
        let out_dir = documents().join("Eazy PDF Editor").join("Printed");
        let target = spool::unique_target(&out_dir, now());
        if spool::take_job(&job, &target).is_ok() {
            last = None;
            steady = 0;
            if spool::looks_like_pdf(&target) {
                let _ = Command::new(&app).arg(&target).spawn();
            }
        }
    }
}
