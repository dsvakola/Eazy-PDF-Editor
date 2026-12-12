import * as PDFLib from 'pdf-lib';
import * as vra from './api';
import { $, $$, baseName, closeModal, esc, loadPdfLib, openFile, pdfLoad, readPdfUnlocked, showModal, toast, errMsg, canvasBlob } from './core';
import { PdfText } from './pdf-text';
import { ConvertJob, convertToPdf, isCancelled } from './convert';
import { dropUnusedObjects, syncSearchUI } from './features';
import { stopAutoScroll, updateEditBar, updateStatusBar } from './editor';
// Eazy PDF Editor — 100% Lossless PDF Creation, Merging & Protection Engine
// Copyright (C) 2026 Vidyasagar Academy — GPL-3.0-or-later

interface ConvItem {
  id: string;
  path: string;
  name: string;
  size: number;
  ext: string;
  type: string;
  bytes: Uint8Array;
  pageCount: number;
  dimensions: null;
  rotation: number;
  pageRange: string;
  thumbUrl: string | null;
  imgType: string | null;
  convSig: string | null;
}
type LayoutOpts = { retainOriginal: boolean; qualityLevel: number; dpi: number; colorMode: string; autocontrast: boolean; layoutSize: string; layoutOrient: string; layoutMargin: number; imgFit: string; imgBorder: string };
type Affine = number[];
interface Box { x: number; y: number; w: number; h: number; cx: number; cy: number; cw: number; ch: number }

const converterState: { files: ConvItem[]; activeTab: string; mergeMode: string; converting: boolean } = {
  files: [],       // Array of file items
  activeTab: 'compression', // 'compression' | 'view' | 'images' | 'protection' | 'headerfooter' | 'excel' | 'layout' | 'optimization'
  mergeMode: 'merge',
  converting: false,
};

let convIdCounter = 1;

/** The Excel options set in Creator Studio. */
function currentExcelOptions(): vra.ConvertOptions {
  return {
    excelSheets: ($<HTMLSelectElement>('#conv-xl-sheets')?.value || 'all') as vra.ConvertOptions['excelSheets'],
    excelGridlines: $<HTMLInputElement>('#conv-xl-gridlines')?.checked !== false,
    excelFit: ($<HTMLSelectElement>('#conv-xl-fit')?.value || 'fit-width') as vra.ConvertOptions['excelFit'],
  };
}

// The Excel options in force; a spreadsheet is converted again when they change.
function excelOptionSignature() {
  return [$<HTMLSelectElement>('#conv-xl-sheets')?.value || 'all', $<HTMLInputElement>('#conv-xl-gridlines')?.checked !== false, $<HTMLSelectElement>('#conv-xl-fit')?.value || 'fit-width'].join('|');
}

// ── Image helpers ────────────────────────────────────────────────────────────
// What a file really is is decided by its first bytes, not by its extension.
function sniffImageType(b: Uint8Array): string | null {
  if (!b || b.length < 12) return null;
  if (b[0] === 0xFF && b[1] === 0xD8) return 'jpg';
  if (b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4E && b[3] === 0x47) return 'png';
  if (b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x38) return 'gif';
  if (b[0] === 0x42 && b[1] === 0x4D) return 'bmp';
  if (b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46 && b[8] === 0x57 && b[9] === 0x45 && b[10] === 0x42 && b[11] === 0x50) return 'webp';
  const head = new TextDecoder('utf-8').decode(b.subarray(0, Math.min(b.length, 2048)));
  if (/<svg[\s>]/i.test(head)) return 'svg';
  return null;
}
const IMG_MIME: Record<string, string> = { jpg: 'image/jpeg', png: 'image/png', gif: 'image/gif', bmp: 'image/bmp', webp: 'image/webp', svg: 'image/svg+xml' };
const mimeForExt = (ext: string) => IMG_MIME[ext === 'jpeg' ? 'jpg' : ext] || 'image/jpeg';

