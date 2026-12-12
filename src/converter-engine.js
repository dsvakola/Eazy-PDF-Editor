'use strict';

const fs = require('fs');
const path = require('path');
const os = require('os');
const { execFile } = require('child_process');
const mammoth = require('mammoth');
const XLSX = require('xlsx');
const MarkdownIt = require('markdown-it');
const JSZip = require('jszip');

const mdParser = new MarkdownIt({ html: true, linkify: true, typographer: true });

/**
 * Universal Converter Engine for Eazy PDF Editor
 * Supports:
 * - Word (.docx, .doc, .rtf, .dotx)
 * - Excel (.xlsx, .xls, .csv, .tsv)
 * - PowerPoint (.pptx, .ppt, .ppsx)
 * - Markdown (.md, .markdown)
 * - Text & Code (.txt, .html, .htm, .json, .xml, .log)
 * - Images (handled directly or via HTML)
 */

// Helper to escape HTML characters
function escapeHtml(str) {
  if (typeof str !== 'string') return '';
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

// Execute PowerShell script with arguments safely
function runPowerShellScript(script, env) {
  return new Promise((resolve, reject) => {
    execFile(
      'powershell',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script],
      { maxBuffer: 10 * 1024 * 1024, timeout: 60000, windowsHide: true, env: env || process.env },
      (error, stdout, stderr) => {
        if (error) {
          return reject(new Error(stderr || error.message || 'PowerShell execution failed'));
        }
        resolve(stdout.trim());
      }
    );
  });
}

// ─────────────────────────────────────────────────────────────────────────────
// 1. MS Office COM Conversion (Windows Native)
// ─────────────────────────────────────────────────────────────────────────────

async function tryOfficeComConvert(filePath, ext, options = {}) {
  if (process.platform !== 'win32') return null;

  const tempOut = path.join(os.tmpdir(), `eazy_conv_${Date.now()}_${Math.random().toString(36).substring(2, 8)}.pdf`);
  // The file names reach PowerShell through environment variables, never inside the script
  // text, so quotes or other special characters in a file name cannot break the script.
  const env = { ...process.env, EAZY_IN: filePath, EAZY_OUT: tempOut };

  let psScript = '';

  if (['docx', 'doc', 'dotx', 'dot', 'rtf'].includes(ext)) {
    psScript = `
$ErrorActionPreference = 'Stop'
$word = New-Object -ComObject Word.Application
$word.Visible = $false
$word.DisplayAlerts = 0
try {
  $doc = $word.Documents.Open($env:EAZY_IN, $false, $true)
  $doc.SaveAs([ref]$env:EAZY_OUT, [ref]17) # 17 = wdFormatPDF
  $doc.Close($false)
  Write-Output 'OK'
} finally {
  $word.Quit()
}
`;
  } else if (['xlsx', 'xls', 'xlsm', 'xlsb'].includes(ext)) {
    // Creator Studio Excel options: sheets, fit to page, gridlines.
    const fit = options.excelFit || 'fit-width';
    const firstOnly = options.excelSheets === 'first' ? '$true' : '$false';
    const grid = options.excelGridlines === false ? '$false' : '$true';
    const fitLines = fit === 'fit-width'
      ? '$ps.Zoom = $false; $ps.FitToPagesWide = 1; $ps.FitToPagesTall = $false'
      : fit === 'fit-page'
        ? '$ps.Zoom = $false; $ps.FitToPagesWide = 1; $ps.FitToPagesTall = 1'
        : '$ps.Zoom = 100';
    psScript = `
$ErrorActionPreference = 'Stop'
$excel = New-Object -ComObject Excel.Application
$excel.Visible = $false
$excel.DisplayAlerts = $false
try {
  $wb = $excel.Workbooks.Open($env:EAZY_IN, $false, $true)
  foreach ($ws in $wb.Worksheets) {
    try {
      $ps = $ws.PageSetup
      ${fitLines}
      $ps.PrintGridlines = ${grid}
      if ('${fit}' -eq 'fit-width') { $ps.Orientation = 2 }
    } catch { }
  }
  if (${firstOnly}) { $wb.Worksheets.Item(1).ExportAsFixedFormat(0, $env:EAZY_OUT) }
  else { $wb.ExportAsFixedFormat(0, $env:EAZY_OUT) } # 0 = xlTypePDF
  $wb.Close($false)
  Write-Output 'OK'
} finally {
  $excel.Quit()
}
`;
  } else if (['pptx', 'ppt', 'ppsx', 'pps'].includes(ext)) {
    psScript = `
$ErrorActionPreference = 'Stop'
$ppt = New-Object -ComObject PowerPoint.Application
try {
  $pres = $ppt.Presentations.Open($env:EAZY_IN, 1, 0, 0) # ReadOnly=1, Untitled=0, WithWindow=0
  $pres.SaveAs($env:EAZY_OUT, 32) # 32 = ppSaveAsPDF
  $pres.Close()
  Write-Output 'OK'
} finally {
  $ppt.Quit()
}
`;
  }

  if (!psScript) return null;

  try {
    const res = await runPowerShellScript(psScript, env);
    if (res.includes('OK') && fs.existsSync(tempOut)) {
      const bytes = await fs.promises.readFile(tempOut);
      fs.promises.unlink(tempOut).catch(() => {});
      return new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    }
  } catch (err) {
    // Clean up temp file if any
    if (fs.existsSync(tempOut)) fs.promises.unlink(tempOut).catch(() => {});
    // Fall back to pure-JS converter
    console.warn(`[Office COM Warning] Conversion failed via COM for ${filePath}, falling back to built-in converter:`, err.message);
  }

  return null;
}

