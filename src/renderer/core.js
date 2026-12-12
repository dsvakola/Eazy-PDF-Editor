'use strict';
// Eazy PDF Editor - core: state, helpers, tabs. Copyright (C) 2026 Vidyasagar Academy - GPL
// pdf.js is loaded by pdfjs-init.mjs (worker path is set there).
// Every document is opened through pdfLoad() so the safety options can never be left out.
function pdfLoad(opts) {
  return pdfjsLib.getDocument({
    cMapUrl: new URL('lib/cmaps/', location.href).href, cMapPacked: true,
    standardFontDataUrl: new URL('lib/standard_fonts/', location.href).href,
    ...opts,
    isEvalSupported: false,   // never compile font code with eval / new Function
    enableXfa: false,         // XFA forms are not rendered (they bring their own HTML)
  });
}

const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => Array.from(r.querySelectorAll(s));
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const baseName = (p) => p.split(/[\\/]/).pop();
const esc = (s) => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const escRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
function debounce(fn, ms) { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; }
const sleep = (ms) => new Promise(r => setTimeout(r, ms));

const DEFAULT_SETTINGS = { leftPane: true, sideTab: 'thumbs', escClose: true, rememberLast: true, theme: 'light', viewMode: 'continuous' };
const state = {
  tabs: [], active: null, nextId: 1,
  settings: { ...DEFAULT_SETTINGS },
  recent: [], lastPages: {}, annots: {}, signatures: [],
  presentation: false, noteMode: false, textMode: false, drawMode: false, whiteoutMode: false,
  tool: 'select', // 'select' | 'hand' | 'text' | 'draw' | 'whiteout' | 'redact' | 'rect' | 'ellipse' | 'line' | 'arrow' | 'note' | 'stamp' | 'sign' | 'image'
  selectedAnnot: null, // { tab, pageNum, id }
  pendingStamp: null,
  pendingImage: null,
  pendingSignature: null,
  clipboardAnnot: null,
  editorOpts: {
    color: '#d62828',
    textColor: '#000000',
    fillColor: 'transparent',
    fontFamily: 'Helvetica',
    fontSize: 14,
    bold: false,
    italic: false,
    strokeWidth: 2.5,
    opacity: 1,
    whiteoutKind: 'whiteout', // 'whiteout' | 'redact'
    shapeKind: 'rect',        // 'rect' | 'ellipse' | 'line' | 'arrow'
  },
  autoScroll: { active: false, speed: 2, raf: 0, lastTs: 0 },
  presBackup: null,
};

