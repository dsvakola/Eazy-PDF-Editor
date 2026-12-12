'use strict';
// Eazy PDF Editor - page rendering, layout, zoom, navigation. Copyright (C) 2026 Vidyasagar Academy - GPL

const PAGE_GAP = 12;      // must match .page margin-bottom in style.css
const PAD_V = 12, PAD_H = 24;
const ZOOMS = [0.25, 0.33, 0.5, 0.67, 0.75, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2, 2.5, 3, 4, 5];

// ---------- building a tab's view ----------
function buildTabView(tab) {
  const sc = document.createElement('div');
  sc.className = 'scroller'; sc.hidden = true; sc.tabIndex = -1;
  const pg = document.createElement('div'); pg.className = 'pages';
  sc.appendChild(pg);
  $('#viewer-wrap').appendChild(sc);
  tab.scroller = sc; tab.pagesEl = pg;

  for (let i = 1; i <= tab.numPages; i++) {
    const div = document.createElement('div');
    div.className = 'page'; div.dataset.page = i;
    div.innerHTML = '<div class="loading"></div>';
    tab.recs.push({ num: i, div, w: 612, h: 792, known: false, key: null, rendering: false, canvas: null, textDiv: null, annotDiv: null, noteDiv: null, viewport: null, token: 0, textReady: null });
  }

  sc.addEventListener('scroll', () => {
    if (tab !== state.active) return;
    if (!tab._raf) tab._raf = requestAnimationFrame(() => { tab._raf = 0; onScroll(tab); });
  });
  sc.addEventListener('wheel', (e) => onWheel(tab, e), { passive: false });
  sc.addEventListener('mouseup', (e) => onViewerMouseUp(tab, e));
  sc.addEventListener('click', (e) => onViewerClick(tab, e));
  sc.addEventListener('contextmenu', (e) => {
    if (e.target.closest('.annot-overlay, .note')) return;
    const pageEl = e.target.closest('.page');
    if (!pageEl || state.presentation) return;
    const rec = tab.recs[+pageEl.dataset.page - 1];
    if (!rec || !rec.viewport) return;
    e.preventDefault();
    const b = pageEl.getBoundingClientRect();
    if (typeof showPageContextMenu === 'function') {
      showPageContextMenu(e.clientX, e.clientY, tab, rec, e.clientX - b.left, e.clientY - b.top);
    }
  });
  sc.addEventListener('mousedown', (e) => {
    if (!e.target.closest('#selpop')) hideSelPop();
    if (state.tool === 'hand' && e.button === 0 && !e.target.closest('.annot-overlay, .pdf-added-text, .pdf-whiteout-block, .note')) {
      tab._pan = { x: e.clientX, y: e.clientY, sl: sc.scrollLeft, st: sc.scrollTop };
      sc.classList.add('panning');
      e.preventDefault();
    }
  });
  sc.addEventListener('mousemove', (e) => {
    if (!tab._pan) return;
    sc.scrollLeft = tab._pan.sl - (e.clientX - tab._pan.x);
    sc.scrollTop = tab._pan.st - (e.clientY - tab._pan.y);
  });
  const endPan = () => { if (tab._pan) { tab._pan = null; sc.classList.remove('panning'); } };
  sc.addEventListener('mouseup', endPan);
  sc.addEventListener('mouseleave', endPan);

  // Real page sizes + saved sticky notes: first page now, the rest in the background
  tab.pdf.getPage(1).then(async (p) => {
    if (!tab.scroller || !tab.scroller.isConnected) return;
    applyPageSize(tab, tab.recs[0], p);
    if (typeof importPdfNotesForPage === 'function') await importPdfNotesForPage(tab, 1, p);
    if (tab === state.active && tab.scroller && tab.scroller.isConnected) { relayout(tab, { keepAnchor: true }); renderNotesPanel(); }
  }).catch(() => {});
  loadAllPageSizes(tab);
}

function applyPageSize(tab, rec, page) {
  const vp = page.getViewport({ scale: 1 }); // includes the page's own rotation
  rec.w = vp.width; rec.h = vp.height; rec.known = true;
}

