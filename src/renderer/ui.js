'use strict';
// Eazy PDF Editor - toolbar wiring, keyboard, drag & drop, start-up. Copyright (C) 2026 Vidyasagar Academy - GPL

// ---------- toolbar icons ----------
const BTN_ICONS = {
  'btn-pane': 'pane', 'btn-open': 'open', 'btn-recent': 'recent', 'btn-prev': 'up', 'btn-next': 'down',
  'btn-zoomout': 'minus', 'btn-zoomin': 'plus', 'btn-rotate': 'rotate', 'btn-viewmode': 'continuous',
  'btn-search': 'search', 'btn-hand': 'hand', 'btn-undo': 'undo', 'btn-redo': 'redo',
  'btn-text': 'text', 'btn-draw': 'draw', 'btn-whiteout': 'whiteout', 'btn-shape': 'shape',
  'btn-sign': 'sign', 'btn-image': 'image', 'btn-stamp': 'stamp',
  'btn-hl': 'hl', 'btn-ul': 'ul', 'btn-strike': 'strike', 'btn-note': 'note',
  'btn-organize': 'organize', 'btn-forms': 'forms',
  'btn-theme': 'theme', 'btn-present': 'present', 'btn-print': 'print', 'btn-save': 'save',
  'btn-protect': 'protect', 'btn-settings': 'settings', 'btn-about': 'about',
  'search-prev': 'up', 'search-next': 'down', 'search-close': 'close',
};
for (const [id, name] of Object.entries(BTN_ICONS)) {
  const el = $('#' + id);
  if (el) el.innerHTML = icon(name);
}

function updateToolbar() {
  const t = state.active, has = !!t;
  [
    'btn-prev', 'btn-next', 'btn-zoomout', 'btn-zoomin', 'btn-rotate', 'btn-viewmode', 'btn-search',
    'btn-hand', 'btn-text', 'btn-draw', 'btn-whiteout', 'btn-shape', 'btn-sign', 'btn-image', 'btn-stamp',
    'btn-hl', 'btn-ul', 'btn-strike', 'btn-note', 'btn-organize', 'btn-forms',
    'btn-present', 'btn-print', 'btn-save', 'btn-protect',
  ].forEach(id => { const el = $('#' + id); if (el) el.disabled = !has; });
  $('#page-input').disabled = !has; $('#zoom-select').disabled = !has;
  if (typeof updateUndoRedoButtons === 'function') updateUndoRedoButtons();
  if (!has) { $('#page-input').value = ''; $('#page-total').textContent = '/ 0'; return; }
  const inp = $('#page-input');
  if (document.activeElement !== inp) inp.value = t.page;
  $('#page-total').textContent = '/ ' + t.numPages;
  $('#btn-prev').disabled = t.page <= 1;
  $('#btn-next').disabled = t.page >= t.numPages;
  const vm = $('#btn-viewmode');
  if (t.viewMode === 'continuous') {
    vm.innerHTML = icon('continuous');
    vm.title = 'Continuous view (click for single page)';
  } else if (t.viewMode === 'single') {
    vm.innerHTML = icon('single');
    vm.title = 'Single page view (click for two-page facing)';
  } else {
    vm.innerHTML = icon('facing');
    vm.title = 'Two-page facing view (click for continuous)';
  }
}

// ---------- button actions ----------
const withTab = (fn) => () => { const t = state.active; if (t) fn(t); };
async function pickFiles() { const f = await vra.openDialog(); if (f.length) openFiles(f); }