// ---------- icons ----------
const ICONS = {
  pane: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M9 4v16"/>',
  open: '<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>',
  recent: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
  up: '<path d="M6 15l6-6 6 6"/>', down: '<path d="M6 9l6 6 6-6"/>',
  minus: '<path d="M5 12h14"/>', plus: '<path d="M12 5v14M5 12h14"/>',
  rotate: '<path d="M21 12a9 9 0 1 1-3-6.7L21 8"/><path d="M21 3v5h-5"/>',
  continuous: '<rect x="6" y="3" width="12" height="8" rx="1"/><rect x="6" y="13" width="12" height="8" rx="1"/>',
  single: '<rect x="6" y="3" width="12" height="18" rx="1"/>',
  facing: '<rect x="3" y="4" width="8" height="16" rx="1"/><rect x="13" y="4" width="8" height="16" rx="1"/>',
  search: '<circle cx="11" cy="11" r="7"/><path d="M21 21l-4.3-4.3"/>',
  hand: '<path d="M18 11V6a2 2 0 0 0-4 0v4M14 10V4a2 2 0 0 0-4 0v6M10 10V5a2 2 0 0 0-4 0v9l-1.5-1.5a2 2 0 0 0-2.8 2.8l5.3 5.3A4 4 0 0 0 10 22h5a5 5 0 0 0 5-5v-6a2 2 0 0 0-2-2z"/>',
  undo: '<path d="M9 14L4 9l5-5"/><path d="M4 9h10.5a5.5 5.5 0 0 1 0 11H11"/>',
  redo: '<path d="M15 14l5-5-5-5"/><path d="M20 9H9.5a5.5 5.5 0 0 0 0 11H13"/>',
  text: '<path d="M4 7V4h16v3M9 20h6M12 4v16"/>',
  draw: '<path d="M12 19l7-7 3 3-7 7-3-3z"/><path d="M18 13l-1.5-7.5L2 2l3.5 14.5L13 18z"/>',
  whiteout: '<rect x="3" y="5" width="18" height="14" rx="2"/><path d="M7 15l10-6"/>',
  shape: '<rect x="3" y="3" width="10" height="10" rx="1"/><circle cx="16" cy="16" r="5"/>',
  sign: '<path d="M3 17c2-4 4-4 5 0s3 2 5-3c1-2 2-1 2 2 1-1 3-1 4 1"/><path d="M3 20h18"/>',
  image: '<rect x="3" y="4" width="18" height="16" rx="2"/><circle cx="8.5" cy="9.5" r="1.5"/><path d="M21 16l-5-5-5 5-3-3-5 5"/>',
  stamp: '<path d="M5 18h14v3H5z"/><path d="M7 18v-3a2 2 0 0 1 2-2h6a2 2 0 0 1 2 2v3"/><path d="M10 13V8a2 2 0 1 1 4 0v5"/>',
  hl: '<path d="M14 4l6 6-8 8H6v-6z"/><path d="M4 21h16"/>',
  ul: '<path d="M7 4v7a5 5 0 0 0 10 0V4"/><path d="M5 20h14"/>',
  strike: '<path d="M5 12h14"/><path d="M16 7.5c0-2-1.8-3.5-4-3.5s-4 1.3-4 3c0 1.4 1 2.3 3 2.8"/><path d="M8 16.5c0 2 1.8 3.5 4 3.5s4-1.3 4-3.2"/>',
  note: '<path d="M4 4h16v12l-5 5H4z"/><path d="M15 21v-5h5"/>',
  organize: '<rect x="3" y="3" width="7" height="8" rx="1"/><rect x="14" y="3" width="7" height="8" rx="1"/><rect x="3" y="13" width="7" height="8" rx="1"/><rect x="14" y="13" width="7" height="8" rx="1"/>',
  forms: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M7 9h10M7 13h6M7 17h4"/>',
  theme: '<path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z"/>',
  present: '<path d="M8 3H5a2 2 0 0 0-2 2v3M21 8V5a2 2 0 0 0-2-2h-3M3 16v3a2 2 0 0 0 2 2h3M16 21h3a2 2 0 0 0 2-2v-3"/>',
  print: '<path d="M6 9V3h12v6"/><path d="M6 18H4a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-2"/><path d="M6 14h12v7H6z"/>',
  save: '<path d="M5 3h11l3 3v15H5z"/><path d="M8 3v6h8V3"/><path d="M8 21v-7h8v7"/>',
  protect: '<rect x="5" y="11" width="14" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/><circle cx="12" cy="16" r="1.5" fill="currentColor" stroke="none"/>',
  settings: '<path d="M4 6h9M17 6h3M4 12h3M11 12h9M4 18h11M19 18h1"/><circle cx="15" cy="6" r="2"/><circle cx="9" cy="12" r="2"/><circle cx="17" cy="18" r="2"/>',
  about: '<circle cx="12" cy="12" r="9"/><path d="M12 11v6"/><path d="M12 7.5h.01"/>',
  close: '<path d="M6 6l12 12M18 6L6 18"/>',
  trash: '<path d="M3 6h18"/><path d="M8 6V4h8v2"/><path d="M6 6l1 14h10l1-14"/>',
};
const icon = (n) => `<svg viewBox="0 0 24 24">${ICONS[n] || ''}</svg>`;

// ---------- persistence ----------
const saveSettings = () => vra.storeSet('settings', state.settings);
const saveRecent = () => vra.storeSet('recent', { list: state.recent });
const saveLastPages = debounce(() => vra.storeSet('lastpages', state.lastPages), 500);
const saveAnnots = debounce(() => vra.storeSet('annots', state.annots), 400);
const saveSignatures = () => vra.storeSet('signatures', { list: state.signatures });

function addRecent(p) {
  state.recent = [p, ...state.recent.filter(x => x !== p)].slice(0, 15);
  saveRecent(); renderRecent();
}
function removeRecent(p) { state.recent = state.recent.filter(x => x !== p); saveRecent(); renderRecent(); }