async function loadAllPageSizes(tab) {
  if (tab.numPages > 600) return;               // very long documents: sizes are learned while scrolling
  let addedNotes = false;
  for (let i = 2; i <= tab.numPages; i++) {
    if (!tab.scroller || !tab.scroller.isConnected) return;
    try {
      const p = await tab.pdf.getPage(i);
      applyPageSize(tab, tab.recs[i - 1], p);
      if (typeof importPdfNotesForPage === 'function') {
        const found = await importPdfNotesForPage(tab, i, p);
        if (found) addedNotes = true;
      }
    } catch (e) { return; }
    if (i % 40 === 0) await sleep(0);
  }
  if (tab === state.active) {
    relayout(tab, { keepAnchor: true });
    if (addedNotes) renderNotesPanel();
  }
}

// ---------- geometry ----------
const rotated = (tab) => tab.rotation % 180 !== 0;
function pageDims(tab, rec) { return rotated(tab) ? { w: rec.h, h: rec.w } : { w: rec.w, h: rec.h }; }
function refRec(tab) { return tab.viewMode === 'single' ? tab.recs[tab.page - 1] : tab.recs[0]; }

function computeScale(tab) {
  if (tab.zoomMode === 'custom') return tab.scale;
  const sc = tab.scroller;
  const pad = state.presentation ? 0 : PAD_H * 2;
  const padV = state.presentation ? 0 : PAD_V * 2 + 4;
  const availW = Math.max(100, sc.clientWidth - pad - 2);
  const availH = Math.max(100, sc.clientHeight - padV - 2);
  if (tab.zoomMode === 'fit-width') {
    const list = tab.viewMode === 'single' ? [tab.recs[tab.page - 1]] : tab.recs;
    let maxW = 1; for (const r of list) maxW = Math.max(maxW, pageDims(tab, r).w);
    if (tab.viewMode === 'facing' && tab.numPages > 1) return Math.max(0.1, (availW - 14) / (maxW * 2));
    return availW / maxW;
  }
  const d = pageDims(tab, tab.recs[tab.page - 1]);
  if (tab.viewMode === 'facing' && tab.numPages > 1) return Math.min((availW - 14) / (d.w * 2), availH / d.h);
  return Math.min(availW / d.w, availH / d.h); // fit-page
}

// (Re)compute sizes of all page boxes and schedule rendering
function relayout(tab, opts = {}) {
  if (!tab || tab !== state.active || !tab.scroller) return;
  const sc = tab.scroller;
  let anchor = null;
  if (!opts.initial && tab.laidOut && tab.tops.length && tab.viewMode !== 'single') {
    const mid = sc.scrollTop + sc.clientHeight / 2;
    const i = findPageAt(tab, mid);
    const r = tab.recs[i];
    if (r) anchor = { i, frac: (mid - tab.tops[i]) / Math.max(1, r.hpx || 1) };
  }
  const prevPageForSingle = tab.page;
  tab.scale = computeScale(tab);
  const s = tab.scale;
  for (const rec of tab.recs) {
    const d = pageDims(tab, rec);
    rec.wpx = d.w * s; rec.hpx = d.h * s;
    rec.div.style.width = rec.wpx + 'px'; rec.div.style.height = rec.hpx + 'px';
  }
  tab.pagesEl.classList.toggle('facing', tab.viewMode === 'facing');
  // which pages are in the DOM
  if (tab.viewMode === 'single') {
    const rec = tab.recs[tab.page - 1];
    if (rec) tab.pagesEl.replaceChildren(rec.div);
  } else if (tab.pagesEl.childElementCount !== tab.numPages) {
    tab.pagesEl.replaceChildren(...tab.recs.map(r => r.div));
  }
  // invalidate renders whose scale/rotation changed
  const key = s.toFixed(4) + '|' + tab.rotation + '|' + renderDpr();
  for (const rec of tab.recs) if (rec.key && rec.key !== key) releasePage(tab, rec);
  // tops
  tab.tops = tab.recs.map(r => r.div.isConnected ? r.div.offsetTop : 0);
  tab.laidOut = true;

  if (opts.initial) {
    if (tab.viewMode !== 'single') sc.scrollTop = tab.savedScroll || (tab.recs[tab.page - 1] ? tab.tops[tab.page - 1] - PAD_V : 0);
    else sc.scrollTop = 0;
  } else if (anchor && tab.viewMode !== 'single') {
    const r = tab.recs[anchor.i];
    sc.scrollTop = tab.tops[anchor.i] + anchor.frac * r.hpx - sc.clientHeight / 2;
  }
  tab.page = clamp(prevPageForSingle, 1, tab.numPages);
  updateZoomUI(tab);
  scheduleRender(tab);
  if (tab.viewMode !== 'single') updateCurrentPage(tab);
  updateToolbar();
  if (typeof updateStatusBar === 'function') updateStatusBar();
}

