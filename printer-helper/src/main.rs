//! EazyPrintWatcher: companion of Eazy PDF Editor.
//!
//! * `--install`   (run by the installer as administrator) adds the "Eazy PDF Editor" printer.
//! * `--uninstall` (run by the uninstaller) removes the printer and its port.
//! * no argument   watches the printer's output and opens each printed document in the editor.
#![cfg_attr(windows, windows_subsystem = "windows")]
#![cfg_attr(not(windows), allow(dead_code))]

mod spool;
#[cfg(windows)]
mod win;

fn main() {
    #[cfg(windows)]
    {
        let args: Vec<String> = std::env::args().skip(1).collect();
        std::process::exit(win::run(&args));
    }
    #[cfg(not(windows))]
    {
        eprintln!("This helper runs on Windows only.");
        std::process::exit(1);
    }
}