// ─────────────────────────────────────────────────────────────────────────────
// 2. Pure JavaScript Parsers to HTML
// ─────────────────────────────────────────────────────────────────────────────

// Word (.docx) -> HTML
async function convertDocxToHtml(filePath) {
  const buf = await fs.promises.readFile(filePath);
  const result = await mammoth.convertToHtml({ buffer: buf });
  const htmlBody = result.value || '<p>(Empty Document)</p>';
  return `
<div class="doc-body">
  ${htmlBody}
</div>`;
}

// Excel (.xlsx, .xls, .csv, .tsv) -> HTML
async function convertExcelToHtml(filePath, options = {}) {
  const buf = await fs.promises.readFile(filePath);
  const workbook = XLSX.read(buf, { type: 'buffer' });
  let html = `<div class="spreadsheet-container">`;

  const sheetNames = (options.excelSheets === 'first') ? [workbook.SheetNames[0]] : workbook.SheetNames;
  const showGrid = options.excelGridlines !== false;

  for (const sheetName of sheetNames) {
    const sheet = workbook.Sheets[sheetName];
    const sheetHtml = XLSX.utils.sheet_to_html(sheet, { header: '', footer: '' });
    html += `
    <div class="sheet-section ${showGrid ? 'grid-borders' : 'no-grid'}">
      <h2 class="sheet-title">${escapeHtml(sheetName)}</h2>
      <div class="table-wrap">
        ${sheetHtml}
      </div>
    </div>`;
  }
  html += `</div>`;
  return html;
}