function findPageAt(tab, y) {
  const t = tab.tops; let lo = 0, hi = t.length - 1;
  while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (t[mid] <= y) lo = mid; else hi = mid - 1; }
  return lo;
}

function visiblePages(tab) {
  if (tab.viewMode === 'single') return [tab.page - 1];
  const sc = tab.scroller, H = sc.clientHeight;
  let from = findPageAt(tab, Math.max(0, sc.scrollTop - H * 0.6));
  // In facing mode, ensure the left sibling in the same row is included
  if (tab.viewMode === 'facing' && from > 0 && tab.tops[from - 1] === tab.tops[from]) from--;
  const out = [];
  for (let i = from; i < tab.numPages; i++) {
    if (tab.tops[i] > sc.scrollTop + H * 1.6) break;
    out.push(i);
  }
  return out;
}

// ---------- rendering ----------
let renderQueue = [], activeRenders = 0;
function scheduleRender(tab) {
  if (tab !== state.active) return;
  const vis = visiblePages(tab);
  const visSet = new Set(vis);
  // free pages that are far away
  if (tab.viewMode !== 'single') {
    const cur = tab.page - 1;
    for (const rec of tab.recs) if (rec.key && !visSet.has(rec.num - 1) && Math.abs(rec.num - 1 - cur) > 6) releasePage(tab, rec);
  }
  // current page first
  vis.sort((a, b) => Math.abs(a - (tab.page - 1)) - Math.abs(b - (tab.page - 1)));
  for (const i of vis) queueRender(tab, tab.recs[i]);
}

function queueRender(tab, rec) {
  if (!rec) return;
  const key = tab.scale.toFixed(4) + '|' + tab.rotation + '|' + renderDpr();
  if (rec.key === key || rec.rendering) return;
  if (!renderQueue.some(q => q.rec === rec)) renderQueue.push({ tab, rec });
  pumpRenderQueue();
}

function pumpRenderQueue() {
  while (activeRenders < 2 && renderQueue.length) {
    const { tab, rec } = renderQueue.shift();
    if (!tab.scroller || !tab.scroller.isConnected || tab !== state.active) continue;
    activeRenders++;
    renderPage(tab, rec).catch(() => {}).finally(() => { activeRenders--; pumpRenderQueue(); });
  }
}

// ---------- sharpness on high-DPI screens ----------
// A page is drawn with one canvas pixel per real screen pixel (Windows scaling up to 300% and more).
// Only the memory a canvas may take limits it: pages that would need more than MAX_CANVAS_PIXELS
// are drawn with a lower ratio, so they are slightly softer but never blank.
const MAX_CANVAS_PIXELS = 36e6;
const MAX_CANVAS_SIDE = 16000;
function renderDpr() { return +(window.devicePixelRatio || 1).toFixed(2); }
function canvasRatioFor(cssW, cssH) {
  let ratio = Math.min(window.devicePixelRatio || 1, 4);
  ratio = Math.min(ratio, Math.sqrt(MAX_CANVAS_PIXELS / Math.max(1, cssW * cssH)), MAX_CANVAS_SIDE / Math.max(1, cssW, cssH));
  return Math.max(0.2, ratio);
}
// Screen scaling can change while the window is open (moved to another monitor, display settings).
let lastDpr = renderDpr();
window.addEventListener('resize', () => {
  const now = renderDpr();
  if (now === lastDpr) return;
  lastDpr = now;
  const t = state.active;
  if (t) { relayout(t, { keepAnchor: true }); scheduleRender(t); if (typeof renderSidebar === 'function') renderSidebar(); }
});

