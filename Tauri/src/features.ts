import type { PDFPageProxy } from 'pdfjs-dist';
import type { Annot, AnnotMap, PageRec, Tab, UndoEntry } from './types';
import * as PDFLib from 'pdf-lib';
import * as pdfjsLib from 'pdfjs-dist';
import * as vra from './api';
import { $, $$, EPE_NOTES_LAYER, addRecent, baseName, clamp, closeModal, esc, escRe, hideEpeLayer, loadPdfLib, markDirty, pdfLoad, renderRecent, saveAnnots, saveRecent, saveSettings, showModal, sleep, state, toast, errMsg, canvasBlob } from './core';
import { buildTabView, ensureRendered, goToPage, nextPage, pageDims, prevPage, relayout, releaseAllPages, setViewMode } from './viewer';
import { activeDragShape, activeDrawing, attachOverlayDrag, hideNoteBalloon, inspectTabFormFields, makeUndoEntry, placeImageAtViewport, placeStampAtViewport, pushUndo, selectAnnot, setEditorTool, showAnnotContextMenu, showNoteBalloon, showPageOrganizer, startInlineTextEdit, stopAutoScroll, updateEditBar, updateStatusBar, updateUndoRedoButtons } from './editor';
import { PdfText } from './pdf-text';
import { updateToolbar } from './ui';
// Eazy PDF Editor - search, annotations, sidebar, print, save, settings. Copyright (C) 2026 Vidyasagar Academy - GPL

// =====================================================================
//  SEARCH
// =====================================================================
let searchToken = 0;
export function cancelSearchScan() { searchToken++; }

function searchRegex(q: string) { return new RegExp(escRe(q.trim()).replace(/\s+/g, '\\s+'), 'gi'); }

export function openSearch() {
  const t = state.active; if (!t) return;
  if (!t.search) t.search = { open: true, query: '', counts: [], total: 0, cur: -1, curPage: 0, curK: 0, scanning: false, done: false };
  t.search.open = true;
  syncSearchUI();
  const inp = $<HTMLInputElement>('#search-input'); inp.focus(); inp.select();
}
export function closeSearch() {
  const t = state.active; if (!t || !t.search) { $('#searchbar').hidden = true; return; }
  cancelSearchScan();
  t.search.open = false; t.search.query = ''; t.search.total = 0; t.search.cur = -1; t.search.scanning = false;
  refreshMarks(t);
  syncSearchUI();
}
export function syncSearchUI() {
  const t = state.active, bar = $('#searchbar');
  if (t && t.search && t.search.open) { bar.hidden = false; $<HTMLInputElement>('#search-input').value = t.search.query || ''; }
  else bar.hidden = true;
  updateSearchCount(t);
  $<HTMLButtonElement>('#btn-search').classList.toggle('on', !bar.hidden);
}
function updateSearchCount(t: Tab | null) {
  const el = $('#search-count'); const s = t && t.search;
  if (!s || !s.query) { el.textContent = ''; return; }
  if (s.total === 0) el.textContent = s.scanning ? 'Searching...' : 'No matches';
  else el.textContent = `${s.cur >= 0 ? s.cur + 1 : '-'} of ${s.total}${s.scanning ? '+' : ''}`;
}

export async function runSearch(tab: Tab, query: string) {
  const s = tab.search; if (!s) return;
  const myTok = ++searchToken;
  s.query = query; s.counts = new Array(tab.numPages).fill(0); s.total = 0; s.cur = -1; s.curPage = 0; s.done = false;
  refreshMarks(tab);
  if (!query.trim()) { s.scanning = false; updateSearchCount(tab); return; }
  s.scanning = true; updateSearchCount(tab);
  const re = searchRegex(query);
  let jumped = false;
  for (let i = 1; i <= tab.numPages; i++) {
    if (myTok !== searchToken) return;
    let n = 0;
    try {
      const page = await tab.pdf.getPage(i);
      const tc = await page.getTextContent();
      for (const it of tc.items) {
        if (!('str' in it) || !it.str) continue;
        const m = it.str.match(re); if (m) n += m.length;
      }
    } catch (e) { /* skip page */ }
    if (myTok !== searchToken) return;
    s.counts[i - 1] = n; s.total += n;
    if (n && !jumped) { jumped = true; await gotoMatch(tab, 0); }
    if (i % 8 === 0) { updateSearchCount(tab); await sleep(0); }
  }
  s.scanning = false; s.done = true;
  refreshMarks(tab);
  updateSearchCount(tab);
}

function refreshMarks(tab: Tab) {
  for (const rec of tab.recs) if (rec.textDiv) { clearMarks(rec); applySearchMarks(tab, rec); }
}
function clearMarks(rec: PageRec) {
  if (!rec.textDiv) return;
  rec.textDiv.querySelectorAll('mark.vra-hit').forEach(m => m.replaceWith(document.createTextNode(m.textContent)));
  rec.textDiv.normalize();
}
export function applySearchMarks(tab: Tab, rec: PageRec) {
  const s = tab.search;
  if (!s || !s.query || !s.query.trim() || !rec.textDiv) return;
  const re = searchRegex(s.query);
  let k = 0;
  rec.textDiv.querySelectorAll(':scope > span').forEach(span => {
    const txt = span.textContent;
    re.lastIndex = 0;
    if (!re.test(txt)) return;
    re.lastIndex = 0;
    let html = '', last = 0, m;
    while ((m = re.exec(txt)) !== null) {
      if (m[0].length === 0) { re.lastIndex++; continue; }
      html += esc(txt.slice(last, m.index)) + `<mark class="vra-hit" data-k="${k++}">${esc(m[0])}</mark>`;
      last = m.index + m[0].length;
    }
    html += esc(txt.slice(last));
    span.innerHTML = html;
  });
  if (s.curPage === rec.num) {
    const mk = rec.textDiv.querySelector(`mark[data-k="${s.curK}"]`);
    if (mk) mk.classList.add('cur');
  }
}

async function gotoMatch(tab: Tab, idx: number) {
  const s = tab.search; if (!s || !s.total) return;
  idx = ((idx % s.total) + s.total) % s.total;
  let acc = 0, pi = -1, k = 0;
  for (let i = 0; i < tab.numPages; i++) {
    if (idx < acc + s.counts[i]) { pi = i; k = idx - acc; break; }
    acc += s.counts[i];
  }
  if (pi < 0) return;
  s.cur = idx; s.curPage = pi + 1; s.curK = k;
  tab.scroller.querySelectorAll('mark.cur').forEach(m => m.classList.remove('cur'));
  const rec = tab.recs[pi];
  goToPage(tab, pi + 1);
  await ensureRendered(tab, rec);
  if (rec.textDiv) {
    const mk = rec.textDiv.querySelector(`mark[data-k="${k}"]`);
    if (mk) { mk.classList.add('cur'); mk.scrollIntoView({ block: 'center', inline: 'center' }); }
  }
  updateSearchCount(tab);
}
export function searchNext(dir: number) {
  const t = state.active; if (!t || !t.search || !t.search.total) return;
  gotoMatch(t, (t.search.cur < 0 ? (dir > 0 ? 0 : -1) : t.search.cur + dir));
}

// =====================================================================
//  ANNOTATIONS & EDITOR OVERLAYS
// =====================================================================
export const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);

export function normRect(r: number[]): [number, number, number, number] { return [Math.min(r[0], r[2]), Math.min(r[1], r[3]), Math.abs(r[2] - r[0]), Math.abs(r[3] - r[1])]; }

export function fontCssFamily(fontFamily: string) {
  if (fontFamily === 'Times') return '"Times New Roman", Times, Georgia, serif';
  if (fontFamily === 'Courier') return '"Courier New", Consolas, monospace';
  return 'Helvetica, Arial, "Segoe UI", sans-serif';
}

export function isSelectedAnnot(tab: Tab, a: Annot) {
  return !!(state.selectedAnnot && state.selectedAnnot.tab === tab && state.selectedAnnot.id === a.id);
}

let fitMeasureCanvas: HTMLCanvasElement | null = null;
function fitStampFontPx(text: string, boxW: number, boxH: number, sub?: string) {
  let fs = clamp(Math.round(boxH * (sub ? 0.36 : 0.44)), 8, 24);
  const c = fitMeasureCanvas || (fitMeasureCanvas = document.createElement('canvas'));
  const ctx = c.getContext('2d')!;
  const maxW = Math.max(16, boxW - 14);
  while (fs > 7) {
    ctx.font = `800 ${fs}px "Segoe UI", Arial, sans-serif`;
    if (ctx.measureText(text).width <= maxW) break;
    fs -= 1;
  }
  return fs;
}

