// Eazy PDF Editor - documents as printable HTML pages (built-in converter).
// Copyright (C) 2026 Vidyasagar Academy - GPL-3.0-or-later
//
// Used for text, Markdown, web pages, CSV and, when Microsoft Office is not installed, for
// new-format Word, Excel and PowerPoint files. The page made here is printed to PDF by a
// hidden window that runs no scripts and loads nothing from the network.
// This module and its libraries load only when a document is first converted.
import mammoth from 'mammoth';
import * as XLSX from 'xlsx';
import MarkdownIt from 'markdown-it';
import JSZip from 'jszip';
import type { ConvertOptions } from './api';

export interface HtmlPage { html: string; landscape: boolean }

const md = new MarkdownIt({ html: true, linkify: true, typographer: true });

export const TEXT_EXTS = ['txt', 'md', 'markdown', 'html', 'htm', 'json', 'xml', 'log', 'csv', 'tsv', 'css', 'js', 'ts', 'py', 'c', 'cpp', 'h', 'java', 'ini', 'yaml', 'yml'];

function esc(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

/** Text from bytes: UTF-8 (with or without BOM) or UTF-16 with BOM; old 8-bit files as Windows-1252. */
export function decodeText(b: Uint8Array): string {
  if (b.length >= 2 && b[0] === 0xFF && b[1] === 0xFE) return new TextDecoder('utf-16le').decode(b.subarray(2));
  if (b.length >= 2 && b[0] === 0xFE && b[1] === 0xFF) return new TextDecoder('utf-16be').decode(b.subarray(2));
  try { return new TextDecoder('utf-8', { fatal: true }).decode(b); }
  catch { return new TextDecoder('windows-1252').decode(b); }
}

// ── The page ───────────────────────────────────────────────────────────────────
// Printable area of A4 with 15 mm margins, in CSS pixels (96 per inch).
const A4_PRINT_PX = {
  portrait: { w: (210 - 30) / 25.4 * 96, h: (297 - 30) / 25.4 * 96 },
  landscape: { w: (297 - 30) / 25.4 * 96, h: (210 - 30) / 25.4 * 96 },
};

const CONTENT_CSS = `
  *, *::before, *::after { box-sizing: border-box; }
  .page-root { font-family: "Segoe UI", "Nirmala UI", Roboto, "Helvetica Neue", Arial, sans-serif; color: #1a1a1a; background: #fff; line-height: 1.6; font-size: 11pt; }
  h1, h2, h3, h4, h5, h6 { color: #0f172a; margin-top: 1.2em; margin-bottom: 0.5em; font-weight: 700; }
  h1 { font-size: 24pt; border-bottom: 2px solid #0066cc; padding-bottom: 6px; }
  h2 { font-size: 18pt; }
  h3 { font-size: 14pt; }
  p { margin: 0 0 10pt 0; }
  table { border-collapse: collapse; width: 100%; margin: 15pt 0; page-break-inside: auto; font-size: 10pt; }
  tr { page-break-inside: avoid; page-break-after: auto; }
  th, td { border: 1px solid #cbd5e1; padding: 6pt 10pt; text-align: left; vertical-align: top; }
  th { background-color: #0066cc; color: #fff; font-weight: 600; }
  tr:nth-child(even) td { background-color: #f8fafc; }
  pre { background: #f8fafc; border: 1px solid #e2e8f0; border-radius: 6px; padding: 12pt; font-family: Consolas, "Courier New", monospace; font-size: 9.5pt; white-space: pre-wrap; word-break: break-all; line-height: 1.45; }
  code { font-family: Consolas, monospace; background: #f1f5f9; padding: 2px 4px; border-radius: 3px; font-size: 9pt; }
  pre code { background: none; padding: 0; }
  img { max-width: 100%; height: auto; display: block; margin: 10pt auto; border-radius: 4px; }
  blockquote { margin: 0 0 10pt; padding: 4pt 12pt; border-left: 4px solid #cbd5e1; color: #475569; }
  .text-header { font-size: 10pt; color: #475569; border-bottom: 1px solid #e2e8f0; margin-bottom: 8pt; padding-bottom: 4pt; }
  .slide-page { page-break-after: always; break-inside: avoid; min-height: 160mm; border: 2px solid #0066cc; border-radius: 8px; padding: 24pt; background: #fff; display: flex; flex-direction: column; }
  .slide-page:last-child { page-break-after: auto; }
  .slide-header { border-bottom: 1px solid #e2e8f0; padding-bottom: 8pt; margin-bottom: 16pt; display: flex; justify-content: flex-end; }
  .slide-number { font-size: 9pt; color: #64748b; font-weight: 600; }
  .slide-title { font-size: 20pt; color: #0066cc; margin-top: 0; }
  .slide-bullets { font-size: 13pt; line-height: 1.8; margin-left: 20pt; }
  .slide-media-grid { display: flex; flex-wrap: wrap; gap: 12pt; justify-content: center; margin-top: 14pt; }
  .slide-img { max-height: 250px; max-width: 90%; object-fit: contain; border: 1px solid #cbd5e1; }
  .sheet-title { font-size: 14pt; margin: 0 0 6pt; }
  .sheet-section.no-grid th, .sheet-section.no-grid td { border: none; }
  .sheet-section.no-grid tr:nth-child(even) td { background-color: transparent; }
  .sheet-section + .sheet-section { margin-top: 18pt; }
  .fit-page .sheet-section { page-break-after: always; }
  .fit-page .sheet-section:last-child { page-break-after: auto; }
  .fit-width .sheet-section table, .fit-page .sheet-section table { width: auto; }
  .fit-width td, .fit-page td { white-space: nowrap; }
`;

function wrapPage(body: string, title: string, landscape: boolean, bodyClass = ''): string {
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'; font-src data:">
<title>${esc(title)}</title>
<style>
  @page { size: A4 ${landscape ? 'landscape' : 'portrait'}; margin: 15mm; }
  html, body { margin: 0; padding: 0; background: #fff; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
${CONTENT_CSS}
</style>
</head>
<body class="page-root ${bodyClass}">
${body}
</body>
</html>`;
}

// ── Formats ───────────────────────────────────────────────────────────────────
async function docxBody(bytes: Uint8Array): Promise<string> {
  const ab = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
  const result = await mammoth.convertToHtml({ arrayBuffer: ab });
  return `<div class="doc-body">${result.value || '<p>(Empty document)</p>'}</div>`;
}

function sheetsBody(bytes: Uint8Array, opts: ConvertOptions, textName?: string): string {
  const wb = textName != null
    ? XLSX.read(decodeText(bytes), { type: 'string', FS: textName.toLowerCase().endsWith('.tsv') ? '\t' : undefined })
    : XLSX.read(bytes, { type: 'array' });
  const names = opts.excelSheets === 'first' ? wb.SheetNames.slice(0, 1) : wb.SheetNames;
  const grid = opts.excelGridlines !== false ? 'grid-borders' : 'no-grid';
  let html = '<div class="spreadsheet-container">';
  for (const name of names) {
    const sheet = wb.Sheets[name];
    if (!sheet) continue;
    const table = XLSX.utils.sheet_to_html(sheet, { header: '', footer: '' });
    html += `<div class="sheet-section ${grid}"><h2 class="sheet-title">${esc(textName ?? name)}</h2><div class="table-wrap">${table}</div></div>`;
  }
  return html + '</div>';
}

async function pptxBody(bytes: Uint8Array): Promise<string> {
  const zip = await JSZip.loadAsync(bytes);
  const num = (k: string) => parseInt((k.match(/(\d+)\.xml$/) || ['', '0'])[1], 10);
  const slides = Object.keys(zip.files).filter(k => /^ppt\/slides\/slide\d+\.xml$/i.test(k)).sort((a, b) => num(a) - num(b));
  if (!slides.length) return '<div class="slide-page"><h1>Presentation</h1><p>No slides found.</p></div>';

  const MIME: Record<string, string> = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', bmp: 'image/bmp', webp: 'image/webp', svg: 'image/svg+xml' };
  const media: Record<string, string> = {};
  for (const f of Object.keys(zip.files)) {
    if (!f.startsWith('ppt/media/')) continue;
    const ext = (f.split('.').pop() || '').toLowerCase();
    if (!MIME[ext]) continue;            // EMF/WMF pictures cannot be shown by a browser
    media[f.split('/').pop()!] = `data:${MIME[ext]};base64,${await zip.files[f].async('base64')}`;
  }
  const parser = new DOMParser();
  let html = '';
  for (let i = 0; i < slides.length; i++) {
    const xml = parser.parseFromString(await zip.files[slides[i]].async('string'), 'application/xml');
    const paras: string[] = [];
    for (const p of Array.from(xml.getElementsByTagNameNS('*', 'p'))) {
      if (p.namespaceURI && !/drawingml/.test(p.namespaceURI)) continue;
      const t = Array.from(p.getElementsByTagNameNS('*', 't')).map(n => n.textContent || '').join('').trim();
      if (t) paras.push(t);
    }
    const imgs: string[] = [];
    const rels = zip.files[`ppt/slides/_rels/${slides[i].split('/').pop()}.rels`];
    if (rels) {
      const r = parser.parseFromString(await rels.async('string'), 'application/xml');
      for (const rel of Array.from(r.getElementsByTagNameNS('*', 'Relationship'))) {
        const target = (rel.getAttribute('Target') || '').split('/').pop() || '';
        if (media[target]) imgs.push(media[target]);
      }
    }
    html += `<div class="slide-page"><div class="slide-header"><span class="slide-number">Slide ${i + 1} of ${slides.length}</span></div><div class="slide-content">`;
    if (paras.length) {
      html += `<h2 class="slide-title">${esc(paras[0])}</h2>`;
      if (paras.length > 1) html += `<ul class="slide-bullets">${paras.slice(1).map(p => `<li>${esc(p)}</li>`).join('')}</ul>`;
    }
    if (imgs.length) html += `<div class="slide-media-grid">${imgs.map(u => `<img class="slide-img" src="${u}" alt="">`).join('')}</div>`;
    html += '</div></div>';
  }
  return html;
}

/** A web page keeps its own markup; its scripts never run (the print window forbids them). */
function htmlDocumentBody(text: string): string {
  const doc = new DOMParser().parseFromString(text, 'text/html');
  doc.querySelectorAll('script, iframe, object, embed, link, meta, base, form').forEach(n => n.remove());
  const styles = Array.from(doc.querySelectorAll('style')).map(s => s.outerHTML).join('\n');
  return styles + doc.body.innerHTML;
}

// ── Excel fit, measured here because the print window runs no scripts ───────────────────
function fitSheets(body: string, fit: string, landscape: boolean): string {
  if (fit !== 'fit-width' && fit !== 'fit-page') return body;
  const area = A4_PRINT_PX[landscape ? 'landscape' : 'portrait'];
  const host = document.createElement('div');
  host.style.cssText = `position:fixed;left:-100000px;top:0;width:${area.w}px;visibility:hidden;pointer-events:none;`;
  const root = host.attachShadow({ mode: 'open' });
  root.innerHTML = `<style>${CONTENT_CSS}</style><div class="page-root ${fit}">${body}</div>`;
  document.body.appendChild(host);
  try {
    for (const sec of Array.from(root.querySelectorAll<HTMLElement>('.sheet-section'))) {
      let z = Math.min(1, area.w / Math.max(1, sec.scrollWidth));
      if (fit === 'fit-page') z = Math.min(z, (area.h - 56) / Math.max(1, sec.scrollHeight));
      if (z < 1) sec.style.zoom = String(Math.max(0.05, Math.round(z * 1000) / 1000));
    }
    return (root.lastElementChild as HTMLElement).innerHTML;
  } finally {
    host.remove();
  }
}

/** Old binary formats that only Microsoft Office can read. */
export const NEEDS_OFFICE = ['doc', 'dot', 'rtf', 'docm', 'ppt', 'pps', 'pptm'];

/** The printable page for a file, or an error the user can read. */
export async function buildHtml(name: string, bytes: Uint8Array, opts: ConvertOptions): Promise<HtmlPage> {
  const ext = (name.split('.').pop() || '').toLowerCase();
  if (NEEDS_OFFICE.includes(ext)) {
    throw new Error(`"${name}" is in an older Office format that needs Microsoft Office to convert. Install Microsoft Office, or save the file as ${ext.startsWith('p') ? '.pptx' : '.docx'} and convert that.`);
  }
  const ole = bytes.length >= 8 && bytes[0] === 0xD0 && bytes[1] === 0xCF && bytes[2] === 0x11 && bytes[3] === 0xE0;
  if (ole && /^(docx|dotx|xlsx|xlsm|pptx|ppsx)$/.test(ext)) {
    throw new Error(`"${name}" is protected with a password. Open it in Microsoft Office, remove the password (File > Info > Protect), save it, and convert it again.`);
  }
  if (['docx', 'dotx'].includes(ext)) return { html: wrapPage(await docxBody(bytes), name, false), landscape: false };
  if (['xlsx', 'xls', 'xlsm', 'xlsb', 'ods', 'csv', 'tsv'].includes(ext)) {
    const fit = opts.excelFit || 'fit-width';
    const landscape = fit !== 'actual';     // fitted sheets get the wider landscape page
    const body = sheetsBody(bytes, opts, ['csv', 'tsv'].includes(ext) ? name : undefined);
    return { html: wrapPage(fitSheets(body, fit, landscape), name, landscape, fit), landscape };
  }
  if (['pptx', 'ppsx'].includes(ext)) return { html: wrapPage(await pptxBody(bytes), name, true), landscape: true };
  if (['md', 'markdown'].includes(ext)) return { html: wrapPage(`<div class="markdown-body">${md.render(decodeText(bytes))}</div>`, name, false), landscape: false };
  if (['html', 'htm'].includes(ext)) return { html: wrapPage(htmlDocumentBody(decodeText(bytes)), name, false), landscape: false };
  const IMG: Record<string, string> = { jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', gif: 'image/gif', bmp: 'image/bmp', webp: 'image/webp', svg: 'image/svg+xml' };
  if (IMG[ext]) {
    let bin = '';
    for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    const body = `<div style="text-align:center"><img src="data:${IMG[ext]};base64,${btoa(bin)}" style="max-width:100%;max-height:262mm;object-fit:contain;margin:auto" alt=""></div>`;
    return { html: wrapPage(body, name, false), landscape: false };
  }
  const bom = bytes.length >= 2 && ((bytes[0] === 0xFF && bytes[1] === 0xFE) || (bytes[0] === 0xFE && bytes[1] === 0xFF));
  if (!bom && bytes.subarray(0, 8192).includes(0)) throw new Error(`"${name}" is not a document that can be converted to PDF.`);
  const body = `<div class="text-document"><div class="text-header"><strong>${esc(name)}</strong></div><pre class="text-content"><code>${esc(decodeText(bytes))}</code></pre></div>`;
  return { html: wrapPage(body, name, false), landscape: false };
}