// PowerPoint (.pptx) -> HTML Slides
async function convertPptxToHtml(filePath) {
  const buf = await fs.promises.readFile(filePath);
  const zip = await JSZip.loadAsync(buf);

  // Read slide list from ppt/presentation.xml if available
  const slideFiles = Object.keys(zip.files).filter(k => /^ppt\/slides\/slide\d+\.xml$/i.test(k));
  // Sort naturally by slide number: slide1, slide2, slide10...
  slideFiles.sort((a, b) => {
    const numA = parseInt((a.match(/\d+/) || [0])[0], 10);
    const numB = parseInt((b.match(/\d+/) || [0])[0], 10);
    return numA - numB;
  });

  if (!slideFiles.length) {
    return `<div class="slide-page"><h1>Presentation</h1><p>No slides found.</p></div>`;
  }

  // Pre-load media files (images) into base64 data URIs
  const mediaMap = {};
  for (const fileName of Object.keys(zip.files)) {
    if (fileName.startsWith('ppt/media/')) {
      const ext = path.extname(fileName).toLowerCase().replace('.', '');
      const mime = ext === 'png' ? 'image/png' : ext === 'jpg' || ext === 'jpeg' ? 'image/jpeg' : 'image/png';
      const fileData = await zip.files[fileName].async('base64');
      mediaMap[path.basename(fileName)] = `data:${mime};base64,${fileData}`;
    }
  }

  let html = `<div class="presentation-container">`;

  for (let i = 0; i < slideFiles.length; i++) {
    const slidePath = slideFiles[i];
    const slideXml = await zip.files[slidePath].async('string');

    // Extract text paragraphs
    const paragraphs = [];
    const pMatches = slideXml.match(/<a:p[\s>].*?<\/a:p>/gs) || [];
    for (const pXml of pMatches) {
      const tMatches = pXml.match(/<a:t[^>]*>(.*?)<\/a:t>/gs) || [];
      const textParts = tMatches.map(t => t.replace(/<[^>]+>/g, '')).filter(Boolean);
      const text = textParts.join('').trim();
      if (text) paragraphs.push(text);
    }

    // Check relationship file for images in this slide
    const relsPath = `ppt/slides/_rels/${path.basename(slidePath)}.rels`;
    const slideImages = [];
    if (zip.files[relsPath]) {
      const relsXml = await zip.files[relsPath].async('string');
      const targetMatches = relsXml.match(/Target="([^"]+)"/g) || [];
      for (const tm of targetMatches) {
        const target = tm.replace(/Target="|"/g, '');
        const imgName = path.basename(target);
        if (mediaMap[imgName]) slideImages.push(mediaMap[imgName]);
      }
    }

    html += `
    <div class="slide-page">
      <div class="slide-header">
        <span class="slide-number">Slide ${i + 1} of ${slideFiles.length}</span>
      </div>
      <div class="slide-content">`;

    if (paragraphs.length) {
      html += `<h2 class="slide-title">${escapeHtml(paragraphs[0])}</h2>`;
      if (paragraphs.length > 1) {
        html += `<ul class="slide-bullets">`;
        for (let j = 1; j < paragraphs.length; j++) {
          html += `<li>${escapeHtml(paragraphs[j])}</li>`;
        }
        html += `</ul>`;
      }
    } else {
      html += `<h2>(Visual Slide)</h2>`;
    }

    if (slideImages.length) {
      html += `<div class="slide-media-grid">`;
      for (const imgUri of slideImages) {
        html += `<img class="slide-img" src="${imgUri}" alt="Slide image">`;
      }
      html += `</div>`;
    }

    html += `
      </div>
    </div>`;
  }

  html += `</div>`;
  return html;
}

// Markdown (.md) -> HTML
async function convertMarkdownToHtml(filePath) {
  const content = await fs.promises.readFile(filePath, 'utf8');
  const bodyHtml = mdParser.render(content);
  return `<div class="markdown-body">${bodyHtml}</div>`;
}

// Plain Text / Code / CSV -> HTML
async function convertTextToHtml(filePath, ext) {
  const content = await fs.promises.readFile(filePath, 'utf8');
  const base = path.basename(filePath);

  if (ext === 'csv' || ext === 'tsv') {
    const workbook = XLSX.read(content, { type: 'string' });
    const sheet = workbook.Sheets[workbook.SheetNames[0]];
    const tableHtml = XLSX.utils.sheet_to_html(sheet);
    return `<div class="spreadsheet-container"><h2 class="sheet-title">${escapeHtml(base)}</h2>${tableHtml}</div>`;
  }

  if (['html', 'htm'].includes(ext)) {
    return content;
  }

  return `
<div class="text-document">
  <div class="text-header">
    <strong>${escapeHtml(base)}</strong>
  </div>
  <pre class="text-content"><code>${escapeHtml(content)}</code></pre>
</div>`;
}