// ---------- small UI helpers ----------
let toastTimer;
// ---- Notes saved by this editor sit in their own PDF layer so every app shows the same design.
// Here the editor draws its own note icons, so that layer is switched off in this app's page images.
const EPE_NOTES_LAYER = 'Eazy PDF Editor notes';
const epeLayerCache = new WeakMap();
function hideEpeLayer(pdf) {
  if (!pdf) return undefined;
  let p = epeLayerCache.get(pdf);
  if (!p) {
    p = pdf.getOptionalContentConfig().then((cfg) => {
      const groups = cfg.getGroups() || {};
      for (const id of Object.keys(groups)) { if (groups[id] && groups[id].name === EPE_NOTES_LAYER) cfg.setVisibility(id, false); }
      return cfg;
    }).catch(() => pdf.getOptionalContentConfig());
    epeLayerCache.set(pdf, p);
  }
  return p;
}

// ---- Status bar live messages (left side) ----
// Priority: a short-lived action message, then the hint for the control under the mouse,
// then the base message for the current tool or view.
const statusLine = { base: 'Ready', hover: '', flash: '', timer: null };
function renderStatusMsg() {
  const el = $('#sb-msg'); if (!el) return;
  const text = statusLine.flash || statusLine.hover || statusLine.base;
  if (el.textContent !== text) el.textContent = text;
}
function setStatusBase(msg) { statusLine.base = msg || 'Ready'; renderStatusMsg(); }
function setStatusHover(msg) { statusLine.hover = msg || ''; renderStatusMsg(); }
function statusMsg(msg, ms = 4000) {
  statusLine.flash = msg || ''; clearTimeout(statusLine.timer);
  if (msg && ms > 0) statusLine.timer = setTimeout(() => { statusLine.flash = ''; renderStatusMsg(); }, ms);
  renderStatusMsg();
}

function toast(msg, ms = 3200) {
  statusMsg(msg, Math.max(ms, 4000));
  const t = $('#toast'); t.textContent = msg; t.hidden = false;
  clearTimeout(toastTimer); toastTimer = setTimeout(() => { t.hidden = true; }, ms);
}

let modalResolve = null;
function modalOpen() {
  const dlg = $('#app-dialog');
  return !!(dlg && dlg.open);
}
function closeModal(val) {
  const dlg = $('#app-dialog');
  const r = modalResolve; modalResolve = null;
  if (dlg && dlg.open) {
    dlg.returnValue = '';
    dlg.close();
  }
  const body = $('#modal');
  if (body) body.innerHTML = '';
  if (r) r(val);
}
function showModal(html, opts = {}) {
  const dlg = $('#app-dialog');
  const body = $('#modal');
  if (dlg.open) closeModal(null);
  dlg.classList.toggle('wide', !!opts.wide);
  body.innerHTML = html;
  dlg.returnValue = '';
  dlg.showModal();
  const auto = body.querySelector('[autofocus]');
  if (auto) setTimeout(() => auto.focus(), 0);
  return new Promise(res => { modalResolve = res; });
}

// Native <dialog> cancel / close + light-dismiss fallback for Electron 33
(function initAppDialog() {
  const dlg = $('#app-dialog');
  if (!dlg) return;
  dlg.addEventListener('cancel', (e) => {
    e.preventDefault();
    closeModal(null);
  });
  dlg.addEventListener('close', () => {
    dlg.returnValue = '';
    if (modalResolve) {
      const r = modalResolve; modalResolve = null;
      const body = $('#modal'); if (body) body.innerHTML = '';
      r(null);
    }
  });
  if (!('closedBy' in HTMLDialogElement.prototype)) {
    const outside = (e) => {
      const r = dlg.getBoundingClientRect();
      return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
    };
    let pressedOutside = false;
    dlg.addEventListener('pointerdown', (e) => { pressedOutside = outside(e); });
    dlg.addEventListener('pointerup', (e) => { if (pressedOutside && outside(e)) closeModal(null); });
  }
})();