$('#btn-open').onclick = pickFiles;
$('#btn-newtab').onclick = pickFiles;
$('#welcome-open').onclick = pickFiles;
if ($('#welcome-create')) $('#welcome-create').onclick = () => setAppMode('converter');
$('#btn-recent').onclick = (e) => showMenu(e.currentTarget, state.recent.map(p => ({ label: baseName(p), sub: p, action: () => openFile(p) })));
$('#btn-pane').onclick = () => togglePane();
$('#btn-prev').onclick = withTab(prevPage);
$('#btn-next').onclick = withTab(nextPage);
$('#btn-zoomin').onclick = withTab(t => zoomStep(t, 1));
$('#btn-zoomout').onclick = withTab(t => zoomStep(t, -1));
$('#btn-rotate').onclick = withTab(t => rotate(t, 90));
$('#btn-viewmode').onclick = withTab(t => {
  const order = ['continuous', 'single', 'facing'];
  const next = order[(order.indexOf(t.viewMode) + 1) % order.length];
  setViewMode(t, next);
});
$('#btn-search').onclick = () => { const t = state.active; if (!t) return; if (t.search && t.search.open) closeSearch(); else openSearch(); };

$('#btn-hand').onclick = () => setEditorTool(state.tool === 'hand' ? 'select' : 'hand');
$('#btn-undo').onclick = () => undoEdit();
$('#btn-redo').onclick = () => redoEdit();
$('#btn-text').onclick = () => setEditorTool(state.tool === 'text' ? 'select' : 'text');
$('#btn-draw').onclick = () => setEditorTool(state.tool === 'draw' ? 'select' : 'draw');
$('#btn-whiteout').onclick = () => setEditorTool((state.tool === 'whiteout' || state.tool === 'redact') ? 'select' : 'whiteout_toggle');
$('#btn-shape').onclick = (e) => {
  const isShape = ['rect', 'ellipse', 'line', 'arrow'].includes(state.tool);
  if (isShape) { setEditorTool('select'); return; }
  showMenu(e.currentTarget, [
    { label: '▭ Rectangle', action: () => { state.editorOpts.shapeKind = 'rect'; setEditorTool('rect'); } },
    { label: '◯ Ellipse / Circle', action: () => { state.editorOpts.shapeKind = 'ellipse'; setEditorTool('ellipse'); } },
    { label: '╱ Line', action: () => { state.editorOpts.shapeKind = 'line'; setEditorTool('line'); } },
    { label: '↗ Arrow', action: () => { state.editorOpts.shapeKind = 'arrow'; setEditorTool('arrow'); } },
  ]);
};
$('#btn-sign').onclick = () => showSignatureModal();
$('#btn-image').onclick = () => insertImageTool();
$('#btn-stamp').onclick = () => showStampPicker();
$('#btn-hl').onclick = () => addMarkup('highlight', '#ffe14d');
$('#btn-ul').onclick = () => addMarkup('underline', '#d62828');
$('#btn-strike').onclick = () => addMarkup('strike', '#d62828');
$('#btn-note').onclick = () => setEditorTool(state.tool === 'note' ? 'select' : 'note');
$('#btn-organize').onclick = withTab(showPageOrganizer);
$('#btn-forms').onclick = withTab(showFormFillerModal);

$('#btn-theme').onclick = cycleTheme;
$('#btn-present').onclick = enterPresentation;
$('#btn-print').onclick = printDocument;
$('#btn-save').onclick = saveDocument;
$('#btn-protect').onclick = showProtect;
$('#btn-settings').onclick = showSettings;
$('#btn-about').onclick = showAbout;

// keep text selected when toolbar buttons are pressed
$('#toolbar').addEventListener('mousedown', (e) => { if (e.target.closest('button')) e.preventDefault(); });

// page number box
$('#page-input').addEventListener('keydown', (e) => {
  if (e.key === 'Enter') { const t = state.active; const n = parseInt(e.target.value, 10); if (t && n) goToPage(t, n); e.target.blur(); }
});
$('#page-input').addEventListener('focus', (e) => e.target.select());
$('#page-input').addEventListener('blur', () => updateToolbar());

// zoom box
$('#zoom-select').addEventListener('change', (e) => {
  const t = state.active; if (!t) return;
  const v = e.target.value;
  if (v === 'fit-width' || v === 'fit-page') setZoomMode(t, v);
  else if (v !== 'custom') setZoom(t, parseFloat(v));
  e.target.blur();
});

