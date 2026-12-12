# Eazy PDF Editor 3

View, edit, convert and protect PDF documents. Works fully offline.

Developed by Prof. Dattaraj S. Vidyasagar & Prof. Yash D. Vidyasagar, for Vidyasagar Academy
Website: https://vsa.edu.in/software/ · Email: softinquiry@vsa.edu.in

## Features

- Open, read, annotate, fill and sign PDFs; organise and merge pages.
- Convert Word, Excel, PowerPoint, text, Markdown, web pages and pictures to PDF.
  Office files are converted by Microsoft Office when it is installed (with Pause and Cancel).
- Protect PDFs with AES-256 passwords and permissions; Fast Web View.
- The "Eazy PDF Editor" printer: print from any program and the document opens here.

## Build the installer (Windows)

Needs Rust (stable, MSVC build tools), Node.js and pnpm.

Double-click `BUILD-INSTALLER.bat`. It runs `pnpm install`, builds the printer helper and
`pnpm tauri build`, and puts these files in the `Release` folder:

- `EazyPDFEditor_<version>_Setup.exe` (installer; adds the printer, needs administrator rights)
- `EazyPDFEditor_<version>_Portable.exe` (runs without installing; needs the WebView2 Runtime, present on Windows 11)

## MSIX package (Microsoft Store)

Double-click `BUILD-MSIX.bat` (needs the Windows 11 SDK for `makeappx.exe`; build the app first with
`BUILD-INSTALLER.bat` or let the file do it). It writes `Release\EazyPDFEditor_<version>.msix`,
unsigned and ready for the Store. To test-install on this PC, set `EAZY_PFX`, `EAZY_PFX_PASSWORD` and
`EAZY_PUBLISHER` first and the file signs the package.
The MSIX package does not include the "Eazy PDF Editor" printer (a package cannot add printers);
use the Setup installer for that.

While developing: `pnpm install`, then `pnpm tauri dev`.

## Layout

- `src/` window code (strict TypeScript, Vite). `api.ts` is the only bridge to Rust.
- `src/convert.ts`, `src/convert-html.ts` document conversion (progress panel, built-in converter).
- `src/qpdf.worker.ts` password protection (AES-256), unlocking and Fast Web View, in a background worker.
- `src-tauri/src/` Rust: files, dialogs, settings, printed documents, data migration from version 2,
  `convert/` (Microsoft Office through COM, offline printing of pages to PDF).
- `src-tauri/windows/hooks.nsh` installer additions (printer, replacing version 2).
- `printer-helper/` the printer's helper program (Rust).

The version number is set only in `src-tauri/tauri.conf.json`.

Licence: GPL-3.0-or-later (see LICENSE and NOTICE). Copyright (C) 2026 Vidyasagar Academy.
See also [privacy-policy.md](privacy-policy.md).