// EXIF orientation (1-8) of a JPEG; 1 when there is none. Phones store photos "sideways"
// plus this tag; viewers turn them upright, so we must too.
function readExifOrientation(b: Uint8Array): number {
  try {
    let i = 2;
    while (i + 4 < b.length) {
      if (b[i] !== 0xFF) { i++; continue; }
      const marker = b[i + 1];
      if (marker === 0xDA || marker === 0xD9) break;
      const len = (b[i + 2] << 8) | b[i + 3];
      if (marker === 0xE1 && b[i + 4] === 0x45 && b[i + 5] === 0x78 && b[i + 6] === 0x69 && b[i + 7] === 0x66) {
        const t = i + 10;                                   // start of the TIFF header
        const le = b[t] === 0x49;
        const u16 = (o: number) => le ? (b[o] | (b[o + 1] << 8)) : ((b[o] << 8) | b[o + 1]);
        const u32 = (o: number) => le ? (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0 : ((b[o] << 24) | (b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3]) >>> 0;
        const ifd = t + u32(t + 4);
        const n = u16(ifd);
        for (let k = 0; k < n; k++) {
          const e = ifd + 2 + k * 12;
          if (u16(e) === 0x0112) { const v = u16(e + 8); return v >= 1 && v <= 8 ? v : 1; }
        }
        return 1;
      }
      i += 2 + len;
    }
  } catch (e) { /* damaged EXIF: treat as upright */ }
  return 1;
}

function svgIntrinsicSize(bytes: Uint8Array) {
  const text = new TextDecoder('utf-8').decode(bytes.subarray(0, Math.min(bytes.length, 4096)));
  const tag = (text.match(/<svg[^>]*>/i) || [''])[0];
  const num = (name: string) => { const m = tag.match(new RegExp('\\s' + name + '\\s*=\\s*["\']\\s*([\\d.]+)\\s*(px|pt)?', 'i')); return m ? parseFloat(m[1]) * (m[2] === 'pt' ? 96 / 72 : 1) : 0; };
  let w = num('width'), h = num('height');
  if (!w || !h) {
    const vb = tag.match(/viewBox\s*=\s*["']\s*[-\d.]+[\s,]+[-\d.]+[\s,]+([\d.]+)[\s,]+([\d.]+)/i);
    if (vb) { w = parseFloat(vb[1]); h = parseFloat(vb[2]); }
  }
  return (w > 0 && h > 0) ? { w, h } : { w: 1000, h: 1000 };
}

function loadImageElement(bytes: Uint8Array, mime: string): Promise<HTMLImageElement> {
  const url = URL.createObjectURL(new Blob([bytes as Uint8Array<ArrayBuffer>], { type: mime }));
  return new Promise<HTMLImageElement>((resolve, reject) => {
    const img = new Image();
    img.onload = () => { URL.revokeObjectURL(url); resolve(img); };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('This image could not be read (it may be damaged or in an unsupported variant).')); };
    img.src = url;
  });
}

const MAX_IMAGE_PIXELS = 60e6;   // keeps one canvas inside what the graphics driver allows

// Draws any browser-readable image (WebP, BMP, GIF, SVG, odd JPEGs) onto a canvas.
// The browser already turns JPEGs upright (EXIF), so the result has orientation 1.
async function decodeToCanvas(bytes: Uint8Array, type: string, { whiteBackground = false, maxSide = 0 } = {}) {
  const img = await loadImageElement(bytes, IMG_MIME[type] || 'image/png');
  let w = img.naturalWidth || img.width, h = img.naturalHeight || img.height;
  if (type === 'svg') {
    // Vector pictures are drawn large enough to stay sharp when printed.
    const sz = svgIntrinsicSize(bytes);
    const k = Math.max(1, 2400 / Math.max(sz.w, sz.h));
    w = Math.round(sz.w * k); h = Math.round(sz.h * k);
  }
  if (maxSide && Math.max(w, h) > maxSide) { const k = maxSide / Math.max(w, h); w = Math.round(w * k); h = Math.round(h * k); }
  if (w * h > MAX_IMAGE_PIXELS) { const k = Math.sqrt(MAX_IMAGE_PIXELS / (w * h)); w = Math.floor(w * k); h = Math.floor(h * k); }
  w = Math.max(1, w); h = Math.max(1, h);
  const canvas = document.createElement('canvas');
  canvas.width = w; canvas.height = h;
  const ctx = canvas.getContext('2d')!;
  if (whiteBackground) { ctx.fillStyle = '#ffffff'; ctx.fillRect(0, 0, w, h); }
  ctx.drawImage(img, 0, 0, w, h);
  return { canvas, ctx, w, h };
}

async function imageToPngBytes(bytes: Uint8Array, type: string) {
  const { canvas } = await decodeToCanvas(bytes, type);
  const blob = await canvasBlob(canvas, 'image/png');
  canvas.width = canvas.height = 0;
  return new Uint8Array(await blob.arrayBuffer());
}

// ── Colour mode and auto-contrast on a canvas (images and rendered PDF pages) ──
function applyColorAndContrast(ctx: CanvasRenderingContext2D, w: number, h: number, { colorMode = 'color', autocontrast = false } = {}) {
  if (colorMode === 'color' && !autocontrast) return;
  const imgData = ctx.getImageData(0, 0, w, h);
  const d = imgData.data;
  if (autocontrast) {
    let minLum = 255, maxLum = 0;
    for (let i = 0; i < d.length; i += 4) {
      const lum = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
      if (lum < minLum) minLum = lum;
      if (lum > maxLum) maxLum = lum;
    }
    if (maxLum > minLum && (minLum > 10 || maxLum < 245)) {
      const f = 255 / (maxLum - minLum);
      for (let i = 0; i < d.length; i += 4) {
        d[i] = Math.min(255, Math.max(0, (d[i] - minLum) * f));
        d[i + 1] = Math.min(255, Math.max(0, (d[i + 1] - minLum) * f));
        d[i + 2] = Math.min(255, Math.max(0, (d[i + 2] - minLum) * f));
      }
    }
  }
  if (colorMode === 'gray' || colorMode === 'mono') {
    const mono = colorMode === 'mono';
    for (let i = 0; i < d.length; i += 4) {
      const lum = Math.round(0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2]);
      const v = mono ? (lum >= 128 ? 255 : 0) : lum;
      d[i] = d[i + 1] = d[i + 2] = v;
    }
  }
  ctx.putImageData(imgData, 0, 0);
}

const QUALITY_MAP: Record<number, number> = { 1: 0.22, 2: 0.32, 3: 0.42, 4: 0.52, 5: 0.62, 6: 0.72, 7: 0.80, 8: 0.88, 9: 0.94, 10: 0.98 };

// ── Image Quality, DPI Downsampling & Color Mode Processing (when not "retain original") ──
// Returns { bytes, kind: 'jpg' } (upright, EXIF already applied by the browser).
async function recompressImage(bytes: Uint8Array, type: string, { qualityLevel = 8, dpi = 300, colorMode = 'color', autocontrast = false }: { qualityLevel?: number; dpi?: number; colorMode?: string; autocontrast?: boolean }) {
  const first = await loadImageElement(bytes, IMG_MIME[type] || 'image/jpeg');
  let w = first.naturalWidth || first.width, h = first.naturalHeight || first.height;
  let maxSide = 0;
  if (type !== 'svg') {
    // Downsample if the resolution exceeds the target dpi on an A4 page (8.27 x 11.69 in)
    const maxW = Math.round(8.27 * dpi), maxH = Math.round(11.69 * dpi);
    if (w > maxW || h > maxH) maxSide = Math.round(Math.max(w * Math.min(maxW / w, maxH / h), h * Math.min(maxW / w, maxH / h)));
  } else maxSide = Math.round(11.69 * dpi);
  const { canvas, ctx, w: cw, h: ch } = await decodeToCanvas(bytes, type, { whiteBackground: true, maxSide });
  applyColorAndContrast(ctx, cw, ch, { colorMode, autocontrast });
  const blob = await canvasBlob(canvas, 'image/jpeg', QUALITY_MAP[qualityLevel] || 0.88);
  canvas.width = canvas.height = 0;
  return { bytes: new Uint8Array(await blob.arrayBuffer()), kind: 'jpg' };
}

// Embeds an image in the output PDF and tells how it must be turned to look upright.
// Returns { img: PDFImage, orient: EXIF orientation 1-8 of the stored pixels }.
async function embedImageItem(outDoc: PDFLib.PDFDocument, item: ConvItem, o: LayoutOpts): Promise<{ img: PDFLib.PDFImage; orient: number }> {
  const type = item.imgType || 'jpg';
  if (!o.retainOriginal) {
    try {
      const r = await recompressImage(item.bytes, type, o);
      return { img: await outDoc.embedJpg(r.bytes), orient: 1 };
    } catch (e) { console.warn('Image recompression skipped:', e); }
  }
  // "Retain original": JPEG and PNG go in untouched (JPEG keeps its EXIF turn, applied by orient).
  if (type === 'jpg') {
    try { return { img: await outDoc.embedJpg(item.bytes), orient: readExifOrientation(item.bytes) }; } catch (e) { /* e.g. 12-bit JPEG: converted below */ }
  } else if (type === 'png') {
    try { return { img: await outDoc.embedPng(item.bytes), orient: 1 }; } catch (e) { /* unusual PNG: converted below */ }
  }
  // WebP, BMP, GIF, SVG (and anything above that PDF cannot hold) are converted to PNG first.
  const png = await imageToPngBytes(item.bytes, type === 'jpg' || type === 'png' ? type : type);
  return { img: await outDoc.embedPng(png), orient: 1 };
}