// side tabs
$$('#side-tabs button').forEach(b => b.onclick = () => { state.settings.sideTab = b.dataset.side; saveSettings(); renderSidebar(); });

// selection popup
$$('#selpop .sw').forEach(b => b.onclick = () => addMarkup('highlight', b.dataset.color));
$('#selpop-ul').onclick = () => addMarkup('underline', '#d62828');
$('#selpop-strike').onclick = () => addMarkup('strike', '#d62828');
$('#selpop-note').onclick = addNoteFromSelection;
$('#selpop-redact').onclick = () => addMarkup('redact', '#000000');
$('#selpop').addEventListener('mousedown', (e) => e.preventDefault());

// search bar
let searchTimer;
$('#search-input').addEventListener('input', (e) => {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(() => { const t = state.active; if (t && t.search) runSearch(t, e.target.value); }, 250);
});
$('#search-input').addEventListener('keydown', (e) => {
  if (e.key === 'Enter') {
    const t = state.active; if (!t || !t.search) return;
    clearTimeout(searchTimer);
    if (t.search.query !== e.target.value) runSearch(t, e.target.value); else searchNext(e.shiftKey ? -1 : 1);
  }
});
$('#search-next').onclick = () => searchNext(1);
$('#search-prev').onclick = () => searchNext(-1);
$('#search-close').onclick = closeSearch;

// ---------- keyboard ----------
function scrollPage(tab, dir, amount) {
  const sc = tab.scroller;
  if (tab.viewMode === 'single') {
    const atTop = sc.scrollTop <= 0, atBottom = sc.scrollTop + sc.clientHeight >= sc.scrollHeight - 2;
    if (dir > 0 && atBottom) { nextPage(tab); return; }
    if (dir < 0 && atTop) { if (tab.page > 1) goToPage(tab, tab.page - 1, { toEnd: true }); return; }
  }
  sc.scrollBy({ top: dir * amount });
}

function handleEscape(e) {
  if (modalOpen()) return;
  e.preventDefault();
  if (!$('#menu').hidden) { hideMenu(); return; }
  if ($('#ctx-menu') && !$('#ctx-menu').hidden) { if (typeof hideContextMenu === 'function') hideContextMenu(); return; }
  if ($('#note-balloon') && !$('#note-balloon').hidden) { if (typeof hideNoteBalloon === 'function') hideNoteBalloon(); }
  if (!$('#selpop').hidden) { hideSelPop(); window.getSelection().removeAllRanges(); return; }
  if (state.autoScroll.active) { stopAutoScroll(); return; }
  if ('speechSynthesis' in window && window.speechSynthesis.speaking) { stopReadOutLoud(); return; }
  if (state.presentation) { exitPresentation(); return; }
  const t = state.active;
  if (t && t.search && t.search.open) { closeSearch(); return; }
  if (state.tool !== 'select' || state.selectedAnnot) {
    state.selectedAnnot = null;
    setEditorTool('select', true);
    return;
  }
  const a = document.activeElement;
  if (a && a.matches && a.matches('input, textarea, select')) { a.blur(); return; }
  if (state.settings.escClose) vra.closeApp();
}