export function drawAnnotations(tab: Tab, rec: PageRec) {
  if (!rec || !rec.annotDiv || !rec.noteDiv || !rec.viewport) return;
  const annotDiv = rec.annotDiv, noteDiv = rec.noteDiv;
  annotDiv.innerHTML = ''; noteDiv.innerHTML = '';
  const list = tab.annots[rec.num] || [];
  const vp = rec.viewport;

  const allItems = [...list];
  if (typeof activeDrawing !== 'undefined' && activeDrawing && activeDrawing.tab === tab && activeDrawing.pageNum === rec.num) {
    allItems.push(activeDrawing);
  }
  if (typeof activeDragShape !== 'undefined' && activeDragShape && activeDragShape.tab === tab && activeDragShape.pageNum === rec.num) {
    allItems.push(activeDragShape);
  }

  let svgEl: SVGSVGElement | null = null;
  const ensureSvg = (): SVGSVGElement => {
    if (!svgEl) {
      svgEl = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
      svgEl.setAttribute('class', 'draw-svg');
      svgEl.setAttribute('viewBox', `0 0 ${vp.width} ${vp.height}`);
      annotDiv.appendChild(svgEl);
    }
    return svgEl;
  };

  for (const a of allItems) {
    const selected = isSelectedAnnot(tab, a);
    if (a.type === 'note') {
      const [vx, vy] = vp.convertToViewportPoint(a.pt![0], a.pt![1]);
      const d = document.createElement('div'); d.className = 'note' + (selected ? ' selected-overlay' : '');
      d.style.left = clamp(vx, 2, Math.max(2, vp.width - 26)) + 'px';
      d.style.top = clamp(vy, 2, Math.max(2, vp.height - 26)) + 'px';
      d.textContent = '✎';
      d.tabIndex = 0;
      d.dataset.id = a.id;
      d.onclick = (e) => { e.stopPropagation(); if (typeof hideNoteBalloon === 'function') hideNoteBalloon(); editNote(tab, rec.num, a); };
      d.onmouseenter = () => { if (typeof showNoteBalloon === 'function') showNoteBalloon(d, a, rec.num); };
      d.onmouseleave = () => { if (typeof hideNoteBalloon === 'function') hideNoteBalloon(); };
      d.onfocus = () => { if (typeof showNoteBalloon === 'function') showNoteBalloon(d, a, rec.num); };
      d.onblur = () => { if (typeof hideNoteBalloon === 'function') hideNoteBalloon(); };
      d.oncontextmenu = (e) => {
        e.preventDefault(); e.stopPropagation();
        if (typeof hideNoteBalloon === 'function') hideNoteBalloon();
        if (typeof selectAnnot === 'function') selectAnnot(tab, rec.num, a.id);
        if (typeof showAnnotContextMenu === 'function') showAnnotContextMenu(e.clientX, e.clientY, tab, rec, a);
      };
      noteDiv.appendChild(d);
    } else if (a.type === 'text') {
      const [vx, vy] = vp.convertToViewportPoint(a.pt![0], a.pt![1]);
      const d = document.createElement('div');
      d.className = 'pdf-added-text annot-overlay' + (selected ? ' selected-overlay' : '');
      d.dataset.id = a.id;
      d.style.left = clamp(vx, 0, Math.max(0, vp.width - 24)) + 'px';
      d.style.top = clamp(vy, 0, Math.max(0, vp.height - 20)) + 'px';
      d.style.color = a.color || '#000000';
      d.style.fontFamily = fontCssFamily(a.fontFamily || 'Helvetica');
      d.style.fontSize = Math.max(6, Math.round((a.fontSize || 14) * (vp.scale || 1))) + 'px';
      d.style.fontWeight = a.bold ? '700' : '400';
      d.style.fontStyle = a.italic ? 'italic' : 'normal';
      if (a.fillColor && a.fillColor !== 'transparent') {
        d.style.background = a.fillColor;
      }
      d.textContent = a.text || '';
      d.title = 'Drag to move · Double-click to edit · Right-click for options';
      if (typeof attachOverlayDrag === 'function') attachOverlayDrag(d, tab, rec, a, { resizable: false });
      d.ondblclick = (e) => {
        e.stopPropagation();
        if (typeof startInlineTextEdit === 'function') startInlineTextEdit(tab, rec, a);
      };
      noteDiv.appendChild(d);
    } else if (a.type === 'whiteout' || a.type === 'redact') {
      const [x, y, w, h] = normRect(vp.convertToViewportRectangle(a.rect!));
      const d = document.createElement('div');
      d.className = (a.type === 'redact' ? 'pdf-redact-block' : 'pdf-whiteout-block') + ' annot-overlay' + (selected ? ' selected-overlay' : '');
      d.dataset.id = a.id;
      d.style.left = x + 'px'; d.style.top = y + 'px';
      d.style.width = Math.max(8, w) + 'px'; d.style.height = Math.max(8, h) + 'px';
      d.title = (a.type === 'redact' ? 'Redaction' : 'Whiteout') + ' · Drag to move/resize · Right-click for options';
      if (typeof attachOverlayDrag === 'function') attachOverlayDrag(d, tab, rec, a, { resizable: true });
      noteDiv.appendChild(d);
    } else if (a.type === 'image' || a.type === 'sign') {
      const [x, y, w, h] = normRect(vp.convertToViewportRectangle(a.rect!));
      const d = document.createElement('div');
      d.className = 'pdf-image-box annot-overlay' + (selected ? ' selected-overlay' : '');
      d.dataset.id = a.id;
      d.style.left = x + 'px'; d.style.top = y + 'px';
      d.style.width = Math.max(12, w) + 'px'; d.style.height = Math.max(12, h) + 'px';
      const img = document.createElement('img');
      img.src = a.dataUrl || '';
      img.alt = a.type === 'sign' ? 'Signature' : 'Image';
      img.draggable = false;
      d.appendChild(img);
      if (typeof attachOverlayDrag === 'function') attachOverlayDrag(d, tab, rec, a, { resizable: true, keepRatio: true });
      noteDiv.appendChild(d);
    } else if (a.type === 'stamp') {
      const [x, y, w, h] = normRect(vp.convertToViewportRectangle(a.rect!));
      const d = document.createElement('div');
      d.dataset.id = a.id;
      d.style.left = x + 'px'; d.style.top = y + 'px';
      if (a.shape === 'round' && a.dataUrl) {
        d.className = 'pdf-image-box pdf-round-seal annot-overlay' + (selected ? ' selected-overlay' : '');
        d.style.width = Math.max(28, w) + 'px'; d.style.height = Math.max(28, h) + 'px';
        const img = document.createElement('img');
        img.src = a.dataUrl; img.alt = a.label || 'Seal'; img.draggable = false;
        d.appendChild(img);
        if (typeof attachOverlayDrag === 'function') attachOverlayDrag(d, tab, rec, a, { resizable: true, keepRatio: true });
      } else {
        const bw = Math.max(40, w), bh = Math.max(18, h);
        d.className = 'pdf-stamp-box annot-overlay' + (selected ? ' selected-overlay' : '');
        d.style.width = bw + 'px'; d.style.height = bh + 'px';
        d.style.borderColor = a.color || '#b91c1c';
        d.style.color = a.color || '#b91c1c';
        const label = a.label || 'APPROVED';
        const fontSize = fitStampFontPx(label, bw, bh, a.sub);
        d.style.fontSize = fontSize + 'px';
        d.innerHTML = `<span class="stamp-label">${esc(label)}</span>` + (a.sub ? `<span class="stamp-sub">${esc(a.sub)}</span>` : '');
        if (typeof attachOverlayDrag === 'function') attachOverlayDrag(d, tab, rec, a, { resizable: true });
      }
      noteDiv.appendChild(d);
    } else if (a.type === 'draw') {
      const svg = ensureSvg();
      const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
      let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
      const dStr = (a.points || []).map((p, idx: number) => {
        const [vx, vy] = vp.convertToViewportPoint(p[0], p[1]);
        if (vx < minX) minX = vx; if (vx > maxX) maxX = vx;
        if (vy < minY) minY = vy; if (vy > maxY) maxY = vy;
        return (idx === 0 ? 'M' : 'L') + `${vx.toFixed(1)} ${vy.toFixed(1)}`;
      }).join(' ');
      path.setAttribute('d', String(dStr));
      path.setAttribute('stroke', String(a.color || '#d62828'));
      path.setAttribute('stroke-width', String(Math.max(1.5, (a.strokeWidth || 2.5) * (vp.scale || 1))));
      path.setAttribute('stroke-opacity', String(a.opacity ?? 1));
      path.setAttribute('fill', 'none');
      path.setAttribute('stroke-linecap', 'round');
      path.setAttribute('stroke-linejoin', 'round');
      if (selected) path.setAttribute('filter', 'drop-shadow(0 0 3px #1e5fd0)');
      path.style.pointerEvents = (state.tool === 'select' && !a._preview) ? 'stroke' : 'none';
      path.style.cursor = 'pointer';
      path.onclick = (e) => { e.stopPropagation(); if (typeof selectAnnot === 'function') selectAnnot(tab, rec.num, a.id); };
      path.oncontextmenu = (e) => {
        e.preventDefault(); e.stopPropagation();
        if (typeof selectAnnot === 'function') selectAnnot(tab, rec.num, a.id);
        if (typeof showAnnotContextMenu === 'function') showAnnotContextMenu(e.clientX, e.clientY, tab, rec, a);
      };
      svg.appendChild(path);

      if (selected && !a._preview && isFinite(minX)) {
        const pad = 6;
        const bx = minX - pad, by = minY - pad, bw = Math.max(16, maxX - minX + pad * 2), bh = Math.max(16, maxY - minY + pad * 2);
        const box = document.createElement('div');
        box.className = 'shape-select-box annot-overlay selected-overlay';
        box.style.left = bx + 'px'; box.style.top = by + 'px';
        box.style.width = bw + 'px'; box.style.height = bh + 'px';
        if (typeof attachOverlayDrag === 'function') attachOverlayDrag(box, tab, rec, a, { resizable: false });
        noteDiv.appendChild(box);
      }
    } else if (a.type === 'rect' || a.type === 'ellipse' || a.type === 'line' || a.type === 'arrow') {
      const svg = ensureSvg();
      const stroke = a.color || '#d62828';
      const sw = Math.max(1.2, (a.strokeWidth || 2.5) * (vp.scale || 1));
      const op = a.opacity ?? 1;
      const fill = (a.fillColor && a.fillColor !== 'transparent') ? a.fillColor : 'none';
      const wireSvg = (el: SVGElement) => {
        if (selected) el.setAttribute('filter', 'drop-shadow(0 0 3px #1e5fd0)');
        el.style.pointerEvents = (state.tool === 'select' && !a._preview) ? 'visiblePainted' : 'none';
        el.style.cursor = 'pointer';
        el.onclick = (e) => { e.stopPropagation(); if (typeof selectAnnot === 'function') selectAnnot(tab, rec.num, a.id); };
        el.oncontextmenu = (e) => {
          e.preventDefault(); e.stopPropagation();
          if (typeof selectAnnot === 'function') selectAnnot(tab, rec.num, a.id);
          if (typeof showAnnotContextMenu === 'function') showAnnotContextMenu(e.clientX, e.clientY, tab, rec, a);
        };
      };
      if (a.type === 'rect' || a.type === 'ellipse') {
        const [x, y, w, h] = normRect(vp.convertToViewportRectangle(a.rect!));
        const el = document.createElementNS('http://www.w3.org/2000/svg', a.type === 'rect' ? 'rect' : 'ellipse');
        if (a.type === 'rect') {
          el.setAttribute('x', String(x)); el.setAttribute('y', String(y)); el.setAttribute('width', String(Math.max(2, w))); el.setAttribute('height', String(Math.max(2, h)));
        } else {
          el.setAttribute('cx', String(x + w / 2)); el.setAttribute('cy', String(y + h / 2));
          el.setAttribute('rx', String(Math.max(1, w / 2))); el.setAttribute('ry', String(Math.max(1, h / 2)));
        }
        el.setAttribute('stroke', String(stroke)); el.setAttribute('stroke-width', String(sw));
        el.setAttribute('fill', String(fill)); el.setAttribute('opacity', String(op));
        wireSvg(el);
        svg.appendChild(el);

        if (selected && !a._preview) {
          const box = document.createElement('div');
          box.className = 'shape-select-box annot-overlay selected-overlay';
          box.style.left = x + 'px'; box.style.top = y + 'px';
          box.style.width = Math.max(12, w) + 'px'; box.style.height = Math.max(12, h) + 'px';
          if (typeof attachOverlayDrag === 'function') attachOverlayDrag(box, tab, rec, a, { resizable: true });
          noteDiv.appendChild(box);
        }
      } else {
        const [x1, y1] = vp.convertToViewportPoint(a.p1![0], a.p1![1]);
        const [x2, y2] = vp.convertToViewportPoint(a.p2![0], a.p2![1]);
        const g = document.createElementNS('http://www.w3.org/2000/svg', 'g');
        const ln = document.createElementNS('http://www.w3.org/2000/svg', 'line');
        ln.setAttribute('x1', String(x1)); ln.setAttribute('y1', String(y1)); ln.setAttribute('x2', String(x2)); ln.setAttribute('y2', String(y2));
        ln.setAttribute('stroke', String(stroke)); ln.setAttribute('stroke-width', String(Math.max(6, sw)));
        ln.setAttribute('stroke-opacity', String(sw < 6 ? '0.01' : String(op)));
        ln.setAttribute('stroke-linecap', 'round');
        const visLn = document.createElementNS('http://www.w3.org/2000/svg', 'line');
        visLn.setAttribute('x1', String(x1)); visLn.setAttribute('y1', String(y1)); visLn.setAttribute('x2', String(x2)); visLn.setAttribute('y2', String(y2));
        visLn.setAttribute('stroke', String(stroke)); visLn.setAttribute('stroke-width', String(sw));
        visLn.setAttribute('stroke-linecap', 'round'); visLn.setAttribute('opacity', String(op));
        g.appendChild(ln);
        g.appendChild(visLn);
        if (a.type === 'arrow') {
          const ang = Math.atan2(y2 - y1, x2 - x1);
          const headLen = Math.max(8, sw * 4.2);
          const ax1 = x2 - headLen * Math.cos(ang - Math.PI / 6);
          const ay1 = y2 - headLen * Math.sin(ang - Math.PI / 6);
          const ax2 = x2 - headLen * Math.cos(ang + Math.PI / 6);
          const ay2 = y2 - headLen * Math.sin(ang + Math.PI / 6);
          const head = document.createElementNS('http://www.w3.org/2000/svg', 'polyline');
          head.setAttribute('points', `${ax1},${ay1} ${x2},${y2} ${ax2},${ay2}`);
          head.setAttribute('stroke', String(stroke)); head.setAttribute('stroke-width', String(sw));
          head.setAttribute('fill', 'none'); head.setAttribute('stroke-linecap', 'round'); head.setAttribute('stroke-linejoin', 'round');
          head.setAttribute('opacity', String(op));
          g.appendChild(head);
        }
        wireSvg(g);
        svg.appendChild(g);

        if (selected && !a._preview) {
          const minX = Math.min(x1, x2) - 6, minY = Math.min(y1, y2) - 6;
          const bw = Math.max(16, Math.abs(x2 - x1) + 12), bh = Math.max(16, Math.abs(y2 - y1) + 12);
          const box = document.createElement('div');
          box.className = 'shape-select-box annot-overlay selected-overlay';
          box.style.left = minX + 'px'; box.style.top = minY + 'px';
          box.style.width = bw + 'px'; box.style.height = bh + 'px';
          if (typeof attachOverlayDrag === 'function') attachOverlayDrag(box, tab, rec, a, { resizable: false });
          noteDiv.appendChild(box);
        }
      }
    } else if (a.rects) {
      for (const r of a.rects) {
        const [x, y, w, h] = normRect(vp.convertToViewportRectangle(r));
        const d = document.createElement('div');
        if (a.type === 'underline') {
          d.className = 'ul';
          d.style.left = x + 'px'; d.style.top = (y + h - 2) + 'px'; d.style.width = w + 'px';
          d.style.background = a.color || '#d62828';
        } else if (a.type === 'strike') {
          d.className = 'strike';
          d.style.left = x + 'px'; d.style.top = (y + h * 0.5) + 'px'; d.style.width = w + 'px';
          d.style.background = a.color || '#d62828';
        } else {
          d.className = 'hl';
          d.style.left = x + 'px'; d.style.top = y + 'px'; d.style.width = w + 'px'; d.style.height = h + 'px';
          d.style.background = a.color || '#ffe14d';
        }
        rec.annotDiv.appendChild(d);
      }
    }
  }
}
export function redrawAnnotPage(tab: Tab, pageNum: number) { const rec = tab.recs[pageNum - 1]; if (rec) drawAnnotations(tab, rec); }

// collect selected rectangles, grouped by page, in PDF coordinates
function selectionByPage(tab: Tab) {
  const sel = window.getSelection();
  if (!sel || !sel.rangeCount || sel.isCollapsed) return null;
  const range = sel.getRangeAt(0);
  const rootNode = range.commonAncestorContainer.nodeType === 1 ? range.commonAncestorContainer : range.commonAncestorContainer.parentNode;
  const rects: DOMRect[] = [];
  if (!rootNode) return null;
  const walker = document.createTreeWalker(rootNode, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) {
    const n = walker.currentNode;
    if (!range.intersectsNode(n) || !n.parentElement || !n.parentElement.closest<HTMLElement>('.textLayer')) continue;
    const r = document.createRange(); r.selectNodeContents(n);
    if (n === range.startContainer) r.setStart(n, range.startOffset);
    if (n === range.endContainer) r.setEnd(n, range.endOffset);
    for (const cr of r.getClientRects()) if (cr.width > 1 && cr.height > 1) rects.push(cr);
  }
  if (!rects.length) return null;
  const byPage = new Map<number, { rects: number[][]; last: { rec: PageRec; lx: number; ly: number } | null }>();
  const live = tab.recs.filter(r => r.viewport && r.div.isConnected);
  const boxes = live.map(r => ({ r, b: r.div.getBoundingClientRect() }));
  for (const cr of rects) {
    const cx = cr.left + cr.width / 2, cy = cr.top + cr.height / 2;
    const hit = boxes.find(({ b }) => cx >= b.left && cx <= b.right && cy >= b.top && cy <= b.bottom);
    if (!hit) continue;
    const { r: rec, b } = hit;
    const lx = cr.left - b.left, ly = cr.top - b.top;
    const [x1, y1] = rec.viewport!.convertToPdfPoint(lx, ly);
    const [x2, y2] = rec.viewport!.convertToPdfPoint(lx + cr.width, ly + cr.height);
    const entry = byPage.get(rec.num) || { rects: [], last: null };
    entry.rects.push([Math.min(x1, x2), Math.min(y1, y2), Math.max(x1, x2), Math.max(y1, y2)]);
    entry.last = { rec, lx: lx + cr.width, ly };
    byPage.set(rec.num, entry);
  }
  return { byPage, text: sel.toString().replace(/\s+/g, ' ').trim() };
}

