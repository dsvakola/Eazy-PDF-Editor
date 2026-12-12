//! Commands the window can call. Each returns a clear message on failure.
use crate::delivery::{MAIN, choose_save_folder};
use crate::error::{AppError, AppResult};
use crate::fsio::{label, write_atomic};
use crate::state::{AppState, lock};
use serde::Serialize;
use serde_json::{Value, json};
use std::fs;
use std::path::{Path, PathBuf};
use std::time::UNIX_EPOCH;
use tauri::ipc::{InvokeBody, Request, Response};
use tauri::{AppHandle, Manager, State, WebviewWindow};
use tauri_plugin_dialog::{DialogExt, FileDialogBuilder};
use tauri_plugin_opener::OpenerExt;

const NOT_CHOSEN: &str = "This file was not selected by you in this application, so it cannot be used. Please choose it again with Open.";

fn require_file(state: &AppState, p: &str) -> AppResult<()> {
    if state.approvals.is_file_approved(p) {
        Ok(())
    } else {
        Err(AppError::msg(NOT_CHOSEN))
    }
}

fn paths_of(list: Option<Vec<tauri_plugin_dialog::FilePath>>) -> Vec<String> {
    list.unwrap_or_default()
        .into_iter()
        .filter_map(|f| f.into_path().ok())
        .map(|p| p.to_string_lossy().into_owned())
        .collect()
}

fn dialog_for(window: &WebviewWindow, title: &str) -> FileDialogBuilder<tauri::Wry> {
    window.dialog().file().set_parent(window).set_title(title)
}

fn pick_files(state: &AppState, dlg: FileDialogBuilder<tauri::Wry>) -> Vec<String> {
    let files = paths_of(dlg.blocking_pick_files());
    state.approvals.approve_files(&files);
    files
}

/// Raw bytes sent by the window as the request body.
fn body_bytes(request: &Request<'_>) -> AppResult<Vec<u8>> {
    match request.body() {
        InvokeBody::Raw(b) if !b.is_empty() => Ok(b.clone()),
        _ => Err(AppError::msg("No data to write.")),
    }
}