document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') { handleEscape(e); return; }
  if (modalOpen()) return;
  const tab = state.active;
  const inField = e.target.matches && e.target.matches('input, textarea, select');
  const ctrl = e.ctrlKey || e.metaKey;

  if (ctrl) {
    const k = e.key.toLowerCase();
    if (k === 'o') { e.preventDefault(); pickFiles(); }
    else if (k === 'w') { e.preventDefault(); if (tab) closeTab(tab); }
    else if (k === 'f') { e.preventDefault(); openSearch(); }
    else if (k === 'g') { e.preventDefault(); if (tab) $('#page-input').focus(); }
    else if (k === 'p') { e.preventDefault(); printDocument(); }
    else if (k === 'd') { e.preventDefault(); if (tab) showPropertiesModal(tab); }
    else if (k === 'z' && !e.shiftKey && !inField) { e.preventDefault(); undoEdit(); }
    else if ((k === 'y' || (k === 'z' && e.shiftKey)) && !inField) { e.preventDefault(); redoEdit(); }
    else if (k === 'x' && !inField && state.selectedAnnot) { e.preventDefault(); cutSelectedAnnot(); }
    else if (k === 'c' && !inField && !window.getSelection()?.toString() && state.selectedAnnot) { e.preventDefault(); copySelectedAnnot(); }
    else if (k === 'v' && !inField && state.clipboardAnnot && tab) { e.preventDefault(); pasteClipboardAnnot(tab); }
    else if (k === 's' && e.shiftKey) { e.preventDefault(); showProtect(); }
    else if (k === 'a' && e.shiftKey) { e.preventDefault(); saveDocumentAs(false); }
    else if (k === 'h' && e.shiftKey) { e.preventDefault(); toggleAutoScroll(); }
    else if (k === 's') { e.preventDefault(); saveDocument(); }
    else if (k === 'l') { e.preventDefault(); enterPresentation(); }
    else if (k === '=' || k === '+') { e.preventDefault(); if (tab) zoomStep(tab, 1); }
    else if (k === '-' || k === '_') { e.preventDefault(); if (tab) zoomStep(tab, -1); }
    else if (k === '0') { e.preventDefault(); if (tab) setZoomMode(tab, 'fit-page'); }
    else if (k === '9') { e.preventDefault(); if (tab) setZoomMode(tab, 'fit-width'); }
    else if (k === '1') { e.preventDefault(); if (tab) setZoom(tab, 1); }
    else if (k === 'tab') {
      e.preventDefault();
      if (state.tabs.length > 1) {
        const i = state.tabs.indexOf(tab), n = state.tabs.length;
        switchTab(state.tabs[(i + (e.shiftKey ? -1 : 1) + n) % n]);
      }
    }
    return;
  }

  if (e.key === 'F3') { e.preventDefault(); searchNext(e.shiftKey ? -1 : 1); return; }
  if (e.key === 'F5' || e.key === 'F11') { e.preventDefault(); state.presentation ? exitPresentation() : enterPresentation(); return; }
  if (e.key === 'F12') { e.preventDefault(); togglePane(); return; }
  if (inField || !tab) return;

  if ((e.key === 'Delete' || e.key === 'Backspace') && state.selectedAnnot) {
    e.preventDefault();
    deleteSelectedAnnot();
    return;
  }

  if (state.autoScroll.active) {
    if (e.key === 'ArrowDown') { e.preventDefault(); state.autoScroll.speed = clamp(state.autoScroll.speed + 1, 1, 6); updateStatusBar(); return; }
    if (e.key === 'ArrowUp') { e.preventDefault(); state.autoScroll.speed = clamp(state.autoScroll.speed - 1, 1, 6); updateStatusBar(); return; }
  }

  const H = tab.scroller.clientHeight;
  switch (e.key) {
    case 'ArrowRight': e.preventDefault(); nextPage(tab); break;
    case 'ArrowLeft': e.preventDefault(); prevPage(tab); break;
    case 'ArrowDown': e.preventDefault(); scrollPage(tab, 1, 70); break;
    case 'ArrowUp': e.preventDefault(); scrollPage(tab, -1, 70); break;
    case 'PageDown': e.preventDefault(); scrollPage(tab, 1, H * 0.9); break;
    case 'PageUp': e.preventDefault(); scrollPage(tab, -1, H * 0.9); break;
    case ' ': e.preventDefault(); scrollPage(tab, e.shiftKey ? -1 : 1, H * 0.9); break;
    case 'Home': e.preventDefault(); goToPage(tab, 1); break;
    case 'End': e.preventDefault(); goToPage(tab, tab.numPages); break;
    case 'r': rotate(tab, 90); break;
    case 'R': rotate(tab, -90); break;
    case 'v': case 'V': setEditorTool('select'); break;
    case 'h': case 'H': setEditorTool(state.tool === 'hand' ? 'select' : 'hand'); break;
    case 't': case 'T': setEditorTool(state.tool === 'text' ? 'select' : 'text'); break;
    case 'p': case 'P': setEditorTool(state.tool === 'draw' ? 'select' : 'draw'); break;
    case 'w': case 'W': setEditorTool((state.tool === 'whiteout' || state.tool === 'redact') ? 'select' : 'whiteout_toggle'); break;
    default: break;
  }
});