export function addMarkup(type: string, color: string) {
  const tab = state.active; if (!tab) return;
  const info = selectionByPage(tab);
  if (!info) { toast('First select some text in the PDF, then choose Highlight, Underline, or Strikethrough.'); return; }
  if (typeof pushUndo === 'function') pushUndo(tab);
  for (const [pageNum, entry] of info.byPage) {
    if (type === 'whiteout' || type === 'redact') {
      for (const r of entry.rects) {
        (tab.annots[pageNum] = tab.annots[pageNum] || []).push({ id: uid(), type, rect: r, color: type === 'redact' ? '#000000' : '#ffffff' });
      }
    } else {
      (tab.annots[pageNum] = tab.annots[pageNum] || []).push({ id: uid(), type, color, rects: entry.rects, text: info.text.slice(0, 140) });
    }
    redrawAnnotPage(tab, pageNum);
  }
  saveAnnots(); renderNotesPanel(); markDirty(tab, true);
  window.getSelection()?.removeAllRanges(); hideSelPop();
}

export async function addNoteFromSelection() {
  const tab = state.active; if (!tab) return;
  const info = selectionByPage(tab);
  if (!info) { toast('Select some text first, or click the Note button and then click on the page.'); return; }
  const lastEntry = [...info.byPage.values()].pop();
  if (!lastEntry || !lastEntry.last) return;
  const { rec, lx, ly } = lastEntry.last;
  window.getSelection()?.removeAllRanges(); hideSelPop();
  await addNoteAtViewport(tab, rec, lx + 4, ly);
}

export async function addNoteAtViewport(tab: Tab, rec: PageRec, vx: number, vy: number) {
  const [px, py] = rec.viewport!.convertToPdfPoint(vx, vy);
  const text = await noteDialog('', false);
  if (text === null || !text.trim()) return;
  if (typeof pushUndo === 'function') pushUndo(tab);
  (tab.annots[rec.num] = tab.annots[rec.num] || []).push({ id: uid(), type: 'note', pt: [px, py], text: text.trim() });
  redrawAnnotPage(tab, rec.num); saveAnnots(); renderNotesPanel(); markDirty(tab, true);
}

function noteDialog(initial: string, canDelete: boolean): Promise<string | null> {
  const p = showModal(`<h2 id="dialog-title">${canDelete ? 'Edit note' : 'New note'}</h2>
    <textarea id="note-text" placeholder="Type your note here..."></textarea>
    <div class="mbtns">${canDelete ? '<button id="note-del" class="danger">Delete</button>' : ''}
    <button id="note-cancel">Cancel</button><button id="note-ok" class="primary">Save</button></div>`);
  setTimeout(() => {
    const ta = $<HTMLTextAreaElement>('#note-text'); if (!ta) return;
    ta.value = initial; ta.focus();
    $<HTMLButtonElement>('#note-ok').onclick = () => closeModal(ta.value);
    $<HTMLButtonElement>('#note-cancel').onclick = () => closeModal(null);
    if (canDelete) $<HTMLButtonElement>('#note-del').onclick = () => closeModal('\u0000DELETE');
  }, 0);
  return p;
}

export async function editNote(tab: Tab, pageNum: number, ann: Annot) {
  const r = await noteDialog(ann.text || '', true);
  if (r === null) return;
  if (r === '\u0000DELETE') { deleteAnnot(tab, ann.id); return; }
  if (!r.trim()) return;
  if (typeof pushUndo === 'function') pushUndo(tab);
  ann.text = r.trim(); redrawAnnotPage(tab, pageNum); saveAnnots(); renderNotesPanel(); markDirty(tab, true);
}

export function deleteAnnot(tab: Tab, id: string, skipUndo = false) {
  if (!skipUndo && typeof pushUndo === 'function') pushUndo(tab);
  for (const pn of Object.keys(tab.annots)) {
    const list = tab.annots[pn];
    const i = list.findIndex((a: Annot) => a.id === id);
    if (i >= 0) {
      list.splice(i, 1);
      if (!list.length) delete tab.annots[pn];
      if (state.selectedAnnot && state.selectedAnnot.id === id) state.selectedAnnot = null;
      redrawAnnotPage(tab, +pn);
      break;
    }
  }
  saveAnnots(); renderNotesPanel(); markDirty(tab, true);
  if (typeof updateEditBar === 'function') updateEditBar();
}

// ----- selection popup -----
export function hideSelPop() { $('#selpop').hidden = true; }
export function onViewerMouseUp(_tab: Tab, _e: MouseEvent) {
  if (state.tool !== 'select' || state.presentation) return;
  setTimeout(() => {
    const sel = window.getSelection();
    if (!sel || sel.isCollapsed || !sel.rangeCount) { hideSelPop(); return; }
    const n = sel.getRangeAt(0).commonAncestorContainer;
    const el = n.nodeType === 1 ? (n as Element) : n.parentElement;
    if (!el || (!el.closest<HTMLElement>('.textLayer') && !(el.querySelector && el.querySelector('.textLayer')))) { hideSelPop(); return; }
    const rects = sel.getRangeAt(0).getClientRects();
    if (!rects.length) { hideSelPop(); return; }
    const last = rects[rects.length - 1], first = rects[0];
    const pop = $('#selpop'); pop.hidden = false;
    let top = first.top - pop.offsetHeight - 8; if (top < 80) top = last.bottom + 8;
    let left = clamp(first.left, 8, window.innerWidth - pop.offsetWidth - 8);
    pop.style.top = top + 'px'; pop.style.left = left + 'px';
  }, 0);
}

export function onViewerClick(tab: Tab, e: MouseEvent) {
  if (state.presentation) {
    const x = e.clientX / window.innerWidth;
    if (x < 0.3) prevPage(tab); else nextPage(tab);
    return;
  }
  if ((e.target as Element).closest<HTMLElement>('.annot-overlay, .note, .inline-text-editor')) return;

  const pageEl = (e.target as Element).closest<HTMLElement>('.page');
  if (!pageEl) {
    if (state.selectedAnnot && typeof selectAnnot === 'function') selectAnnot(tab, 0, null);
    return;
  }
  const rec = tab.recs[Number(pageEl.dataset.page) - 1];
  if (!rec || !rec.viewport) return;
  const b = pageEl.getBoundingClientRect();
  const vx = e.clientX - b.left, vy = e.clientY - b.top;

  if (state.tool === 'select') {
    if (state.selectedAnnot && typeof selectAnnot === 'function') selectAnnot(tab, 0, null);
    return;
  }
  if (state.tool === 'text') {
    if (typeof startInlineTextEdit === 'function') startInlineTextEdit(tab, rec, null, vx, vy);
    return;
  }
  if (state.tool === 'note') {
    setEditorTool('select');
    addNoteAtViewport(tab, rec, vx, vy);
    return;
  }
  if (state.tool === 'stamp' && state.pendingStamp) {
    if (typeof placeStampAtViewport === 'function') placeStampAtViewport(tab, rec, vx, vy, state.pendingStamp);
    return;
  }
  if ((state.tool === 'image' || state.tool === 'sign') && state.pendingImage) {
    if (typeof placeImageAtViewport === 'function') placeImageAtViewport(tab, rec, vx, vy, state.pendingImage, state.tool);
    return;
  }
}

// =====================================================================
//  SIDEBAR  (Pages / Contents / Notes & Edits)
// =====================================================================
const THUMB_W = 130;

export function renderSidebar() {
  document.body.classList.toggle('nopane', !state.settings.leftPane);
  const tab = state.active, side = state.settings.sideTab;
  $$('#side-tabs button').forEach(b => b.classList.toggle('active', b.dataset.side === side));
  ['thumbs', 'outline', 'notes'].forEach(n => { $('#panel-' + n).hidden = n !== side; });
  $<HTMLButtonElement>('#btn-pane').classList.toggle('on', state.settings.leftPane);
  if (!state.settings.leftPane) return;
  if (!tab) {
    ['thumbs', 'outline', 'notes'].forEach(n => { $('#panel-' + n).innerHTML = '<div class="empty-msg">Open a PDF to see its pages here.</div>'; });
    return;
  }
  if (side === 'thumbs') {
    const panel = $('#panel-thumbs');
    if (!tab.thumbsEl) tab.thumbsEl = buildThumbs(tab);
    if (panel.firstChild !== tab.thumbsEl) panel.replaceChildren(tab.thumbsEl);
    highlightThumb(tab);
  } else if (side === 'outline') {
    const panel = $('#panel-outline');
    if (tab.outlineEl) panel.replaceChildren(tab.outlineEl);
    else { panel.innerHTML = '<div class="empty-msg">Loading...</div>'; buildOutline(tab).then(() => { if (state.active === tab && state.settings.sideTab === 'outline') { if (tab.outlineEl) panel.replaceChildren(tab.outlineEl); } }); }
  } else renderNotesPanel();
}

function buildThumbs(tab: Tab) {
  const wrap = document.createElement('div');

  const toolsBar = document.createElement('div');
  toolsBar.className = 'thumbs-tools-bar';
  toolsBar.innerHTML = `
    <button id="thumb-btn-add" class="tb-btn small" title="Insert blank page after current page">➕ Add</button>
    <button id="thumb-btn-rot" class="tb-btn small" title="Rotate current page 90°">↻ Rot</button>
    <button id="thumb-btn-org" class="tb-btn small" title="Organize, reorder, extract &amp; merge pages">🗂️ Org</button>
    <button id="thumb-btn-del" class="tb-btn small danger" title="Delete current page">🗑️</button>
  `;
  wrap.appendChild(toolsBar);

  toolsBar.querySelector<HTMLElement>('#thumb-btn-add')!.onclick = () => insertBlankPage(tab);
  toolsBar.querySelector<HTMLElement>('#thumb-btn-rot')!.onclick = () => rotateActivePage(tab, 90);
  toolsBar.querySelector<HTMLElement>('#thumb-btn-org')!.onclick = () => { if (typeof showPageOrganizer === 'function') showPageOrganizer(tab); };
  toolsBar.querySelector<HTMLElement>('#thumb-btn-del')!.onclick = () => deleteActivePage(tab);

  const io = new IntersectionObserver((entries) => {
    for (const en of entries) if (en.isIntersecting) { const el = en.target as HTMLElement; io.unobserve(el); renderThumb(tab, el); }
  }, { root: $('#panel-thumbs'), rootMargin: '300px' });
  tab.recs.forEach((rec: PageRec) => {
    const d = document.createElement('div'); d.className = 'thumb'; d.dataset.page = String(rec.num);
    const dims = pageDims(tab, rec);
    d.innerHTML = `<canvas width="${THUMB_W}" height="${Math.round(THUMB_W * dims.h / dims.w)}" style="width:${THUMB_W}px;height:${Math.round(THUMB_W * dims.h / dims.w)}px"></canvas><span class="tnum">${rec.num}</span>`;
    d.onclick = () => goToPage(tab, rec.num);
    wrap.appendChild(d); io.observe(d);
  });
  return wrap;
}

async function renderThumb(tab: Tab, el: HTMLElement) {
  const num = Number(el.dataset.page);
  try {
    const page = await tab.pdf.getPage(num);
    const rot = (page.rotate + tab.rotation) % 360;
    const v1 = page.getViewport({ scale: 1, rotation: rot });
    const ratio = Math.min(Math.max(window.devicePixelRatio || 1, 1.5), 4), s = THUMB_W / v1.width;
    const vp = page.getViewport({ scale: s * ratio, rotation: rot });
    const canvas = el.querySelector('canvas');
    if (!canvas) return;
    canvas.width = Math.floor(vp.width); canvas.height = Math.floor(vp.height);
    canvas.style.width = THUMB_W + 'px'; canvas.style.height = Math.floor(vp.height / ratio) + 'px';
    await page.render({ canvasContext: canvas.getContext('2d', { alpha: false })!, viewport: vp, optionalContentConfigPromise: hideEpeLayer(tab.pdf) }).promise;
  } catch (e) { /* ignore */ }
}

export function highlightThumb(tab: Tab) {
  if (!tab || !tab.thumbsEl) return;
  const prev = tab.thumbsEl.querySelector('.thumb.current'); if (prev) prev.classList.remove('current');
  const cur = tab.thumbsEl.querySelector(`.thumb[data-page="${tab.page}"]`);
  if (cur) { cur.classList.add('current'); if (state.settings.leftPane && state.settings.sideTab === 'thumbs') cur.scrollIntoView({ block: 'nearest' }); }
}