// ── Placing an image with EXIF turn + the user's rotation ────────────────────
// Affine maps of the unit square (u,v with v pointing up): stored pixels -> upright picture.
// [a, b, c, d, e, f]  with  X = a*u + c*v + e ,  Y = b*u + d*v + f
const EXIF_MATRIX: Record<number, Affine> = {
  1: [1, 0, 0, 1, 0, 0], 2: [-1, 0, 0, 1, 1, 0], 3: [-1, 0, 0, -1, 1, 1], 4: [1, 0, 0, -1, 0, 1],
  5: [0, -1, -1, 0, 1, 1], 6: [0, -1, 1, 0, 0, 1], 7: [0, 1, 1, 0, 0, 0], 8: [0, 1, -1, 0, 1, 0],
};
const ROT_MATRIX: Record<number, Affine> = { 0: EXIF_MATRIX[1], 90: EXIF_MATRIX[6], 180: EXIF_MATRIX[3], 270: EXIF_MATRIX[8] };   // clockwise
function composeAffine(m2: Affine, m1: Affine): Affine {        // apply m1 first, then m2
  const [a1, b1, c1, d1, e1, f1] = m1, [a2, b2, c2, d2, e2, f2] = m2;
  return [a2 * a1 + c2 * b1, b2 * a1 + d2 * b1, a2 * c1 + c2 * d1, b2 * c1 + d2 * d1, a2 * e1 + c2 * f1 + e2, b2 * e1 + d2 * f1 + f2];
}
const imageTurn = (orient: number, rotation: number): Affine => composeAffine(ROT_MATRIX[((rotation % 360) + 360) % 360 || 0], EXIF_MATRIX[orient] || EXIF_MATRIX[1]);

// Size of the picture as it is seen (axes swap for quarter turns).
function uprightSize(img: PDFLib.PDFImage, turn: Affine) { return turn[0] === 0 ? { w: img.height, h: img.width } : { w: img.width, h: img.height }; }

// Draw the (turned) image so that it fills the box x,y,w,h; clip = cut off what sticks out.
function drawTurnedImage(page: PDFLib.PDFPage, img: PDFLib.PDFImage, turn: Affine, box: Box, { clip = false } = {}) {
  const { pushGraphicsState, popGraphicsState, concatTransformationMatrix, drawObject, rectangle, clip: clipOp, endPath } = PDFLib;
  const name = page.node.newXObject('Image', img.ref);
  const [a, b, c, d, e, f] = turn;
  const ops = [pushGraphicsState()];
  if (clip) ops.push(rectangle(box.cx, box.cy, box.cw, box.ch), clipOp(), endPath());
  ops.push(concatTransformationMatrix(box.w * a, box.h * b, box.w * c, box.h * d, box.x + box.w * e, box.y + box.h * f), drawObject(name), popGraphicsState());
  page.pushOperators(...ops);
}

// ── Paper size, orientation, margin and fit for one piece of content ─────────
const PAGE_SIZES: Record<string, number[]> = { a4: [595.28, 841.89], letter: [612.0, 792.0], legal: [612.0, 1008.0], a3: [841.89, 1190.55], a5: [419.53, 595.28] };
const MM = 72 / 25.4;
function computeLayout(sw: number, sh: number, o: LayoutOpts, fit = 'contain') {
  const m = (o.layoutMargin || 0) * MM;
  let pw: number, ph: number;
  if (o.layoutSize === 'original') {
    pw = sw; ph = sh;
    if ((o.layoutOrient === 'portrait' && pw > ph) || (o.layoutOrient === 'landscape' && pw < ph)) [pw, ph] = [ph, pw];
  } else {
    const [a, b] = PAGE_SIZES[o.layoutSize] || PAGE_SIZES.a4;
    const land = o.layoutOrient === 'landscape' || (o.layoutOrient === 'auto' && sw > sh);
    pw = land ? Math.max(a, b) : Math.min(a, b); ph = land ? Math.min(a, b) : Math.max(a, b);
  }
  const aw = Math.max(10, pw - 2 * m), ah = Math.max(10, ph - 2 * m);
  let w: number, h: number;
  if (fit === 'natural') { w = sw; h = sh; }
  else { const k = fit === 'cover' ? Math.max(aw / sw, ah / sh) : Math.min(aw / sw, ah / sh); w = sw * k; h = sh * k; }
  return { pageW: pw, pageH: ph, x: m + (aw - w) / 2, y: m + (ah - h) / 2, w, h, cx: m, cy: m, cw: aw, ch: ah, clip: fit === 'cover' };
}

function drawImageBorder(page: PDFLib.PDFPage, x: number, y: number, w: number, h: number, kind: string) {
  const { rgb } = PDFLib;
  if (kind === 'thin') page.drawRectangle({ x, y, width: w, height: h, borderColor: rgb(0.5, 0.5, 0.5), borderWidth: 1 });
  else if (kind === 'medium') page.drawRectangle({ x, y, width: w, height: h, borderColor: rgb(0.2, 0.2, 0.2), borderWidth: 2 });
  else if (kind === 'frame') page.drawRectangle({ x: Math.max(2, x - 3), y: Math.max(2, y - 3), width: w + 6, height: h + 6, borderColor: rgb(0.15, 0.15, 0.15), borderWidth: 2.5 });
}

// Grid shapes for "images per page": [columns, rows, landscape page?]
const GRID_SHAPES: Record<string, [number, number, boolean]> = { '2v': [1, 2, false], '2h': [2, 1, true], '4': [2, 2, false], '6': [2, 3, false], '9': [3, 3, false] };

// ── Parse page range string (e.g. "1-5, 8, 10-end" or "all") ──────────────────
export function parsePageRange(rangeStr: string, totalPages: number): number[] {
  if (!rangeStr || rangeStr.trim().toLowerCase() === 'all') {
    return Array.from({ length: totalPages }, (_, i) => i);
  }
  const result = new Set<number>();
  const parts = rangeStr.split(/[,;\s]+/);
  for (const part of parts) {
    if (!part) continue;
    if (part.includes('-')) {
      const [startStr, endStr] = part.split('-');
      const start = Math.max(1, parseInt(startStr, 10) || 1);
      const end = endStr.toLowerCase() === 'end' ? totalPages : Math.min(totalPages, parseInt(endStr, 10) || totalPages);
      for (let p = start; p <= end; p++) result.add(p - 1);
    } else {
      const p = parseInt(part, 10);
      if (p >= 1 && p <= totalPages) result.add(p - 1);
    }
  }
  const sorted = Array.from(result).sort((a, b) => a - b);
  return sorted.length ? sorted : Array.from({ length: totalPages }, (_, i) => i);
}

