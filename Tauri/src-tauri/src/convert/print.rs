//! Prints an HTML page to PDF in a hidden window that is fully offline:
//! * the page is served from memory through the app's own `eazyconv` scheme, with a
//!   Content-Security-Policy that forbids every script and every request except `data:` URLs,
//!   so nothing named in a document can reach the network;
//! * the window may not navigate anywhere else or open other windows;
//! * it has no rights to call the app (its label is not in any capability).
//!
//! The PDF itself is made by the browser engine: WebView2 `PrintToPdf` on Windows, WebKitGTK
//! printing to a file on Linux. Pages are A4 with 15 mm margins, like the earlier version.
use super::jobs::{JobFlags, Progress, report};
use super::{TempFile, read_pdf};
use crate::error::{AppError, AppResult};
use crate::state::lock;
use std::collections::HashMap;
use std::path::Path;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::mpsc::{self, Receiver, RecvTimeoutError, Sender};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tauri::ipc::Channel;
use tauri::webview::{NewWindowResponse, PageLoadEvent};
use tauri::{AppHandle, Url, WebviewUrl, WebviewWindow, WebviewWindowBuilder};

pub const PAGE_SCHEME: &str = "eazyconv";
const PAGE_CSP: &str = "default-src 'none'; img-src data:; style-src 'unsafe-inline'; font-src data:; base-uri 'none'; form-action 'none'";
const LOAD_TIMEOUT: Duration = Duration::from_secs(90);
const PRINT_TIMEOUT: Duration = Duration::from_secs(180);

/// A4 in inches, and the 15 mm margin.
const A4_W_IN: f64 = 210.0 / 25.4;
const A4_H_IN: f64 = 297.0 / 25.4;
const MARGIN_IN: f64 = 15.0 / 25.4;

/// Pages waiting to be printed, by id.
#[derive(Clone, Default)]
pub struct Pages(Arc<Mutex<HashMap<String, String>>>);

fn page_url(id: &str) -> AppResult<Url> {
    let text = if cfg!(windows) {
        format!("http://{PAGE_SCHEME}.localhost/{id}")
    } else {
        format!("{PAGE_SCHEME}://localhost/{id}")
    };
    Url::parse(&text).map_err(|e| AppError::msg(format!("Internal page address error: {e}")))
}

fn is_page_url(u: &Url) -> bool {
    match u.scheme() {
        s if s == PAGE_SCHEME => true,
        "http" | "https" => u.host_str() == Some(&format!("{PAGE_SCHEME}.localhost")),
        "about" => u.as_str() == "about:blank",
        _ => false,
    }
}

fn not_found() -> tauri::http::Response<Vec<u8>> {
    tauri::http::Response::builder()
        .status(404)
        .header("Content-Type", "text/plain")
        .body(Vec::new())
        .unwrap_or_default()
}

/// Answers requests of the hidden window for its page.
pub fn serve_page(
    pages: &Pages,
    request: &tauri::http::Request<Vec<u8>>,
) -> tauri::http::Response<Vec<u8>> {
    let id = request.uri().path().trim_start_matches('/');
    let Some(html) = lock(&pages.0).get(id).cloned() else {
        return not_found();
    };
    tauri::http::Response::builder()
        .status(200)
        .header("Content-Type", "text/html; charset=utf-8")
        .header("Content-Security-Policy", PAGE_CSP)
        .header("Cache-Control", "no-store")
        .header("X-Content-Type-Options", "nosniff")
        .body(html.into_bytes())
        .unwrap_or_else(|_| not_found())
}

/// Waits for a message from the window, checking Pause/Cancel and the time limit.
fn wait<T>(rx: &Receiver<T>, flags: &JobFlags, limit: Duration, what: &str) -> AppResult<T> {
    let start = Instant::now();
    loop {
        flags.checkpoint()?;
        match rx.recv_timeout(Duration::from_millis(100)) {
            Ok(v) => return Ok(v),
            Err(RecvTimeoutError::Disconnected) => {
                return Err(AppError::msg(format!("{what} stopped unexpectedly.")));
            }
            Err(RecvTimeoutError::Timeout) if start.elapsed() > limit && !flags.is_paused() => {
                return Err(AppError::msg(format!(
                    "{what} took too long and was stopped."
                )));
            }
            Err(RecvTimeoutError::Timeout) => {}
        }
    }
}

/// Removes the page and closes the hidden window, however the conversion ends.
struct Cleanup<'a> {
    pages: &'a Pages,
    id: String,
    window: Option<WebviewWindow>,
}