function askPassword(reason) {
  const msg = reason === 2 ? 'Incorrect password. Please try again.' : 'This PDF is password protected.';
  const p = showModal(`<h2 id="dialog-title">Password needed</h2><p>${msg}</p>
    <input type="password" id="pw-input" autofocus>
    <div class="mbtns"><button id="pw-cancel">Cancel</button><button id="pw-ok" class="primary">Open</button></div>`);
  setTimeout(() => {
    const inp = $('#pw-input'); if (!inp) return; inp.focus();
    $('#pw-ok').onclick = () => closeModal(inp.value);
    $('#pw-cancel').onclick = () => closeModal(null);
    inp.onkeydown = (e) => { if (e.key === 'Enter') closeModal(inp.value); };
  }, 0);
  return p;
}

// ---------- password-protected PDFs ----------
// pdf-lib cannot decrypt, so encrypted PDFs are unlocked first (qpdf, in the main process)
// and all editing happens on the unlocked bytes. On save the original protection is put back.
async function loadPdfLib(bytes) {
  try { return await PDFLib.PDFDocument.load(bytes); }
  catch (e) {
    if (/encrypted/i.test((e && e.message) || '')) throw new Error('This PDF is password protected and could not be unlocked for editing.');
    throw e;
  }
}

// Reads a PDF from disk and unlocks it when needed (asks for the password, as often as needed).
// Returns { bytes, token } (token is null for a normal PDF) or null if the user cancelled.
async function readPdfUnlocked(p) {
  const raw = await vra.readFile(p);
  let r = await vra.unlockPdf(raw, '');          // many files only restrict printing/copying: empty password
  let wrong = false;
  while (r.needPassword) {
    const pw = await askPassword(wrong ? 2 : 1);
    if (pw === null) return null;
    r = await vra.unlockPdf(raw, pw);
    wrong = true;
  }
  if (r.error) throw new Error(r.error);
  return r.encrypted ? { bytes: r.bytes, token: r.token } : { bytes: raw, token: null };
}

function hideMenu() { $('#menu').hidden = true; }
function showMenu(anchor, items) {
  const m = $('#menu');
  m.innerHTML = '';
  if (!items.length) m.innerHTML = '<div class="mempty">Nothing here yet</div>';
  items.forEach(it => {
    const d = document.createElement('div'); d.className = 'mi';
    d.innerHTML = esc(it.label) + (it.sub ? `<small>${esc(it.sub)}</small>` : '');
    d.onclick = () => { hideMenu(); it.action(); };
    m.appendChild(d);
  });
  const r = anchor.getBoundingClientRect();
  m.hidden = false;
  m.style.left = Math.min(r.left, window.innerWidth - m.offsetWidth - 8) + 'px';
  m.style.top = (r.bottom + 4) + 'px';
}
document.addEventListener('mousedown', (e) => {
  if (!e.target.closest('#menu') && !e.target.closest('#btn-recent') && !e.target.closest('#btn-shape')) hideMenu();
  if (!e.target.closest('#ctx-menu') && typeof hideContextMenu === 'function') hideContextMenu();
});

// ---------- dirty flag & status ----------
function markDirty(tab, dirty = true) {
  if (!tab) return;
  tab.dirty = dirty;
  renderTabs();
  updateTitle();
  if (typeof updateStatusBar === 'function') updateStatusBar();
}

// ---------- opening files ----------
async function openFiles(paths) { for (const p of paths) await openFile(p); }