// ── Add files to Converter Queue ──────────────────────────────────────────────
export async function addFilesToConverter(filePaths: string[]) {
  if (!filePaths || !filePaths.length) return;
  const statusEl = $('#conv-status');
  if (statusEl) statusEl.textContent = 'Inspecting & preparing files…';

  // Files that are converted (not PDFs or pictures) share one progress panel with Pause/Cancel.
  const needsConversion = (p: string) => !['pdf', 'jpg', 'jpeg', 'png', 'webp', 'bmp', 'gif', 'svg'].includes((p.split('.').pop() || '').toLowerCase());
  const toConvert = filePaths.filter(needsConversion).length;
  const job = toConvert ? new ConvertJob(toConvert) : null;
  let converted = 0;

  for (const p of filePaths) {
    if (job?.cancelled) break;
    const ext = p.split('.').pop()!.toLowerCase();
    const isPdf = ext === 'pdf';
    const isImg = ['jpg', 'jpeg', 'png', 'webp', 'bmp', 'gif', 'svg'].includes(ext);
    const isWord = ['docx', 'doc', 'dotx', 'dot', 'rtf'].includes(ext);
    const isExcel = ['xlsx', 'xls', 'csv', 'tsv', 'xlsm', 'xlsb', 'ods'].includes(ext);
    const isPpt = ['pptx', 'ppt', 'ppsx', 'pps'].includes(ext);
    const isText = ['txt', 'md', 'markdown', 'html', 'htm', 'json', 'xml', 'log'].includes(ext);

    let fileType = isPdf ? 'pdf' : isImg ? 'image' : isWord ? 'word' : isExcel ? 'excel' : isPpt ? 'powerpoint' : isText ? 'text' : 'doc';
    const name = p.split(/[\\/]/).pop() || p;

    try {
      let bytes;
      const info = await vra.fileInfo(p);
      const id = 'conv-' + (convIdCounter++);

      if (!isPdf && !isImg) {
        job!.setFile(converted++, name);
        bytes = await convertToPdf(p, currentExcelOptions(), job!);
      } else {
        if (isPdf) {
          const r = await readPdfUnlocked(p);
          if (!r) continue;        // password box cancelled: this file is skipped
          bytes = r.bytes;
        } else {
          bytes = await vra.readFile(p);
        }
      }

      const item: ConvItem = {
        id,
        path: p,
        name,
        size: info.size || bytes.byteLength,
        ext,
        type: fileType,
        bytes,
        pageCount: 1,
        dimensions: null,
        rotation: 0,
        pageRange: 'all',
        thumbUrl: null,
        imgType: null,
        convSig: null,
      };
      if (isImg) {
        item.imgType = sniffImageType(bytes) || (ext === 'jpeg' ? 'jpg' : ext);
        item.ext = item.imgType;
      }
      if (fileType === 'excel') item.convSig = excelOptionSignature();

      if (isPdf || !isImg) {
        try {
          const doc = await loadPdfLib(bytes);
          item.pageCount = doc.getPageCount();
          // Render quick thumbnail of first page via PDF.js
          const pdfjsTask = pdfLoad({ data: bytes.slice(0) });
          const pdfDoc = await pdfjsTask.promise;
          const page = await pdfDoc.getPage(1);
          const vp = page.getViewport({ scale: 0.35 });
          const canvas = document.createElement('canvas');
          canvas.width = Math.floor(vp.width);
          canvas.height = Math.floor(vp.height);
          await page.render({ canvasContext: canvas.getContext('2d')!, viewport: vp }).promise;
          item.thumbUrl = canvas.toDataURL('image/jpeg', 0.85);
        } catch (e) {
          console.warn('Document inspection thumbnail fallback:', e);
        }
      } else if (isImg) {
        const blob = new Blob([bytes as Uint8Array<ArrayBuffer>], { type: IMG_MIME[item.imgType || ''] || mimeForExt(ext) });
        item.thumbUrl = URL.createObjectURL(blob);
      }

      converterState.files.push(item);
    } catch (err) {
      if (isCancelled(err)) break;
      console.error('Error loading file for converter:', p, err);
      toast(`Could not convert "${name}": ${errMsg(err)}`, 7000);
    }
  }
  if (job) {
    if (job.cancelled) toast('Conversion cancelled. The files converted so far stay in the list.', 5000);
    job.end();
  }

  renderConverterQueue();
  updateConverterOptionsSummary();
  if (statusEl) statusEl.textContent = '';
}

// ── Render the File Queue ────────────────────────────────────────────────────
function renderConverterQueue() {
  const container = $('#conv-file-list');
  const countBadge = $('#conv-queue-count');
  const emptyState = $('#conv-empty-state');
  const actionsBar = $('#conv-actions-bar');
  if (!container) return;

  const files = converterState.files;
  if (countBadge) countBadge.textContent = `${files.length} file${files.length === 1 ? '' : 's'}`;

  if (!files.length) {
    container.innerHTML = '';
    if (emptyState) emptyState.hidden = false;
    if (actionsBar) actionsBar.hidden = true;
    return;
  }

  if (emptyState) emptyState.hidden = true;
  if (actionsBar) actionsBar.hidden = false;
  container.innerHTML = '';

  files.forEach((file, index) => {
    const card = document.createElement('div');
    card.className = 'conv-card';
    card.dataset.id = file.id;

    const thumbHtml = file.thumbUrl
      ? `<img src="${file.thumbUrl}" alt="thumb" class="conv-thumb">`
      : `<div class="conv-thumb conv-thumb-placeholder">${file.type === 'pdf' ? '📄' : '🖼️'}</div>`;

    const sizeStr = (file.size / 1024 > 1024)
      ? `${(file.size / (1024 * 1024)).toFixed(1)} MB`
      : `${Math.round(file.size / 1024)} KB`;

    let typeBadge = '';
    if (file.type === 'pdf') {
      typeBadge = `<span class="conv-badge badge-pdf">📕 PDF · ${file.pageCount} page${file.pageCount === 1 ? '' : 's'}</span>`;
    } else if (file.type === 'word') {
      typeBadge = `<span class="conv-badge badge-word">📘 Word · ${file.pageCount} page${file.pageCount === 1 ? '' : 's'}</span>`;
    } else if (file.type === 'excel') {
      typeBadge = `<span class="conv-badge badge-excel">📊 Excel · ${file.pageCount} page${file.pageCount === 1 ? '' : 's'}</span>`;
    } else if (file.type === 'powerpoint') {
      typeBadge = `<span class="conv-badge badge-ppt">📙 PowerPoint · ${file.pageCount} slide${file.pageCount === 1 ? '' : 's'}</span>`;
    } else if (file.type === 'text') {
      typeBadge = `<span class="conv-badge badge-text">📝 Text/MD · ${file.pageCount} page${file.pageCount === 1 ? '' : 's'}</span>`;
    } else {
      typeBadge = `<span class="conv-badge badge-img">🖼️ ${file.ext.toUpperCase()} image</span>`;
    }

    card.innerHTML = `
      <div class="conv-card-left">
        <span class="conv-handle" title="Position #${index + 1}">${index + 1}</span>
        ${thumbHtml}
        <div class="conv-details">
          <div class="conv-name" title="${esc(file.path)}">${esc(file.name)}</div>
          <div class="conv-meta">
            ${typeBadge}
            <span class="conv-size">${sizeStr}</span>
            ${file.rotation ? `<span class="conv-rot-badge">↻ ${file.rotation}°</span>` : ''}
          </div>
        </div>
      </div>

      <div class="conv-card-right">
        ${file.type !== 'image' ? `
          <div class="conv-range-box" title="e.g. 1-5, 8 or 'all'">
            <label>Pages:</label>
            <input type="text" class="conv-range-input" value="${esc(file.pageRange)}" placeholder="all">
          </div>
        ` : ''}

        <button class="conv-btn-icon conv-btn-rotate" title="Rotate clockwise 90°">↻</button>
        <button class="conv-btn-icon conv-btn-up" title="Move Up" ${index === 0 ? 'disabled' : ''}>▲</button>
        <button class="conv-btn-icon conv-btn-down" title="Move Down" ${index === files.length - 1 ? 'disabled' : ''}>▼</button>
        <button class="conv-btn-icon conv-btn-remove" title="Remove file">✕</button>
      </div>
    `;

    // Wire events
    const rangeInp = card.querySelector<HTMLInputElement>('.conv-range-input');
    if (rangeInp) {
      rangeInp.onchange = (e) => {
        file.pageRange = (e.target as HTMLInputElement).value.trim() || 'all';
      };
    }

    card.querySelector<HTMLElement>('.conv-btn-rotate')!.onclick = () => {
      file.rotation = (file.rotation + 90) % 360;
      renderConverterQueue();
    };

    const upBtn = card.querySelector<HTMLButtonElement>('.conv-btn-up');
    if (upBtn) {
      upBtn.onclick = () => {
        if (index > 0) {
          const temp = files[index - 1];
          files[index - 1] = files[index];
          files[index] = temp;
          renderConverterQueue();
        }
      };
    }

    const downBtn = card.querySelector<HTMLButtonElement>('.conv-btn-down');
    if (downBtn) {
      downBtn.onclick = () => {
        if (index < files.length - 1) {
          const temp = files[index + 1];
          files[index + 1] = files[index];
          files[index] = temp;
          renderConverterQueue();
        }
      };
    }

    card.querySelector<HTMLElement>('.conv-btn-remove')!.onclick = () => {
      converterState.files.splice(index, 1);
      renderConverterQueue();
      updateConverterOptionsSummary();
    };

    container.appendChild(card);
  });
}