impl Drop for Cleanup<'_> {
    fn drop(&mut self) {
        lock(&self.pages.0).remove(&self.id);
        if let Some(w) = self.window.take() {
            let _ = w.destroy();
        }
    }
}

pub fn html_to_pdf(
    app: &AppHandle,
    pages: &Pages,
    html: String,
    landscape: bool,
    flags: &JobFlags,
    ch: &Channel<Progress>,
) -> AppResult<Vec<u8>> {
    static NEXT: AtomicU64 = AtomicU64::new(1);
    flags.checkpoint()?;
    report(ch, 15, "Laying out the pages…");

    let id = format!("p{}", NEXT.fetch_add(1, Ordering::Relaxed));
    lock(&pages.0).insert(id.clone(), html);
    let mut cleanup = Cleanup {
        pages,
        id: id.clone(),
        window: None,
    };

    let (loaded_tx, loaded_rx) = mpsc::channel::<()>();
    let loaded_tx = Mutex::new(loaded_tx);
    let window = WebviewWindowBuilder::new(
        app,
        format!("convert-{id}"),
        WebviewUrl::CustomProtocol(page_url(&id)?),
    )
    .title("Eazy PDF Editor")
    .visible(false)
    .focused(false)
    .skip_taskbar(true)
    .inner_size(1200.0, 900.0)
    .disable_drag_drop_handler()
    .on_navigation(is_page_url)
    .on_new_window(|_, _| NewWindowResponse::Deny)
    .on_page_load(move |_, payload| {
        if payload.event() == PageLoadEvent::Finished && is_page_url(payload.url()) {
            let _ = lock(&loaded_tx).send(());
        }
    })
    .build()?;
    cleanup.window = Some(window.clone());

    wait(&loaded_rx, flags, LOAD_TIMEOUT, "Preparing the pages")?;
    flags.checkpoint()?;
    report(ch, 55, "Printing to PDF…");

    let out = TempFile::new("pdf");
    let (done_tx, done_rx) = mpsc::channel::<Result<(), String>>();
    print_to_file(&window, &out.0, landscape, done_tx)?;
    wait(&done_rx, flags, PRINT_TIMEOUT, "Printing to PDF")?.map_err(AppError::msg)?;

    report(ch, 90, "Reading the PDF…");
    let bytes = read_pdf(&out.0, "The page printer")?;
    drop(cleanup);
    report(ch, 100, "Done");
    Ok(bytes)
}

fn page_size(landscape: bool) -> (f64, f64) {
    if landscape {
        (A4_H_IN, A4_W_IN)
    } else {
        (A4_W_IN, A4_H_IN)
    }
}

#[cfg(windows)]
fn print_to_file(
    window: &WebviewWindow,
    out: &Path,
    landscape: bool,
    done: Sender<Result<(), String>>,
) -> AppResult<()> {
    use webview2_com::Microsoft::Web::WebView2::Win32::{
        COREWEBVIEW2_PRINT_ORIENTATION_PORTRAIT, ICoreWebView2_7, ICoreWebView2Environment6,
    };
    use webview2_com::PrintToPdfCompletedHandler;
    use windows::core::{HSTRING, Interface};

    let target = HSTRING::from(out.as_os_str());
    let (w, h) = page_size(landscape);
    window.with_webview(move |wv| {
        let start = || -> windows::core::Result<()> {
            // SAFETY: plain WebView2 calls on the window's own thread, with live interfaces.
            unsafe {
                let core: ICoreWebView2_7 = wv.controller().CoreWebView2()?.cast()?;
                let env: ICoreWebView2Environment6 = wv.environment().cast()?;
                let s = env.CreatePrintSettings()?;
                // The page size already carries the orientation.
                s.SetOrientation(COREWEBVIEW2_PRINT_ORIENTATION_PORTRAIT)?;
                s.SetPageWidth(w)?;
                s.SetPageHeight(h)?;
                s.SetMarginTop(MARGIN_IN)?;
                s.SetMarginBottom(MARGIN_IN)?;
                s.SetMarginLeft(MARGIN_IN)?;
                s.SetMarginRight(MARGIN_IN)?;
                s.SetScaleFactor(1.0)?;
                s.SetShouldPrintBackgrounds(true)?;
                s.SetShouldPrintHeaderAndFooter(false)?;
                let tx = done.clone();
                let handler = PrintToPdfCompletedHandler::create(Box::new(move |hr, ok| {
                    let r = match hr {
                        Ok(()) if ok => Ok(()),
                        Ok(()) => Err("The page could not be printed to PDF.".to_string()),
                        Err(e) => Err(format!("The page could not be printed to PDF: {e}")),
                    };
                    let _ = tx.send(r);
                    Ok(())
                }));
                core.PrintToPdf(&target, &s, &handler)
            }
        };
        if let Err(e) = start() {
            let _ = done.send(Err(format!(
                "Printing to PDF needs a newer Microsoft Edge WebView2 Runtime ({e})."
            )));
        }
    })?;
    Ok(())
}

