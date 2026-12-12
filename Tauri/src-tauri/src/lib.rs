//! Eazy PDF Editor - application start-up.
//! Copyright (C) 2026 Vidyasagar Academy - GPL-3.0-or-later.
//! Developed by Prof. Dattaraj S. Vidyasagar & Prof. Yash D. Vidyasagar, for Vidyasagar Academy.
mod approvals;
mod args;
mod commands;
mod convert;
mod delivery;
mod error;
mod fsio;
mod migrate;
mod state;
mod store;

use approvals::Approvals;
use delivery::{MAIN, deliver, focus_main, handle_printed};
use serde::Serialize;
use serde_json::Value;
use state::{AppState, Pending};
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use store::Store;
use tauri::window::Color;
use tauri::{
    AppHandle, DragDropEvent, Emitter, Manager, WebviewUrl, WebviewWindowBuilder, WindowEvent,
};

#[derive(Clone, Serialize)]
struct Dropped {
    paths: Vec<String>,
    x: f64,
    y: f64,
}

/// Only the app's own pages may load in the window.
fn own_page(url: &tauri::Url) -> bool {
    match url.scheme() {
        "tauri" => true,
        "http" | "https" => {
            url.host_str() == Some("tauri.localhost")
                || (cfg!(debug_assertions) && url.host_str() == Some("localhost"))
        }
        _ => false,
    }
}

fn open_from_args(app: &AppHandle, argv: &[String], cwd: &Path) {
    let state = app.state::<AppState>();
    let launch = args::parse(argv, cwd, &state.incoming);
    state.approvals.approve_files(&launch.pdfs);
    deliver(app, launch.pdfs);
    handle_printed(app, launch.printed);
}

fn create_window(app: &AppHandle) -> tauri::Result<()> {
    let saved = app.state::<AppState>().store.get("window");
    let num = |k: &str, def: f64, min: f64| {
        saved
            .get(k)
            .and_then(Value::as_f64)
            .filter(|v| v.is_finite())
            .map_or(def, |v| v.clamp(min, 10_000.0))
    };
    let maximized = saved
        .get("maximized")
        .and_then(Value::as_bool)
        .unwrap_or(false);
    let builder = WebviewWindowBuilder::new(app, MAIN, WebviewUrl::App("index.html".into()))
        .title("Eazy PDF Editor")
        .inner_size(num("width", 1150.0, 520.0), num("height", 800.0, 400.0))
        .min_inner_size(520.0, 400.0)
        .center()
        .maximized(maximized)
        .background_color(Color(43, 47, 54, 255))
        .on_navigation(own_page);
    builder.build()?;
    Ok(())
}

fn setup(app: &mut tauri::App) -> Result<(), Box<dyn std::error::Error>> {
    let handle = app.handle().clone();
    let paths = app.path();
    let data_dir = paths.app_data_dir()?;
    if let Ok(roaming) = paths.data_dir() {
        migrate::migrate(&roaming.join("Eazy PDF Editor"), &data_dir);
    }
    let incoming = paths
        .local_data_dir()
        .map(|d| d.join("EazyPDFEditor").join("incoming"))
        .unwrap_or_else(|_| std::env::temp_dir().join("EazyPDFEditor").join("incoming"));
    let documents = paths
        .document_dir()
        .or_else(|_| paths.home_dir())
        .unwrap_or_else(|_| PathBuf::from("."));

    let store = Store::new(data_dir.clone());
    let recent: Vec<String> = store
        .get("recent")
        .get("list")
        .and_then(Value::as_array)
        .map(|a| {
            a.iter()
                .filter_map(Value::as_str)
                .map(str::to_string)
                .collect()
        })
        .unwrap_or_default();
    let approvals = Approvals::load(data_dir.join("approved-paths.json"), &recent);
    app.manage(AppState {
        store,
        approvals,
        pending: Mutex::new(Pending {
            page_ready: false,
            files: Vec::new(),
        }),
        print_lock: Mutex::new(()),
        incoming,
        documents,
    });

    create_window(&handle)?;
    let argv: Vec<String> = std::env::args().collect();
    let cwd = std::env::current_dir().unwrap_or_default();
    open_from_args(&handle, &argv, &cwd);
    Ok(())
}

fn on_window_event(window: &tauri::Window, event: &WindowEvent) {
    // Hidden conversion windows must not keep the app alive once the main window is gone.
    if matches!(event, WindowEvent::Destroyed) && window.label() == MAIN {
        window.app_handle().exit(0);
        return;
    }
    if let WindowEvent::DragDrop(DragDropEvent::Drop { paths, position }) = event {
        let files: Vec<String> = paths
            .iter()
            .filter(|p| p.is_file())
            .map(|p| p.to_string_lossy().into_owned())
            .collect();
        if files.is_empty() {
            return;
        }
        window.state::<AppState>().approvals.approve_files(&files);
        let _ = window.emit_to(
            MAIN,
            "files-dropped",
            Dropped {
                paths: files,
                x: position.x,
                y: position.y,
            },
        );
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let result = tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, argv, cwd| {
            focus_main(app);
            open_from_args(app, &argv, Path::new(&cwd));
        }))
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .manage(convert::Jobs::default())
        .manage(convert::Pages::default())
        .register_uri_scheme_protocol(convert::PAGE_SCHEME, |ctx, request| {
            convert::serve_page(&ctx.app_handle().state::<convert::Pages>(), &request)
        })
        .setup(setup)
        .on_window_event(on_window_event)
        .invoke_handler(tauri::generate_handler![
            commands::initial_files,
            commands::open_dialog,
            commands::open_converter_dialog,
            commands::open_image_dialog,
            commands::pick_folder,
            commands::printer_folder,
            commands::printer_choose_folder,
            commands::read_file,
            commands::file_info,
            commands::save_copy,
            commands::save_direct,
            commands::write_file_in_dir,
            convert::office_available,
            convert::convert_office,
            convert::html_to_pdf,
            convert::convert_control,
            commands::store_get,
            commands::store_set,
            commands::confirm_app_close,
            commands::show_in_folder,
            commands::open_default_apps,
            commands::open_external,
            commands::app_version,
        ])
        .run(tauri::generate_context!());
    if let Err(e) = result {
        eprintln!("Eazy PDF Editor could not start: {e}");
        std::process::exit(1);
    }
}