async function openFile(p) {
  const existing = state.tabs.find(t => t.path === p);
  if (existing) {
    if (typeof setAppMode === 'function') setAppMode('viewer');
    switchTab(existing);
    return;
  }

  const ext = p.split('.').pop().toLowerCase();
  const isPdf = ext === 'pdf';
  let bytes;
  let lockToken = null;

  if (!isPdf) {
    toast(`Converting ${baseName(p)} to PDF…`, 60000);
    try {
      bytes = await vra.convertToPdf(p);
      $('#toast').hidden = true;
    } catch (err) {
      toast(`Could not convert ${baseName(p)}: ${err.message || err}`);
      return;
    }
  } else {
    try {
      const r = await readPdfUnlocked(p);
      if (!r) return;                       // user cancelled the password box
      bytes = r.bytes; lockToken = r.token;
    } catch (e) {
      if (e && /could not be unlocked|damaged|invalid|not a PDF/i.test(e.message || '')) { toast('Could not open "' + baseName(p) + '": ' + e.message); return; }
      toast('Could not open "' + baseName(p) + '". The file may have been moved or deleted.'); removeRecent(p); return;
    }
  }

  const info = await vra.fileInfo(p);
  const task = pdfLoad({ data: bytes.slice(0) });
  let pdf;
  try { pdf = await task.promise; }
  catch (e) {
    if (lockToken) vra.forgetLock(lockToken);
    if (!/destroyed/i.test(e.message || '')) toast('Could not open "' + baseName(p) + '": ' + (e.message || e));
    return;
  }
  const tab = createTab(p, pdf, info, bytes, !isPdf);
  tab.lockToken = lockToken;
  state.tabs.push(tab);
  addRecent(p);
  if (typeof setAppMode === 'function') setAppMode('viewer');
  switchTab(tab);
  if (typeof inspectTabFormFields === 'function') inspectTabFormFields(tab);
}

function createTab(path, pdf, info, pdfBytes, isConverted = false) {
  const key = path + '|' + (info.size || 0);
  if (!state.annots[key]) state.annots[key] = {};
  const initialAnnots = JSON.parse(JSON.stringify(state.annots[key]));
  const tab = {
    id: state.nextId++, path, name: baseName(path), key, pdf, pdfBytes, numPages: pdf.numPages,
    fileSize: info.size || (pdfBytes ? pdfBytes.byteLength : 0),
    isConverted, dirty: false, initialAnnots,
    page: 1, zoomMode: 'fit-width', scale: 1, rotation: 0, viewMode: state.settings.viewMode,
    recs: [], annots: state.annots[key], importedNotePages: new Set(), undoStack: [], redoStack: [], formFields: [],
    search: null, outline: undefined,
    scroller: null, pagesEl: null, thumbsEl: null, outlineEl: null, savedScroll: 0, tops: [], laidOut: false,
  };
  const last = state.settings.rememberLast ? state.lastPages[key] : null;
  if (last && last >= 1 && last <= tab.numPages) tab.page = last;
  buildTabView(tab);
  return tab;
}

function switchTab(tab) {
  if (typeof stopAutoScroll === 'function') stopAutoScroll();
  const prev = state.active;
  if (prev && prev !== tab && prev.scroller) { prev.savedScroll = prev.scroller.scrollTop; prev.scroller.hidden = true; }
  state.active = tab;
  state.selectedAnnot = null;
  $('#welcome').hidden = true;
  tab.scroller.hidden = false;
  cancelSearchScan();
  renderTabs();
  updateTitle();
  hideSelPop();
  tab.laidOut = false;
  relayout(tab, { initial: true });
  renderSidebar();
  updateToolbar();
  syncSearchUI();
  if (typeof updateEditBar === 'function') updateEditBar();
  if (typeof updateStatusBar === 'function') updateStatusBar();
}

function askSaveBeforeClose(tab) {
  const p = showModal(`
    <h2 id="dialog-title">Unsaved Changes</h2>
    <p>Do you want to save changes made to <strong>${esc(tab.name)}</strong> before closing?</p>
    <p class="hint" style="text-align:left;margin:6px 0 0">Choose <strong>Save</strong> to update this file, <strong>Save As…</strong> to save a separate copy without changing the original, or <strong>Don't Save</strong> to discard edits.</p>
    <div class="mbtns">
      <button type="button" id="sc-cancel">Cancel</button>
      <button type="button" id="sc-discard" class="danger">Don't Save</button>
      <button type="button" id="sc-saveas">Save As…</button>
      <button type="button" id="sc-save" class="primary" autofocus>Save</button>
    </div>
  `);
  setTimeout(() => {
    $('#sc-save').onclick = () => closeModal('save');
    $('#sc-saveas').onclick = () => closeModal('saveas');
    $('#sc-discard').onclick = () => closeModal('discard');
    $('#sc-cancel').onclick = () => closeModal('cancel');
  }, 0);
  return p;
}