// ---------- drag & drop ----------
let dragDepth = 0;
const hasFiles = (e) => e.dataTransfer && Array.from(e.dataTransfer.types || []).includes('Files');
document.addEventListener('dragenter', (e) => { if (hasFiles(e)) { dragDepth++; $('#dropzone').hidden = false; statusMsg('Dragging files: release the mouse button to open them.', 0); e.preventDefault(); } });
document.addEventListener('dragover', (e) => { e.preventDefault(); });
document.addEventListener('dragleave', () => { dragDepth = Math.max(0, dragDepth - 1); if (!dragDepth) { $('#dropzone').hidden = true; statusMsg(''); } });
document.addEventListener('drop', (e) => {
  e.preventDefault(); dragDepth = 0; $('#dropzone').hidden = true; statusMsg('');
  const isConverter = $('#converter-view') && !$('#converter-view').hidden;
  const allPaths = Array.from(e.dataTransfer.files).map(f => vra.pathForFile(f)).filter(Boolean);
  if (!allPaths.length) return;

  if (isConverter) {
    addFilesToConverter(allPaths);
    return;
  }
  const pdfPaths = allPaths.filter(p => /\.pdf$/i.test(p));
  if (pdfPaths.length) {
    openFiles(pdfPaths);
  } else {
    setAppMode('converter');
    addFilesToConverter(allPaths);
  }
});

// ---------- status bar: live hints for the control under the mouse ----------
function hintFor(el) {
  const t = el.closest('[title], [aria-label], .menu-action, .menu-title, button');
  if (!t || t.id === 'statusbar' || t.closest('#statusbar')) return '';
  return (t.getAttribute('title') || t.getAttribute('aria-label') || t.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 160);
}
document.addEventListener('mouseover', (e) => { if (e.target instanceof Element) setStatusHover(hintFor(e.target)); });
document.documentElement.addEventListener('mouseleave', () => setStatusHover(''));
document.addEventListener('pointerdown', (e) => {
  if (!(e.target instanceof Element) || !e.target.closest('.page')) return;
  const lbl = TOOL_LABELS[state.tool];
  if (state.tool && state.tool !== 'select' && lbl) statusMsg(`${lbl}: release the mouse button to finish.`, 0);
  else if (state.tool === 'hand') statusMsg('Scrolling the page…', 0);
});
document.addEventListener('pointerup', () => {
  const f = statusLine.flash;
  if (f && (f.endsWith('to finish.') || f === 'Scrolling the page…')) statusMsg('');
});

// ---------- start-up ----------
(async function init() {
  const [settings, recent, lp, annots, sigs] = await Promise.all([
    vra.storeGet('settings'), vra.storeGet('recent'), vra.storeGet('lastpages'), vra.storeGet('annots'), vra.storeGet('signatures'),
  ]);
  state.settings = { ...DEFAULT_SETTINGS, ...(settings || {}) };
  state.recent = (recent && recent.list) || [];
  state.lastPages = lp || {};
  state.annots = annots || {};
  state.signatures = (sigs && sigs.list) || [];
  applyTheme(); renderSidebar(); renderRecent(); updateToolbar();
  initConverter();
  initMenuBar();
  initEditBar();
  setupDrawingHandlers();
  updateStatusBar();
  vra.version().then(v => { $('#sb-brand').textContent = `Vidyasagar Academy | v${v}`; });
  vra.onOpenFiles((files) => openFiles(files));
  if (vra.onRequestAppClose) vra.onRequestAppClose(() => handleAppCloseRequest());
  const files = await vra.initialFiles();
  if (files.length) openFiles(files);
})();