#[cfg(target_os = "linux")]
fn print_to_file(
    window: &WebviewWindow,
    out: &Path,
    landscape: bool,
    done: Sender<Result<(), String>>,
) -> AppResult<()> {
    use webkit2gtk::{PrintOperation, PrintOperationExt};

    let uri = Url::from_file_path(out)
        .map_err(|_| AppError::msg("The temporary folder cannot be used."))?
        .to_string();
    let (w, h) = page_size(landscape);
    window.with_webview(move |wv| {
        let paper = gtk::PaperSize::new_custom("eazy", "Page", w * 25.4, h * 25.4, gtk::Unit::Mm);
        let setup = gtk::PageSetup::new();
        setup.set_paper_size(&paper);
        setup.set_orientation(gtk::PageOrientation::Portrait);
        let m = MARGIN_IN * 25.4;
        setup.set_top_margin(m, gtk::Unit::Mm);
        setup.set_bottom_margin(m, gtk::Unit::Mm);
        setup.set_left_margin(m, gtk::Unit::Mm);
        setup.set_right_margin(m, gtk::Unit::Mm);
        let settings = gtk::PrintSettings::new();
        settings.set_printer("Print to File");
        settings.set("output-file-format", Some("pdf"));
        settings.set("output-uri", Some(&uri));
        settings.set_paper_size(&paper);

        let op = PrintOperation::new(&wv.inner());
        op.set_page_setup(&setup);
        op.set_print_settings(&settings);
        let ok_tx = done.clone();
        op.connect_finished(move |_| {
            let _ = ok_tx.send(Ok(()));
        });
        op.connect_failed(move |_, e| {
            let _ = done.send(Err(format!("The page could not be printed to PDF: {e}")));
        });
        op.print();
    })?;
    Ok(())
}

#[cfg(not(any(windows, target_os = "linux")))]
fn print_to_file(
    _window: &WebviewWindow,
    _out: &Path,
    _landscape: bool,
    _done: Sender<Result<(), String>>,
) -> AppResult<()> {
    Err(AppError::msg(
        "Printing to PDF is not available on this system.",
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_own_pages_may_load() -> Result<(), Box<dyn std::error::Error>> {
        assert!(is_page_url(&page_url("p1")?));
        assert!(is_page_url(&Url::parse("http://eazyconv.localhost/p2")?));
        assert!(is_page_url(&Url::parse("eazyconv://localhost/p3")?));
        assert!(!is_page_url(&Url::parse("https://example.com/")?));
        assert!(!is_page_url(&Url::parse("http://tauri.localhost/")?));
        assert!(!is_page_url(&Url::parse("file:///C:/x.html")?));
        Ok(())
    }

    #[test]
    fn pages_are_served_with_a_strict_policy() -> Result<(), Box<dyn std::error::Error>> {
        let pages = Pages::default();
        lock(&pages.0).insert("p9".into(), "<p>Hi</p>".into());
        let req = tauri::http::Request::builder()
            .uri("http://eazyconv.localhost/p9")
            .body(Vec::new())?;
        let res = serve_page(&pages, &req);
        assert_eq!(res.status(), 200);
        assert_eq!(res.body().as_slice(), b"<p>Hi</p>");
        let csp = res
            .headers()
            .get("Content-Security-Policy")
            .and_then(|v| v.to_str().ok())
            .unwrap_or_default();
        assert!(csp.starts_with("default-src 'none'"));
        assert!(!csp.contains("script-src"));
        let req = tauri::http::Request::builder()
            .uri("http://eazyconv.localhost/other")
            .body(Vec::new())?;
        assert_eq!(serve_page(&pages, &req).status(), 404);
        Ok(())
    }

    #[test]
    fn landscape_swaps_the_page() {
        let (w, h) = page_size(true);
        assert!(w > h);
        let (w, h) = page_size(false);
        assert!((w - 8.2677).abs() < 0.001 && h > w);
    }
}