async function renderPage(tab, rec) {
  const key = tab.scale.toFixed(4) + '|' + tab.rotation + '|' + renderDpr();
  if (rec.key === key) return;
  rec.rendering = true;
  const myToken = ++rec.token;
  try {
    const page = await tab.pdf.getPage(rec.num);
    if (!rec.known) { applyPageSize(tab, rec, page); relayout(tab, { keepAnchor: true }); rec.rendering = false; return; }
    const scale = tab.scale;
    const viewport = page.getViewport({ scale, rotation: (page.rotate + tab.rotation) % 360 });
    const ratio = canvasRatioFor(viewport.width, viewport.height);

    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(viewport.width * ratio)); canvas.height = Math.max(1, Math.round(viewport.height * ratio));
    // CSS size = whole device pixels, so the picture is never resampled by the screen (sharp at 125%...300%)
    canvas.style.width = (canvas.width / ratio) + 'px'; canvas.style.height = (canvas.height / ratio) + 'px';
    const ctx = canvas.getContext('2d', { alpha: false });
    const task = page.render({ canvasContext: ctx, viewport, transform: ratio !== 1 ? [ratio, 0, 0, ratio, 0, 0] : null, optionalContentConfigPromise: hideEpeLayer(tab.pdf) });
    rec.task = task;
    await task.promise;
    if (myToken !== rec.token) return;               // superseded (zoomed / released meanwhile)

    // text layer
    const textDiv = document.createElement('div');
    textDiv.className = 'textLayer';
    textDiv.style.setProperty('--scale-factor', viewport.scale);
    const textContent = await page.getTextContent();
    if (myToken !== rec.token) return;
    const annotDiv = document.createElement('div'); annotDiv.className = 'annotLayer';
    const noteDiv = document.createElement('div'); noteDiv.className = 'noteLayer';
    rec.div.replaceChildren(canvas, annotDiv, textDiv, noteDiv);
    const tl = new pdfjsLib.TextLayer({ textContentSource: textContent, container: textDiv, viewport });
    await tl.render();
    if (myToken !== rec.token) return;

    rec.canvas = canvas; rec.textDiv = textDiv; rec.annotDiv = annotDiv; rec.noteDiv = noteDiv; rec.viewport = viewport;
    rec.key = key;
    if (typeof importPdfNotesForPage === 'function') await importPdfNotesForPage(tab, rec.num, page);
    if (myToken !== rec.token) return;
    drawAnnotations(tab, rec);
    applySearchMarks(tab, rec);
    if (rec.onRendered) { const f = rec.onRendered; rec.onRendered = null; f(); }
  } catch (e) {
    if (!(e && (e.name === 'RenderingCancelledException' || /Transport destroyed/i.test(e.message || '')))) console.error('render error page', rec.num, e);
  } finally {
    rec.rendering = false;
  }
}

function releasePage(tab, rec) {
  rec.token++;
  if (rec.task) { try { rec.task.cancel(); } catch (e) { /* ignore */ } rec.task = null; }
  if (rec.canvas) { rec.canvas.width = 0; rec.canvas.height = 0; }
  rec.canvas = rec.textDiv = rec.annotDiv = rec.noteDiv = rec.viewport = null;
  rec.key = null; rec.rendering = false;
  rec.div.replaceChildren(Object.assign(document.createElement('div'), { className: 'loading' }));
}
function releaseAllPages(tab) { tab.recs.forEach(r => releasePage(tab, r)); renderQueue = renderQueue.filter(q => q.tab !== tab); }

// Wait until a page is drawn (used by search / annotations)
function ensureRendered(tab, rec) {
  const key = () => tab.scale.toFixed(4) + '|' + tab.rotation + '|' + renderDpr();
  if (rec.key === key()) return Promise.resolve();
  return new Promise(res => {
    const prev = rec.onRendered;
    rec.onRendered = () => { if (prev) prev(); res(); };
    queueRender(tab, rec);
    setTimeout(res, 4000);
  });
}

// ---------- scrolling / current page ----------
function onScroll(tab) {
  if (tab.viewMode !== 'single') updateCurrentPage(tab);
  scheduleRender(tab);
  hideSelPop();
  if (typeof hideNoteBalloon === 'function') hideNoteBalloon();
}

function updateCurrentPage(tab) {
  const sc = tab.scroller;
  const probe = sc.scrollTop + sc.clientHeight * 0.35;
  const i = findPageAt(tab, probe);
  const p = i + 1;
  if (p !== tab.page) { tab.page = p; onPageChanged(tab); }
}

function onPageChanged(tab) {
  if (tab !== state.active) return;
  $('#page-input').value = tab.page;
  if (state.settings.rememberLast) { state.lastPages[tab.key] = tab.page; saveLastPages(); }
  highlightThumb(tab);
  updateToolbar();
  if (typeof updateStatusBar === 'function') updateStatusBar();
}

