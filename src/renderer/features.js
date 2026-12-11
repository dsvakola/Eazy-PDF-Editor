'use strict';
// Eazy PDF Editor - search, annotations, sidebar, print, save, settings. Copyright (C) 2026 Vidyasagar Academy - GPL

// =====================================================================
//  SEARCH
// =====================================================================
let searchToken = 0;
function cancelSearchScan() { searchToken++; }

function searchRegex(q) { return new RegExp(escRe(q.trim()).replace(/\s+/g, '\\s+'), 'gi'); }

function openSearch() {
  const t = state.active; if (!t) return;
  if (!t.search) t.search = { open: true, query: '', counts: [], total: 0, cur: -1, curPage: 0, curK: 0, scanning: false, done: false };
  t.search.open = true;
  syncSearchUI();
  const inp = $('#search-input'); inp.focus(); inp.select();
}
function closeSearch() {
  const t = state.active; if (!t || !t.search) { $('#searchbar').hidden = true; return; }
  cancelSearchScan();
  t.search.open = false; t.search.query = ''; t.search.total = 0; t.search.cur = -1; t.search.scanning = false;
  refreshMarks(t);
  syncSearchUI();
}
function syncSearchUI() {
  const t = state.active, bar = $('#searchbar');
  if (t && t.search && t.search.open) { bar.hidden = false; $('#search-input').value = t.search.query || ''; }
  else bar.hidden = true;
  updateSearchCount(t);
  $('#btn-search').classList.toggle('on', !bar.hidden);
}
function updateSearchCount(t) {
  const el = $('#search-count'); const s = t && t.search;
  if (!s || !s.query) { el.textContent = ''; return; }
  if (s.total === 0) el.textContent = s.scanning ? 'Searching...' : 'No matches';
  else el.textContent = `${s.cur >= 0 ? s.cur + 1 : '-'} of ${s.total}${s.scanning ? '+' : ''}`;
}

