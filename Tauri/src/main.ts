// Eazy PDF Editor - start of the window code. Copyright (C) 2026 Vidyasagar Academy - GPL-3.0-or-later
// Developed by Prof. Dattaraj S. Vidyasagar & Prof. Yash D. Vidyasagar, for Vidyasagar Academy.
import 'pdfjs-dist/web/pdf_viewer.css';
import './style.css';
import * as pdfjsLib from 'pdfjs-dist';
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';

pdfjsLib.GlobalWorkerOptions.workerSrc = workerUrl;

// ui.ts wires the window and starts the app; it imports every other part.
import('./ui').catch((e) => {
  document.body.innerHTML = '<p style="font:14px Segoe UI, sans-serif;padding:24px">Eazy PDF Editor could not start: '
    + String((e && e.message) || e).replace(/[&<>]/g, '') + '</p>';
});
