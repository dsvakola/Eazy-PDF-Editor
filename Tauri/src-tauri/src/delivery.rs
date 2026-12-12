//! Sending files to the window: from Explorer, a second start, or the printer.
use crate::fsio::{free_name, label, move_file};
use crate::state::{AppState, lock};
use std::fs;
use std::path::{Path, PathBuf};
use std::thread;
use tauri::{AppHandle, Emitter, Manager};
use tauri_plugin_dialog::{DialogExt, MessageDialogKind};

pub const MAIN: &str = "main";

pub fn focus_main(app: &AppHandle) {
    if let Some(w) = app.get_webview_window(MAIN) {
        if w.is_minimized().unwrap_or(false) {
            let _ = w.unminimize();
        }
        let _ = w.show();
        let _ = w.set_focus();
    }
}

/// Opens `files` in the window now, or keeps them until the page has started.
pub fn deliver(app: &AppHandle, files: Vec<String>) {
    if files.is_empty() {
        return;
    }
    let state = app.state::<AppState>();
    let mut pending = lock(&state.pending);
    if pending.page_ready {
        drop(pending);
        focus_main(app);
        let _ = app.emit("open-files", files);
    } else {
        pending.files.extend(files);
    }
}

fn is_dir(p: &str) -> bool {
    Path::new(p).is_dir()
}

/// Asks once for the folder where printed documents go and remembers it.
pub fn choose_save_folder(app: &AppHandle, title: &str) -> Option<String> {
    let state = app.state::<AppState>();
    let saved = state
        .store
        .get_str("printer", "folder")
        .filter(|f| is_dir(f));
    let mut dlg = app.dialog().file().set_title(title).set_directory(
        saved
            .map(PathBuf::from)
            .unwrap_or_else(|| state.documents.clone()),
    );
    if let Some(w) = app.get_webview_window(MAIN) {
        dlg = dlg.set_parent(&w);
    }
    let folder = dlg.blocking_pick_folder()?.into_path().ok()?;
    let folder = folder.to_string_lossy().into_owned();
    state.approvals.approve_dir(&folder);
    state.store.set_field(
        "printer",
        "folder",
        serde_json::Value::String(folder.clone()),
    );
    Some(folder)
}

/// Moves each printed document into the chosen folder and opens it.
pub fn handle_printed(app: &AppHandle, files: Vec<String>) {
    if files.is_empty() {
        return;
    }
    let app = app.clone();
    let _ = thread::Builder::new()
        .name("printed".into())
        .spawn(move || {
            let state = app.state::<AppState>();
            let _one_at_a_time = lock(&state.print_lock);
            for file in files {
                let src = PathBuf::from(&file);
                if !src.is_file() {
                    continue;
                }
                let folder = state
                    .store
                    .get_str("printer", "folder")
                    .filter(|f| is_dir(f))
                    .or_else(|| {
                        choose_save_folder(
                            &app,
                            "Choose the folder where printed documents are saved",
                        )
                    })
                    // Not chosen: use the default folder now and ask again next time.
                    .unwrap_or_else(|| {
                        state
                            .documents
                            .join("Eazy PDF Editor")
                            .join("Printed")
                            .to_string_lossy()
                            .into_owned()
                    });
                let name = src
                    .file_name()
                    .map(|n| n.to_string_lossy().into_owned())
                    .unwrap_or_else(|| "Printed document.pdf".into());
                let result = fs::create_dir_all(&folder).and_then(|()| {
                    let target = free_name(Path::new(&folder), &name);
                    move_file(&src, &target).map(|()| target)
                });
                let target = match result {
                    Ok(t) => t.to_string_lossy().into_owned(),
                    Err(e) => {
                        let msg = format!(
                            "The printed document could not be saved in\n{folder}\n\n{}\n\nIt was kept in {}",
                            crate::error::friendly_io(&e, &label(&src)),
                            state.incoming.display()
                        );
                        app.dialog()
                            .message(msg)
                            .title("Eazy PDF Editor")
                            .kind(MessageDialogKind::Error)
                            .blocking_show();
                        file
                    }
                };
                state.approvals.approve_file(&target);
                deliver(&app, vec![target]);
            }
        });
}