async function buildOutline(tab: Tab) {
  const root = document.createElement('div');
  let out = null;
  try { out = await tab.pdf.getOutline(); } catch (e) { /* none */ }
  if (!out || !out.length) root.innerHTML = '<div class="empty-msg">This PDF has no bookmarks (table of contents).</div>';
  else root.appendChild(outlineList(tab, out, 0));
  tab.outlineEl = root;
}
type OutlineItem = NonNullable<Tab['outline']>[number];
function outlineList(tab: Tab, items: OutlineItem[], depth: number): HTMLUListElement {
  const ul = document.createElement('ul'); ul.className = 'otree';
  for (const it of items) {
    const li = document.createElement('li');
    const row = document.createElement('div'); row.className = 'oitem';
    const has = it.items && it.items.length;
    row.innerHTML = `<span class="tog">${has ? (depth < 1 ? '▾' : '▸') : ''}</span><span class="otxt">${esc(it.title || '(untitled)')}</span>`;
    row.onclick = () => navigateOutline(tab, it);
    li.appendChild(row);
    if (has) {
      const child = outlineList(tab, it.items, depth + 1);
      child.hidden = depth >= 1;
      li.appendChild(child);
      row.querySelector<HTMLElement>('.tog')!.onclick = (e) => { e.stopPropagation(); child.hidden = !child.hidden; (e.target as HTMLInputElement).textContent = child.hidden ? '▸' : '▾'; };
    }
    ul.appendChild(li);
  }
  return ul;
}
async function navigateOutline(tab: Tab, it: OutlineItem) {
  try {
    if (it.url) { vra.openExternal(it.url); return; }
    let dest: unknown = it.dest;
    if (typeof dest === 'string') dest = await tab.pdf.getDestination(dest);
    if (!Array.isArray(dest)) return;
    const ref = dest[0];
    const idx: number = (typeof ref === 'object' && ref !== null) ? await tab.pdf.getPageIndex(ref) : Number(ref);
    goToPage(tab, idx + 1);
  } catch (e) { /* ignore */ }
}

export const ANNOT_LABELS: Record<string, string> = {
  note: 'Note', highlight: 'Highlight', underline: 'Underline', strike: 'Strikethrough',
  text: 'Text Box', draw: 'Freehand', whiteout: 'Whiteout', redact: 'Redaction',
  rect: 'Rectangle', ellipse: 'Ellipse', line: 'Line', arrow: 'Arrow',
  image: 'Image', sign: 'Signature', stamp: 'Stamp',
};

export function renderNotesPanel() {
  const panel = $('#panel-notes');
  const tab = state.active;
  if (!tab || state.settings.sideTab !== 'notes') return;
  const items: { pn: number; a: Annot }[] = [];
  Object.keys(tab.annots).map(Number).sort((a, b) => a - b).forEach(pn => (tab.annots[pn] || []).forEach(a => items.push({ pn, a })));
  if (!items.length) {
    panel.innerHTML = '<div class="empty-msg">No edits, highlights or notes yet.<br><br>Use Text, Pen, Shapes, Sign, Stamp, Highlight, or Note tools to edit this PDF.</div>';
    return;
  }
  panel.innerHTML = '';
  for (const { pn, a } of items) {
    const d = document.createElement('div'); d.className = 'nitem';
    const label = ANNOT_LABELS[a.type] || 'Edit';
    const color = a.type === 'note' ? '#ffd23f' : a.type === 'whiteout' ? '#ffffff' : a.type === 'redact' ? '#000000' : (a.color || '#1e5fd0');
    const preview = a.text || a.label || (a.type === 'sign' ? 'Signature' : a.type === 'image' ? 'Embedded Image' : '');
    d.innerHTML = `<div class="nhead"><span class="ndot" style="background:${esc(color)};border:1px solid rgba(0,0,0,.2)"></span>${esc(label)} · page ${pn}<button class="nx" title="Delete">×</button></div>
      ${preview ? `<div class="ntext">${esc(preview)}</div>` : ''}`;
    d.onclick = (e) => {
      if ((e.target as Element).closest<HTMLElement>('.nx')) { deleteAnnot(tab, a.id); return; }
      goToPage(tab, pn);
      ensureRendered(tab, tab.recs[pn - 1]).then(() => {
        const pd = tab.recs[pn - 1].div;
        pd.classList.remove('flash'); void pd.offsetWidth; pd.classList.add('flash');
        if (typeof selectAnnot === 'function') selectAnnot(tab, pn, a.id);
      });
    };
    panel.appendChild(d);
  }
}

// =====================================================================
//  PRINT (supports all annotations & edits)
// =====================================================================
export async function loadImgEl(src: string): Promise<HTMLImageElement> {
  return new Promise<HTMLImageElement>((res, rej) => {
    const im = new Image();
    im.onload = () => res(im);
    im.onerror = rej;
    im.src = src;
  });
}

const PRINT_MAX_PIXELS = 26e6;

export async function printDocument() {
  const tab = state.active; if (!tab) return;
  const box = $('#printContainer'); box.innerHTML = '';
  const urls = [];
  try {
    for (let i = 1; i <= tab.numPages; i++) {
      toast(`Preparing page ${i} of ${tab.numPages} for printing...`, 60000);
      const page = await tab.pdf.getPage(i);
      const rot = (page.rotate + tab.rotation) % 360;
      const v1 = page.getViewport({ scale: 1, rotation: rot });
      // Print at 300 dpi (220 dpi for long documents), within a memory limit per page.
      let s = (tab.numPages > 40 ? 220 : 300) / 72;
      if (v1.width * v1.height * s * s > PRINT_MAX_PIXELS) s = Math.sqrt(PRINT_MAX_PIXELS / (v1.width * v1.height));
      const vp = page.getViewport({ scale: s, rotation: rot });
      const c = document.createElement('canvas'); c.width = Math.floor(vp.width); c.height = Math.floor(vp.height);
      const ctx = c.getContext('2d', { alpha: false })!;
      await page.render({ canvasContext: ctx, viewport: vp, optionalContentConfigPromise: hideEpeLayer(tab.pdf) }).promise;

      for (const a of (tab.annots[i] || [])) {
        if (a.type === 'note') continue;
        ctx.save();
        if (a.type === 'highlight' || a.type === 'underline' || a.type === 'strike') {
          ctx.globalCompositeOperation = a.type === 'highlight' ? 'multiply' : 'source-over';
          ctx.globalAlpha = a.type === 'highlight' ? 0.55 : 1;
          ctx.fillStyle = a.color || (a.type === 'highlight' ? '#ffe14d' : '#d62828');
          for (const r of (a.rects || [])) {
            const [x, y, w, h] = normRect(vp.convertToViewportRectangle(r));
            if (a.type === 'highlight') ctx.fillRect(x, y, w, h);
            else if (a.type === 'underline') ctx.fillRect(x, y + h - 2 * s, w, 2 * s);
            else ctx.fillRect(x, y + h * 0.5, w, 2 * s);
          }
        } else if (a.type === 'whiteout' || a.type === 'redact') {
          const [x, y, w, h] = normRect(vp.convertToViewportRectangle(a.rect!));
          ctx.fillStyle = a.type === 'redact' ? '#000000' : '#ffffff';
          ctx.fillRect(x, y, w, h);
        } else if (a.type === 'draw') {
          ctx.strokeStyle = a.color || '#d62828';
          ctx.lineWidth = Math.max(1.5, (a.strokeWidth || 2.5) * s);
          ctx.globalAlpha = a.opacity ?? 1;
          ctx.lineCap = 'round'; ctx.lineJoin = 'round';
          ctx.beginPath();
          (a.points || []).forEach((p, idx) => {
            const [vx, vy] = vp.convertToViewportPoint(p[0], p[1]);
            if (idx === 0) ctx.moveTo(vx, vy); else ctx.lineTo(vx, vy);
          });
          ctx.stroke();
        } else if (a.type === 'rect' || a.type === 'ellipse') {
          const [x, y, w, h] = normRect(vp.convertToViewportRectangle(a.rect!));
          ctx.globalAlpha = a.opacity ?? 1;
          ctx.strokeStyle = a.color || '#d62828';
          ctx.lineWidth = Math.max(1.2, (a.strokeWidth || 2.5) * s);
          if (a.type === 'rect') {
            if (a.fillColor && a.fillColor !== 'transparent') { ctx.fillStyle = a.fillColor; ctx.fillRect(x, y, w, h); }
            ctx.strokeRect(x, y, w, h);
          } else {
            ctx.beginPath();
            ctx.ellipse(x + w / 2, y + h / 2, w / 2, h / 2, 0, 0, Math.PI * 2);
            if (a.fillColor && a.fillColor !== 'transparent') { ctx.fillStyle = a.fillColor; ctx.fill(); }
            ctx.stroke();
          }
        } else if (a.type === 'line' || a.type === 'arrow') {
          const [x1, y1] = vp.convertToViewportPoint(a.p1![0], a.p1![1]);
          const [x2, y2] = vp.convertToViewportPoint(a.p2![0], a.p2![1]);
          const sw = Math.max(1.2, (a.strokeWidth || 2.5) * s);
          ctx.globalAlpha = a.opacity ?? 1;
          ctx.strokeStyle = a.color || '#d62828';
          ctx.lineWidth = sw; ctx.lineCap = 'round'; ctx.lineJoin = 'round';
          ctx.beginPath(); ctx.moveTo(x1, y1); ctx.lineTo(x2, y2); ctx.stroke();
          if (a.type === 'arrow') {
            const ang = Math.atan2(y2 - y1, x2 - x1);
            const hl = Math.max(8, sw * 4.2);
            ctx.beginPath();
            ctx.moveTo(x2 - hl * Math.cos(ang - Math.PI / 6), y2 - hl * Math.sin(ang - Math.PI / 6));
            ctx.lineTo(x2, y2);
            ctx.lineTo(x2 - hl * Math.cos(ang + Math.PI / 6), y2 - hl * Math.sin(ang + Math.PI / 6));
            ctx.stroke();
          }
        } else if (a.type === 'text') {
          const [vx, vy] = vp.convertToViewportPoint(a.pt![0], a.pt![1]);
          const fs = (a.fontSize || 14) * s;
          const fontStr = `${a.italic ? 'italic ' : ''}${a.bold ? 'bold ' : ''}${fs}px ${fontCssFamily(a.fontFamily || 'Helvetica')}`;
          ctx.font = fontStr;
          ctx.textBaseline = 'top';
          const lines = String(a.text || '').split('\n');
          const lh = fs * 1.2;
          if (a.fillColor && a.fillColor !== 'transparent') {
            let maxW = 0;
            lines.forEach(ln => { maxW = Math.max(maxW, ctx.measureText(ln).width); });
            ctx.fillStyle = a.fillColor;
            ctx.fillRect(vx - 2, vy - 2, maxW + 6, lines.length * lh + 4);
          }
          ctx.fillStyle = a.color || '#000000';
          lines.forEach((ln, idx) => ctx.fillText(ln, vx, vy + idx * lh));
        } else if ((a.type === 'image' || a.type === 'sign') && a.dataUrl) {
          const [x, y, w, h] = normRect(vp.convertToViewportRectangle(a.rect!));
          try {
            const im = await loadImgEl(a.dataUrl);
            ctx.drawImage(im, x, y, w, h);
          } catch (e) { /* skip broken image */ }
        } else if (a.type === 'stamp') {
          const [x, y, w, h] = normRect(vp.convertToViewportRectangle(a.rect!));
          if (a.shape === 'round' && a.dataUrl) {
            try {
              const im = await loadImgEl(a.dataUrl);
              ctx.drawImage(im, x, y, w, h);
            } catch (e) { /* skip */ }
          } else {
            ctx.strokeStyle = a.color || '#b91c1c';
            ctx.lineWidth = Math.max(2, 2.5 * s);
            ctx.strokeRect(x, y, w, h);
            ctx.fillStyle = a.color || '#b91c1c';
            let fs = clamp(h * (a.sub ? 0.36 : 0.44), 8 * s, 24 * s);
            const label = a.label || 'APPROVED';
            while (fs > 6 * s) {
              ctx.font = `bold ${fs}px Helvetica, Arial, sans-serif`;
              if (ctx.measureText(label).width <= Math.max(12, w - 12 * s)) break;
              fs -= s;
            }
            ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
            ctx.fillText(label, x + w / 2, y + h * (a.sub ? 0.38 : 0.5));
            if (a.sub) {
              ctx.font = `${Math.max(6 * s, fs * 0.55)}px Helvetica, Arial, sans-serif`;
              ctx.fillText(a.sub, x + w / 2, y + h * 0.76);
            }
          }
        }
        ctx.restore();
      }

      // PNG keeps text perfectly sharp; long documents use high-quality JPEG to save memory.
      const asPng = tab.numPages <= 12;
      const blob = await canvasBlob(c, asPng ? 'image/png' : 'image/jpeg', asPng ? undefined : 0.94);
      const url = URL.createObjectURL(blob); urls.push(url);
      const img = new Image(); img.src = url; box.appendChild(img);
      await img.decode().catch(() => {});
      c.width = c.height = 0;
    }
    $('#toast').hidden = true;
    await sleep(150);
    await vra.print();
  } catch (e) { toast('Printing failed: ' + errMsg(e)); }
  finally { urls.forEach(u => URL.revokeObjectURL(u)); box.innerHTML = ''; }
}

// =====================================================================
//  SAVE / BUILD EDITED PDF
// =====================================================================
export const hexRgb = (h: string | undefined): [number, number, number] => {
  if (!h || h === 'transparent') return [0, 0, 0];
  const n = parseInt(h.replace('#', ''), 16);
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
};


async function resolvePdfFont(doc: PDFLib.PDFDocument, family: string, bold: boolean, italic: boolean) {
  const { StandardFonts } = PDFLib;
  if (family === 'Times') {
    if (bold && italic) return doc.embedFont(StandardFonts.TimesRomanBoldItalic);
    if (bold) return doc.embedFont(StandardFonts.TimesRomanBold);
    if (italic) return doc.embedFont(StandardFonts.TimesRomanItalic);
    return doc.embedFont(StandardFonts.TimesRoman);
  }
  if (family === 'Courier') {
    if (bold && italic) return doc.embedFont(StandardFonts.CourierBoldOblique);
    if (bold) return doc.embedFont(StandardFonts.CourierBold);
    if (italic) return doc.embedFont(StandardFonts.CourierOblique);
    return doc.embedFont(StandardFonts.Courier);
  }
  if (bold && italic) return doc.embedFont(StandardFonts.HelveticaBoldOblique);
  if (bold) return doc.embedFont(StandardFonts.HelveticaBold);
  if (italic) return doc.embedFont(StandardFonts.HelveticaOblique);
  return doc.embedFont(StandardFonts.Helvetica);
}