function updateConverterOptionsSummary() {
  const count = converterState.files.length;
  const btn = $<HTMLButtonElement>('#conv-execute-btn');
  if (btn) btn.disabled = count === 0;
}

// ── Tab Switching in Options (Protection | Layout | Quality) ─────────────────
function initConverterOptionTabs() {
  const tabs = $$('.conv-opt-tab');
  tabs.forEach(tab => {
    tab.onclick = () => {
      tabs.forEach(t => t.classList.remove('active'));
      tab.classList.add('active');
      const target = tab.dataset.tab;
      converterState.activeTab = target || converterState.activeTab;
      $$('.conv-tab-pane').forEach(p => {
        p.hidden = p.id !== `conv-pane-${target}`;
      });
    };
  });

  // Quality, resolution, colour mode and contrast re-compress the content. With "Retain original"
  // the content is copied untouched, so those controls are switched off to say so clearly.
  const retain = $<HTMLInputElement>('#conv-opt-retain-orig');
  const dependent = ['#conv-opt-quality', '#conv-opt-dpi', '#conv-opt-colormode', '#conv-opt-autocontrast'];
  const syncRetain = () => {
    const on = !!(retain && retain.checked);
    dependent.forEach(sel => {
      const el = $<HTMLInputElement>(sel); if (!el) return;
      el.disabled = on;
      const row = el.closest<HTMLElement>('.conv-setting-row');
      if (row) row.classList.toggle('conv-row-off', on);
    });
    const note = $('#conv-retain-note');
    if (note) note.hidden = !on;
  };
  if (retain) { retain.onchange = syncRetain; syncRetain(); }

  // Password checkbox toggle
  const chk = $<HTMLInputElement>('#conv-pt-open-chk');
  const wrap = $('#conv-pt-open-wrap');
  if (chk && wrap) {
    chk.onchange = () => {
      wrap.hidden = !chk.checked;
      if (chk.checked) $<HTMLInputElement>('#conv-pt-open-pw').focus();
    };
  }
}