/// Decodes `%XX` escapes (the window URI-encodes header values).
pub fn percent_decode(s: &str) -> String {
    let b = s.as_bytes();
    let mut out = Vec::with_capacity(b.len());
    let mut i = 0;
    while i < b.len() {
        if b[i] == b'%'
            && i + 2 < b.len()
            && let Some(v) = std::str::from_utf8(&b[i + 1..i + 3])
                .ok()
                .and_then(|h| u8::from_str_radix(h, 16).ok())
        {
            out.push(v);
            i += 3;
            continue;
        }
        out.push(b[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

fn header(request: &Request<'_>, name: &str) -> Option<String> {
    request
        .headers()
        .get(name)
        .and_then(|v| v.to_str().ok())
        .map(percent_decode)
}

fn with_pdf_ext(p: PathBuf) -> PathBuf {
    let is_pdf = p.extension().is_some_and(|e| e.eq_ignore_ascii_case("pdf"));
    if is_pdf {
        p
    } else {
        let mut s = p.into_os_string();
        s.push(".pdf");
        PathBuf::from(s)
    }
}

async fn write_blocking(target: PathBuf, bytes: Vec<u8>) -> AppResult<()> {
    tauri::async_runtime::spawn_blocking(move || write_atomic(&target, &bytes, false))
        .await
        .map_err(|e| AppError::msg(format!("The file could not be written: {e}")))?
}

// ---------- files and dialogs ----------

#[tauri::command]
pub fn initial_files(state: State<'_, AppState>) -> Vec<String> {
    let mut p = lock(&state.pending);
    p.page_ready = true;
    std::mem::take(&mut p.files)
}

#[tauri::command]
pub async fn open_dialog(
    window: WebviewWindow,
    state: State<'_, AppState>,
) -> AppResult<Vec<String>> {
    let dlg = dialog_for(&window, "Open PDF")
        .add_filter("PDF documents", &["pdf"])
        .add_filter("All files", &["*"]);
    Ok(pick_files(&state, dlg))
}

#[tauri::command]
pub async fn open_converter_dialog(
    window: WebviewWindow,
    state: State<'_, AppState>,
) -> AppResult<Vec<String>> {
    let dlg = dialog_for(
        &window,
        "Select documents, presentations, spreadsheets or images to convert",
    )
    .add_filter(
        "All Supported Files (*.pdf, *.docx, *.xlsx, *.pptx, *.txt, *.md, images)",
        &[
            "pdf", "docx", "doc", "rtf", "dotx", "xlsx", "xls", "csv", "tsv", "xlsm", "xlsb",
            "pptx", "ppt", "ppsx", "pps", "txt", "md", "markdown", "html", "htm", "json", "xml",
            "log", "jpg", "jpeg", "png", "webp", "bmp", "gif", "svg",
        ],
    )
    .add_filter(
        "Word Documents (*.docx, *.doc, *.rtf)",
        &["docx", "doc", "rtf", "dotx"],
    )
    .add_filter(
        "Excel Spreadsheets (*.xlsx, *.xls, *.csv)",
        &["xlsx", "xls", "csv", "tsv", "xlsm", "xlsb"],
    )
    .add_filter(
        "PowerPoint Presentations (*.pptx, *.ppt)",
        &["pptx", "ppt", "ppsx", "pps"],
    )
    .add_filter(
        "Text & Markdown Files (*.txt, *.md, *.html, *.json)",
        &["txt", "md", "markdown", "html", "htm", "json", "xml", "log"],
    )
    .add_filter(
        "Images (*.jpg, *.png, *.webp, *.bmp, *.gif, *.svg)",
        &["jpg", "jpeg", "png", "webp", "bmp", "gif", "svg"],
    )
    .add_filter("PDF Documents (*.pdf)", &["pdf"])
    .add_filter("All files (*.*)", &["*"]);
    Ok(pick_files(&state, dlg))
}

#[tauri::command]
pub async fn open_image_dialog(
    window: WebviewWindow,
    state: State<'_, AppState>,
) -> AppResult<Vec<String>> {
    let dlg = dialog_for(&window, "Select Image to Insert")
        .add_filter(
            "Images (*.png, *.jpg, *.webp, *.bmp, *.gif, *.svg)",
            &["png", "jpg", "jpeg", "webp", "bmp", "gif", "svg"],
        )
        .add_filter("All files", &["*"]);
    // One image only
    let file = dlg.blocking_pick_file().and_then(|f| f.into_path().ok());
    let files: Vec<String> = file
        .map(|p| p.to_string_lossy().into_owned())
        .into_iter()
        .collect();
    state.approvals.approve_files(&files);
    Ok(files)
}

#[tauri::command]
pub async fn pick_folder(
    window: WebviewWindow,
    state: State<'_, AppState>,
    title: Option<String>,
) -> AppResult<Option<String>> {
    let title = title.unwrap_or_else(|| "Select Output Folder".into());
    let folder = dialog_for(&window, &title)
        .blocking_pick_folder()
        .and_then(|f| f.into_path().ok())
        .map(|p| p.to_string_lossy().into_owned());
    if let Some(f) = &folder {
        state.approvals.approve_dir(f);
    }
    Ok(folder)
}

#[tauri::command]
pub fn printer_folder(state: State<'_, AppState>) -> String {
    state.store.get_str("printer", "folder").unwrap_or_default()
}

#[tauri::command]
pub async fn printer_choose_folder(app: AppHandle) -> AppResult<Option<String>> {
    Ok(choose_save_folder(
        &app,
        "Choose the folder where printed documents are saved",
    ))
}

#[tauri::command]
pub async fn read_file(state: State<'_, AppState>, path: String) -> AppResult<Response> {
    require_file(&state, &path)?;
    let p = PathBuf::from(&path);
    let bytes = tauri::async_runtime::spawn_blocking(move || {
        fs::read(&p).map_err(|e| AppError::io(&e, &label(&p)))
    })
    .await
    .map_err(|e| AppError::msg(format!("The file could not be read: {e}")))??;
    Ok(Response::new(bytes))
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FileInfo {
    exists: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    size: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    mtime: Option<f64>,
}

#[tauri::command]
pub fn file_info(state: State<'_, AppState>, path: String) -> FileInfo {
    let missing = FileInfo {
        exists: false,
        size: None,
        mtime: None,
    };
    if !state.approvals.is_file_approved(&path) {
        return missing;
    }
    match fs::metadata(&path) {
        Ok(m) if m.is_file() => FileInfo {
            exists: true,
            size: Some(m.len()),
            mtime: m
                .modified()
                .ok()
                .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
                .map(|d| d.as_secs_f64() * 1000.0),
        },
        _ => missing,
    }
}

#[tauri::command]
pub async fn save_copy(
    window: WebviewWindow,
    state: State<'_, AppState>,
    request: Request<'_>,
) -> AppResult<Option<String>> {
    let bytes = body_bytes(&request)?;
    let name = header(&request, "x-name").unwrap_or_else(|| "document.pdf".into());
    let title = header(&request, "x-title").unwrap_or_else(|| "Save PDF".into());
    let chosen = dialog_for(&window, &title)
        .set_file_name(&name)
        .add_filter("PDF documents", &["pdf"])
        .blocking_save_file()
        .and_then(|f| f.into_path().ok());
    let Some(target) = chosen.map(with_pdf_ext) else {
        return Ok(None);
    };
    write_blocking(target.clone(), bytes).await?;
    let s = target.to_string_lossy().into_owned();
    state.approvals.approve_file(&s);
    Ok(Some(s))
}

#[tauri::command]
pub async fn save_direct(
    state: State<'_, AppState>,
    request: Request<'_>,
) -> AppResult<Option<String>> {
    let Some(target) = header(&request, "x-path") else {
        return Ok(None);
    };
    let is_pdf = Path::new(&target)
        .extension()
        .is_some_and(|e| e.eq_ignore_ascii_case("pdf"));
    if !is_pdf {
        return Ok(None);
    }
    require_file(&state, &target)?;
    let bytes = body_bytes(&request)?;
    write_blocking(PathBuf::from(&target), bytes).await?;
    Ok(Some(target))
}

const DIR_SINK_EXT: [&str; 4] = ["pdf", "png", "jpg", "jpeg"];

#[tauri::command]
pub async fn write_file_in_dir(
    state: State<'_, AppState>,
    request: Request<'_>,
) -> AppResult<String> {
    let dir = header(&request, "x-dir").unwrap_or_default();
    let name = header(&request, "x-name").unwrap_or_default();
    if dir.is_empty() || name.is_empty() {
        return Err(AppError::msg("Invalid output path"));
    }
    if !state.approvals.is_dir_approved(&dir) {
        return Err(AppError::msg(
            "Please choose the output folder again with the folder dialog.",
        ));
    }
    // Only a plain file name; never a path that leaves the chosen folder.
    let safe = Path::new(&name.replace(['/', '\\'], "_"))
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_default();
    let ext_ok = Path::new(&safe)
        .extension()
        .map(|e| e.to_string_lossy().to_lowercase())
        .is_some_and(|e| DIR_SINK_EXT.contains(&e.as_str()));
    if safe.is_empty() || !ext_ok {
        return Err(AppError::msg(
            "Only PDF and image files can be written here.",
        ));
    }
    let bytes = body_bytes(&request)?;
    let full = Path::new(&dir).join(&safe);
    write_blocking(full.clone(), bytes).await?;
    Ok(full.to_string_lossy().into_owned())
}

/// Office documents, text and web pages to PDF: arrives with the converter step.
#[tauri::command]
pub async fn convert_to_pdf(
    state: State<'_, AppState>,
    path: String,
    options: Value,
) -> AppResult<Response> {
    require_file(&state, &path)?;
    let _ = options;
    Err(AppError::msg(
        "Converting this kind of file is not available in this build yet.",
    ))
}

// ---------- settings ----------

#[tauri::command]
pub fn store_get(state: State<'_, AppState>, name: String) -> Value {
    state.store.get(&name)
}

#[tauri::command]
pub fn store_set(state: State<'_, AppState>, name: String, data: Value) {
    state.store.set(&name, data);
}

// ---------- window ----------

/// The page has dealt with unsaved changes: remember the window size and close.
#[tauri::command]
pub fn confirm_app_close(app: AppHandle, state: State<'_, AppState>) -> AppResult<()> {
    if let Some(w) = app.get_webview_window(MAIN) {
        if !w.is_fullscreen().unwrap_or(false) {
            let maximized = w.is_maximized().unwrap_or(false);
            let mut saved = match state.store.get("window") {
                Value::Object(m) => m,
                _ => serde_json::Map::new(),
            };
            if !maximized && let (Ok(size), Ok(scale)) = (w.inner_size(), w.scale_factor()) {
                let logical = size.to_logical::<f64>(scale);
                saved.insert("width".into(), json!(logical.width.round()));
                saved.insert("height".into(), json!(logical.height.round()));
            }
            saved.insert("maximized".into(), json!(maximized));
            state.store.set("window", Value::Object(saved));
        }
        state.store.flush();
        w.destroy()?;
    } else {
        state.store.flush();
        app.exit(0);
    }
    Ok(())
}

// ---------- outside the app ----------

pub fn link_allowed(url: &str) -> bool {
    let u = url.to_ascii_lowercase();
    let site = ["https://vsa.edu.in", "https://www.vsa.edu.in"];
    let repo = "https://github.com/dsvakola/eazy-pdf-editor";
    let under = |base: &str| u == base || u.starts_with(&format!("{base}/"));
    site.iter().any(|b| under(b)) || under(repo) || u == "mailto:softinquiry@vsa.edu.in"
}

#[tauri::command]
pub fn show_in_folder(app: AppHandle, state: State<'_, AppState>, path: String) -> AppResult<()> {
    require_file(&state, &path)?;
    app.opener()
        .reveal_item_in_dir(&path)
        .map_err(|e| AppError::msg(format!("The folder could not be opened: {e}")))
}

#[tauri::command]
pub fn open_default_apps(app: AppHandle) -> AppResult<()> {
    app.opener()
        .open_url("ms-settings:defaultapps", None::<&str>)
        .map_err(|e| AppError::msg(format!("Windows Settings could not be opened: {e}")))
}

#[tauri::command]
pub fn open_external(app: AppHandle, url: String) -> AppResult<()> {
    if !link_allowed(&url) {
        return Err(AppError::msg(
            "This link cannot be opened from the application.",
        ));
    }
    app.opener()
        .open_url(&url, None::<&str>)
        .map_err(|e| AppError::msg(format!("The link could not be opened: {e}")))
}

/// The single version number, from tauri.conf.json.
#[tauri::command]
pub fn app_version(app: AppHandle) -> String {
    app.package_info().version.to_string()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn decodes_header_text() {
        assert_eq!(
            percent_decode("My%20Report%20%E0%A4%85.pdf"),
            "My Report अ.pdf"
        );
        assert_eq!(percent_decode("100%"), "100%");
        assert_eq!(percent_decode("a%zzb"), "a%zzb");
    }

    #[test]
    fn only_own_links() {
        assert!(link_allowed("https://vsa.edu.in/software/"));
        assert!(link_allowed("mailto:softinquiry@vsa.edu.in"));
        assert!(link_allowed("https://github.com/dsvakola/Eazy-PDF-Editor"));
        assert!(!link_allowed("https://vsa.edu.in.evil.com/"));
        assert!(!link_allowed("https://example.com/"));
        assert!(!link_allowed("file:///C:/Windows"));
    }

    #[test]
    fn adds_pdf_extension() {
        assert_eq!(with_pdf_ext(PathBuf::from("a")), PathBuf::from("a.pdf"));
        assert_eq!(with_pdf_ext(PathBuf::from("a.PDF")), PathBuf::from("a.PDF"));
    }
}