// ─────────────────────────────────────────────────────────────────────────────
// 3. Render HTML to Vector PDF via Chromium printToPDF
// ─────────────────────────────────────────────────────────────────────────────

// The hidden window that prints HTML to PDF is fully offline:
//   * it has its own in-memory session in which every request except data: URLs is refused,
//     so pictures, fonts, style sheets or scripts named in a document never reach the network;
//   * no permissions, no navigation, no pop-ups;
//   * the page carries a Content-Security-Policy that forbids all scripts in the document.
// JavaScript itself stays off for documents we do not generate (HTML and Markdown files).
// For our own spreadsheet HTML, the app (not the document) measures the tables so they
// can be fitted to the page.
let convertSession = null;
function getConvertSession() {
  if (convertSession) return convertSession;
  const { session } = require('electron');
  convertSession = session.fromPartition('eazy-convert-offline', { cache: false });
  convertSession.webRequest.onBeforeRequest((details, cb) => cb({ cancel: !/^(data|devtools):/i.test(details.url) }));
  convertSession.setPermissionRequestHandler((_wc, _p, cb) => cb(false));
  convertSession.setPermissionCheckHandler(() => false);
  return convertSession;
}

// Printable area of A4 with 15 mm margins, in CSS pixels (96 per inch).
const A4_PRINT_PX = {
  portrait: { w: (210 - 30) / 25.4 * 96, h: (297 - 30) / 25.4 * 96 },
  landscape: { w: (297 - 30) / 25.4 * 96, h: (210 - 30) / 25.4 * 96 },
};

async function renderHtmlToPdf(htmlBody, title = 'Document', opts = {}) {
  // A hidden window occasionally fails its first load right after another one was closed:
  // try again (a fresh window each time) before giving up.
  let lastErr;
  for (let attempt = 0; attempt < 3; attempt++) {
    try { return await renderHtmlToPdfOnce(htmlBody, title, opts); }
    catch (e) {
      lastErr = e;
      if (!/ERR_FAILED|ERR_ABORTED|destroyed/i.test(String((e && e.message) || e))) throw e;
      await new Promise(r => setTimeout(r, 250 * (attempt + 1)));
    }
  }
  throw lastErr;
}

async function renderHtmlToPdfOnce(htmlBody, title, { isLandscape = false, allowAppScript = false, excelFit = null } = {}) {
  const { BrowserWindow } = require('electron');

  const win = new BrowserWindow({
    show: false,
    width: 1200,
    height: 900,
    webPreferences: {
      session: getConvertSession(),
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      javascript: !!allowAppScript,
      webSecurity: true,
      images: true,
      webgl: false,
      plugins: false,
      spellcheck: false,
      navigateOnDragDrop: false,
    },
  });
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (e) => e.preventDefault());

  const fullHtml = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'; font-src data:">