// ── Core Lossless Conversion & Assembly Engine ───────────────────────────────
async function runConversion() {
  const files = converterState.files;
  if (!files.length) {
    toast('Please add at least one document or image to convert.');
    return;
  }

  const progressBar = $('#conv-progress-fill');
  const progressText = $('#conv-progress-text');
  const progressBox = $('#conv-progress-box');
  const executeBtn = $<HTMLButtonElement>('#conv-execute-btn');

  function setProgress(pct: number, msg: string) {
    if (progressBox) progressBox.hidden = false;
    if (progressBar) progressBar.style.width = pct + '%';
    if (progressText) progressText.textContent = msg;
  }

  executeBtn.disabled = true;
  converterState.converting = true;

  try {
    setProgress(5, 'Initializing PDF engine…');

    // Compression & Quality options
    const retainOriginal = $<HTMLInputElement>('#conv-opt-retain-orig')?.checked !== false;
    const qualityLevel = parseInt($<HTMLSelectElement>('#conv-opt-quality')?.value, 10) || 8;
    const dpi = parseInt($<HTMLSelectElement>('#conv-opt-dpi')?.value, 10) || 300;
    const colorMode = $<HTMLSelectElement>('#conv-opt-colormode')?.value || 'color';

    // View options
    const pageMode = $<HTMLSelectElement>('#conv-view-pagemode')?.value || 'continuous';
    const viewRotate = parseInt($<HTMLSelectElement>('#conv-view-rotate')?.value, 10) || 0;

    // Image options
    const imgFit = $<HTMLSelectElement>('#conv-img-fit')?.value || 'contain';
    const imgBorder = $<HTMLSelectElement>('#conv-img-border')?.value || 'none';

    // Optimization options
    const autocontrast = $<HTMLInputElement>('#conv-opt-autocontrast')?.checked || false;
    const stripUnused = $<HTMLInputElement>('#conv-opt-strip-unused')?.checked !== false;
    const fastWebView = $<HTMLInputElement>('#conv-opt-fastweb')?.checked !== false;
    const initialZoom = $<HTMLSelectElement>('#conv-view-zoom')?.value || 'fit-width';
    const perPage = $<HTMLSelectElement>('#conv-img-perpage')?.value || '1';

    // Layout options
    const layoutSize = $<HTMLSelectElement>('#conv-opt-size')?.value || 'original'; // original | a4 | letter | legal | a3 | a5
    const layoutOrient = $<HTMLSelectElement>('#conv-opt-orient')?.value || 'auto'; // auto | portrait | landscape
    const layoutMargin = parseFloat($<HTMLSelectElement>('#conv-opt-margin')?.value || '0');

    // Security options
    const usePassword = $<HTMLInputElement>('#conv-pt-open-chk')?.checked;
    const userPassword = usePassword ? ($<HTMLInputElement>('#conv-pt-open-pw')?.value || '') : '';
    const confirmPassword = usePassword ? ($<HTMLInputElement>('#conv-pt-open-pw2')?.value || '') : '';

    if (usePassword) {
      if (!userPassword) {
        toast('Please enter an opening password.');
        $<HTMLInputElement>('#conv-pt-open-pw').focus();
        executeBtn.disabled = false;
        converterState.converting = false;
        if (progressBox) progressBox.hidden = true;
        return;
      }
      if (userPassword !== confirmPassword) {
        toast('Passwords do not match. Please verify.');
        $<HTMLInputElement>('#conv-pt-open-pw2').focus();
        executeBtn.disabled = false;
        converterState.converting = false;
        if (progressBox) progressBox.hidden = true;
        return;
      }
    }

    const lockPrinting = $<HTMLInputElement>('#conv-pt-print')?.checked || false;
    const lockCopying = $<HTMLInputElement>('#conv-pt-copy')?.checked || false;
    const lockModifying = $<HTMLInputElement>('#conv-pt-modify')?.checked || false;
    const hasProtection = usePassword || lockPrinting || lockCopying || lockModifying;

    // Everything the page-building code needs to know, in one place.
    const o: LayoutOpts = { retainOriginal, qualityLevel, dpi, colorMode, autocontrast, layoutSize, layoutOrient, layoutMargin, imgFit, imgBorder };
    // Layout settings that leave PDF pages exactly as they are: pages are copied bit for bit.
    const nativePdfLayout = layoutSize === 'original' && layoutOrient === 'auto' && !(layoutMargin > 0);

    // Create the master output PDF document
    const outDoc = await PDFLib.PDFDocument.create();
    const firstPages: PDFLib.PDFPage[] = [];     // first page of every source document, for the initial-view setting

    // Spreadsheets are converted again with the options that are set now (they may have changed since the file was added).
    const xlSig = excelOptionSignature();
    const stale = files.filter(item => item.type === 'excel' && item.convSig !== xlSig);
    if (stale.length) {
      const job = new ConvertJob(stale.length);
      try {
        for (let k = 0; k < stale.length; k++) {
          const item = stale[k];
          setProgress(8, `Converting ${item.name} again with the new Excel options…`);
          job.setFile(k, item.name);
          item.bytes = await convertToPdf(item.path, currentExcelOptions(), job);
          item.convSig = xlSig;
        }
      } finally {
        job.end();
      }
    }

    // Copy or place the chosen pages of a PDF-like source.
    const addPdfSource = async (item: ConvItem) => {
      const srcDoc = await loadPdfLib(item.bytes);
      const pageIndices = parsePageRange(item.pageRange, srcDoc.getPageCount());
      if (retainOriginal && nativePdfLayout) {
        // ── 100% lossless vector copy ──
        const copied = await outDoc.copyPages(srcDoc, pageIndices);
        for (const page of copied) {
          if (item.rotation) page.setRotation(PDFLib.degrees((page.getRotation().angle + item.rotation) % 360));
          outDoc.addPage(page);
          if (!firstPages.length) firstPages.push(page);
        }
        return;
      }
      if (retainOriginal) {
        // ── Lossless, but placed on the chosen paper size / orientation / margin ──
        const srcPages = pageIndices.map(i => srcDoc.getPage(i));
        const boxes = srcPages.map(pg => { const c = pg.getCropBox(); return { left: c.x, bottom: c.y, right: c.x + c.width, top: c.y + c.height }; });
        const embedded = await outDoc.embedPages(srcPages, boxes);
        embedded.forEach((ep, k) => {
          const rot = (((srcPages[k].getRotation().angle + item.rotation) % 360) + 360) % 360;
          const quarter = rot === 90 || rot === 270;
          const dw = quarter ? ep.height : ep.width, dh = quarter ? ep.width : ep.height;
          const L = computeLayout(dw, dh, o, 'contain');
          const page = outDoc.addPage([L.pageW, L.pageH]);
          const k2 = L.w / dw;
          const ew = ep.width * k2, eh = ep.height * k2;
          const at = rot === 0 ? [L.x, L.y] : rot === 90 ? [L.x, L.y + ew] : rot === 180 ? [L.x + ew, L.y + eh] : [L.x + eh, L.y];
          page.drawPage(ep, { x: at[0], y: at[1], xScale: k2, yScale: k2, rotate: PDFLib.degrees(rot ? -rot : 0) });
          if (!firstPages.length) firstPages.push(page);
        });
        return;
      }
      // ── Recompress: every page becomes an image at the chosen dpi / quality / colour mode ──
      const pdfDoc = await pdfLoad({ data: item.bytes.slice(0) }).promise;
      const scale = Math.max(0.4, Math.min(3.5, dpi / 72));
      try {
        for (const pIdx of pageIndices) {
          const pdfPage = await pdfDoc.getPage(pIdx + 1);
          const vp = pdfPage.getViewport({ scale });
          const canvas = document.createElement('canvas');
          canvas.width = Math.max(1, Math.floor(vp.width));
          canvas.height = Math.max(1, Math.floor(vp.height));
          const ctx = canvas.getContext('2d', { willReadFrequently: colorMode !== 'color' || autocontrast })!;
          ctx.fillStyle = '#ffffff';
          ctx.fillRect(0, 0, canvas.width, canvas.height);
          await pdfPage.render({ canvasContext: ctx, viewport: vp }).promise;
          applyColorAndContrast(ctx, canvas.width, canvas.height, { colorMode, autocontrast });
          const blob = await canvasBlob(canvas, 'image/jpeg', QUALITY_MAP[qualityLevel] || 0.88);
          const embeddedJpg = await outDoc.embedJpg(new Uint8Array(await blob.arrayBuffer()));
          canvas.width = canvas.height = 0;

          const origVp = pdfPage.getViewport({ scale: 1.0 });
          const turn = imageTurn(1, item.rotation);
          const quarter = turn[0] === 0;
          const dw = quarter ? origVp.height : origVp.width, dh = quarter ? origVp.width : origVp.height;
          const L = computeLayout(dw, dh, o, 'contain');
          const page = outDoc.addPage([L.pageW, L.pageH]);
          drawTurnedImage(page, embeddedJpg, turn, L);
          if (!firstPages.length) firstPages.push(page);
        }
      } finally { try { pdfDoc.destroy(); } catch (e) { /* ignore */ } }
    };

    // One page holding up to N images in a grid (or one image per page).
    const addImagePage = async (group: ConvItem[]) => {
      const prepared: { img: PDFLib.PDFImage; turn: Affine; up: { w: number; h: number } }[] = [];
      for (const it of group) {
        const { img, orient } = await embedImageItem(outDoc, it, o);
        const turn = imageTurn(orient, it.rotation);
        prepared.push({ img, turn, up: uprightSize(img, turn) });
      }
      if (group.length === 1 && perPage === '1') {
        const { img, turn, up } = prepared[0];
        const L = computeLayout(up.w, up.h, o, layoutSize === 'original' && imgFit === 'original' ? 'natural' : (imgFit === 'cover' ? 'cover' : 'contain'));
        const page = outDoc.addPage([L.pageW, L.pageH]);
        drawTurnedImage(page, img, turn, L, { clip: L.clip });
        drawImageBorder(page, L.x, L.y, L.w, L.h, imgBorder);
        if (!firstPages.length) firstPages.push(page);
        return;
      }
      // Grid page: A4 (or the chosen paper), cells over the area inside the margins.
      const [cols, rows, landscapeDefault] = GRID_SHAPES[perPage] || GRID_SHAPES['4'];
      const [pa, pb] = PAGE_SIZES[layoutSize === 'original' ? 'a4' : layoutSize] || PAGE_SIZES.a4;
      const land = layoutOrient === 'landscape' || (layoutOrient === 'auto' && landscapeDefault);
      const pw = land ? Math.max(pa, pb) : Math.min(pa, pb), ph = land ? Math.min(pa, pb) : Math.max(pa, pb);
      const m = Math.max(layoutMargin * MM, 14);      // never print right to the paper edge on a contact sheet
      const gap = 8;
      const cw = (pw - 2 * m - gap * (cols - 1)) / cols, ch = (ph - 2 * m - gap * (rows - 1)) / rows;
      const page = outDoc.addPage([pw, ph]);
      prepared.forEach((pr, i) => {
        const col = i % cols, row = Math.floor(i / cols);
        const cellX = m + col * (cw + gap), cellY = ph - m - (row + 1) * ch - row * gap;
        const cover = imgFit === 'cover';
        const k = cover ? Math.max(cw / pr.up.w, ch / pr.up.h) : Math.min(cw / pr.up.w, ch / pr.up.h);
        const w = pr.up.w * k, h = pr.up.h * k;
        const x = cellX + (cw - w) / 2, y = cellY + (ch - h) / 2;
        drawTurnedImage(page, pr.img, pr.turn, { x, y, w, h, cx: cellX, cy: cellY, cw, ch }, { clip: cover });
        drawImageBorder(page, x, y, w, h, imgBorder);
      });
      if (!firstPages.length) firstPages.push(page);
    };

    const groupSize = perPage === '1' ? 1 : (GRID_SHAPES[perPage] ? GRID_SHAPES[perPage][0] * GRID_SHAPES[perPage][1] : 1);
    const totalFiles = files.length;
    for (let fIdx = 0; fIdx < totalFiles; fIdx++) {
      const item = files[fIdx];
      setProgress(Math.round(10 + (fIdx / totalFiles) * 70), `Processing ${item.name} (${fIdx + 1}/${totalFiles})…`);
      if (item.type !== 'image') {
        await addPdfSource(item);
      } else {
        // consecutive images share a page when "images per page" asks for it
        const group = [item];
        while (group.length < groupSize && fIdx + 1 < totalFiles && files[fIdx + 1].type === 'image') group.push(files[++fIdx]);
        await addImagePage(group);
      }
    }

    // ── Apply Global View Rotation & Page Layout ───────────
    if (viewRotate) {
      for (let i = 0; i < outDoc.getPageCount(); i++) {
        const p = outDoc.getPage(i);
        const curRot = p.getRotation().angle;
        p.setRotation(PDFLib.degrees((curRot + viewRotate) % 360));
      }
    }

    if (pageMode === 'single') {
      outDoc.catalog.set(PDFLib.PDFName.of('PageLayout'), PDFLib.PDFName.of('SinglePage'));
    } else if (pageMode === 'facing') {
      outDoc.catalog.set(PDFLib.PDFName.of('PageLayout'), PDFLib.PDFName.of('TwoColumnLeft'));
    } else {
      outDoc.catalog.set(PDFLib.PDFName.of('PageLayout'), PDFLib.PDFName.of('OneColumn'));
    }

    // Initial magnification when the file is opened in a PDF viewer.
    if (firstPages.length) {
      const { PDFName, PDFNull } = PDFLib;
      const ref = firstPages[0].ref;
      let action = null;
      if (initialZoom === 'fit-width') action = outDoc.context.obj([ref, PDFName.of('FitH'), PDFNull]);
      else if (initialZoom === 'fit-page') action = outDoc.context.obj([ref, PDFName.of('Fit')]);
      else if (parseFloat(initialZoom) > 0) action = outDoc.context.obj([ref, PDFName.of('XYZ'), PDFNull, PDFNull, parseFloat(initialZoom)]);
      if (action) outDoc.catalog.set(PDFName.of('OpenAction'), action);
    }

    // Choose default filename based on first file or custom input
    const customName = $<HTMLInputElement>('#conv-output-name')?.value.trim();
    let defaultFilename: string;
    if (customName) {
      defaultFilename = customName.endsWith('.pdf') ? customName : customName + '.pdf';
    } else if (files.length === 1) {
      defaultFilename = files[0].name.replace(/\.[^/.]+$/, '') + '.pdf';
    } else {
      defaultFilename = 'Converted Document.pdf';
    }

    // ── Apply Header & Footer if configured ────────────────
    const hfHeadLeft = $<HTMLInputElement>('#conv-hf-head-left')?.value.trim() || '';
    const hfHeadCenter = $<HTMLInputElement>('#conv-hf-head-center')?.value.trim() || '';
    const hfHeadRight = $<HTMLInputElement>('#conv-hf-head-right')?.value.trim() || '';
    const hfFootLeft = $<HTMLInputElement>('#conv-hf-foot-left')?.value.trim() || '';
    const hfFootCenter = $<HTMLInputElement>('#conv-hf-foot-center')?.value.trim() || '';
    const hfFootRight = $<HTMLInputElement>('#conv-hf-foot-right')?.value.trim() || '';
    const hfFontSize = parseInt($<HTMLSelectElement>('#conv-hf-fontsize')?.value, 10) || 9;
    const hfSkipFirst = $<HTMLInputElement>('#conv-hf-skip-first')?.checked || false;

    const hasHf = hfHeadLeft || hfHeadCenter || hfHeadRight || hfFootLeft || hfFootCenter || hfFootRight;
    if (hasHf) {
      const { rgb, StandardFonts } = PDFLib;
      const font = await outDoc.embedFont(StandardFonts.Helvetica);
      const totalPages = outDoc.getPageCount();
      const startIdx = hfSkipFirst ? 1 : 0;
      const now = new Date().toLocaleDateString();

      for (let i = startIdx; i < totalPages; i++) {
        const p = outDoc.getPage(i);
        const formatTxt = (t: string) => t
          .replace(/\[page\]/gi, String(i + 1))
          .replace(/\[total\]/gi, String(totalPages))
          .replace(/\[date\]/gi, now)
          .replace(/\[filename\]/gi, defaultFilename || 'Document');
        await PdfText.headerFooter(outDoc, p, {
          hl: formatTxt(hfHeadLeft), hc: formatTxt(hfHeadCenter), hr: formatTxt(hfHeadRight),
          fl: formatTxt(hfFootLeft), fc: formatTxt(hfFootCenter), fr: formatTxt(hfFootRight),
        }, { font, size: hfFontSize, color: rgb(0.35, 0.35, 0.35) });
      }
    }

    if (stripUnused) {
      outDoc.setTitle(customName || defaultFilename.replace(/\.pdf$/i, '') || 'Converted Document');
      outDoc.setProducer('Eazy PDF Editor (Vidyasagar Academy)');
      outDoc.setCreator('Eazy PDF Editor');
      // Real clean-up: objects nothing refers to any more are removed from the file.
      // (pdf-lib embeds placed pages, images and fonts only when asked to flush: do that first,
      // otherwise their content would still look unused.)
      if (typeof dropUnusedObjects === 'function') {
        if (typeof outDoc.flush === 'function') await outDoc.flush();
        dropUnusedObjects(outDoc);
      }
    }

    setProgress(85, 'Finalizing document structure…');
    // A protected file is written without object streams (the protection step needs plain objects);
    // otherwise "remove unused objects" also packs the structure into compressed object streams.
    let finalPdfBytes = await outDoc.save({ useObjectStreams: stripUnused && !hasProtection });

    setProgress(92, hasProtection ? 'Applying PDF security locks…' : 'Saving PDF document…');

    let savedPath = null;
    if (hasProtection) {
      savedPath = await vra.protectAndSave(defaultFilename, finalPdfBytes, {
        userPassword,
        lockPrinting,
        lockCopying,
        lockModifying,
        fastWebView,
      });
    } else {
      if (fastWebView) {
        // Fast Web View: linearized file (page 1 shows while the rest still loads).
        try {
          const lin = await vra.linearizePdf(finalPdfBytes);
          if (lin) finalPdfBytes = lin;
        } catch (linErr) { console.warn('Fast Web View skipped:', linErr); }
      }
      savedPath = await vra.saveCopy(defaultFilename, finalPdfBytes);
    }

    if (savedPath) {
      setProgress(100, 'Conversion complete!');
      showConversionSuccessModal(savedPath);
    } else {
      setProgress(0, 'Conversion cancelled.');
      if (progressBox) progressBox.hidden = true;
    }
  } catch (err) {
    if (isCancelled(err)) {
      setProgress(0, 'Conversion cancelled.');
      if (progressBox) progressBox.hidden = true;
      toast('Conversion cancelled.');
      return;
    }
    console.error('Conversion error:', err);
    toast('Conversion error: ' + errMsg(err));
    setProgress(0, 'Error during conversion');
  } finally {
    executeBtn.disabled = false;
    converterState.converting = false;
  }
}