async function dataUrlToPngBytes(dataUrl: string) {
  if (dataUrl.startsWith('data:image/png;base64,')) {
    const bin = atob(dataUrl.slice('data:image/png;base64,'.length));
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return { kind: 'png', bytes: out };
  }
  if (dataUrl.startsWith('data:image/jpeg;base64,') || dataUrl.startsWith('data:image/jpg;base64,')) {
    const idx = dataUrl.indexOf('base64,') + 7;
    const bin = atob(dataUrl.slice(idx));
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return { kind: 'jpg', bytes: out };
  }
  const im = await loadImgEl(dataUrl);
  const c = document.createElement('canvas');
  c.width = im.naturalWidth || im.width;
  c.height = im.naturalHeight || im.height;
  c.getContext('2d')!.drawImage(im, 0, 0);
  const blob = await canvasBlob(c, 'image/png');
  return { kind: 'png', bytes: new Uint8Array(await blob.arrayBuffer()) };
}

function drawBoxRotatedImage(page: PDFLib.PDFPage, img: PDFLib.PDFImage, rect: number[], pageRot: number, degreesFn: (d: number) => PDFLib.Degrees) {
  const minX = Math.min(rect[0], rect[2]), minY = Math.min(rect[1], rect[3]);
  const maxX = Math.max(rect[0], rect[2]), maxY = Math.max(rect[1], rect[3]);
  const w = Math.max(1, maxX - minX), h = Math.max(1, maxY - minY);
  if (pageRot === 90) page.drawImage(img, { x: maxX, y: minY, width: h, height: w, rotate: degreesFn(90) });
  else if (pageRot === 180) page.drawImage(img, { x: maxX, y: maxY, width: w, height: h, rotate: degreesFn(180) });
  else if (pageRot === 270) page.drawImage(img, { x: minX, y: maxY, width: h, height: w, rotate: degreesFn(270) });
  else page.drawImage(img, { x: minX, y: minY, width: w, height: h });
}

export async function importPdfNotesForPage(tab: Tab, pageNum: number, page: PDFPageProxy) {
  if (!tab || !page) return false;
  if (!tab.importedNotePages) tab.importedNotePages = new Set();
  if (tab.importedNotePages.has(pageNum)) return false;
  tab.importedNotePages.add(pageNum);

  let pdfAnnots = [];
  try { pdfAnnots = await page.getAnnotations(); } catch (e) { return false; }
  let added = false;
  for (const pa of pdfAnnots) {
    const isOurs = pa.subtype === 'Stamp' && ((pa.titleObj && pa.titleObj.str) || pa.title) === 'Eazy PDF Editor';
    if (pa.subtype !== 'Text' && !isOurs) continue;
    const text = (pa.contentsObj?.str || pa.contents || '').trim();
    if (!text) continue;
    const x = pa.rect ? pa.rect[0] : 50;
    const y = pa.rect ? pa.rect[3] : 700;
    const list = (tab.annots[pageNum] = tab.annots[pageNum] || []);
    const dup = list.some((a: Annot) => a.type === 'note' && a.text === text && !!a.pt && Math.abs(a.pt![0] - x) < 2 && Math.abs(a.pt![1] - y) < 2);
    if (!dup) {
      const noteObj = { id: uid(), type: 'note', pt: [x, y], text, fromPdf: true };
      list.push(noteObj);
      if (!tab.initialAnnots) tab.initialAnnots = {};
      (tab.initialAnnots[pageNum] = tab.initialAnnots[pageNum] || []).push(JSON.parse(JSON.stringify(noteObj)));
      added = true;
    }
  }
  return added;
}

// ─────────────────────────────────────────────────────────────────────────────
// True redaction
// A black box drawn over a page hides nothing: the text, images and drawings underneath
// stay in the file. For every page that has Redact boxes we therefore
//   1. render the page (as it is in the file) to a high-resolution image,
//   2. paint the redacted areas solid black in that image,
//   3. replace the page's content with only that image (links, form fields and
//      other annotations of that page are removed too),
//   4. drop every object that is no longer used, so the old content cannot survive
//      anywhere in the saved file.
// Whiteout stays a visual cover only (it is meant for hiding small marks, not secrets).
// ─────────────────────────────────────────────────────────────────────────────
const REDACT_DPI = 300;
const REDACT_MAX_PIXELS = 24e6;   // keeps very large pages within canvas limits

function redactionPages(tab: Tab) {
  return Object.keys(tab.annots || {})
    .filter(pn => (tab.annots[pn] || []).some((a: Annot) => a.type === 'redact' && a.rect))
    .map(Number).sort((a, b) => a - b);
}

async function renderRedactedPageImage(tab: Tab, pageNum: number) {
  const page = await tab.pdf.getPage(pageNum);
  const base = page.getViewport({ scale: 1, rotation: 0 });
  let scale = REDACT_DPI / 72;
  const area = base.width * base.height * scale * scale;
  if (area > REDACT_MAX_PIXELS) scale *= Math.sqrt(REDACT_MAX_PIXELS / area);
  const vp = page.getViewport({ scale, rotation: 0 });
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(vp.width));
  canvas.height = Math.max(1, Math.round(vp.height));
  const ctx = canvas.getContext('2d', { alpha: false })!;
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  await page.render({ canvasContext: ctx, viewport: vp, annotationMode: pdfjsLib.AnnotationMode.ENABLE, optionalContentConfigPromise: hideEpeLayer(tab.pdf) }).promise;
  ctx.fillStyle = '#000000';
  for (const a of tab.annots[pageNum] || []) {
    if (a.type !== 'redact' || !a.rect) continue;
    const [x1, y1, x2, y2] = vp.convertToViewportRectangle(a.rect);
    const left = Math.floor(Math.min(x1, x2)) - 1, top = Math.floor(Math.min(y1, y2)) - 1;
    const right = Math.ceil(Math.max(x1, x2)) + 1, bottom = Math.ceil(Math.max(y1, y2)) + 1;
    ctx.fillRect(left, top, right - left, bottom - top);
  }
  const blob = await canvasBlob(canvas, 'image/png');
  const png = new Uint8Array(await blob.arrayBuffer());
  canvas.width = canvas.height = 0;
  // view = [x1, y1, x2, y2] of the visible page area (crop box) in PDF units
  return { png, view: page.view.slice() };
}

// Delete every indirect object that can no longer be reached from the document root.
export function dropUnusedObjects(doc: PDFLib.PDFDocument) {
  const { PDFRef, PDFDict, PDFArray, PDFStream } = PDFLib;
  const ctx = doc.context;
  const seen = new Set<string>();
  const stack: PDFLib.PDFObject[] = [];
  const pushVal = (v: PDFLib.PDFObject | undefined) => { if (v) stack.push(v); };
  pushVal(ctx.trailerInfo.Root);
  pushVal(ctx.trailerInfo.Info);
  while (stack.length) {
    let v = stack.pop();
    if (v instanceof PDFRef) {
      const key = v.toString();
      if (seen.has(key)) continue;
      seen.add(key);
      v = ctx.lookup(v);
      if (!v) continue;
    }
    if (v instanceof PDFStream) v = v.dict;
    if (v instanceof PDFDict) { for (const [, val] of v.entries()) pushVal(val); }
    else if (v instanceof PDFArray) { for (let i = 0; i < v.size(); i++) pushVal(v.get(i)); }
  }
  let removed = 0;
  for (const [ref] of ctx.enumerateIndirectObjects()) {
    if (!seen.has(ref.toString())) { ctx.delete(ref); removed++; }
  }
  return removed;
}

async function applyTrueRedactions(tab: Tab, doc: PDFLib.PDFDocument) {
  const pages = redactionPages(tab);
  if (!pages.length) return 0;
  const { PDFName, PDFRef } = PDFLib;
  const form = (() => { try { return doc.getForm(); } catch (e) { return null; } })();
  let done = 0;
  for (const pn of pages) {
    if (pn < 1 || pn > doc.getPageCount()) continue;
    const page = doc.getPage(pn - 1);
    const pageRef = page.ref;

    // Form fields whose widgets sit on this page would keep their values: remove them.
    if (form) {
      for (const field of form.getFields()) {
        const widgets = field.acroField.getWidgets();
        const onThisPage = widgets.filter((w) => { const wp = w.P(); return wp === pageRef || (wp instanceof PDFRef && !!pageRef && wp.toString() === pageRef.toString()); });
        if (widgets.length && onThisPage.length === widgets.length) {
          try { form.removeField(field); } catch (e) { /* removed below with the page annotations */ }
        }
      }
    }

    const { png, view } = await renderRedactedPageImage(tab, pn);
    const img = await doc.embedPng(png);
    const [vx1, vy1, vx2, vy2] = view;
    const w = vx2 - vx1, h = vy2 - vy1;
    const ops = `q\n${w} 0 0 ${h} ${vx1} ${vy1} cm\n/RedactedPage Do\nQ\n`;
    const contentRef = doc.context.register(doc.context.flateStream(ops));
    const node = page.node;
    node.set(PDFName.of('Contents'), contentRef);
    node.set(PDFName.of('Resources'), doc.context.obj({ XObject: { RedactedPage: img.ref } }));
    for (const k of ['Annots', 'Thumb', 'PieceInfo', 'Metadata', 'StructParents', 'B', 'AA']) node.delete(PDFName.of(k));
    done++;
  }
  if (done) {
    // Tagged-PDF structure can repeat page text (ActualText / Alt). It is removed so
    // redacted words cannot survive there.
    doc.catalog.delete(PDFName.of('StructTreeRoot'));
    doc.catalog.delete(PDFName.of('MarkInfo'));
    // The form may now be empty or point to removed fields; keep it consistent.
    if (form) { try { form.acroForm.dict.set(PDFName.of('NeedAppearances'), doc.context.obj(false)); } catch (e) { /* ignore */ } }
    dropUnusedObjects(doc);
  }
  return done;
}

// A note saved by this editor: a Stamp annotation whose picture is the note's own design.
function isEpeNote(dict: PDFLib.PDFDict) {
  try {
    const t = dict.get(PDFLib.PDFName.of('T'));
    return (t instanceof PDFLib.PDFHexString || t instanceof PDFLib.PDFString) && t.decodeText() === 'Eazy PDF Editor';
  } catch (e) { return false; }
}

// The picture of a note (icon plus card), drawn the way the editor shows it, so other apps match.
function renderNoteCard(text: string, pageNum: number) {
  const S = 3;                                   // picture sharpness
  const FONT = '"Segoe UI", system-ui, Arial, sans-serif';
  const meas = document.createElement('canvas').getContext('2d')!;
  const bodyFont = `12.5px ${FONT}`, headFont = `bold 11px ${FONT}`;
  meas.font = bodyFont;
  const maxBody = 240;
  const lines = [];
  for (const para of String(text || '').split(/\r?\n/)) {
    let line = '';
    for (const word of para.split(/(\s+)/)) {
      if (meas.measureText(line + word).width > maxBody && line.trim()) { lines.push(line.trimEnd()); line = word.trimStart(); } else line += word;
      while (meas.measureText(line).width > maxBody && line.length > 1) {      // very long word
        let cut = line.length - 1; while (cut > 1 && meas.measureText(line.slice(0, cut)).width > maxBody) cut--;
        lines.push(line.slice(0, cut)); line = line.slice(cut);
      }
    }
    lines.push(line.trimEnd());
  }
  if (lines.length > 40) { lines.length = 40; lines[39] = lines[39].slice(0, 60) + '…'; }
  const head = `Sticky Note · Page ${pageNum}`;
  meas.font = headFont;
  const textW = Math.max(meas.measureText(head).width, ...lines.map(l => { meas.font = bodyFont; return meas.measureText(l).width; }));
  const cardW = Math.ceil(Math.max(150, textW + 24)), lineH = 17.5;
  const cardH = Math.ceil(8 + 14 + 4 + lines.length * lineH + 8);
  const cardX = 30, cardY = 3;
  const W = cardX + cardW + 2, H = Math.max(24, cardY + cardH + 2);
  const c = document.createElement('canvas'); c.width = Math.ceil(W * S); c.height = Math.ceil(H * S);
  const g = c.getContext('2d')!; g.scale(S, S);
  const rr = (x: number, y: number, w: number, h: number, r: number) => { g.beginPath(); g.moveTo(x + r, y); g.arcTo(x + w, y, x + w, y + h, r); g.arcTo(x + w, y + h, x, y + h, r); g.arcTo(x, y + h, x, y, r); g.arcTo(x, y, x + w, y, r); g.closePath(); };
  // icon
  g.fillStyle = '#ffd23f'; g.strokeStyle = '#b38b00'; g.lineWidth = 1;
  g.beginPath(); g.moveTo(3.5, 1.5); g.lineTo(18.5, 1.5); g.arcTo(21.5, 1.5, 21.5, 4.5, 3); g.lineTo(21.5, 18.5); g.arcTo(21.5, 21.5, 18.5, 21.5, 3);
  g.lineTo(1.5, 21.5); g.lineTo(1.5, 4.5); g.arcTo(1.5, 1.5, 4.5, 1.5, 3); g.closePath(); g.fill(); g.stroke();
  g.fillStyle = '#5a4300'; g.font = `13px ${FONT}`; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText('\u270E', 11.5, 12);
  // card with pointer
  g.textAlign = 'left'; g.textBaseline = 'alphabetic';
  g.fillStyle = '#fffbeb'; g.strokeStyle = '#f59e0b'; g.lineWidth = 1;
  rr(cardX + 0.5, cardY + 0.5, cardW, cardH, 10); g.fill(); g.stroke();
  g.beginPath(); g.moveTo(cardX + 0.5, cardY + 9); g.lineTo(cardX - 6, cardY + 15); g.lineTo(cardX + 0.5, cardY + 21); g.closePath();
  g.fillStyle = '#fffbeb'; g.fill(); g.strokeStyle = '#f59e0b'; g.stroke();
  g.fillStyle = '#fffbeb'; g.fillRect(cardX - 0.5, cardY + 10, 2, 10);
  g.fillStyle = '#b45309'; g.font = headFont; g.fillText(head, cardX + 12, cardY + 8 + 10);
  g.fillStyle = '#451a03'; g.font = bodyFont;
  lines.forEach((l, i) => g.fillText(l, cardX + 12, cardY + 8 + 14 + 4 + 12 + i * lineH));
  return { dataUrl: c.toDataURL('image/png'), w: Math.ceil(W), h: Math.ceil(H) };
}

