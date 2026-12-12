# Eazy PDF Editor 3 (Tauri)

View, edit, convert and protect PDF documents.

Developed by Prof. Dattaraj S. Vidyasagar & Prof. Yash D. Vidyasagar, for Vidyasagar Academy
Website: https://vsa.edu.in/software/ · Email: softinquiry@vsa.edu.in

## Build

Needs Rust (stable, MSVC), Node.js and pnpm.

```
pnpm install
pnpm tauri dev      # run while developing
pnpm tauri build    # release build
```

## Layout

- `src/` window code (strict TypeScript, Vite). `api.ts` is the only bridge to Rust.
- `src/qpdf.worker.ts` password protection (AES-256), unlocking and Fast Web View, in a background worker.
- `src-tauri/src/` Rust: files, dialogs, settings, printed documents, data migration from version 2.

Licence: GPL-3.0-or-later. Copyright (C) 2026 Vidyasagar Academy.