// ── Success Dialog with "Open in Viewer" & "Show in Folder" ──────────────────
function showConversionSuccessModal(filePath: string) {
  const fileName = baseName(filePath);
  showModal(`
    <div class="conv-success-modal">
      <div class="conv-success-icon">✓</div>
      <h2>Conversion Successful!</h2>
      <p class="conv-success-name"><strong>${esc(fileName)}</strong></p>
      <p class="conv-success-path">${esc(filePath)}</p>

      <div class="mbtns conv-success-btns">
        <button id="conv-btn-folder">📁 Show in Folder</button>
        <button id="conv-btn-view" class="primary">📖 Open in Viewer</button>
      </div>
    </div>
  `);

  {
    $<HTMLButtonElement>('#conv-btn-folder').onclick = () => {
      vra.showInFolder(filePath);
    };
    $<HTMLButtonElement>('#conv-btn-view').onclick = async () => {
      closeModal();
      // Switch back to viewer mode and open the new PDF
      setAppMode('viewer');
      await openFile(filePath);
    };
  }
}

// ── App Mode Switcher (Viewer vs Converter) ──────────────────────────────────
export function setAppMode(mode: string) {
  const viewerToolbar = $('#toolbar');
  const viewerMain = $('#main');
  const converterView = $('#converter-view');
  const btnViewer = $<HTMLButtonElement>('#btn-mode-viewer');
  const btnConverter = $<HTMLButtonElement>('#btn-mode-converter');

  if (mode === 'converter') {
    if (typeof stopAutoScroll === 'function') stopAutoScroll();
    if (viewerToolbar) viewerToolbar.hidden = true;
    if ($('#editbar')) $('#editbar').hidden = true;
    if ($('#searchbar')) $('#searchbar').hidden = true;
    if (viewerMain) viewerMain.hidden = true;
    if (converterView) converterView.hidden = false;
    if (btnViewer) btnViewer.classList.remove('active');
    if (btnConverter) btnConverter.classList.add('active');
    if (typeof updateStatusBar === 'function') updateStatusBar();
  } else {
    if (viewerToolbar) viewerToolbar.hidden = false;
    if (viewerMain) viewerMain.hidden = false;
    if (converterView) converterView.hidden = true;
    if (btnViewer) btnViewer.classList.add('active');
    if (btnConverter) btnConverter.classList.remove('active');
    if (typeof updateEditBar === 'function') updateEditBar();
    if (typeof syncSearchUI === 'function') syncSearchUI();
    if (typeof updateStatusBar === 'function') updateStatusBar();
  }
}