// The PDF layer that holds the editor's notes (created once per file).
function ensureEpeLayer(doc: PDFLib.PDFDocument) {
  const { PDFName, PDFDict, PDFArray, PDFHexString } = PDFLib;
  const cat = doc.catalog, ctx = doc.context;
  let ocp = cat.lookupMaybe(PDFName.of('OCProperties'), PDFDict);
  if (!ocp) { ocp = ctx.obj({ OCGs: [], D: {} }); cat.set(PDFName.of('OCProperties'), ocp); }
  let ocgs = ocp.lookupMaybe(PDFName.of('OCGs'), PDFArray);
  if (!ocgs) { ocgs = ctx.obj([]); ocp.set(PDFName.of('OCGs'), ocgs); }
  for (let i = 0; i < ocgs.size(); i++) {
    const g = ctx.lookupMaybe(ocgs.get(i), PDFDict);
    const n = g && g.get(PDFName.of('Name'));
    if ((n instanceof PDFLib.PDFHexString || n instanceof PDFLib.PDFString) && n.decodeText() === EPE_NOTES_LAYER) return ocgs.get(i);
  }
  const ref = ctx.register(ctx.obj({ Type: 'OCG', Name: PDFHexString.fromText(EPE_NOTES_LAYER) }));
  ocgs.push(ref);
  let d = ocp.lookupMaybe(PDFName.of('D'), PDFDict);
  if (!d) { d = ctx.obj({}); ocp.set(PDFName.of('D'), d); }
  for (const key of ['ON', 'Order']) {
    const arr = d.lookupMaybe(PDFName.of(key), PDFArray);
    if (arr) arr.push(ref);
  }
  return ref;
}

async function buildAnnotatedPdf(tab: Tab, opts: { flatten?: boolean; flattenOnly?: boolean } = {}) {
  const bytes = tab.pdfBytes || await vra.readFile(tab.path);
  const { rgb, BlendMode, PDFHexString, PDFName, PDFArray, degrees } = PDFLib;
  const doc = await loadPdfLib(bytes);

  // Real redaction first, so everything below is drawn on top of the cleaned pages.
  await applyTrueRedactions(tab, doc);

  // Remove existing /Text sticky note annotations on pages we already imported so edits/deletes apply cleanly without duplicates
  if (tab.importedNotePages) {
    for (const pn of tab.importedNotePages) {
      const pIdx = pn - 1;
      if (pIdx < 0 || pIdx >= doc.getPageCount()) continue;
      const page = doc.getPage(pIdx);
      const annotsRef = page.node.get(PDFName.of('Annots'));
      const annotsArr = annotsRef ? doc.context.lookupMaybe(annotsRef, PDFArray) : null;
      if (annotsArr) {
        for (let idx = annotsArr.size() - 1; idx >= 0; idx--) {
          const dict = doc.context.lookup(annotsArr.get(idx));
          if (dict instanceof PDFLib.PDFDict && dict.get(PDFName.of('Subtype')) === PDFName.of('Text')) {
            annotsArr.remove(idx);
          } else if (dict instanceof PDFLib.PDFDict && dict.get(PDFName.of('Subtype')) === PDFName.of('Stamp') && isEpeNote(dict)) {
            annotsArr.remove(idx);
          }
        }
      }
    }
  }

  const fontCache = new Map<string, PDFLib.PDFFont>();
  const getFont = async (family: string | undefined, bold?: boolean, italic?: boolean): Promise<PDFLib.PDFFont> => {
    const k = `${family || 'Helvetica'}|${!!bold}|${!!italic}`;
    let f = fontCache.get(k);
    if (!f) { f = await resolvePdfFont(doc, family || 'Helvetica', !!bold, !!italic); fontCache.set(k, f); }
    return f;
  };

  for (const pn of Object.keys(tab.annots)) {
    const pIdx = +pn - 1;
    if (pIdx < 0 || pIdx >= doc.getPageCount()) continue;
    const page = doc.getPage(pIdx);
    const pageRot = ((page.getRotation().angle % 360) + 360) % 360;

    for (const a of (tab.annots[pn] || [])) {
      if (a.type === 'highlight') {
        const [r, g, b] = hexRgb(a.color || '#ffe14d');
        for (const q of (a.rects || [])) {
          const minX = Math.min(q[0], q[2]), minY = Math.min(q[1], q[3]);
          page.drawRectangle({ x: minX, y: minY, width: Math.abs(q[2] - q[0]), height: Math.abs(q[3] - q[1]), color: rgb(r, g, b), opacity: 0.5, blendMode: BlendMode.Multiply, borderWidth: 0 });
        }
      } else if (a.type === 'underline') {
        const [r, g, b] = hexRgb(a.color || '#d62828');
        for (const q of (a.rects || [])) {
          const minX = Math.min(q[0], q[2]), maxX = Math.max(q[0], q[2]), minY = Math.min(q[1], q[3]);
          page.drawLine({ start: { x: minX, y: minY }, end: { x: maxX, y: minY }, thickness: 1.2, color: rgb(r, g, b) });
        }
      } else if (a.type === 'strike') {
        const [r, g, b] = hexRgb(a.color || '#d62828');
        for (const q of (a.rects || [])) {
          const minX = Math.min(q[0], q[2]), maxX = Math.max(q[0], q[2]), midY = (q[1] + q[3]) / 2;
          page.drawLine({ start: { x: minX, y: midY }, end: { x: maxX, y: midY }, thickness: 1.2, color: rgb(r, g, b) });
        }
      } else if (a.type === 'text') {
        const font = await getFont(a.fontFamily, a.bold, a.italic);
        const size = a.fontSize || 14;
        const lh = size * 1.2;
        const style = { bold: !!a.bold, italic: !!a.italic };
        const lines = [];
        for (const ln of String(a.text || '').split('\n')) lines.push(await PdfText.line(doc, ln, font, style));
        const [r, g, b] = hexRgb(a.color || '#000000');

        if (a.fillColor && a.fillColor !== 'transparent') {
          let maxW = 0;
          for (const ln of lines) maxW = Math.max(maxW, ln.width(size), font.widthOfTextAtSize(' ', size));
          const [fr, fg, fb] = hexRgb(a.fillColor);
          const boxH = lines.length * lh + 4;
          const boxW = maxW + 8;
          if (pageRot === 0) page.drawRectangle({ x: a.pt![0] - 2, y: a.pt![1] - boxH + 2, width: boxW, height: boxH, color: rgb(fr, fg, fb), borderWidth: 0 });
        }

        lines.forEach((ln, idx) => {
          const offset = size * 0.85 + idx * lh;
          let tx = a.pt![0], ty = a.pt![1] - offset;
          if (pageRot === 90) { tx = a.pt![0] + offset; ty = a.pt![1]; }
          else if (pageRot === 180) { tx = a.pt![0]; ty = a.pt![1] + offset; }
          else if (pageRot === 270) { tx = a.pt![0] - offset; ty = a.pt![1]; }
          ln.draw(page, {
            x: tx, y: ty, size, color: rgb(r, g, b),
            ...(pageRot ? { rotate: degrees(pageRot) } : {}),
          });
        });
      } else if (a.type === 'whiteout' || a.type === 'redact') {
        const minX = Math.min(a.rect![0], a.rect![2]), minY = Math.min(a.rect![1], a.rect![3]);
        const w = Math.abs(a.rect![2] - a.rect![0]), h = Math.abs(a.rect![3] - a.rect![1]);
        const c = a.type === 'redact' ? rgb(0, 0, 0) : rgb(1, 1, 1);
        page.drawRectangle({ x: minX, y: minY, width: w, height: h, color: c, borderWidth: 0 });
      } else if (a.type === 'draw') {
        const [r, g, b] = hexRgb(a.color || '#d62828');
        for (let i = 0; i < a.points!.length - 1; i++) {
          page.drawLine({
            start: { x: a.points![i][0], y: a.points![i][1] },
            end: { x: a.points![i + 1][0], y: a.points![i + 1][1] },
            thickness: a.strokeWidth || 2.5,
            color: rgb(r, g, b),
            opacity: a.opacity ?? 1,
          });
        }
      } else if (a.type === 'rect' || a.type === 'ellipse') {
        const minX = Math.min(a.rect![0], a.rect![2]), minY = Math.min(a.rect![1], a.rect![3]);
        const w = Math.abs(a.rect![2] - a.rect![0]), h = Math.abs(a.rect![3] - a.rect![1]);
        const [r, g, b] = hexRgb(a.color || '#d62828');
        const hasFill = a.fillColor && a.fillColor !== 'transparent';
        const [fr, fg, fb] = hasFill ? hexRgb(a.fillColor) : [0, 0, 0];
        if (a.type === 'rect') {
          page.drawRectangle({
            x: minX, y: minY, width: w, height: h,
            borderColor: rgb(r, g, b), borderWidth: a.strokeWidth || 2.5,
            borderOpacity: a.opacity ?? 1,
            ...(hasFill ? { color: rgb(fr, fg, fb), opacity: a.opacity ?? 1 } : {}),
          });
        } else {
          page.drawEllipse({
            x: minX + w / 2, y: minY + h / 2, xScale: Math.max(1, w / 2), yScale: Math.max(1, h / 2),
            borderColor: rgb(r, g, b), borderWidth: a.strokeWidth || 2.5,
            borderOpacity: a.opacity ?? 1,
            ...(hasFill ? { color: rgb(fr, fg, fb), opacity: a.opacity ?? 1 } : {}),
          });
        }
      } else if (a.type === 'line' || a.type === 'arrow') {
        const [r, g, b] = hexRgb(a.color || '#d62828');
        const sw = a.strokeWidth || 2.5;
        page.drawLine({
          start: { x: a.p1![0], y: a.p1![1] }, end: { x: a.p2![0], y: a.p2![1] },
          thickness: sw, color: rgb(r, g, b), opacity: a.opacity ?? 1,
        });
        if (a.type === 'arrow') {
          const ang = Math.atan2(a.p2![1] - a.p1![1], a.p2![0] - a.p1![0]);
          const hl = Math.max(8, sw * 4.2);
          page.drawLine({
            start: { x: a.p2![0], y: a.p2![1] },
            end: { x: a.p2![0] - hl * Math.cos(ang - Math.PI / 6), y: a.p2![1] - hl * Math.sin(ang - Math.PI / 6) },
            thickness: sw, color: rgb(r, g, b), opacity: a.opacity ?? 1,
          });
          page.drawLine({
            start: { x: a.p2![0], y: a.p2![1] },
            end: { x: a.p2![0] - hl * Math.cos(ang + Math.PI / 6), y: a.p2![1] - hl * Math.sin(ang + Math.PI / 6) },
            thickness: sw, color: rgb(r, g, b), opacity: a.opacity ?? 1,
          });
        }
      } else if ((a.type === 'image' || a.type === 'sign') && a.dataUrl) {
        try {
          const parsed = await dataUrlToPngBytes(a.dataUrl);
          const embedded = parsed.kind === 'jpg' ? await doc.embedJpg(parsed.bytes) : await doc.embedPng(parsed.bytes);
          drawBoxRotatedImage(page, embedded, a.rect!, pageRot, degrees);
        } catch (e) { console.warn('Failed to embed image/signature:', e); }
      } else if (a.type === 'stamp') {
        if (a.shape === 'round' && a.dataUrl) {
          try {
            const parsed = await dataUrlToPngBytes(a.dataUrl);
            const embedded = await doc.embedPng(parsed.bytes);
            drawBoxRotatedImage(page, embedded, a.rect!, pageRot, degrees);
          } catch (e) { console.warn('Failed to embed round seal:', e); }
        } else {
          const minX = Math.min(a.rect![0], a.rect![2]), minY = Math.min(a.rect![1], a.rect![3]);
          const w = Math.max(20, Math.abs(a.rect![2] - a.rect![0])), h = Math.max(14, Math.abs(a.rect![3] - a.rect![1]));
          const [r, g, b] = hexRgb(a.color || '#b91c1c');
          page.drawRectangle({ x: minX, y: minY, width: w, height: h, borderColor: rgb(r, g, b), borderWidth: 2 });
          const font = await getFont('Helvetica', true, false);
          const label = await PdfText.line(doc, a.label || 'APPROVED', font, { bold: true });
          let fs = clamp(h * (a.sub ? 0.36 : 0.44), 7, 22);
          while (fs > 6 && label.width(fs) > Math.max(10, w - 10)) fs -= 0.5;
          const tw = label.width(fs);
          label.draw(page, { x: minX + Math.max(2, (w - tw) / 2), y: minY + h * (a.sub ? 0.48 : 0.35), size: fs, color: rgb(r, g, b) });
          if (a.sub) {
            const subFont = await getFont('Helvetica', false, false);
            const subTxt = await PdfText.line(doc, a.sub, subFont, {});
            const sfs = Math.max(6, fs * 0.55);
            const stw = subTxt.width(sfs);
            subTxt.draw(page, { x: minX + Math.max(2, (w - stw) / 2), y: minY + h * 0.16, size: sfs, color: rgb(r, g, b) });
          }
        }
      } else if (a.type === 'note' && !opts.flattenOnly) {
        const [x, y] = a.pt!;
        const card = renderNoteCard(a.text || '', +pn);
        const png = await doc.embedPng((await dataUrlToPngBytes(card.dataUrl)).bytes);
        const form = doc.context.register(doc.context.stream(`q ${card.w} 0 0 ${card.h} 0 0 cm /Im0 Do Q`, {
          Type: 'XObject', Subtype: 'Form', BBox: [0, 0, card.w, card.h],
          Resources: { XObject: { Im0: png.ref } },
        }));
        const ocg = ensureEpeLayer(doc);
        const dict = doc.context.obj({
          Type: 'Annot', Subtype: 'Stamp', Rect: [x, y - card.h, x + card.w, y], F: 4,
          Contents: PDFHexString.fromText(a.text || ''), T: PDFHexString.fromText('Eazy PDF Editor'),
          AP: { N: form }, OC: ocg,
        });
        page.node.addAnnot(doc.context.register(dict));
      }
    }
  }

  if (opts.flatten) {
    try { doc.getForm().flatten(); } catch (e) { /* no form */ }
  }
  return doc.save({ useObjectStreams: false });
}