async function closeTab(tab) {
  if (!tab) return true;
  if (tab.dirty) {
    if (state.active !== tab) switchTab(tab);
    const choice = await askSaveBeforeClose(tab);
    if (!choice || choice === 'cancel') return false;
    if (choice === 'save') {
      const ok = await saveDocument(tab);
      if (!ok) return false;
    } else if (choice === 'saveas') {
      const ok = await saveDocumentAs(false, tab);
      if (!ok) return false;
      // Keep original file's stored annotations untouched
      const restored = JSON.parse(JSON.stringify(tab.initialAnnots || {}));
      if (Object.keys(restored).length) state.annots[tab.key] = restored;
      else delete state.annots[tab.key];
      tab.dirty = false;
      vra.storeSet('annots', state.annots);
    } else if (choice === 'discard') {
      // Revert uncommitted edits so original file & store remain clean
      const restored = JSON.parse(JSON.stringify(tab.initialAnnots || {}));
      if (Object.keys(restored).length) state.annots[tab.key] = restored;
      else delete state.annots[tab.key];
      tab.annots = restored;
      tab.dirty = false;
      vra.storeSet('annots', state.annots);
    }
  }
  if (typeof stopAutoScroll === 'function') stopAutoScroll();
  if (state.settings.rememberLast) { state.lastPages[tab.key] = tab.page; vra.storeSet('lastpages', state.lastPages); }
  const i = state.tabs.indexOf(tab);
  if (i < 0) return true;
  releaseAllPages(tab);
  if (tab.scroller) tab.scroller.remove();
  try { tab.pdf.destroy(); } catch (e) { /* ignore */ }
  if (tab.lockToken) vra.forgetLock(tab.lockToken);
  state.tabs.splice(i, 1);
  if (state.active === tab) {
    state.active = null;
    state.selectedAnnot = null;
    if (state.tabs.length) switchTab(state.tabs[Math.min(i, state.tabs.length - 1)]);
    else {
      $('#welcome').hidden = false;
      renderTabs(); updateTitle(); renderSidebar(); updateToolbar();
      $('#searchbar').hidden = true; renderRecent();
      if (typeof updateEditBar === 'function') updateEditBar();
      if (typeof updateStatusBar === 'function') updateStatusBar();
    }
  } else renderTabs();
  return true;
}

let appClosingInProgress = false;
async function handleAppCloseRequest() {
  if (appClosingInProgress) return;
  appClosingInProgress = true;
  try {
    const snapshot = [...state.tabs];
    for (const tab of snapshot) {
      if (!state.tabs.includes(tab)) continue;
      if (tab.dirty) {
        const closed = await closeTab(tab);
        if (!closed) {
          appClosingInProgress = false;
          return;
        }
      }
    }
    vra.confirmAppClose();
  } catch (e) {
    appClosingInProgress = false;
  }
}

function renderTabs() {
  const c = $('#tabs'); c.innerHTML = '';
  state.tabs.forEach(t => {
    const d = document.createElement('div');
    d.className = 'tab' + (t === state.active ? ' active' : '');
    d.title = t.path;
    d.innerHTML = `<span class="tname">${esc(t.name)}${t.dirty ? ' *' : ''}</span><button class="tclose" title="Close (Ctrl+W)">×</button>`;
    d.onclick = (e) => { if (e.target.closest('.tclose')) closeTab(t); else if (t !== state.active) switchTab(t); };
    d.onauxclick = (e) => { if (e.button === 1) closeTab(t); };
    c.appendChild(d);
  });
  const a = $('#tabs .tab.active'); if (a) a.scrollIntoView({ block: 'nearest', inline: 'nearest' });
}

function updateTitle() {
  const t = state.active;
  const title = t ? `${t.name}${t.dirty ? ' *' : ''} - Eazy PDF Editor` : 'Eazy PDF Editor';
  document.title = title; vra.setTitle(title);
}

function renderRecent() {
  const box = $('#recent-list');
  if (!state.recent.length) { box.innerHTML = ''; return; }
  box.innerHTML = '<h3>Recent files</h3>';
  state.recent.slice(0, 8).forEach(p => {
    const d = document.createElement('div'); d.className = 'ritem';
    d.innerHTML = `<span class="rname">${esc(baseName(p))}</span><span class="rpath">${esc(p)}</span>`;
    d.onclick = () => openFile(p);
    box.appendChild(d);
  });
}