// ── Drag and Drop handling on Converter Dropzone ──────────────────────────────
function initConverterDragDrop() {
  const dropArea = $('#conv-drop-area');
  if (!dropArea) return;

  // Files dropped from Explorer arrive through the window's drop handler (ui.ts), which
  // highlights this area and adds the files here while the converter is shown.

  $<HTMLButtonElement>('#conv-browse-btn').onclick = async () => {
    const files = await vra.openConverterDialog();
    if (files && files.length) addFilesToConverter(files);
  };

  $<HTMLButtonElement>('#conv-clear-all-btn').onclick = () => {
    converterState.files = [];
    renderConverterQueue();
    updateConverterOptionsSummary();
  };

  $<HTMLButtonElement>('#conv-add-more-btn').onclick = async () => {
    const files = await vra.openConverterDialog();
    if (files && files.length) addFilesToConverter(files);
  };

  $<HTMLButtonElement>('#conv-execute-btn').onclick = runConversion;
}

// ── Startup initialization ──────────────────────────────────────────────────
export function initConverter() {
  initConverterOptionTabs();
  initConverterDragDrop();

  $<HTMLButtonElement>('#btn-mode-viewer').onclick = () => setAppMode('viewer');
  $<HTMLButtonElement>('#btn-mode-converter').onclick = () => setAppMode('converter');
}