// ─────────────────────────────────────────────────────────────────────────────
// Page Organizing & Reloading
// ─────────────────────────────────────────────────────────────────────────────

export async function reloadTabBytes(tab: Tab, bytes: Uint8Array) {
  if (typeof stopAutoScroll === 'function') stopAutoScroll();
  const prevScroll = tab.scroller ? tab.scroller.scrollTop : 0;
  const prevPdf = tab.pdf;
  const prevScroller = tab.scroller;

  const task = pdfLoad({
    data: bytes.slice(0),
    cMapUrl: new URL('lib/cmaps/', location.href).href, cMapPacked: true,
    standardFontDataUrl: new URL('lib/standard_fonts/', location.href).href,
  });
  const pdf = await task.promise;

  releaseAllPages(tab);
  if (prevScroller) prevScroller.remove();
  try { if (prevPdf) prevPdf.destroy(); } catch (e) { /* ignore */ }

  tab.pdf = pdf;
  tab.pdfBytes = bytes;
  tab.numPages = pdf.numPages;
  tab.page = clamp(tab.page, 1, tab.numPages);
  tab.recs = [];
  tab.importedNotePages = new Set();
  tab.scroller = null as unknown as HTMLDivElement;
  tab.pagesEl = null as unknown as HTMLDivElement;
  tab.thumbsEl = null;
  tab.outlineEl = null;
  tab.tops = [];
  tab.laidOut = false;
  tab.savedScroll = prevScroll;

  buildTabView(tab);
  if (tab === state.active) {
    tab.scroller.hidden = false;
    relayout(tab, { initial: true });
  }
  updateToolbar();
  renderSidebar();
  if (typeof inspectTabFormFields === 'function') inspectTabFormFields(tab);
  if (typeof updateStatusBar === 'function') updateStatusBar();
}

function remapAnnotsOnInsert(tab: Tab, afterPageOneBased: number) {
  const next: AnnotMap = {};
  for (const k of Object.keys(tab.annots)) {
    const p = +k;
    next[p > afterPageOneBased ? p + 1 : p] = tab.annots[k];
  }
  tab.annots = state.annots[tab.key] = next;
  saveAnnots();
}

function remapAnnotsOnDelete(tab: Tab, deletedPageOneBased: number) {
  const next: AnnotMap = {};
  for (const k of Object.keys(tab.annots)) {
    const p = +k;
    if (p < deletedPageOneBased) next[p] = tab.annots[k];
    else if (p > deletedPageOneBased) next[p - 1] = tab.annots[k];
  }
  tab.annots = state.annots[tab.key] = next;
  saveAnnots();
}

export async function deleteActivePage(tab: Tab) {
  if (tab.numPages <= 1) {
    toast('Cannot delete the only page in the document.');
    return;
  }
  if (!confirm(`Are you sure you want to delete Page ${tab.page} of ${tab.numPages}?`)) return;
  toast('Deleting page…', 5000);
  try {
    if (typeof pushUndo === 'function') pushUndo(tab, true);
        const baseBytes = tab.pdfBytes || await vra.readFile(tab.path);
    const doc = await loadPdfLib(baseBytes);
    const delPage = tab.page;
    doc.removePage(delPage - 1);
    const newBytes = await doc.save({ useObjectStreams: false });
    remapAnnotsOnDelete(tab, delPage);
    await reloadTabBytes(tab, newBytes);
    markDirty(tab, true);
    toast(`Page ${delPage} deleted. Document now has ${tab.numPages} pages.`, 2500);
  } catch (err) {
    toast('Error deleting page: ' + errMsg(err));
  }
}

async function rotateActivePage(tab: Tab, deg = 90) {
  toast('Rotating page…', 5000);
  try {
    if (typeof pushUndo === 'function') pushUndo(tab, true);
    const { degrees } = PDFLib;
    const baseBytes = tab.pdfBytes || await vra.readFile(tab.path);
    const doc = await loadPdfLib(baseBytes);
    const p = doc.getPage(tab.page - 1);
    const cur = p.getRotation().angle;
    p.setRotation(degrees((cur + deg + 360) % 360));
    const newBytes = await doc.save({ useObjectStreams: false });
    await reloadTabBytes(tab, newBytes);
    markDirty(tab, true);
    toast(`Page ${tab.page} rotated.`, 2000);
  } catch (err) {
    toast('Error rotating page: ' + errMsg(err));
  }
}

export async function insertBlankPage(tab: Tab) {
  toast('Inserting blank page…', 5000);
  try {
    if (typeof pushUndo === 'function') pushUndo(tab, true);
        const baseBytes = tab.pdfBytes || await vra.readFile(tab.path);
    const doc = await loadPdfLib(baseBytes);
    const curPage = doc.getPage(tab.page - 1);
    const { width, height } = curPage.getSize();
    const insertAfter = tab.page;
    doc.insertPage(insertAfter, [width || 595.28, height || 841.89]);
    const newBytes = await doc.save({ useObjectStreams: false });
    remapAnnotsOnInsert(tab, insertAfter);
    await reloadTabBytes(tab, newBytes);
    markDirty(tab, true);
    toast(`Blank page inserted after page ${insertAfter}.`, 2500);
  } catch (err) {
    toast('Error inserting page: ' + errMsg(err));
  }
}

// After a save the edits are part of the PDF itself. Older undo steps only hold edit lists,
// and re-applying them on the saved file would draw everything twice. So the history is
// replaced by one step that holds the complete document as it was before the save
// (its bytes and its edits): Undo after Save brings that state back exactly.
function resetUndoAfterSave(tab: Tab, preSave: UndoEntry | null) {
  tab.undoStack = preSave && preSave.pdfBytes ? [preSave] : [];
  tab.redoStack = [];
  if (typeof updateUndoRedoButtons === 'function') updateUndoRedoButtons();
}

// ---------- digital signatures ----------
// Saving rewrites the whole file, so every digital signature in it stops being valid.
// Returns the names of the signed signature fields ([] when the PDF is not signed).
async function signedFieldNames(tab: Tab) {
  if (tab.sigCheckFor === tab.pdfBytes && tab.sigNames) return tab.sigNames;
  let names = [];
  try {
    const bytes = tab.pdfBytes || await vra.readFile(tab.path);
    const { PDFName, PDFDict } = PDFLib;
    const doc = await loadPdfLib(bytes);
    const form = doc.getForm();
    for (const f of form.getFields()) {
      const dict = f.acroField.dict;
      const ft = f.acroField.getInheritableAttribute ? f.acroField.getInheritableAttribute(PDFName.of('FT')) : dict.get(PDFName.of('FT'));
      if (ft !== PDFName.of('Sig')) continue;
      const v = dict.get(PDFName.of('V'));
      const val = v && doc.context.lookup(v);
      if (val instanceof PDFDict) names.push(f.getName());
    }
  } catch (e) { names = []; }
  tab.sigCheckFor = tab.pdfBytes; tab.sigNames = names;
  return names;
}

async function askSignedSave(tab: Tab, names: string[]) {
  const list = names.slice(0, 4).map((n) => esc(n)).join(', ') + (names.length > 4 ? ' …' : '');
  const p = showModal(`
    <h2 id="dialog-title">This PDF is digitally signed</h2>
    <p><strong>${esc(tab.name)}</strong> carries ${names.length === 1 ? 'a digital signature' : names.length + ' digital signatures'} (${list}).</p>
    <p class="hint" style="text-align:left;margin:6px 0 0">Saving changes into this file makes the signature <strong>invalid</strong>: other programs will report that the document was changed after signing. Choose <strong>Save As copy</strong> to keep the signed original untouched.</p>
    <div class="mbtns">
      <button type="button" id="sig-cancel">Cancel</button>
      <button type="button" id="sig-anyway" class="danger">Save anyway</button>
      <button type="button" id="sig-copy" class="primary" autofocus>Save As copy…</button>
    </div>
  `);
  setTimeout(() => {
    $<HTMLButtonElement>('#sig-copy').onclick = () => closeModal('copy');
    $<HTMLButtonElement>('#sig-anyway').onclick = () => closeModal('anyway');
    $<HTMLButtonElement>('#sig-cancel').onclick = () => closeModal('cancel');
  }, 0);
  return p;
}

export async function saveDocument(targetTab?: Tab | null) {
  const tab = targetTab || state.active; if (!tab) return false;
  const hasNewEdits = Object.values(tab.annots || {}).some(l => (l || []).some((a: Annot) => !a.fromPdf));
  if (!hasNewEdits && !tab.dirty && !tab.isConverted) {
    toast('No changes to save yet. Use Save As… to save a copy.');
    return true;
  }
  if (tab.isConverted || !/\.pdf$/i.test(tab.path)) {
    return saveDocumentAs(false, tab);
  }
  if (!tab.signatureOverwriteOk) {
    const names = await signedFieldNames(tab);
    if (names.length) {
      const choice = await askSignedSave(tab, names);
      if (choice === 'copy') return saveDocumentAs(false, tab);
      if (choice !== 'anyway') return false;
      tab.signatureOverwriteOk = true;
    }
  }
  try {
    toast('Saving PDF…', 30000);
    const nRedacted = redactionPages(tab).length;
    const preSave = typeof makeUndoEntry === 'function' ? makeUndoEntry(tab, true) : null;
    const out = await buildAnnotatedPdf(tab);                 // plain bytes (kept for editing)
    const toWrite = tab.lockToken ? await vra.relockPdf(tab.lockToken, out) : out;   // original password protection put back
    const saved = await vra.saveDirect(tab.path, toWrite);
    if (saved) {
      const oldKey = tab.key;
      const newKey = tab.path + '|' + out.byteLength;
      if (oldKey !== newKey) delete state.annots[oldKey];
      tab.key = newKey;
      tab.pdfBytes = out;
      tab.annots = state.annots[newKey] = {};
      tab.initialAnnots = {};
      saveAnnots();
      await reloadTabBytes(tab, out);
      resetUndoAfterSave(tab, preSave);
      markDirty(tab, false);
      toast('Saved: ' + baseName(saved) + (nRedacted ? ` · ${nRedacted} redacted page(s) permanently erased and converted to images` : ''), nRedacted ? 6000 : 3200);
      return true;
    }
    $('#toast').hidden = true;
    return false;
  } catch (e) { toast('Could not save PDF: ' + errMsg(e)); return false; }
}

export async function saveDocumentAs(flatten = false, targetTab?: Tab | null) {
  const tab = targetTab || state.active; if (!tab) return false;
  try {
    toast(flatten ? 'Flattening & preparing PDF…' : 'Preparing PDF…', 30000);
    const nRedacted = redactionPages(tab).length;
    const signedBefore = await signedFieldNames(tab);
    const preSave = !flatten && typeof makeUndoEntry === 'function' ? makeUndoEntry(tab, true) : null;
    const out = await buildAnnotatedPdf(tab, { flatten });
    const base = tab.name.replace(/\.[^/.]+$/, '');
    const def = flatten ? `${base} (flattened).pdf` : (tab.isConverted ? `${base}.pdf` : `${base} (edited).pdf`);
    const toWrite = tab.lockToken ? await vra.relockPdf(tab.lockToken, out) : out;
    const saved = await vra.saveCopy(def, toWrite, flatten ? 'Save Flattened PDF' : 'Save PDF As');
    if (saved) {
      if (!flatten) {
        // Restore original file's stored annotations so original remains untouched
        const oldKey = tab.key;
        const oldInitial = JSON.parse(JSON.stringify(tab.initialAnnots || {}));
        if (Object.keys(oldInitial).length) state.annots[oldKey] = oldInitial;
        else delete state.annots[oldKey];

        tab.path = saved;
        tab.name = baseName(saved);
        tab.key = saved + '|' + out.byteLength;
        tab.isConverted = false;
        tab.signatureOverwriteOk = true;    // this copy is already a changed (no longer validly signed) file
        tab.pdfBytes = out;
        tab.annots = state.annots[tab.key] = {};
        tab.initialAnnots = {};
        saveAnnots();
        addRecent(saved);
        await reloadTabBytes(tab, out);
        resetUndoAfterSave(tab, preSave);
        markDirty(tab, false);
      }
      const sigNote = signedBefore.length ? ' · the copy’s digital signature is no longer valid (the original is unchanged)' : '';
      toast('Saved: ' + baseName(saved) + (nRedacted ? ` · ${nRedacted} redacted page(s) permanently erased and converted to images` : '') + sigNote, (nRedacted || sigNote) ? 6000 : 3200);
      return true;
    }
    $('#toast').hidden = true;
    return false;
  } catch (e) { toast('Could not save the PDF: ' + errMsg(e)); return false; }
}