<title>${escapeHtml(title)}</title>
<style>
  @page {
    size: ${isLandscape ? 'A4 landscape' : 'A4 portrait'};
    margin: 15mm 15mm 15mm 15mm;
  }
  *, *::before, *::after { box-sizing: border-box; }
  body {
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif;
    color: #1a1a1a;
    background: #ffffff;
    line-height: 1.6;
    margin: 0;
    padding: 0;
    -webkit-print-color-adjust: exact;
    print-color-adjust: exact;
  }
  h1, h2, h3, h4, h5, h6 { color: #0f172a; margin-top: 1.2em; margin-bottom: 0.5em; font-weight: 700; }
  h1 { font-size: 24pt; border-bottom: 2px solid #0066cc; padding-bottom: 6px; }
  h2 { font-size: 18pt; }
  h3 { font-size: 14pt; }
  p { margin: 0 0 10pt 0; }
  
  /* Tables */
  table { border-collapse: collapse; width: 100%; margin: 15pt 0; page-break-inside: auto; font-size: 10pt; }
  tr { page-break-inside: avoid; page-break-after: auto; }
  th, td { border: 1px solid #cbd5e1; padding: 6pt 10pt; text-align: left; vertical-align: top; }
  th { background-color: #0066cc !important; color: #ffffff !important; font-weight: 600; }
  tr:nth-child(even) td { background-color: #f8fafc; }
  
  /* Code & Text */
  pre {
    background: #f8fafc;
    border: 1px solid #e2e8f0;
    border-radius: 6px;
    padding: 12pt;
    font-family: Consolas, "Courier New", monospace;
    font-size: 9.5pt;
    white-space: pre-wrap;
    word-break: break-all;
    line-height: 1.45;
  }
  code { font-family: Consolas, monospace; background: #f1f5f9; padding: 2px 4px; border-radius: 3px; font-size: 9pt; }
  
  /* Images */
  img { max-width: 100%; height: auto; display: block; margin: 10pt auto; border-radius: 4px; }
  
  /* PowerPoint Slides */
  .slide-page {
    page-break-after: always;
    min-height: 185mm;
    border: 2px solid #0066cc;
    border-radius: 8px;
    padding: 24pt;
    margin-bottom: 20pt;
    background: #ffffff;
    display: flex;
    flex-direction: column;
    justify-content: flex-start;
  }
  .slide-header {
    border-bottom: 1px solid #e2e8f0;
    padding-bottom: 8pt;
    margin-bottom: 16pt;
    display: flex;
    justify-content: flex-end;
  }
  .slide-number { font-size: 9pt; color: #64748b; font-weight: 600; }
  .slide-title { font-size: 20pt; color: #0066cc; margin-top: 0; }
  .slide-bullets { font-size: 13pt; line-height: 1.8; margin-left: 20pt; }
  .slide-media-grid { display: flex; flex-wrap: wrap; gap: 12pt; justify-content: center; margin-top: 14pt; }
  .slide-img { max-height: 250px; max-width: 90%; object-fit: contain; border: 1px solid #cbd5e1; box-shadow: 0 2px 4px rgba(0,0,0,0.1); }
  
  /* Spreadsheets: gridlines only when asked for */
  .sheet-section.no-grid th, .sheet-section.no-grid td { border: none; }
  .sheet-section.no-grid tr:nth-child(even) td { background-color: transparent; }
  .sheet-section + .sheet-section { margin-top: 18pt; }
  .fit-page .sheet-section { page-break-after: always; }
  .fit-page .sheet-section:last-child { page-break-after: auto; }
  .fit-width .sheet-section table, .fit-page .sheet-section table { width: auto; }
  .fit-width td, .fit-page td { white-space: nowrap; }

  /* Header & Footer */
  .doc-watermark { font-size: 8pt; color: #94a3b8; text-align: right; margin-bottom: 10pt; }
</style>
</head>
<body class="${excelFit ? excelFit : ''}">
  <div class="doc-watermark">Created with Eazy PDF Editor — Vidyasagar Academy</div>
  ${htmlBody}
</body>
</html>`;

  try {
    // loadURL resolves on did-finish-load: the whole document, with its data: images, is ready.
    await win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(fullHtml)}`);

    if (allowAppScript && (excelFit === 'fit-width' || excelFit === 'fit-page')) {
      // Scale each sheet so it fits the printable width (and, for "fit-page", the height too).
      const area = A4_PRINT_PX[isLandscape ? 'landscape' : 'portrait'];
      await win.webContents.executeJavaScript(`(() => {
        const W = ${area.w.toFixed(1)}, H = ${area.h.toFixed(1)}, page = ${excelFit === 'fit-page'};
        for (const sec of document.querySelectorAll('.sheet-section')) {
          const w = sec.scrollWidth, h = sec.scrollHeight;
          let z = Math.min(1, W / Math.max(1, w));
          if (page) z = Math.min(z, (H - 56) / Math.max(1, h));
          if (z < 1) sec.style.zoom = String(Math.max(0.05, z));
        }
        return true;
      })()`, true);
    }

    const pdfBuffer = await win.webContents.printToPDF({
      printBackground: true,
      pageSize: 'A4',
      landscape: isLandscape,
      margins: { marginType: 'none' }, // @page CSS rules apply
    });

    await closeHiddenWindow(win);
    return new Uint8Array(pdfBuffer.buffer, pdfBuffer.byteOffset, pdfBuffer.byteLength);
  } catch (err) {
    await closeHiddenWindow(win);
    throw err;
  }
}

function closeHiddenWindow(win) {
  return new Promise((resolve) => {
    if (win.isDestroyed()) return resolve();
    win.once('closed', () => setTimeout(resolve, 60));
    win.close();
    setTimeout(() => { try { if (!win.isDestroyed()) win.destroy(); } catch (_) { /* ignore */ } resolve(); }, 1500);
  });
}

// ─────────────────────────────────────────────────────────────────────────────
// 4. Master Converter Function: Convert any file to PDF bytes
// ─────────────────────────────────────────────────────────────────────────────

async function convertFileToPdf(filePath, options = {}) {
  const ext = path.extname(filePath).toLowerCase().replace('.', '');
  const title = path.basename(filePath);

  // If already a PDF, read bytes directly
  if (ext === 'pdf') {
    const buf = await fs.promises.readFile(filePath);
    return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
  }

  // 1. First attempt: Native Office COM (on Windows)
  const comBytes = await tryOfficeComConvert(filePath, ext, options);
  if (comBytes) {
    return comBytes;
  }

  // 2. Pure JavaScript Fallbacks
  let html = '';
  let isLandscape = false;
  let excelFit = null;

  if (['docx', 'doc', 'dotx', 'dot', 'rtf'].includes(ext)) {
    html = await convertDocxToHtml(filePath);
  } else if (['xlsx', 'xls', 'xlsm', 'xlsb', 'csv', 'tsv', 'ods'].includes(ext)) {
    html = await convertExcelToHtml(filePath, options);
    excelFit = options.excelFit || 'fit-width';
    // "Actual size" keeps portrait pages; fitted sheets use landscape (more width).
    isLandscape = excelFit !== 'actual';
  } else if (['pptx', 'ppt', 'ppsx', 'pps'].includes(ext)) {
    html = await convertPptxToHtml(filePath);
    isLandscape = true; // Slides are widescreen / landscape
  } else if (['md', 'markdown'].includes(ext)) {
    html = await convertMarkdownToHtml(filePath);
  } else if (['txt', 'html', 'htm', 'json', 'xml', 'log', 'css', 'js', 'py', 'c', 'cpp', 'java'].includes(ext)) {
    html = await convertTextToHtml(filePath, ext);
  } else if (['jpg', 'jpeg', 'png', 'webp', 'bmp', 'gif', 'svg'].includes(ext)) {
    // Render high-res image page
    const fileBytes = await fs.promises.readFile(filePath);
    const mime = ext === 'png' ? 'image/png' : ext === 'svg' ? 'image/svg+xml' : ext === 'webp' ? 'image/webp' : 'image/jpeg';
    const b64 = fileBytes.toString('base64');
    html = `<div style="text-align:center; padding:10mm 0;"><img src="data:${mime};base64,${b64}" style="max-width:100%; max-height:260mm; object-fit:contain; margin:auto;" alt="${escapeHtml(title)}"></div>`;
  } else {
    // Generic fallback for any other file type: read as text or binary hex view
    try {
      html = await convertTextToHtml(filePath, ext);
    } catch {
      throw new Error(`Unsupported file type: .${ext}`);
    }
  }

  // Render to PDF via Chromium
  // Only our own spreadsheet HTML may be measured by the app; documents never run scripts.
  return await renderHtmlToPdf(html, title, { isLandscape, excelFit, allowAppScript: !!excelFit });
}

module.exports = {
  convertFileToPdf,
  renderHtmlToPdf,
};
