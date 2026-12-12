// Eazy PDF Editor - loads pdf.js (ES module build) and exposes it to the classic scripts.
// Copyright (C) 2026 Vidyasagar Academy - GPL
// Module scripts and "defer" scripts run in document order, so core.js and the rest
// always see window.pdfjsLib already set.
import * as pdfjs from './lib/pdf.min.mjs';

pdfjs.GlobalWorkerOptions.workerSrc = new URL('lib/pdf.worker.min.mjs', import.meta.url).href;
window.pdfjsLib = pdfjs;