async function runSearch(tab, query) {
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
        if (typeof it.str !== 'string' || !it.str) continue;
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

function refreshMarks(tab) {
  for (const rec of tab.recs) if (rec.textDiv) { clearMarks(rec); applySearchMarks(tab, rec); }
}
function clearMarks(rec) {
  if (!rec.textDiv) return;
  rec.textDiv.querySelectorAll('mark.vra-hit').forEach(m => m.replaceWith(document.createTextNode(m.textContent)));
  rec.textDiv.normalize();
}
function applySearchMarks(tab, rec) {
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

async function gotoMatch(tab, idx) {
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
function searchNext(dir) {
  const t = state.active; if (!t || !t.search || !t.search.total) return;
  gotoMatch(t, (t.search.cur < 0 ? (dir > 0 ? 0 : -1) : t.search.cur + dir));
}

// =====================================================================
//  ANNOTATIONS & EDITOR OVERLAYS
// =====================================================================
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);

function normRect(r) { return [Math.min(r[0], r[2]), Math.min(r[1], r[3]), Math.abs(r[2] - r[0]), Math.abs(r[3] - r[1])]; }

function fontCssFamily(fontFamily) {
  if (fontFamily === 'Times') return '"Times New Roman", Times, Georgia, serif';
  if (fontFamily === 'Courier') return '"Courier New", Consolas, monospace';
  return 'Helvetica, Arial, "Segoe UI", sans-serif';
}

function isSelectedAnnot(tab, a) {
  return !!(state.selectedAnnot && state.selectedAnnot.tab === tab && state.selectedAnnot.id === a.id);
}

function fitStampFontPx(text, boxW, boxH, sub) {
  let fs = clamp(Math.round(boxH * (sub ? 0.36 : 0.44)), 8, 24);
  const c = fitStampFontPx._c || (fitStampFontPx._c = document.createElement('canvas'));
  const ctx = c.getContext('2d');
  const maxW = Math.max(16, boxW - 14);
  while (fs > 7) {
    ctx.font = `800 ${fs}px "Segoe UI", Arial, sans-serif`;
    if (ctx.measureText(text).width <= maxW) break;
    fs -= 1;
  }
  return fs;
}

function drawAnnotations(tab, rec) {
  if (!rec || !rec.annotDiv || !rec.viewport) return;
  rec.annotDiv.innerHTML = ''; rec.noteDiv.innerHTML = '';
  const list = tab.annots[rec.num] || [];
  const vp = rec.viewport;

  const allItems = [...list];
  if (typeof activeDrawing !== 'undefined' && activeDrawing && activeDrawing.tab === tab && activeDrawing.pageNum === rec.num) {
    allItems.push(activeDrawing);
  }
  if (typeof activeDragShape !== 'undefined' && activeDragShape && activeDragShape.tab === tab && activeDragShape.pageNum === rec.num) {
    allItems.push(activeDragShape);
  }

  let svgEl = null;
  const ensureSvg = () => {
    if (!svgEl) {
      svgEl = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
      svgEl.setAttribute('class', 'draw-svg');
      svgEl.setAttribute('viewBox', `0 0 ${vp.width} ${vp.height}`);
      rec.annotDiv.appendChild(svgEl);
    }
    return svgEl;
  };

  for (const a of allItems) {
    const selected = isSelectedAnnot(tab, a);
    if (a.type === 'note') {
      const [vx, vy] = vp.convertToViewportPoint(a.pt[0], a.pt[1]);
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
      rec.noteDiv.appendChild(d);
    } else if (a.type === 'text') {
      const [vx, vy] = vp.convertToViewportPoint(a.pt[0], a.pt[1]);
      const d = document.createElement('div');
      d.className = 'pdf-added-text annot-overlay' + (selected ? ' selected-overlay' : '');
      d.dataset.id = a.id;
      d.style.left = clamp(vx, 0, Math.max(0, vp.width - 24)) + 'px';
      d.style.top = clamp(vy, 0, Math.max(0, vp.height - 20)) + 'px';
      d.style.color = a.color || '#000000';
      d.style.fontFamily = fontCssFamily(a.fontFamily);
      d.style.fontSize = Math.max(6, Math.round((a.fontSize || 14) * (vp.scale || 1))) + 'px';
      d.style.fontWeight = a.bold ? '700' : '400';
      d.style.fontStyle = a.italic ? 'italic' : 'normal';
      if (a.fillColor && a.fillColor !== 'transparent') {
        d.style.background = a.fillColor;
      }
      d.textContent = a.text;
      d.title = 'Drag to move · Double-click to edit · Right-click for options';
      if (typeof attachOverlayDrag === 'function') attachOverlayDrag(d, tab, rec, a, { resizable: false });
      d.ondblclick = (e) => {
        e.stopPropagation();
        if (typeof startInlineTextEdit === 'function') startInlineTextEdit(tab, rec, a);
      };
      rec.noteDiv.appendChild(d);
    } else if (a.type === 'whiteout' || a.type === 'redact') {
      const [x, y, w, h] = normRect(vp.convertToViewportRectangle(a.rect));
      const d = document.createElement('div');
      d.className = (a.type === 'redact' ? 'pdf-redact-block' : 'pdf-whiteout-block') + ' annot-overlay' + (selected ? ' selected-overlay' : '');
      d.dataset.id = a.id;
      d.style.left = x + 'px'; d.style.top = y + 'px';
      d.style.width = Math.max(8, w) + 'px'; d.style.height = Math.max(8, h) + 'px';
      d.title = (a.type === 'redact' ? 'Redaction' : 'Whiteout') + ' · Drag to move/resize · Right-click for options';
      if (typeof attachOverlayDrag === 'function') attachOverlayDrag(d, tab, rec, a, { resizable: true });
      rec.noteDiv.appendChild(d);
    } else if (a.type === 'image' || a.type === 'sign') {
      const [x, y, w, h] = normRect(vp.convertToViewportRectangle(a.rect));
      const d = document.createElement('div');
      d.className = 'pdf-image-box annot-overlay' + (selected ? ' selected-overlay' : '');
      d.dataset.id = a.id;
      d.style.left = x + 'px'; d.style.top = y + 'px';
      d.style.width = Math.max(12, w) + 'px'; d.style.height = Math.max(12, h) + 'px';
      const img = document.createElement('img');
      img.src = a.dataUrl;
      img.alt = a.type === 'sign' ? 'Signature' : 'Image';
      img.draggable = false;
      d.appendChild(img);
      if (typeof attachOverlayDrag === 'function') attachOverlayDrag(d, tab, rec, a, { resizable: true, keepRatio: true });
      rec.noteDiv.appendChild(d);
    } else if (a.type === 'stamp') {
      const [x, y, w, h] = normRect(vp.convertToViewportRectangle(a.rect));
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
      rec.noteDiv.appendChild(d);
    } else if (a.type === 'draw') {
      const svg = ensureSvg();
      const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
      let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
      const dStr = a.points.map((p, idx) => {
        const [vx, vy] = vp.convertToViewportPoint(p[0], p[1]);
        if (vx < minX) minX = vx; if (vx > maxX) maxX = vx;
        if (vy < minY) minY = vy; if (vy > maxY) maxY = vy;
        return (idx === 0 ? 'M' : 'L') + `${vx.toFixed(1)} ${vy.toFixed(1)}`;
      }).join(' ');
      path.setAttribute('d', dStr);
      path.setAttribute('stroke', a.color || '#d62828');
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
        rec.noteDiv.appendChild(box);
      }
    } else if (a.type === 'rect' || a.type === 'ellipse' || a.type === 'line' || a.type === 'arrow') {
      const svg = ensureSvg();
      const stroke = a.color || '#d62828';
      const sw = Math.max(1.2, (a.strokeWidth || 2.5) * (vp.scale || 1));
      const op = a.opacity ?? 1;
      const fill = (a.fillColor && a.fillColor !== 'transparent') ? a.fillColor : 'none';
      const wireSvg = (el) => {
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
        const [x, y, w, h] = normRect(vp.convertToViewportRectangle(a.rect));
        const el = document.createElementNS('http://www.w3.org/2000/svg', a.type === 'rect' ? 'rect' : 'ellipse');
        if (a.type === 'rect') {
          el.setAttribute('x', x); el.setAttribute('y', y); el.setAttribute('width', Math.max(2, w)); el.setAttribute('height', Math.max(2, h));
        } else {
          el.setAttribute('cx', x + w / 2); el.setAttribute('cy', y + h / 2);
          el.setAttribute('rx', Math.max(1, w / 2)); el.setAttribute('ry', Math.max(1, h / 2));
        }
        el.setAttribute('stroke', stroke); el.setAttribute('stroke-width', sw);
        el.setAttribute('fill', fill); el.setAttribute('opacity', op);
        wireSvg(el);
        svg.appendChild(el);

        if (selected && !a._preview) {
          const box = document.createElement('div');
          box.className = 'shape-select-box annot-overlay selected-overlay';
          box.style.left = x + 'px'; box.style.top = y + 'px';
          box.style.width = Math.max(12, w) + 'px'; box.style.height = Math.max(12, h) + 'px';
          if (typeof attachOverlayDrag === 'function') attachOverlayDrag(box, tab, rec, a, { resizable: true });
          rec.noteDiv.appendChild(box);
        }
      } else {
        const [x1, y1] = vp.convertToViewportPoint(a.p1[0], a.p1[1]);
        const [x2, y2] = vp.convertToViewportPoint(a.p2[0], a.p2[1]);
        const g = document.createElementNS('http://www.w3.org/2000/svg', 'g');
        const ln = document.createElementNS('http://www.w3.org/2000/svg', 'line');
        ln.setAttribute('x1', x1); ln.setAttribute('y1', y1); ln.setAttribute('x2', x2); ln.setAttribute('y2', y2);
        ln.setAttribute('stroke', stroke); ln.setAttribute('stroke-width', Math.max(6, sw));
        ln.setAttribute('stroke-opacity', sw < 6 ? '0.01' : String(op));
        ln.setAttribute('stroke-linecap', 'round');
        const visLn = document.createElementNS('http://www.w3.org/2000/svg', 'line');
        visLn.setAttribute('x1', x1); visLn.setAttribute('y1', y1); visLn.setAttribute('x2', x2); visLn.setAttribute('y2', y2);
        visLn.setAttribute('stroke', stroke); visLn.setAttribute('stroke-width', sw);
        visLn.setAttribute('stroke-linecap', 'round'); visLn.setAttribute('opacity', op);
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
          head.setAttribute('stroke', stroke); head.setAttribute('stroke-width', sw);
          head.setAttribute('fill', 'none'); head.setAttribute('stroke-linecap', 'round'); head.setAttribute('stroke-linejoin', 'round');
          head.setAttribute('opacity', op);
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
          rec.noteDiv.appendChild(box);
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
function redrawAnnotPage(tab, pageNum) { const rec = tab.recs[pageNum - 1]; if (rec) drawAnnotations(tab, rec); }

// collect selected rectangles, grouped by page, in PDF coordinates
function selectionByPage(tab) {
  const sel = window.getSelection();
  if (!sel || !sel.rangeCount || sel.isCollapsed) return null;
  const range = sel.getRangeAt(0);
  const rootNode = range.commonAncestorContainer.nodeType === 1 ? range.commonAncestorContainer : range.commonAncestorContainer.parentNode;
  const rects = [];
  const walker = document.createTreeWalker(rootNode, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) {
    const n = walker.currentNode;
    if (!range.intersectsNode(n) || !n.parentElement || !n.parentElement.closest('.textLayer')) continue;
    const r = document.createRange(); r.selectNodeContents(n);
    if (n === range.startContainer) r.setStart(n, range.startOffset);
    if (n === range.endContainer) r.setEnd(n, range.endOffset);
    for (const cr of r.getClientRects()) if (cr.width > 1 && cr.height > 1) rects.push(cr);
  }
  if (!rects.length) return null;
  const byPage = new Map();
  const live = tab.recs.filter(r => r.viewport && r.div.isConnected);
  const boxes = live.map(r => ({ r, b: r.div.getBoundingClientRect() }));
  for (const cr of rects) {
    const cx = cr.left + cr.width / 2, cy = cr.top + cr.height / 2;
    const hit = boxes.find(({ b }) => cx >= b.left && cx <= b.right && cy >= b.top && cy <= b.bottom);
    if (!hit) continue;
    const { r: rec, b } = hit;
    const lx = cr.left - b.left, ly = cr.top - b.top;
    const [x1, y1] = rec.viewport.convertToPdfPoint(lx, ly);
    const [x2, y2] = rec.viewport.convertToPdfPoint(lx + cr.width, ly + cr.height);
    const entry = byPage.get(rec.num) || { rects: [], last: null };
    entry.rects.push([Math.min(x1, x2), Math.min(y1, y2), Math.max(x1, x2), Math.max(y1, y2)]);
    entry.last = { rec, lx: lx + cr.width, ly };
    byPage.set(rec.num, entry);
  }
  return { byPage, text: sel.toString().replace(/\s+/g, ' ').trim() };
}

function addMarkup(type, color) {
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
  window.getSelection().removeAllRanges(); hideSelPop();
}

async function addNoteFromSelection() {
  const tab = state.active; if (!tab) return;
  const info = selectionByPage(tab);
  if (!info) { toast('Select some text first, or click the Note button and then click on the page.'); return; }
  const [pageNum, entry] = [...info.byPage.entries()].pop();
  const { rec, lx, ly } = entry.last;
  window.getSelection().removeAllRanges(); hideSelPop();
  await addNoteAtViewport(tab, rec, lx + 4, ly);
}

async function addNoteAtViewport(tab, rec, vx, vy) {
  const [px, py] = rec.viewport.convertToPdfPoint(vx, vy);
  const text = await noteDialog('');
  if (text === null || !text.trim()) return;
  if (typeof pushUndo === 'function') pushUndo(tab);
  (tab.annots[rec.num] = tab.annots[rec.num] || []).push({ id: uid(), type: 'note', pt: [px, py], text: text.trim() });
  redrawAnnotPage(tab, rec.num); saveAnnots(); renderNotesPanel(); markDirty(tab, true);
}

function noteDialog(initial, canDelete) {
  const p = showModal(`<h2 id="dialog-title">${canDelete ? 'Edit note' : 'New note'}</h2>
    <textarea id="note-text" placeholder="Type your note here..."></textarea>
    <div class="mbtns">${canDelete ? '<button id="note-del" class="danger">Delete</button>' : ''}
    <button id="note-cancel">Cancel</button><button id="note-ok" class="primary">Save</button></div>`);
  setTimeout(() => {
    const ta = $('#note-text'); if (!ta) return;
    ta.value = initial; ta.focus();
    $('#note-ok').onclick = () => closeModal(ta.value);
    $('#note-cancel').onclick = () => closeModal(null);
    if (canDelete) $('#note-del').onclick = () => closeModal('\u0000DELETE');
  }, 0);
  return p;
}

async function editNote(tab, pageNum, ann) {
  const r = await noteDialog(ann.text, true);
  if (r === null) return;
  if (r === '\u0000DELETE') { deleteAnnot(tab, ann.id); return; }
  if (!r.trim()) return;
  if (typeof pushUndo === 'function') pushUndo(tab);
  ann.text = r.trim(); redrawAnnotPage(tab, pageNum); saveAnnots(); renderNotesPanel(); markDirty(tab, true);
}

function deleteAnnot(tab, id, skipUndo = false) {
  if (!skipUndo && typeof pushUndo === 'function') pushUndo(tab);
  for (const pn of Object.keys(tab.annots)) {
    const list = tab.annots[pn];
    const i = list.findIndex(a => a.id === id);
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
function hideSelPop() { $('#selpop').hidden = true; }
function onViewerMouseUp(tab, e) {
  if (state.tool !== 'select' || state.presentation) return;
  setTimeout(() => {
    const sel = window.getSelection();
    if (!sel || sel.isCollapsed || !sel.rangeCount) { hideSelPop(); return; }
    const n = sel.getRangeAt(0).commonAncestorContainer;
    const el = n.nodeType === 1 ? n : n.parentElement;
    if (!el || (!el.closest('.textLayer') && !(el.querySelector && el.querySelector('.textLayer')))) { hideSelPop(); return; }
    const rects = sel.getRangeAt(0).getClientRects();
    if (!rects.length) { hideSelPop(); return; }
    const last = rects[rects.length - 1], first = rects[0];
    const pop = $('#selpop'); pop.hidden = false;
    let top = first.top - pop.offsetHeight - 8; if (top < 80) top = last.bottom + 8;
    let left = clamp(first.left, 8, window.innerWidth - pop.offsetWidth - 8);
    pop.style.top = top + 'px'; pop.style.left = left + 'px';
  }, 0);
}

function onViewerClick(tab, e) {
  if (state.presentation) {
    const x = e.clientX / window.innerWidth;
    if (x < 0.3) prevPage(tab); else nextPage(tab);
    return;
  }
  if (e.target.closest('.annot-overlay, .note, .inline-text-editor')) return;

  const pageEl = e.target.closest('.page');
  if (!pageEl) {
    if (state.selectedAnnot && typeof selectAnnot === 'function') selectAnnot(tab, null, null);
    return;
  }
  const rec = tab.recs[+pageEl.dataset.page - 1];
  if (!rec || !rec.viewport) return;
  const b = pageEl.getBoundingClientRect();
  const vx = e.clientX - b.left, vy = e.clientY - b.top;

  if (state.tool === 'select') {
    if (state.selectedAnnot && typeof selectAnnot === 'function') selectAnnot(tab, null, null);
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

function renderSidebar() {
  document.body.classList.toggle('nopane', !state.settings.leftPane);
  const tab = state.active, side = state.settings.sideTab;
  $$('#side-tabs button').forEach(b => b.classList.toggle('active', b.dataset.side === side));
  ['thumbs', 'outline', 'notes'].forEach(n => { $('#panel-' + n).hidden = n !== side; });
  $('#btn-pane').classList.toggle('on', state.settings.leftPane);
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
    else { panel.innerHTML = '<div class="empty-msg">Loading...</div>'; buildOutline(tab).then(() => { if (state.active === tab && state.settings.sideTab === 'outline') panel.replaceChildren(tab.outlineEl); }); }
  } else renderNotesPanel();
}

function buildThumbs(tab) {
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

  toolsBar.querySelector('#thumb-btn-add').onclick = () => insertBlankPage(tab);
  toolsBar.querySelector('#thumb-btn-rot').onclick = () => rotateActivePage(tab, 90);
  toolsBar.querySelector('#thumb-btn-org').onclick = () => { if (typeof showPageOrganizer === 'function') showPageOrganizer(tab); };
  toolsBar.querySelector('#thumb-btn-del').onclick = () => deleteActivePage(tab);

  const io = new IntersectionObserver((entries) => {
    for (const en of entries) if (en.isIntersecting) { const el = en.target; io.unobserve(el); renderThumb(tab, el); }
  }, { root: $('#panel-thumbs'), rootMargin: '300px' });
  tab.recs.forEach(rec => {
    const d = document.createElement('div'); d.className = 'thumb'; d.dataset.page = rec.num;
    const dims = pageDims(tab, rec);
    d.innerHTML = `<canvas width="${THUMB_W}" height="${Math.round(THUMB_W * dims.h / dims.w)}" style="width:${THUMB_W}px;height:${Math.round(THUMB_W * dims.h / dims.w)}px"></canvas><span class="tnum">${rec.num}</span>`;
    d.onclick = () => goToPage(tab, rec.num);
    wrap.appendChild(d); io.observe(d);
  });
  return wrap;
}

async function renderThumb(tab, el) {
  const num = +el.dataset.page;
  try {
    const page = await tab.pdf.getPage(num);
    const rot = (page.rotate + tab.rotation) % 360;
    const v1 = page.getViewport({ scale: 1, rotation: rot });
    const ratio = 1.5, s = THUMB_W / v1.width;
    const vp = page.getViewport({ scale: s * ratio, rotation: rot });
    const canvas = el.querySelector('canvas');
    if (!canvas) return;
    canvas.width = Math.floor(vp.width); canvas.height = Math.floor(vp.height);
    canvas.style.width = THUMB_W + 'px'; canvas.style.height = Math.floor(vp.height / ratio) + 'px';
    await page.render({ canvasContext: canvas.getContext('2d', { alpha: false }), viewport: vp }).promise;
  } catch (e) { /* ignore */ }
}

function highlightThumb(tab) {
  if (!tab || !tab.thumbsEl) return;
  const prev = tab.thumbsEl.querySelector('.thumb.current'); if (prev) prev.classList.remove('current');
  const cur = tab.thumbsEl.querySelector(`.thumb[data-page="${tab.page}"]`);
  if (cur) { cur.classList.add('current'); if (state.settings.leftPane && state.settings.sideTab === 'thumbs') cur.scrollIntoView({ block: 'nearest' }); }
}

async function buildOutline(tab) {
  const root = document.createElement('div');
  let out = null;
  try { out = await tab.pdf.getOutline(); } catch (e) { /* none */ }
  if (!out || !out.length) root.innerHTML = '<div class="empty-msg">This PDF has no bookmarks (table of contents).</div>';
  else root.appendChild(outlineList(tab, out, 0));
  tab.outlineEl = root;
}
function outlineList(tab, items, depth) {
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
      row.querySelector('.tog').onclick = (e) => { e.stopPropagation(); child.hidden = !child.hidden; e.target.textContent = child.hidden ? '▸' : '▾'; };
    }
    ul.appendChild(li);
  }
  return ul;
}
async function navigateOutline(tab, it) {
  try {
    if (it.url) { vra.openExternal(it.url); return; }
    let dest = it.dest;
    if (typeof dest === 'string') dest = await tab.pdf.getDestination(dest);
    if (!Array.isArray(dest)) return;
    const ref = dest[0];
    const idx = (typeof ref === 'object' && ref !== null) ? await tab.pdf.getPageIndex(ref) : ref;
    goToPage(tab, idx + 1);
  } catch (e) { /* ignore */ }
}

const ANNOT_LABELS = {
  note: 'Note', highlight: 'Highlight', underline: 'Underline', strike: 'Strikethrough',
  text: 'Text Box', draw: 'Freehand', whiteout: 'Whiteout', redact: 'Redaction',
  rect: 'Rectangle', ellipse: 'Ellipse', line: 'Line', arrow: 'Arrow',
  image: 'Image', sign: 'Signature', stamp: 'Stamp',
};

function renderNotesPanel() {
  const panel = $('#panel-notes');
  const tab = state.active;
  if (!tab || state.settings.sideTab !== 'notes') return;
  const items = [];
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
      if (e.target.closest('.nx')) { deleteAnnot(tab, a.id); return; }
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
async function loadImgEl(src) {
  return new Promise((res, rej) => {
    const im = new Image();
    im.onload = () => res(im);
    im.onerror = rej;
    im.src = src;
  });
}

async function printDocument() {
  const tab = state.active; if (!tab) return;
  const box = $('#printContainer'); box.innerHTML = '';
  const urls = [];
  try {
    for (let i = 1; i <= tab.numPages; i++) {
      toast(`Preparing page ${i} of ${tab.numPages} for printing...`, 60000);
      const page = await tab.pdf.getPage(i);
      const rot = (page.rotate + tab.rotation) % 360;
      const v1 = page.getViewport({ scale: 1, rotation: rot });
      const s = Math.min(2, 2400 / v1.width);
      const vp = page.getViewport({ scale: s, rotation: rot });
      const c = document.createElement('canvas'); c.width = Math.floor(vp.width); c.height = Math.floor(vp.height);
      const ctx = c.getContext('2d', { alpha: false });
      await page.render({ canvasContext: ctx, viewport: vp }).promise;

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
          const [x, y, w, h] = normRect(vp.convertToViewportRectangle(a.rect));
          ctx.fillStyle = a.type === 'redact' ? '#000000' : '#ffffff';
          ctx.fillRect(x, y, w, h);
        } else if (a.type === 'draw') {
          ctx.strokeStyle = a.color || '#d62828';
          ctx.lineWidth = Math.max(1.5, (a.strokeWidth || 2.5) * s);
          ctx.globalAlpha = a.opacity ?? 1;
          ctx.lineCap = 'round'; ctx.lineJoin = 'round';
          ctx.beginPath();
          a.points.forEach((p, idx) => {
            const [vx, vy] = vp.convertToViewportPoint(p[0], p[1]);
            if (idx === 0) ctx.moveTo(vx, vy); else ctx.lineTo(vx, vy);
          });
          ctx.stroke();
        } else if (a.type === 'rect' || a.type === 'ellipse') {
          const [x, y, w, h] = normRect(vp.convertToViewportRectangle(a.rect));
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
          const [x1, y1] = vp.convertToViewportPoint(a.p1[0], a.p1[1]);
          const [x2, y2] = vp.convertToViewportPoint(a.p2[0], a.p2[1]);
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
          const [vx, vy] = vp.convertToViewportPoint(a.pt[0], a.pt[1]);
          const fs = (a.fontSize || 14) * s;
          const fontStr = `${a.italic ? 'italic ' : ''}${a.bold ? 'bold ' : ''}${fs}px ${fontCssFamily(a.fontFamily)}`;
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
          const [x, y, w, h] = normRect(vp.convertToViewportRectangle(a.rect));
          try {
            const im = await loadImgEl(a.dataUrl);
            ctx.drawImage(im, x, y, w, h);
          } catch (e) { /* skip broken image */ }
        } else if (a.type === 'stamp') {
          const [x, y, w, h] = normRect(vp.convertToViewportRectangle(a.rect));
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

      const blob = await new Promise(res => c.toBlob(res, 'image/png'));
      const url = URL.createObjectURL(blob); urls.push(url);
      const img = new Image(); img.src = url; box.appendChild(img);
      await img.decode().catch(() => {});
      c.width = c.height = 0;
    }
    $('#toast').hidden = true;
    await sleep(150);
    await vra.print();
  } catch (e) { toast('Printing failed: ' + (e.message || e)); }
  finally { urls.forEach(u => URL.revokeObjectURL(u)); box.innerHTML = ''; }
}

// =====================================================================
//  SAVE / BUILD EDITED PDF
// =====================================================================
const hexRgb = (h) => {
  if (!h || h === 'transparent') return [0, 0, 0];
  const n = parseInt(h.replace('#', ''), 16);
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
};

function toWinAnsiSafe(str) {
  return String(str || '').replace(/[^\x09\x0A\x0D\x20-\x7E\xA0-\xFF]/g, '?');
}

async function resolvePdfFont(doc, family, bold, italic) {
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

async function dataUrlToPngBytes(dataUrl) {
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
  c.getContext('2d').drawImage(im, 0, 0);
  const blob = await new Promise(res => c.toBlob(res, 'image/png'));
  return { kind: 'png', bytes: new Uint8Array(await blob.arrayBuffer()) };
}

function drawBoxRotatedImage(page, img, rect, pageRot, degreesFn) {
  const minX = Math.min(rect[0], rect[2]), minY = Math.min(rect[1], rect[3]);
  const maxX = Math.max(rect[0], rect[2]), maxY = Math.max(rect[1], rect[3]);
  const w = Math.max(1, maxX - minX), h = Math.max(1, maxY - minY);
  if (pageRot === 90) page.drawImage(img, { x: maxX, y: minY, width: h, height: w, rotate: degreesFn(90) });
  else if (pageRot === 180) page.drawImage(img, { x: maxX, y: maxY, width: w, height: h, rotate: degreesFn(180) });
  else if (pageRot === 270) page.drawImage(img, { x: minX, y: maxY, width: h, height: w, rotate: degreesFn(270) });
  else page.drawImage(img, { x: minX, y: minY, width: w, height: h });
}

async function importPdfNotesForPage(tab, pageNum, page) {
  if (!tab || !page) return false;
  if (!tab.importedNotePages) tab.importedNotePages = new Set();
  if (tab.importedNotePages.has(pageNum)) return false;
  tab.importedNotePages.add(pageNum);

  let pdfAnnots = [];
  try { pdfAnnots = await page.getAnnotations(); } catch (e) { return false; }
  let added = false;
  for (const pa of pdfAnnots) {
    if (pa.subtype !== 'Text') continue;
    const text = (pa.contentsObj?.str || pa.contents || '').trim();
    if (!text) continue;
    const x = pa.rect ? pa.rect[0] : 50;
    const y = pa.rect ? pa.rect[3] : 700;
    const list = (tab.annots[pageNum] = tab.annots[pageNum] || []);
    const dup = list.some(a => a.type === 'note' && a.text === text && Math.abs(a.pt[0] - x) < 2 && Math.abs(a.pt[1] - y) < 2);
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

async function buildAnnotatedPdf(tab, opts = {}) {
  const bytes = tab.pdfBytes || await vra.readFile(tab.path);
  const { PDFDocument, rgb, BlendMode, PDFHexString, PDFName, PDFArray, degrees } = PDFLib;
  const doc = await PDFDocument.load(bytes, { ignoreEncryption: true });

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
          if (dict && dict.get && dict.get(PDFName.of('Subtype')) === PDFName.of('Text')) {
            annotsArr.remove(idx);
          }
        }
      }
    }
  }

  const fontCache = new Map();
  const getFont = async (family, bold, italic) => {
    const k = `${family || 'Helvetica'}|${!!bold}|${!!italic}`;
    if (!fontCache.has(k)) fontCache.set(k, await resolvePdfFont(doc, family, bold, italic));
    return fontCache.get(k);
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
        const lines = toWinAnsiSafe(a.text).split('\n');
        const [r, g, b] = hexRgb(a.color || '#000000');

        if (a.fillColor && a.fillColor !== 'transparent') {
          let maxW = 0;
          for (const ln of lines) maxW = Math.max(maxW, font.widthOfTextAtSize(ln || ' ', size));
          const [fr, fg, fb] = hexRgb(a.fillColor);
          const boxH = lines.length * lh + 4;
          const boxW = maxW + 8;
          if (pageRot === 0) page.drawRectangle({ x: a.pt[0] - 2, y: a.pt[1] - boxH + 2, width: boxW, height: boxH, color: rgb(fr, fg, fb), borderWidth: 0 });
        }

        lines.forEach((ln, idx) => {
          const offset = size * 0.85 + idx * lh;
          let tx = a.pt[0], ty = a.pt[1] - offset;
          if (pageRot === 90) { tx = a.pt[0] + offset; ty = a.pt[1]; }
          else if (pageRot === 180) { tx = a.pt[0]; ty = a.pt[1] + offset; }
          else if (pageRot === 270) { tx = a.pt[0] - offset; ty = a.pt[1]; }
          page.drawText(ln, {
            x: tx, y: ty, size, font, color: rgb(r, g, b),
            ...(pageRot ? { rotate: degrees(pageRot) } : {}),
          });
        });
      } else if (a.type === 'whiteout' || a.type === 'redact') {
        const minX = Math.min(a.rect[0], a.rect[2]), minY = Math.min(a.rect[1], a.rect[3]);
        const w = Math.abs(a.rect[2] - a.rect[0]), h = Math.abs(a.rect[3] - a.rect[1]);
        const c = a.type === 'redact' ? rgb(0, 0, 0) : rgb(1, 1, 1);
        page.drawRectangle({ x: minX, y: minY, width: w, height: h, color: c, borderWidth: 0 });
      } else if (a.type === 'draw') {
        const [r, g, b] = hexRgb(a.color || '#d62828');
        for (let i = 0; i < a.points.length - 1; i++) {
          page.drawLine({
            start: { x: a.points[i][0], y: a.points[i][1] },
            end: { x: a.points[i + 1][0], y: a.points[i + 1][1] },
            thickness: a.strokeWidth || 2.5,
            color: rgb(r, g, b),
            opacity: a.opacity ?? 1,
          });
        }
      } else if (a.type === 'rect' || a.type === 'ellipse') {
        const minX = Math.min(a.rect[0], a.rect[2]), minY = Math.min(a.rect[1], a.rect[3]);
        const w = Math.abs(a.rect[2] - a.rect[0]), h = Math.abs(a.rect[3] - a.rect[1]);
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
          start: { x: a.p1[0], y: a.p1[1] }, end: { x: a.p2[0], y: a.p2[1] },
          thickness: sw, color: rgb(r, g, b), opacity: a.opacity ?? 1,
        });
        if (a.type === 'arrow') {
          const ang = Math.atan2(a.p2[1] - a.p1[1], a.p2[0] - a.p1[0]);
          const hl = Math.max(8, sw * 4.2);
          page.drawLine({
            start: { x: a.p2[0], y: a.p2[1] },
            end: { x: a.p2[0] - hl * Math.cos(ang - Math.PI / 6), y: a.p2[1] - hl * Math.sin(ang - Math.PI / 6) },
            thickness: sw, color: rgb(r, g, b), opacity: a.opacity ?? 1,
          });
          page.drawLine({
            start: { x: a.p2[0], y: a.p2[1] },
            end: { x: a.p2[0] - hl * Math.cos(ang + Math.PI / 6), y: a.p2[1] - hl * Math.sin(ang + Math.PI / 6) },
            thickness: sw, color: rgb(r, g, b), opacity: a.opacity ?? 1,
          });
        }
      } else if ((a.type === 'image' || a.type === 'sign') && a.dataUrl) {
        try {
          const parsed = await dataUrlToPngBytes(a.dataUrl);
          const embedded = parsed.kind === 'jpg' ? await doc.embedJpg(parsed.bytes) : await doc.embedPng(parsed.bytes);
          drawBoxRotatedImage(page, embedded, a.rect, pageRot, degrees);
        } catch (e) { console.warn('Failed to embed image/signature:', e); }
      } else if (a.type === 'stamp') {
        if (a.shape === 'round' && a.dataUrl) {
          try {
            const parsed = await dataUrlToPngBytes(a.dataUrl);
            const embedded = await doc.embedPng(parsed.bytes);
            drawBoxRotatedImage(page, embedded, a.rect, pageRot, degrees);
          } catch (e) { console.warn('Failed to embed round seal:', e); }
        } else {
          const minX = Math.min(a.rect[0], a.rect[2]), minY = Math.min(a.rect[1], a.rect[3]);
          const w = Math.max(20, Math.abs(a.rect[2] - a.rect[0])), h = Math.max(14, Math.abs(a.rect[3] - a.rect[1]));
          const [r, g, b] = hexRgb(a.color || '#b91c1c');
          page.drawRectangle({ x: minX, y: minY, width: w, height: h, borderColor: rgb(r, g, b), borderWidth: 2 });
          const font = await getFont('Helvetica', true, false);
          const label = toWinAnsiSafe(a.label || 'APPROVED');
          let fs = clamp(h * (a.sub ? 0.36 : 0.44), 7, 22);
          while (fs > 6 && font.widthOfTextAtSize(label, fs) > Math.max(10, w - 10)) fs -= 0.5;
          const tw = font.widthOfTextAtSize(label, fs);
          page.drawText(label, { x: minX + Math.max(2, (w - tw) / 2), y: minY + h * (a.sub ? 0.48 : 0.35), size: fs, font, color: rgb(r, g, b) });
          if (a.sub) {
            const subFont = await getFont('Helvetica', false, false);
            const subTxt = toWinAnsiSafe(a.sub);
            const sfs = Math.max(6, fs * 0.55);
            const stw = subFont.widthOfTextAtSize(subTxt, sfs);
            page.drawText(subTxt, { x: minX + Math.max(2, (w - stw) / 2), y: minY + h * 0.16, size: sfs, font: subFont, color: rgb(r, g, b) });
          }
        }
      } else if (a.type === 'note' && !opts.flattenOnly) {
        const [x, y] = a.pt;
        const dict = doc.context.obj({
          Type: 'Annot', Subtype: 'Text', Rect: [x, y - 20, x + 20, y], Name: 'Note', F: 4,
          C: [1, 0.82, 0.25], Contents: PDFHexString.fromText(a.text), T: PDFHexString.fromText('Eazy PDF Editor'),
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

async function reloadTabBytes(tab, bytes) {
  if (typeof stopAutoScroll === 'function') stopAutoScroll();
  const prevScroll = tab.scroller ? tab.scroller.scrollTop : 0;
  const prevPdf = tab.pdf;
  const prevScroller = tab.scroller;

  const task = pdfjsLib.getDocument({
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
  tab.scroller = null;
  tab.pagesEl = null;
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

function remapAnnotsOnInsert(tab, afterPageOneBased) {
  const next = {};
  for (const k of Object.keys(tab.annots)) {
    const p = +k;
    next[p > afterPageOneBased ? p + 1 : p] = tab.annots[k];
  }
  tab.annots = state.annots[tab.key] = next;
  saveAnnots();
}

function remapAnnotsOnDelete(tab, deletedPageOneBased) {
  const next = {};
  for (const k of Object.keys(tab.annots)) {
    const p = +k;
    if (p < deletedPageOneBased) next[p] = tab.annots[k];
    else if (p > deletedPageOneBased) next[p - 1] = tab.annots[k];
  }
  tab.annots = state.annots[tab.key] = next;
  saveAnnots();
}

async function deleteActivePage(tab) {
  if (tab.numPages <= 1) {
    toast('Cannot delete the only page in the document.');
    return;
  }
  if (!confirm(`Are you sure you want to delete Page ${tab.page} of ${tab.numPages}?`)) return;
  toast('Deleting page…', 5000);
  try {
    if (typeof pushUndo === 'function') pushUndo(tab, true);
    const { PDFDocument } = PDFLib;
    const baseBytes = tab.pdfBytes || await vra.readFile(tab.path);
    const doc = await PDFDocument.load(baseBytes, { ignoreEncryption: true });
    const delPage = tab.page;
    doc.removePage(delPage - 1);
    const newBytes = await doc.save({ useObjectStreams: false });
    remapAnnotsOnDelete(tab, delPage);
    await reloadTabBytes(tab, newBytes);
    markDirty(tab, true);
    toast(`Page ${delPage} deleted. Document now has ${tab.numPages} pages.`, 2500);
  } catch (err) {
    toast('Error deleting page: ' + (err.message || err));
  }
}

async function rotateActivePage(tab, deg = 90) {
  toast('Rotating page…', 5000);
  try {
    if (typeof pushUndo === 'function') pushUndo(tab, true);
    const { PDFDocument, degrees } = PDFLib;
    const baseBytes = tab.pdfBytes || await vra.readFile(tab.path);
    const doc = await PDFDocument.load(baseBytes, { ignoreEncryption: true });
    const p = doc.getPage(tab.page - 1);
    const cur = p.getRotation().angle;
    p.setRotation(degrees((cur + deg + 360) % 360));
    const newBytes = await doc.save({ useObjectStreams: false });
    await reloadTabBytes(tab, newBytes);
    markDirty(tab, true);
    toast(`Page ${tab.page} rotated.`, 2000);
  } catch (err) {
    toast('Error rotating page: ' + (err.message || err));
  }
}

async function insertBlankPage(tab) {
  toast('Inserting blank page…', 5000);
  try {
    if (typeof pushUndo === 'function') pushUndo(tab, true);
    const { PDFDocument } = PDFLib;
    const baseBytes = tab.pdfBytes || await vra.readFile(tab.path);
    const doc = await PDFDocument.load(baseBytes, { ignoreEncryption: true });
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
    toast('Error inserting page: ' + (err.message || err));
  }
}

async function saveDocument(targetTab) {
  const tab = targetTab || state.active; if (!tab) return false;
  const hasNewEdits = Object.values(tab.annots || {}).some(l => (l || []).some(a => !a.fromPdf));
  if (!hasNewEdits && !tab.dirty && !tab.isConverted) {
    toast('No changes to save yet. Use Save As… to save a copy.');
    return true;
  }
  if (tab.isConverted || !/\.pdf$/i.test(tab.path)) {
    return saveDocumentAs(false, tab);
  }
  try {
    toast('Saving PDF…', 30000);
    const out = await buildAnnotatedPdf(tab);
    const saved = await vra.saveDirect(tab.path, out);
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
      markDirty(tab, false);
      toast('Saved: ' + baseName(saved));
      return true;
    }
    $('#toast').hidden = true;
    return false;
  } catch (e) { toast('Could not save PDF: ' + (e.message || e)); return false; }
}

async function saveDocumentAs(flatten = false, targetTab) {
  const tab = targetTab || state.active; if (!tab) return false;
  try {
    toast(flatten ? 'Flattening & preparing PDF…' : 'Preparing PDF…', 30000);
    const out = await buildAnnotatedPdf(tab, { flatten });
    const base = tab.name.replace(/\.[^/.]+$/, '');
    const def = flatten ? `${base} (flattened).pdf` : (tab.isConverted ? `${base}.pdf` : `${base} (edited).pdf`);
    const saved = await vra.saveCopy(def, out, flatten ? 'Save Flattened PDF' : 'Save PDF As');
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
        tab.pdfBytes = out;
        tab.annots = state.annots[tab.key] = {};
        tab.initialAnnots = {};
        saveAnnots();
        addRecent(saved);
        await reloadTabBytes(tab, out);
        markDirty(tab, false);
      }
      toast('Saved: ' + baseName(saved));
      return true;
    }
    $('#toast').hidden = true;
    return false;
  } catch (e) { toast('Could not save the PDF: ' + (e.message || e)); return false; }
}

// Legacy alias kept for compatibility
const saveAnnotatedCopy = saveDocument;

// =====================================================================
//  PRESENTATION MODE
// =====================================================================
function enterPresentation() {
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
function exitPresentation() {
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
function applyTheme() {
  document.body.classList.remove('theme-light', 'theme-dark', 'theme-sepia');
  document.body.classList.add('theme-' + state.settings.theme);
}
function cycleTheme() {
  const i = THEMES.indexOf(state.settings.theme);
  state.settings.theme = THEMES[(i + 1) % THEMES.length];
  applyTheme(); saveSettings();
  toast('Theme: ' + state.settings.theme[0].toUpperCase() + state.settings.theme.slice(1), 1200);
}

// =====================================================================
//  SETTINGS / ABOUT
// =====================================================================
function togglePane(on) {
  state.settings.leftPane = on === undefined ? !state.settings.leftPane : on;
  saveSettings(); renderSidebar();
  const t = state.active; if (t && t.zoomMode !== 'custom') setTimeout(() => relayout(t, { keepAnchor: true }), 0);
}

function showSettings() {
  const s = state.settings;
  showModal(`<h2 id="dialog-title">Settings</h2>
    <div class="srow"><label for="st-pane">Show left pane<small>Thumbnails, bookmarks and edits. Turn this off for more room on small screens.</small></label><input type="checkbox" id="st-pane" ${s.leftPane ? 'checked' : ''}></div>
    <div class="srow"><label for="st-esc">Press Esc to close the editor<small>Esc first closes any open dialog, search, or active tool.</small></label><input type="checkbox" id="st-esc" ${s.escClose ? 'checked' : ''}></div>
    <div class="srow"><label for="st-last">Remember last page of each file<small>Reopen a PDF where you stopped reading.</small></label><input type="checkbox" id="st-last" ${s.rememberLast ? 'checked' : ''}></div>
    <div class="srow"><label for="st-theme">Theme</label><select id="st-theme"><option value="light">Light</option><option value="dark">Dark</option><option value="sepia">Sepia</option></select></div>
    <div class="srow"><label for="st-view">Default page view</label><select id="st-view"><option value="continuous">Continuous scrolling</option><option value="single">Single page</option><option value="facing">Two pages facing</option></select></div>
    <div class="srow"><label>Default PDF app<small>Opens Windows settings. Choose "Eazy PDF Editor" for .pdf files.</small></label><button id="st-default">Set as default</button></div>
    <div class="srow"><label>Recent files list</label><button id="st-clear">Clear</button></div>
    <div class="mbtns"><button id="st-close" class="primary">Done</button></div>`);
  setTimeout(() => {
    $('#st-theme').value = s.theme; $('#st-view').value = s.viewMode;
    $('#st-pane').onchange = (e) => togglePane(e.target.checked);
    $('#st-esc').onchange = (e) => { s.escClose = e.target.checked; saveSettings(); };
    $('#st-last').onchange = (e) => { s.rememberLast = e.target.checked; saveSettings(); };
    $('#st-theme').onchange = (e) => { s.theme = e.target.value; applyTheme(); saveSettings(); };
    $('#st-view').onchange = (e) => { s.viewMode = e.target.value; saveSettings(); if (state.active) setViewMode(state.active, s.viewMode); };
    $('#st-default').onclick = () => vra.openDefaultApps();
    $('#st-clear').onclick = () => { state.recent = []; saveRecent(); renderRecent(); toast('Recent files cleared', 1500); };
    $('#st-close').onclick = () => closeModal();
  }, 0);
}

async function showAbout() {
  const v = await vra.version();
  showModal(`<div class="about"><img src="../../assets/logo.png" alt="Vidyasagar Academy">
    <h2 id="dialog-title">Eazy PDF Editor</h2><p>Version ${esc(v)}</p>
    <p><strong>Developed by:</strong><br>Prof. Dattaraj S. Vidyasagar &amp; Prof. Yash D. Vidyasagar</p>
    <p><strong>Publisher:</strong> Vidyasagar Academy</p>
    <p><a id="ab-link">www.vsa.edu.in</a> &nbsp;•&nbsp; <a id="ab-privacy">Privacy Policy</a></p>
    <p>Free software under GNU GPL v3. Copyright © 2026 Vidyasagar Academy.<br>All rights reserved.</p>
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
    $('#ab-link').onclick = () => vra.openExternal('https://www.vsa.edu.in');
    $('#ab-privacy').onclick = () => vra.openExternal('https://github.com/dsvakola/Eazy-PDF-Creator/blob/main/PRIVACY-POLICY.md');
    $('#ab-close').onclick = () => closeModal();
  }, 0);
}


// =====================================================================
//  PROTECT PDF  (password + permission locks — enterprise-grade encryption)
// =====================================================================

function showProtect() {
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
    const chk     = $('#pt-open-chk');
    const wrap    = $('#pt-open-wrap');
    const pw1     = $('#pt-open-pw');
    const pw2     = $('#pt-open-pw2');
    const pwErr   = $('#pt-pw-err');
    const saveBtn = $('#pt-save');

    chk.onchange = () => { wrap.hidden = !chk.checked; if (chk.checked) pw1.focus(); };

    function validatePw() {
      const bad = chk.checked && pw1.value && pw2.value && pw1.value !== pw2.value;
      pwErr.hidden = !bad; saveBtn.disabled = bad;
    }
    pw1.oninput = pw2.oninput = validatePw;

    $('#pt-cancel').onclick = () => closeModal(null);

    saveBtn.onclick = async () => {
      const usePassword  = chk.checked;
      const userPassword = usePassword ? pw1.value : '';
      if (usePassword && !userPassword) { pw1.focus(); toast('Please enter a password.', 2200); return; }
      if (usePassword && pw1.value !== pw2.value) { pwErr.hidden = false; return; }

      const lockPrinting  = $('#pt-print').checked;
      const lockCopying   = $('#pt-copy').checked;
      const lockModifying = $('#pt-modify').checked;

      if (!usePassword && !lockPrinting && !lockCopying && !lockModifying) {
        toast('Please choose at least one protection option.', 2200); return;
      }
      closeModal(null);
      await doProtectAndSave(tab, { userPassword, lockPrinting, lockCopying, lockModifying });
    };
  }, 0);
}

async function doProtectAndSave(tab, opts) {
  try {
    toast('Preparing protected PDF…', 30000);
    const totalAnnots = Object.values(tab.annots).reduce((n, l) => n + l.length, 0);
    const baseBytes = totalAnnots > 0 ? await buildAnnotatedPdf(tab) : (tab.pdfBytes || await vra.readFile(tab.path));
    const doc = await PDFLib.PDFDocument.load(baseBytes, { ignoreEncryption: true });
    const normalizedBytes = await doc.save({ useObjectStreams: false });
    const defaultName = tab.name.replace(/\.pdf$/i, '') + ' (protected).pdf';
    const saved = await vra.protectAndSave(defaultName, normalizedBytes, opts);
    if (saved) toast('Protected PDF saved: ' + baseName(saved));
    else $('#toast').hidden = true;
  } catch (e) {
    toast('Could not protect the PDF: ' + (e.message || e));
  }
}