function goToPage(tab, n, opts = {}) {
  n = clamp(Math.round(n), 1, tab.numPages);
  if (tab.viewMode === 'single') {
    const changed = n !== tab.page;
    tab.page = n;
    tab.pagesEl.replaceChildren(tab.recs[n - 1].div);
    if (state.zoomModeNeedsRefit || tab.zoomMode !== 'custom') relayout(tab);
    else { tab.tops = tab.recs.map(r => r.div.isConnected ? r.div.offsetTop : 0); scheduleRender(tab); }
    tab.scroller.scrollTop = opts.toEnd ? tab.scroller.scrollHeight : 0;
    if (changed) onPageChanged(tab); else updateToolbar();
  } else {
    tab.scroller.scrollTop = tab.tops[n - 1] - PAD_V;
    if (n !== tab.page) { tab.page = n; onPageChanged(tab); }
    scheduleRender(tab);
  }
}
const nextPage = (tab) => { if (tab.page < tab.numPages) goToPage(tab, tab.page + 1); };
const prevPage = (tab) => { if (tab.page > 1) goToPage(tab, tab.page - 1); };

function onWheel(tab, e) {
  if (e.ctrlKey) {            // Ctrl + wheel / pinch = zoom
    e.preventDefault();
    const factor = Math.pow(1.0018, -e.deltaY);
    setZoom(tab, tab.scale * factor);
    return;
  }
  if (tab.viewMode === 'single' && Math.abs(e.deltaY) > 2) {
    const sc = tab.scroller;
    const atTop = sc.scrollTop <= 0, atBottom = sc.scrollTop + sc.clientHeight >= sc.scrollHeight - 2;
    const now = Date.now();
    if (e.deltaY > 0 && atBottom && tab.page < tab.numPages && now - (tab._flip || 0) > 350) { tab._flip = now; e.preventDefault(); goToPage(tab, tab.page + 1); }
    else if (e.deltaY < 0 && atTop && tab.page > 1 && now - (tab._flip || 0) > 350) { tab._flip = now; e.preventDefault(); goToPage(tab, tab.page - 1, { toEnd: true }); }
  }
}

// ---------- zoom ----------
function setZoom(tab, scale) {
  scale = clamp(scale, 0.1, 6);
  tab.zoomMode = 'custom'; tab.scale = scale;
  relayout(tab);
}
function setZoomMode(tab, mode) { tab.zoomMode = mode; relayout(tab); }
function zoomStep(tab, dir) {
  const s = tab.scale;
  let n;
  if (dir > 0) n = ZOOMS.find(z => z > s + 0.005) || 6;
  else n = [...ZOOMS].reverse().find(z => z < s - 0.005) || 0.25;
  setZoom(tab, n);
}
function updateZoomUI(tab) {
  const sel = $('#zoom-select'), cust = $('#zoom-custom');
  if (tab.zoomMode === 'fit-width' || tab.zoomMode === 'fit-page') { sel.value = tab.zoomMode; return; }
  const pct = Math.round(tab.scale * 100);
  const match = $$('option', sel).find(o => /^[\d.]+$/.test(o.value) && Math.round(parseFloat(o.value) * 100) === pct);
  if (match) { sel.value = match.value; return; }
  cust.hidden = false; cust.textContent = pct + '%'; sel.value = 'custom';
}

function rotate(tab, deg) {
  tab.rotation = (tab.rotation + deg + 360) % 360;
  tab.thumbsEl = null;
  relayout(tab);
  renderSidebar();
}

function setViewMode(tab, mode, persist = true) {
  if (tab.viewMode === mode) return;
  const cur = tab.page;
  tab.viewMode = mode;
  releaseAllPages(tab);
  tab.pagesEl.replaceChildren();
  if (persist) { state.settings.viewMode = mode; saveSettings(); }
  tab.page = cur;
  relayout(tab, { initial: true });
  if (mode !== 'single') tab.scroller.scrollTop = tab.tops[cur - 1] - PAD_V;
  updateToolbar();
}

// ---------- resize handling ----------
const onResize = debounce(() => {
  const t = state.active;
  if (t && t.zoomMode !== 'custom') relayout(t, { keepAnchor: true });
  else if (t) { t.tops = t.recs.map(r => r.div.isConnected ? r.div.offsetTop : 0); scheduleRender(t); }
}, 120);
new ResizeObserver(onResize).observe($('#viewer-wrap'));