// Legacy alias kept for compatibility

// =====================================================================
//  PRESENTATION MODE
// =====================================================================
export function enterPresentation() {
  const t = state.active; if (!t || state.presentation) return;
  if (typeof stopAutoScroll === 'function') stopAutoScroll();
  hideSelPop();
  state.presBackup = { viewMode: t.viewMode, zoomMode: t.zoomMode, scale: t.scale };
  state.presentation = true;
  document.body.classList.add('presentation');
  vra.setFullscreen(true);
  t.zoomMode = 'fit-page';
  setViewMode(t, 'single', false);
  setTimeout(() => { if (state.presentation) relayout(t); }, 400);
}
export function exitPresentation() {
  const t = state.active;
  if (!state.presentation) return;
  state.presentation = false;
  document.body.classList.remove('presentation');
  vra.setFullscreen(false);
  if (t && state.presBackup) {
    const b = state.presBackup;
    t.zoomMode = b.zoomMode; t.scale = b.scale;
    setViewMode(t, b.viewMode, false);
    setTimeout(() => relayout(t, { keepAnchor: true }), 300);
  }
  state.presBackup = null;
}

// =====================================================================
//  THEME
// =====================================================================
const THEMES = ['light', 'dark', 'sepia'];
export function applyTheme() {
  document.body.classList.remove('theme-light', 'theme-dark', 'theme-sepia');
  document.body.classList.add('theme-' + state.settings.theme);
}
export function cycleTheme() {
  const i = THEMES.indexOf(state.settings.theme);
  state.settings.theme = THEMES[(i + 1) % THEMES.length];
  applyTheme(); saveSettings();
  toast('Theme: ' + state.settings.theme[0].toUpperCase() + state.settings.theme.slice(1), 1200);
}

// =====================================================================
//  SETTINGS / ABOUT
// =====================================================================
export function togglePane(on?: boolean) {
  state.settings.leftPane = on === undefined ? !state.settings.leftPane : on;
  saveSettings(); renderSidebar();
  const t = state.active; if (t && t.zoomMode !== 'custom') setTimeout(() => relayout(t, { keepAnchor: true }), 0);
}

export function showSettings() {
  const s = state.settings;
  showModal(`<h2 id="dialog-title">Settings</h2>
    <div class="srow"><label for="st-pane">Show left pane<small>Thumbnails, bookmarks and edits. Turn this off for more room on small screens.</small></label><input type="checkbox" id="st-pane" ${s.leftPane ? 'checked' : ''}></div>
    <div class="srow"><label for="st-esc">Press Esc to close the editor<small>Esc first closes any open dialog, search, or active tool.</small></label><input type="checkbox" id="st-esc" ${s.escClose ? 'checked' : ''}></div>
    <div class="srow"><label for="st-last">Remember last page of each file<small>Reopen a PDF where you stopped reading.</small></label><input type="checkbox" id="st-last" ${s.rememberLast ? 'checked' : ''}></div>
    <div class="srow"><label for="st-theme">Theme</label><select id="st-theme"><option value="light">Light</option><option value="dark">Dark</option><option value="sepia">Sepia</option></select></div>
    <div class="srow"><label for="st-view">Default page view</label><select id="st-view"><option value="continuous">Continuous scrolling</option><option value="single">Single page</option><option value="facing">Two pages facing</option></select></div>
    <div class="srow"><label>Default PDF app<small>Opens Windows settings. Choose "Eazy PDF Editor" for .pdf files.</small></label><button id="st-default">Set as default</button></div>
    <div class="srow"><label>Recent files list</label><button id="st-clear">Clear</button></div>
    <div class="srow"><label>Printer save folder<small>Where documents printed to the Eazy PDF Editor printer are kept.</small></label><button id="st-printer">Change…</button></div>
    <div class="mbtns"><button id="st-close" class="primary">Done</button></div>`);
  setTimeout(() => {
    $<HTMLSelectElement>('#st-theme').value = s.theme; $<HTMLSelectElement>('#st-view').value = s.viewMode;
    $<HTMLInputElement>('#st-pane').onchange = (e) => togglePane((e.target as HTMLInputElement).checked);
    $<HTMLInputElement>('#st-esc').onchange = (e) => { s.escClose = (e.target as HTMLInputElement).checked; saveSettings(); };
    $<HTMLInputElement>('#st-last').onchange = (e) => { s.rememberLast = (e.target as HTMLInputElement).checked; saveSettings(); };
    $<HTMLSelectElement>('#st-theme').onchange = (e) => { s.theme = (e.target as HTMLInputElement).value; applyTheme(); saveSettings(); };
    $<HTMLSelectElement>('#st-view').onchange = (e) => { s.viewMode = (e.target as HTMLInputElement).value; saveSettings(); if (state.active) setViewMode(state.active, s.viewMode); };
    $<HTMLButtonElement>('#st-default').onclick = () => vra.openDefaultApps();
    $<HTMLButtonElement>('#st-clear').onclick = () => { state.recent = []; saveRecent(); renderRecent(); toast('Recent files cleared', 1500); };
    $<HTMLButtonElement>('#st-printer').onclick = () => { closeModal(); showPrinterFolder(); };
    $<HTMLButtonElement>('#st-close').onclick = () => closeModal();
  }, 0);
}

export async function showPrinterFolder() {
  let cur = '';
  try { cur = await vra.printerFolder(); } catch (e) { /* none yet */ }
  const draw = () => {
    showModal(`<h2 id="dialog-title">Printer save folder</h2>
      <p>Documents printed to the <strong>Eazy PDF Editor</strong> printer are saved in this folder, without asking again:</p>
      <p class="pf-path">${cur ? esc(cur) : 'Not chosen yet. You will be asked the first time you print.'}</p>
      <div class="mbtns"><button id="pf-change">Change folder…</button><button id="pf-close" class="primary">Close</button></div>`);
    setTimeout(() => {
      $<HTMLButtonElement>('#pf-close').onclick = () => closeModal();
      $<HTMLButtonElement>('#pf-change').onclick = async () => {
        closeModal();
        const f = await vra.printerChooseFolder();
        if (f) { cur = f; toast('Printed documents will be saved in ' + f, 3500); }
        draw();
      };
    }, 0);
  };
  draw();
}

export async function showAbout() {
  const v = await vra.version();
  showModal(`<div class="about"><img src="assets/logo.png" alt="Vidyasagar Academy">
    <h2 id="dialog-title">Eazy PDF Editor</h2><p>Version ${esc(v)}</p>
    <p><strong>Developed by:</strong><br>Prof. Dattaraj S. Vidyasagar &amp; Prof. Yash D. Vidyasagar</p>
    <p><strong>Developed for:</strong> Vidyasagar Academy</p>
    <p class="about-contact"><strong>Website:</strong> <a id="ab-link">vsa.edu.in/software</a><br>
      <strong>Email:</strong> <a id="ab-mail">softinquiry@vsa.edu.in</a><br>
      <a id="ab-privacy">Privacy Policy</a></p>
    <p>Free software under GNU GPL v3. Copyright © 2026 Vidyasagar Academy.</p>
    <div class="keys">
      <b>Ctrl+O</b><span>Open a PDF</span>
      <b>Ctrl+S / Ctrl+Shift+A</b><span>Save / Save As PDF</span>
      <b>Ctrl+Shift+S</b><span>Save protected &amp; locked PDF</span>
      <b>Ctrl+Z / Ctrl+Y</b><span>Undo / Redo edit</span>
      <b>Ctrl+D</b><span>Document Properties &amp; Metadata</span>
      <b>Ctrl+F</b><span>Find in document (F3 = next)</span>
      <b>Ctrl+G</b><span>Go to page number</span>
      <b>Ctrl+Shift+H</b><span>Toggle Auto-Scroll</span>
      <b>V / H / T / P / W</b><span>Select / Hand / Text / Pen / Whiteout</span>
      <b>F5 / F12</b><span>Presentation / Toggle sidebar</span>
      <b>R / Shift+R</b><span>Rotate view CW / CCW</span>
      <b>Esc</b><span>Close dialog / Clear tool</span>
    </div>
    <div class="mbtns"><button id="ab-close" class="primary">Close</button></div></div>`);
  setTimeout(() => {
    $<HTMLAnchorElement>('#ab-link').onclick = () => vra.openExternal('https://vsa.edu.in/software/');
    $<HTMLAnchorElement>('#ab-mail').onclick = () => vra.openExternal('mailto:softinquiry@vsa.edu.in');
    $<HTMLAnchorElement>('#ab-privacy').onclick = () => vra.openExternal('https://github.com/dsvakola/Eazy-PDF-Editor/blob/main/privacy-policy.md');
    $<HTMLButtonElement>('#ab-close').onclick = () => closeModal();
  }, 0);
}


// =====================================================================
//  PROTECT PDF  (password + permission locks — enterprise-grade encryption)
// =====================================================================

export function showProtect() {
  const tab = state.active;
  if (!tab) return;
  showModal(`
    <h2 id="dialog-title">&#128274; Protect PDF</h2>
    <p class="protect-intro">Set a password and/or lock permissions, then save a protected copy.</p>

    <div class="prot-section">
      <div class="prot-row">
        <input type="checkbox" id="pt-open-chk" class="prot-chk">
        <label for="pt-open-chk" class="prot-label">
          <strong>Create password for opening</strong>
          <small>Anyone who opens the file will be asked for this password.</small>
        </label>
      </div>
      <div id="pt-open-wrap" hidden>
        <input type="password" id="pt-open-pw" placeholder="Enter password…" autocomplete="new-password">
        <input type="password" id="pt-open-pw2" placeholder="Confirm password…" autocomplete="new-password">
        <small id="pt-pw-err" class="prot-err" hidden>&#10060; Passwords do not match.</small>
      </div>
    </div>

    <div class="prot-section">
      <p class="prot-sec-title"><strong>Security options</strong><br><small>Printing, editing and/or copying of PDF pages can be locked separately.</small></p>
      <div class="prot-row"><input type="checkbox" id="pt-print" class="prot-chk"><label for="pt-print" class="prot-label">Lock printing</label></div>
      <div class="prot-row"><input type="checkbox" id="pt-copy"  class="prot-chk"><label for="pt-copy"  class="prot-label">Lock copying</label></div>
      <div class="prot-row"><input type="checkbox" id="pt-modify" class="prot-chk"><label for="pt-modify" class="prot-label">Lock modifying</label></div>
    </div>

    <div class="mbtns">
      <button id="pt-cancel">Cancel</button>
      <button id="pt-save" class="primary">&#128190; Save Protected PDF</button>
    </div>`);

  setTimeout(() => {
    const chk     = $<HTMLInputElement>('#pt-open-chk');
    const wrap    = $('#pt-open-wrap');
    const pw1     = $<HTMLInputElement>('#pt-open-pw');
    const pw2     = $<HTMLInputElement>('#pt-open-pw2');
    const pwErr   = $('#pt-pw-err');
    const saveBtn = $<HTMLButtonElement>('#pt-save');

    chk.onchange = () => { wrap.hidden = !chk.checked; if (chk.checked) pw1.focus(); };

    function validatePw() {
      const bad = chk.checked && pw1.value && pw2.value && pw1.value !== pw2.value;
      pwErr.hidden = !bad; saveBtn.disabled = !!bad;
    }
    pw1.oninput = pw2.oninput = validatePw;

    $<HTMLButtonElement>('#pt-cancel').onclick = () => closeModal(null);

    saveBtn.onclick = async () => {
      const usePassword  = chk.checked;
      const userPassword = usePassword ? pw1.value : '';
      if (usePassword && !userPassword) { pw1.focus(); toast('Please enter a password.', 2200); return; }
      if (usePassword && pw1.value !== pw2.value) { pwErr.hidden = false; return; }

      const lockPrinting  = $<HTMLInputElement>('#pt-print').checked;
      const lockCopying   = $<HTMLInputElement>('#pt-copy').checked;
      const lockModifying = $<HTMLInputElement>('#pt-modify').checked;

      if (!usePassword && !lockPrinting && !lockCopying && !lockModifying) {
        toast('Please choose at least one protection option.', 2200); return;
      }
      closeModal(null);
      await doProtectAndSave(tab, { userPassword, lockPrinting, lockCopying, lockModifying });
    };
  }, 0);
}

async function doProtectAndSave(tab: Tab, opts: vra.ProtectOptions) {
  try {
    toast('Preparing protected PDF…', 30000);
    const totalAnnots = Object.values(tab.annots).reduce((n, l) => n + l.length, 0);
    const baseBytes = totalAnnots > 0 ? await buildAnnotatedPdf(tab) : (tab.pdfBytes || await vra.readFile(tab.path));
    const doc = await loadPdfLib(baseBytes);
    const normalizedBytes = await doc.save({ useObjectStreams: false });
    const defaultName = tab.name.replace(/\.pdf$/i, '') + ' (protected).pdf';
    const saved = await vra.protectAndSave(defaultName, normalizedBytes, opts);
    if (saved) toast('Protected PDF saved: ' + baseName(saved));
    else $('#toast').hidden = true;
  } catch (e) {
    toast('Could not protect the PDF: ' + errMsg(e));
  }
}
