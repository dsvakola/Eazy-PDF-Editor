'use strict';
// Eazy PDF Editor — Interactive PDF Editing, Signatures, Page Organizer, Forms & Document Tools
// Copyright (C) 2026 Vidyasagar Academy — GPL-3.0-or-later

let activeDrawing = null;
let activeDragShape = null;

// =====================================================================
//  UNDO / REDO (100 steps, supports annotations + PDF page ops)
// =====================================================================
function cloneAnnots(annots) {
  return JSON.parse(JSON.stringify(annots || {}));
}

function makeUndoEntry(tab, includePdfBytes = false) {
  return {
    annots: cloneAnnots(tab.annots),
    pdfBytes: includePdfBytes && tab.pdfBytes ? new Uint8Array(tab.pdfBytes) : null,
  };
}

function pushUndo(tab, includePdfBytes = false) {
  if (!tab) return;
  tab.undoStack = tab.undoStack || [];
  tab.redoStack = tab.redoStack || [];
  tab.undoStack.push(makeUndoEntry(tab, includePdfBytes));
  if (tab.undoStack.length > 100) tab.undoStack.shift();
  tab.redoStack = [];
  updateUndoRedoButtons();
}

async function applyUndoEntry(tab, entry) {
  tab.annots = state.annots[tab.key] = cloneAnnots(entry.annots);
  state.selectedAnnot = null;
  if (entry.pdfBytes) {
    await reloadTabBytes(tab, entry.pdfBytes);
  } else {
    for (const rec of tab.recs) {
      if (rec.annotDiv && rec.viewport) drawAnnotations(tab, rec);
    }
  }
  saveAnnots();
  renderNotesPanel();
  const hasAny = Object.values(tab.annots || {}).some(l => l && l.length);
  const sameAsInitial = JSON.stringify(tab.annots || {}) === JSON.stringify(tab.initialAnnots || {});
  markDirty(tab, !!(entry.pdfBytes || (hasAny && !sameAsInitial)));
  updateUndoRedoButtons();
  updateEditBar();
}

async function undoEdit() {
  const tab = state.active;
  if (!tab || !tab.undoStack || !tab.undoStack.length) return;
  const prev = tab.undoStack.pop();
  tab.redoStack = tab.redoStack || [];
  tab.redoStack.push(makeUndoEntry(tab, !!prev.pdfBytes));
  if (tab.redoStack.length > 100) tab.redoStack.shift();
  await applyUndoEntry(tab, prev);
  toast('Undid last edit', 1200);
}

async function redoEdit() {
  const tab = state.active;
  if (!tab || !tab.redoStack || !tab.redoStack.length) return;
  const next = tab.redoStack.pop();
  tab.undoStack = tab.undoStack || [];
  tab.undoStack.push(makeUndoEntry(tab, !!next.pdfBytes));
  if (tab.undoStack.length > 100) tab.undoStack.shift();
  await applyUndoEntry(tab, next);
  toast('Redid edit', 1200);
}

function updateUndoRedoButtons() {
  const t = state.active;
  const u = $('#btn-undo'), r = $('#btn-redo');
  if (u) u.disabled = !t || !t.undoStack || !t.undoStack.length;
  if (r) r.disabled = !t || !t.redoStack || !t.redoStack.length;
}

// =====================================================================
//  CONTEXT MENU (Cut, Copy, Paste, Delete) & STICKY BALLOON
// =====================================================================
function hideContextMenu() {
  const cm = $('#ctx-menu');
  if (cm) cm.hidden = true;
}

function showContextMenu(clientX, clientY, items) {
  const cm = $('#ctx-menu');
  if (!cm) return;
  cm.innerHTML = '';
  items.forEach(it => {
    if (it.sep) {
      const sep = document.createElement('div'); sep.className = 'menu-sep';
      cm.appendChild(sep);
      return;
    }
    const row = document.createElement('div');
    row.className = 'ctx-item' + (it.disabled ? ' disabled' : '') + (it.danger ? ' danger' : '');
    row.innerHTML = `<span>${esc(it.label)}</span>` + (it.kbd ? `<kbd>${esc(it.kbd)}</kbd>` : '');
    if (!it.disabled) {
      row.onclick = (e) => { e.stopPropagation(); hideContextMenu(); it.action(); };
    }
    cm.appendChild(row);
  });
  cm.hidden = false;
  const left = clamp(clientX, 6, Math.max(6, window.innerWidth - cm.offsetWidth - 8));
  const top = clamp(clientY, 6, Math.max(6, window.innerHeight - cm.offsetHeight - 8));
  cm.style.left = left + 'px';
  cm.style.top = top + 'px';
}

function copySelectedAnnot() {
  const sel = getSelectedAnnotObj();
  if (!sel) return false;
  state.clipboardAnnot = JSON.parse(JSON.stringify(sel.ann));
  toast(`${ANNOT_LABELS[sel.ann.type] || 'Item'} copied`, 1200);
  return true;
}

function cutSelectedAnnot() {
  const sel = getSelectedAnnotObj();
  if (!sel) return false;
  state.clipboardAnnot = JSON.parse(JSON.stringify(sel.ann));
  deleteAnnot(sel.tab, sel.ann.id);
  toast(`${ANNOT_LABELS[sel.ann.type] || 'Item'} cut`, 1200);
  return true;
}

function pasteClipboardAnnot(targetTab, targetPageNum, vx, vy) {
  const tab = targetTab || state.active;
  if (!tab || !state.clipboardAnnot) return false;
  const pageNum = targetPageNum || tab.page;
  const rec = tab.recs[pageNum - 1];
  const copy = JSON.parse(JSON.stringify(state.clipboardAnnot));
  copy.id = uid();

  const shiftX = 18, shiftY = -18;
  if (vx !== undefined && vy !== undefined && rec && rec.viewport) {
    const vp = rec.viewport;
    const [px, py] = vp.convertToPdfPoint(vx, vy);
    if (copy.pt) {
      copy.pt = [px, py];
    } else if (copy.rect) {
      const rw = Math.abs(copy.rect[2] - copy.rect[0]);
      const rh = Math.abs(copy.rect[3] - copy.rect[1]);
      const [px2, py2] = vp.convertToPdfPoint(vx + rw * vp.scale, vy + rh * vp.scale);
      copy.rect = [Math.min(px, px2), Math.min(py, py2), Math.max(px, px2), Math.max(py, py2)];
    } else if (copy.points && copy.points.length) {
      const dx = px - copy.points[0][0], dy = py - copy.points[0][1];
      copy.points = copy.points.map(p => [p[0] + dx, p[1] + dy]);
    } else if (copy.p1 && copy.p2) {
      const dx = px - copy.p1[0], dy = py - copy.p1[1];
      copy.p1 = [copy.p1[0] + dx, copy.p1[1] + dy];
      copy.p2 = [copy.p2[0] + dx, copy.p2[1] + dy];
    } else if (copy.rects && copy.rects.length) {
      const dx = px - copy.rects[0][0], dy = py - copy.rects[0][1];
      copy.rects = copy.rects.map(r => [r[0] + dx, r[1] + dy, r[2] + dx, r[3] + dy]);
    }
  } else {
    if (copy.pt) copy.pt = [copy.pt[0] + shiftX, copy.pt[1] + shiftY];
    else if (copy.rect) copy.rect = [copy.rect[0] + shiftX, copy.rect[1] + shiftY, copy.rect[2] + shiftX, copy.rect[3] + shiftY];
    else if (copy.points) copy.points = copy.points.map(p => [p[0] + shiftX, p[1] + shiftY]);
    else if (copy.p1 && copy.p2) {
      copy.p1 = [copy.p1[0] + shiftX, copy.p1[1] + shiftY];
      copy.p2 = [copy.p2[0] + shiftX, copy.p2[1] + shiftY];
    } else if (copy.rects) copy.rects = copy.rects.map(r => [r[0] + shiftX, r[1] + shiftY, r[2] + shiftX, r[3] + shiftY]);
  }

  pushUndo(tab);
  (tab.annots[pageNum] = tab.annots[pageNum] || []).push(copy);
  state.selectedAnnot = { tab, pageNum, id: copy.id };
  redrawAnnotPage(tab, pageNum);
  saveAnnots(); renderNotesPanel(); markDirty(tab, true);
  updateEditBar();
  return true;
}

function showAnnotContextMenu(clientX, clientY, tab, rec, ann) {
  const items = [];
  if (ann.type === 'text') {
    items.push({ label: '✎ Edit Text…', action: () => startInlineTextEdit(tab, rec, ann) });
    items.push({ sep: true });
  } else if (ann.type === 'note') {
    items.push({ label: '✎ Edit Note…', action: () => editNote(tab, rec.num, ann) });
    items.push({ sep: true });
  }
  items.push(
    { label: 'Cut', kbd: 'Ctrl+X', action: () => cutSelectedAnnot() },
    { label: 'Copy', kbd: 'Ctrl+C', action: () => copySelectedAnnot() },
    { label: 'Paste', kbd: 'Ctrl+V', disabled: !state.clipboardAnnot, action: () => pasteClipboardAnnot(tab, rec.num) },
    { sep: true },
    { label: 'Delete', kbd: 'Del', danger: true, action: () => deleteAnnot(tab, ann.id) },
  );
  showContextMenu(clientX, clientY, items);
}

function showPageContextMenu(clientX, clientY, tab, rec, vx, vy) {
  const hasSel = !!(window.getSelection() && window.getSelection().toString().trim());
  const place = (fn) => () => { state.ctxPlace = { tab, rec, vx, vy, t: Date.now() }; fn(); };
  showContextMenu(clientX, clientY, [
    { label: '🏷️ Insert Stamp…', action: place(() => showStampPicker()) },
    { label: '✒️ Insert Signature…', action: place(() => showSignatureModal()) },
    { label: '🖼️ Insert Image…', action: place(() => insertImageTool()) },
    { label: '✎ Add Sticky Note', action: () => addNoteAtViewport(tab, rec, vx, vy) },
    { label: 'T Add Text Box', action: () => startInlineTextEdit(tab, rec, null, vx, vy) },
    { sep: true },
    { label: 'Highlight Selected Text', disabled: !hasSel, action: () => addMarkup('highlight', '#ffe14d') },
    { label: 'Underline Selected Text', disabled: !hasSel, action: () => addMarkup('underline', '#d62828') },
    { label: 'Strikethrough Selected Text', disabled: !hasSel, action: () => addMarkup('strike', '#d62828') },
    { label: 'Copy Selected Text', kbd: 'Ctrl+C', disabled: !hasSel, action: () => { document.execCommand('copy'); toast('Text copied', 1200); } },
    { sep: true },
    { label: 'Paste Here', kbd: 'Ctrl+V', disabled: !state.clipboardAnnot, action: () => pasteClipboardAnnot(tab, rec.num, vx, vy) },
    { sep: true },
    { label: 'Find in Document…', kbd: 'Ctrl+F', action: () => { if (typeof openSearch === 'function') openSearch(); } },
    { label: 'Document Properties…', kbd: 'Ctrl+D', action: () => showPropertiesModal(tab) },
  ]);
}

// Right-click placement: after the stamp, signature or image is chosen it is put where the user clicked.
function placeAtContextPoint(tool) {
  const c = state.ctxPlace;
  state.ctxPlace = null;
  if (!c || Date.now() - c.t > 120000 || c.tab !== state.active || !c.rec.viewport) return false;
  if (tool === 'stamp' && state.pendingStamp) { placeStampAtViewport(c.tab, c.rec, c.vx, c.vy, state.pendingStamp); return true; }
  if ((tool === 'sign' || tool === 'image') && state.pendingImage) { placeImageAtViewport(c.tab, c.rec, c.vx, c.vy, state.pendingImage, tool); return true; }
  return false;
}

function showNoteBalloon(noteEl, ann, pageNum) {
  const bal = $('#note-balloon');
  if (!bal || !ann) return;
  bal.innerHTML = `<div class="nb-head">📝 Sticky Note · Page ${pageNum}</div><div class="nb-body">${esc(ann.text || '')}</div>`;
  bal.hidden = false;
  const r = noteEl.getBoundingClientRect();
  const bw = bal.offsetWidth, bh = bal.offsetHeight;
  let left = r.right + 10;
  let placeLeft = false;
  if (left + bw > window.innerWidth - 10) {
    left = r.left - bw - 10;
    placeLeft = true;
  }
  left = clamp(left, 8, Math.max(8, window.innerWidth - bw - 8));
  const top = clamp(r.top - 6, 8, Math.max(8, window.innerHeight - bh - 8));
  bal.classList.toggle('left-side', placeLeft);
  bal.style.left = left + 'px';
  bal.style.top = top + 'px';
}

function hideNoteBalloon() {
  const bal = $('#note-balloon');
  if (bal) bal.hidden = true;
}

// =====================================================================
//  TOOL MODE & CONTEXTUAL EDITOR BAR
// =====================================================================
const TOOL_LABELS = {
  select: 'Select',
  hand: 'Hand / Pan',
  text: 'Add Text Box',
  draw: 'Freehand Pen',
  whiteout: 'Whiteout',
  redact: 'Redact (permanent)',
  rect: 'Rectangle',
  ellipse: 'Ellipse',
  line: 'Line',
  arrow: 'Arrow',
  note: 'Sticky Note',
  stamp: 'Stamp',
  sign: 'Place Signature',
  image: 'Place Image',
};

function clearEditModes() {
  setEditorTool('select', true);
}

function setEditorTool(tool, silent = false) {
  if (tool === 'shape') tool = state.editorOpts.shapeKind || 'rect';
  if (tool === 'whiteout_toggle') tool = state.editorOpts.whiteoutKind || 'whiteout';

  state.tool = tool;
  state.noteMode = tool === 'note';
  state.textMode = tool === 'text';
  state.drawMode = tool === 'draw';
  state.whiteoutMode = tool === 'whiteout' || tool === 'redact';

  if (tool !== 'select') state.selectedAnnot = null;

  const classes = ['handmode', 'textmode', 'drawmode', 'whiteoutmode', 'shapemode', 'notemode', 'placemode'];
  document.body.classList.remove(...classes);
  if (tool === 'hand') document.body.classList.add('handmode');
  else if (tool === 'text') document.body.classList.add('textmode');
  else if (tool === 'draw') document.body.classList.add('drawmode');
  else if (tool === 'whiteout' || tool === 'redact') document.body.classList.add('whiteoutmode');
  else if (['rect', 'ellipse', 'line', 'arrow'].includes(tool)) document.body.classList.add('shapemode');
  else if (tool === 'note') document.body.classList.add('notemode');
  else if (['stamp', 'sign', 'image'].includes(tool)) document.body.classList.add('placemode');

  const btnMap = {
    'btn-hand': tool === 'hand',
    'btn-text': tool === 'text',
    'btn-draw': tool === 'draw',
    'btn-whiteout': tool === 'whiteout' || tool === 'redact',
    'btn-shape': ['rect', 'ellipse', 'line', 'arrow'].includes(tool),
    'btn-note': tool === 'note',
    'btn-stamp': tool === 'stamp',
    'btn-sign': tool === 'sign',
    'btn-image': tool === 'image',
  };
  for (const [id, on] of Object.entries(btnMap)) {
    const el = $('#' + id);
    if (el) el.classList.toggle('on', !!on);
  }

  if (!silent) {
    if (tool === 'text') toast('Click anywhere on a page to type text onto the PDF.', 2400);
    else if (tool === 'draw') toast('Click and drag on any page to draw.', 2400);
    else if (tool === 'whiteout') toast('Click and drag to cover an area. Whiteout only covers; the content stays in the file.', 3200);
    else if (tool === 'redact') toast('Click and drag over what must be removed. Redacted areas are permanently erased when you save.', 3600);
    else if (['rect', 'ellipse', 'line', 'arrow'].includes(tool)) toast(`Drag on a page to draw a ${TOOL_LABELS[tool]}.`, 2400);
    else if (tool === 'note') toast('Click on the page where you want the sticky note.', 2400);
  }

  if (state.active) {
    for (const rec of state.active.recs) {
      if (rec.annotDiv && rec.viewport) drawAnnotations(state.active, rec);
    }
  }
  updateEditBar();
  updateStatusBar();
  if (['stamp', 'sign', 'image'].includes(tool) && state.ctxPlace) setTimeout(() => placeAtContextPoint(tool), 0);
}

function getSelectedAnnotObj() {
  if (!state.selectedAnnot || !state.active || state.selectedAnnot.tab !== state.active) return null;
  const list = state.active.annots[state.selectedAnnot.pageNum] || [];
  const ann = list.find(a => a.id === state.selectedAnnot.id);
  return ann ? { tab: state.active, pageNum: state.selectedAnnot.pageNum, ann } : null;
}

function selectAnnot(tab, pageNum, id) {
  const prevPage = state.selectedAnnot ? state.selectedAnnot.pageNum : null;
  if (!id) {
    state.selectedAnnot = null;
  } else {
    state.selectedAnnot = { tab, pageNum, id };
  }
  if (prevPage && prevPage !== pageNum) redrawAnnotPage(tab, prevPage);
  if (pageNum) redrawAnnotPage(tab, pageNum);
  updateEditBar();
}

function deleteSelectedAnnot() {
  const sel = getSelectedAnnotObj();
  if (!sel) return;
  deleteAnnot(sel.tab, sel.ann.id);
}

function updateEditBar() {
  const bar = $('#editbar');
  if (!bar) return;
  const tab = state.active;
  const sel = getSelectedAnnotObj();
  const tool = state.tool;
  const show = !!tab && ((tool !== 'select' && tool !== 'hand') || !!sel);
  bar.hidden = !show;
  if (!show) return;

  const opts = state.editorOpts;
  const targetType = sel ? sel.ann.type : tool;

  const titleEl = $('#ed-tool-name');
  if (titleEl) {
    titleEl.textContent = sel ? `Selected: ${ANNOT_LABELS[sel.ann.type] || 'Item'}` : (TOOL_LABELS[tool] || 'Editor');
  }

  const isText = targetType === 'text';
  const isShape = ['rect', 'ellipse', 'line', 'arrow'].includes(targetType);
  const isWhiteout = targetType === 'whiteout' || targetType === 'redact';
  const isDraw = targetType === 'draw';
  const showColor = isText || isDraw || isShape || targetType === 'stamp';
  const showFill = isText || targetType === 'rect' || targetType === 'ellipse';
  const showSize = isText || isDraw || isShape;
  const showFont = isText;
  const showOpacity = isDraw || isShape;
  const showWhiteKind = !sel && (tool === 'whiteout' || tool === 'redact');
  const showShapeKind = !sel && ['rect', 'ellipse', 'line', 'arrow'].includes(tool);

  $('#ed-color-wrap').hidden = !showColor;
  $('#ed-fill-wrap').hidden = !showFill;
  $('#ed-size-wrap').hidden = !showSize;
  $('#ed-font-wrap').hidden = !showFont;
  $('#ed-opacity-wrap').hidden = !showOpacity;
  $('#ed-whiteout-wrap').hidden = !showWhiteKind;
  $('#ed-shape-wrap').hidden = !showShapeKind;
  $('#ed-delete').hidden = !sel;

  const activeColor = sel
    ? (sel.ann.color || (isText ? '#000000' : '#d62828'))
    : (isText ? opts.textColor : opts.color);
  $('#ed-color').value = activeColor;

  if (showFill) {
    $('#ed-fill').value = sel ? (sel.ann.fillColor || 'transparent') : opts.fillColor;
  }

  const sizeSel = $('#ed-size');
  const sizeLbl = $('#ed-size-label');
  if (isText) {
    sizeLbl.textContent = 'Size:';
    sizeSel.innerHTML = [8, 10, 11, 12, 14, 16, 18, 20, 24, 28, 36, 48, 64]
      .map(n => `<option value="${n}">${n} pt</option>`).join('');
    sizeSel.value = String(sel ? (sel.ann.fontSize || 14) : opts.fontSize);
  } else {
    sizeLbl.textContent = 'Width:';
    sizeSel.innerHTML = [1, 1.5, 2.5, 4, 6, 8, 12]
      .map(n => `<option value="${n}">${n} px</option>`).join('');
    sizeSel.value = String(sel ? (sel.ann.strokeWidth || 2.5) : opts.strokeWidth);
  }

  if (showFont) {
    $('#ed-font').value = sel ? (sel.ann.fontFamily || 'Helvetica') : opts.fontFamily;
    $('#ed-bold').classList.toggle('on', !!(sel ? sel.ann.bold : opts.bold));
    $('#ed-italic').classList.toggle('on', !!(sel ? sel.ann.italic : opts.italic));
  }
  if (showOpacity) {
    $('#ed-opacity').value = String(sel ? (sel.ann.opacity ?? 1) : opts.opacity);
  }
  if (showWhiteKind) {
    $('#ed-white-kind').value = tool;
  }
  if (showShapeKind) {
    $('#ed-shape-kind').value = tool;
  }
}

function initEditBar() {
  const bar = $('#editbar');
  if (!bar) return;

  const applyToSelected = (mutator) => {
    const sel = getSelectedAnnotObj();
    if (!sel) return;
    pushUndo(sel.tab);
    mutator(sel.ann);
    redrawAnnotPage(sel.tab, sel.pageNum);
    saveAnnots();
    renderNotesPanel();
    markDirty(sel.tab, true);
    updateEditBar();
  };

  $('#ed-color').addEventListener('input', (e) => {
    const val = e.target.value;
    const sel = getSelectedAnnotObj();
    if (sel) {
      applyToSelected(a => { a.color = val; });
    } else if (state.tool === 'text') {
      state.editorOpts.textColor = val;
    } else {
      state.editorOpts.color = val;
    }
  });

  $$('#editbar .ed-sw').forEach(btn => {
    btn.onclick = () => {
      const val = btn.dataset.color;
      $('#ed-color').value = val;
      $('#ed-color').dispatchEvent(new Event('input'));
    };
  });

  $('#ed-fill').onchange = (e) => {
    const val = e.target.value;
    const sel = getSelectedAnnotObj();
    if (sel) applyToSelected(a => { a.fillColor = val; });
    else state.editorOpts.fillColor = val;
  };

  $('#ed-size').onchange = (e) => {
    const val = parseFloat(e.target.value);
    const sel = getSelectedAnnotObj();
    if (sel) {
      applyToSelected(a => {
        if (a.type === 'text') a.fontSize = val;
        else a.strokeWidth = val;
      });
    } else if (state.tool === 'text') {
      state.editorOpts.fontSize = val;
    } else {
      state.editorOpts.strokeWidth = val;
    }
  };

  $('#ed-font').onchange = (e) => {
    const val = e.target.value;
    const sel = getSelectedAnnotObj();
    if (sel) applyToSelected(a => { a.fontFamily = val; });
    else state.editorOpts.fontFamily = val;
  };

  $('#ed-bold').onclick = () => {
    const sel = getSelectedAnnotObj();
    if (sel) applyToSelected(a => { a.bold = !a.bold; });
    else { state.editorOpts.bold = !state.editorOpts.bold; updateEditBar(); }
  };

  $('#ed-italic').onclick = () => {
    const sel = getSelectedAnnotObj();
    if (sel) applyToSelected(a => { a.italic = !a.italic; });
    else { state.editorOpts.italic = !state.editorOpts.italic; updateEditBar(); }
  };

  $('#ed-opacity').onchange = (e) => {
    const val = parseFloat(e.target.value);
    const sel = getSelectedAnnotObj();
    if (sel) applyToSelected(a => { a.opacity = val; });
    else state.editorOpts.opacity = val;
  };

  $('#ed-white-kind').onchange = (e) => {
    state.editorOpts.whiteoutKind = e.target.value;
    setEditorTool(e.target.value, true);
  };

  $('#ed-shape-kind').onchange = (e) => {
    state.editorOpts.shapeKind = e.target.value;
    setEditorTool(e.target.value, true);
  };

  $('#ed-delete').onclick = deleteSelectedAnnot;
  $('#ed-done').onclick = () => {
    state.selectedAnnot = null;
    setEditorTool('select', true);
  };
}

// =====================================================================
//  OVERLAY DRAG & RESIZE + INLINE TEXT BOX
// =====================================================================
function attachOverlayDrag(el, tab, rec, ann, { resizable = false, keepRatio = false } = {}) {
  el.addEventListener('contextmenu', (e) => {
    e.preventDefault();
    e.stopPropagation();
    selectAnnot(tab, rec.num, ann.id);
    showAnnotContextMenu(e.clientX, e.clientY, tab, rec, ann);
  });

  el.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || e.target.classList.contains('resize-handle')) return;
    if (state.tool !== 'select' && state.tool !== ann.type) return;
    e.stopPropagation();
    selectAnnot(tab, rec.num, ann.id);

    const startX = e.clientX, startY = e.clientY;
    const origLeft = parseFloat(el.style.left) || 0;
    const origTop = parseFloat(el.style.top) || 0;
    let moved = false;

    const onMove = (me) => {
      const dx = me.clientX - startX, dy = me.clientY - startY;
      if (!moved && Math.hypot(dx, dy) < 3) return;
      moved = true;
      el.style.left = (origLeft + dx) + 'px';
      el.style.top = (origTop + dy) + 'px';
    };

    const onUp = (ue) => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      if (!moved) return;
      const dx = ue.clientX - startX, dy = ue.clientY - startY;
      const vp = rec.viewport;
      if (!vp) return;
      pushUndo(tab);
      const [p0x, p0y] = vp.convertToPdfPoint(0, 0);
      const [p1x, p1y] = vp.convertToPdfPoint(dx, dy);
      const dpx = p1x - p0x, dpy = p1y - p0y;

      if (ann.pt) {
        const [vx, vy] = vp.convertToViewportPoint(ann.pt[0], ann.pt[1]);
        ann.pt = vp.convertToPdfPoint(vx + dx, vy + dy);
      } else if (ann.rect) {
        const [x, y, w, h] = normRect(vp.convertToViewportRectangle(ann.rect));
        const [px1, py1] = vp.convertToPdfPoint(x + dx, y + dy);
        const [px2, py2] = vp.convertToPdfPoint(x + dx + w, y + dy + h);
        ann.rect = [Math.min(px1, px2), Math.min(py1, py2), Math.max(px1, px2), Math.max(py1, py2)];
      } else if (ann.points) {
        ann.points = ann.points.map(p => [p[0] + dpx, p[1] + dpy]);
      } else if (ann.p1 && ann.p2) {
        ann.p1 = [ann.p1[0] + dpx, ann.p1[1] + dpy];
        ann.p2 = [ann.p2[0] + dpx, ann.p2[1] + dpy];
      }
      redrawAnnotPage(tab, rec.num);
      saveAnnots();
      markDirty(tab, true);
    };

    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  });

  if (resizable && isSelectedAnnot(tab, ann)) {
    const corners = ['nw', 'ne', 'sw', 'se'];
    corners.forEach((corner) => {
      const handle = document.createElement('div');
      handle.className = `resize-handle ${corner}`;
      handle.title = 'Drag corner to resize';
      handle.addEventListener('pointerdown', (e) => {
        if (e.button !== 0) return;
        e.stopPropagation();
        const startX = e.clientX, startY = e.clientY;
        const origW = el.offsetWidth, origH = el.offsetHeight;
        const origL = parseFloat(el.style.left) || 0, origT = parseFloat(el.style.top) || 0;
        const preserveRatio = keepRatio || ann.type === 'image' || ann.type === 'sign' || ann.shape === 'round';
        const ratio = origW / Math.max(1, origH);

        const onMove = (me) => {
          const dx = me.clientX - startX;
          const dy = me.clientY - startY;
          let nl = origL, nt = origT, nw = origW, nh = origH;

          if (corner.includes('e')) {
            nw = Math.max(16, origW + dx);
          } else {
            nw = Math.max(16, origW - dx);
            nl = origL + (origW - nw);
          }
          if (corner.includes('s')) {
            nh = Math.max(12, origH + dy);
          } else {
            nh = Math.max(12, origH - dy);
            nt = origT + (origH - nh);
          }
          if (preserveRatio) {
            const targetH = Math.max(12, nw / ratio);
            if (corner.includes('n')) nt = origT + (origH - targetH);
            nh = targetH;
          }
          el.style.left = nl + 'px';
          el.style.top = nt + 'px';
          el.style.width = nw + 'px';
          el.style.height = nh + 'px';
        };
        const onUp = () => {
          window.removeEventListener('pointermove', onMove);
          window.removeEventListener('pointerup', onUp);
          const vp = rec.viewport;
          if (!vp) return;
          const nl = parseFloat(el.style.left) || origL;
          const nt = parseFloat(el.style.top) || origT;
          const nw = parseFloat(el.style.width) || origW;
          const nh = parseFloat(el.style.height) || origH;
          pushUndo(tab);
          const [px1, py1] = vp.convertToPdfPoint(nl, nt);
          const [px2, py2] = vp.convertToPdfPoint(nl + nw, nt + nh);
          ann.rect = [Math.min(px1, px2), Math.min(py1, py2), Math.max(px1, px2), Math.max(py1, py2)];
          redrawAnnotPage(tab, rec.num);
          saveAnnots();
          markDirty(tab, true);
        };
        window.addEventListener('pointermove', onMove);
        window.addEventListener('pointerup', onUp);
      });
      el.appendChild(handle);
    });
  }
}

function startInlineTextEdit(tab, rec, existingAnn, vx, vy) {
  // Remove any active inline editor
  const prevEd = rec.div.querySelector('.inline-text-editor');
  if (prevEd) prevEd.remove();

  const vp = rec.viewport;
  const opts = state.editorOpts;
  const fontFamily = existingAnn ? (existingAnn.fontFamily || 'Helvetica') : opts.fontFamily;
  const fontSize = existingAnn ? (existingAnn.fontSize || 14) : opts.fontSize;
  const bold = existingAnn ? !!existingAnn.bold : opts.bold;
  const italic = existingAnn ? !!existingAnn.italic : opts.italic;
  const color = existingAnn ? (existingAnn.color || '#000000') : opts.textColor;
  const fillColor = existingAnn ? (existingAnn.fillColor || 'transparent') : opts.fillColor;

  let left = vx, top = vy;
  if (existingAnn) {
    const [ex, ey] = vp.convertToViewportPoint(existingAnn.pt[0], existingAnn.pt[1]);
    left = ex; top = ey;
  }

  const wrap = document.createElement('div');
  wrap.className = 'inline-text-editor';
  wrap.style.left = clamp(left, 4, Math.max(4, vp.width - 180)) + 'px';
  wrap.style.top = clamp(top, 4, Math.max(4, vp.height - 60)) + 'px';

  const ta = document.createElement('textarea');
  ta.value = existingAnn ? existingAnn.text : '';
  ta.placeholder = 'Type text… (Ctrl+Enter to apply)';
  ta.style.fontFamily = fontCssFamily(fontFamily);
  ta.style.fontSize = Math.max(10, Math.round(fontSize * (vp.scale || 1))) + 'px';
  ta.style.fontWeight = bold ? '700' : '400';
  ta.style.fontStyle = italic ? 'italic' : 'normal';
  ta.style.color = color;
  ta.style.background = fillColor !== 'transparent' ? fillColor : 'rgba(255,255,255,0.92)';

  const actions = document.createElement('div');
  actions.className = 'inline-text-actions';
  actions.innerHTML = `<button type="button" class="it-ok primary">Apply</button><button type="button" class="it-cancel">Cancel</button>`;

  wrap.append(ta, actions);
  rec.div.appendChild(wrap);
  ta.focus();
  if (existingAnn) ta.select();

  let done = false;
  const finish = (commit) => {
    if (done) return;
    done = true;
    const text = ta.value.trim();
    wrap.remove();
    if (!commit) return;
    if (!text) {
      if (existingAnn) deleteAnnot(tab, existingAnn.id);
      return;
    }
    pushUndo(tab);
    if (existingAnn) {
      existingAnn.text = text;
      existingAnn.fontFamily = fontFamily;
      existingAnn.fontSize = fontSize;
      existingAnn.bold = bold;
      existingAnn.italic = italic;
      existingAnn.color = color;
      existingAnn.fillColor = fillColor;
    } else {
      const [px, py] = vp.convertToPdfPoint(parseFloat(wrap.style.left), parseFloat(wrap.style.top));
      const newAnn = {
        id: uid(), type: 'text', pt: [px, py],
        text, fontFamily, fontSize, bold, italic, color, fillColor,
      };
      (tab.annots[rec.num] = tab.annots[rec.num] || []).push(newAnn);
      state.selectedAnnot = { tab, pageNum: rec.num, id: newAnn.id };
    }
    setEditorTool('select', true);
    redrawAnnotPage(tab, rec.num);
    saveAnnots();
    renderNotesPanel();
    markDirty(tab, true);
  };

  actions.querySelector('.it-ok').onclick = (e) => { e.stopPropagation(); finish(true); };
  actions.querySelector('.it-cancel').onclick = (e) => { e.stopPropagation(); finish(false); };
  ta.addEventListener('keydown', (e) => {
    e.stopPropagation();
    if (e.key === 'Escape') finish(false);
    else if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); finish(true); }
  });
  wrap.addEventListener('mousedown', (e) => e.stopPropagation());
  wrap.addEventListener('click', (e) => e.stopPropagation());
}

// =====================================================================
//  POINTER DRAWING & DRAG-TO-CREATE SHAPES / WHITEOUT / REDACT
// =====================================================================
function setupDrawingHandlers() {
  const viewerWrap = $('#viewer-wrap');
  if (!viewerWrap) return;

  viewerWrap.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || !state.active) return;
    const tool = state.tool;
    const isDraw = tool === 'draw';
    const isBox = ['whiteout', 'redact', 'rect', 'ellipse', 'line', 'arrow'].includes(tool);
    if (!isDraw && !isBox) return;

    const pageEl = e.target.closest('.page');
    if (!pageEl) return;
    const tab = state.active;
    const rec = tab.recs[+pageEl.dataset.page - 1];
    if (!rec || !rec.viewport) return;

    const b = pageEl.getBoundingClientRect();
    const vx = e.clientX - b.left, vy = e.clientY - b.top;
    const [px, py] = rec.viewport.convertToPdfPoint(vx, vy);
    const opts = state.editorOpts;

    if (isDraw) {
      activeDrawing = {
        id: uid(), type: 'draw', tab, pageNum: rec.num, _preview: true,
        points: [[px, py]], color: opts.color, strokeWidth: opts.strokeWidth, opacity: opts.opacity,
      };
    } else if (tool === 'line' || tool === 'arrow') {
      activeDragShape = {
        id: uid(), type: tool, tab, pageNum: rec.num, _preview: true,
        p1: [px, py], p2: [px, py], _startVx: vx, _startVy: vy,
        color: opts.color, strokeWidth: opts.strokeWidth, opacity: opts.opacity,
      };
    } else {
      activeDragShape = {
        id: uid(), type: tool, tab, pageNum: rec.num, _preview: true,
        rect: [px, py, px, py], _startVx: vx, _startVy: vy,
        color: tool === 'whiteout' ? '#ffffff' : tool === 'redact' ? '#000000' : opts.color,
        fillColor: opts.fillColor,
        strokeWidth: opts.strokeWidth, opacity: opts.opacity,
      };
    }
    pageEl.setPointerCapture(e.pointerId);
  });

  viewerWrap.addEventListener('pointermove', (e) => {
    const active = activeDrawing || activeDragShape;
    if (!active) return;
    const rec = active.tab.recs[active.pageNum - 1];
    if (!rec || !rec.viewport) return;
    const b = rec.div.getBoundingClientRect();
    const vx = clamp(e.clientX - b.left, 0, rec.viewport.width);
    const vy = clamp(e.clientY - b.top, 0, rec.viewport.height);
    const [px, py] = rec.viewport.convertToPdfPoint(vx, vy);

    if (activeDrawing) {
      activeDrawing.points.push([px, py]);
      redrawAnnotPage(activeDrawing.tab, activeDrawing.pageNum);
    } else if (activeDragShape) {
      if (activeDragShape.p1) {
        activeDragShape.p2 = [px, py];
      } else {
        const [sx, sy] = rec.viewport.convertToPdfPoint(activeDragShape._startVx, activeDragShape._startVy);
        activeDragShape.rect = [Math.min(sx, px), Math.min(sy, py), Math.max(sx, px), Math.max(sy, py)];
      }
      redrawAnnotPage(activeDragShape.tab, activeDragShape.pageNum);
    }
  });

  const finishPointer = (e) => {
    if (activeDrawing) {
      const cur = activeDrawing;
      activeDrawing = null;
      if (cur.points.length > 1) {
        pushUndo(cur.tab);
        const item = {
          id: cur.id, type: 'draw', points: cur.points,
          color: cur.color, strokeWidth: cur.strokeWidth, opacity: cur.opacity,
        };
        (cur.tab.annots[cur.pageNum] = cur.tab.annots[cur.pageNum] || []).push(item);
        saveAnnots(); renderNotesPanel(); markDirty(cur.tab, true);
      }
      redrawAnnotPage(cur.tab, cur.pageNum);
    }
    if (activeDragShape) {
      const cur = activeDragShape;
      activeDragShape = null;
      const rec = cur.tab.recs[cur.pageNum - 1];
      let valid = false;
      let item = null;
      if (cur.p1) {
        const [x1, y1] = rec.viewport.convertToViewportPoint(cur.p1[0], cur.p1[1]);
        const [x2, y2] = rec.viewport.convertToViewportPoint(cur.p2[0], cur.p2[1]);
        valid = Math.hypot(x2 - x1, y2 - y1) > 6;
        if (valid) {
          item = { id: cur.id, type: cur.type, p1: cur.p1, p2: cur.p2, color: cur.color, strokeWidth: cur.strokeWidth, opacity: cur.opacity };
        }
      } else {
        const [x, y, w, h] = normRect(rec.viewport.convertToViewportRectangle(cur.rect));
        if (w > 6 && h > 6) {
          valid = true;
          item = { id: cur.id, type: cur.type, rect: cur.rect, color: cur.color, fillColor: cur.fillColor, strokeWidth: cur.strokeWidth, opacity: cur.opacity };
        } else if (cur.type === 'whiteout' || cur.type === 'redact') {
          // Single-click fallback box
          valid = true;
          const [px1, py1] = rec.viewport.convertToPdfPoint(cur._startVx, cur._startVy);
          const [px2, py2] = rec.viewport.convertToPdfPoint(cur._startVx + 140, cur._startVy + 24);
          item = { id: cur.id, type: cur.type, rect: [Math.min(px1, px2), Math.min(py1, py2), Math.max(px1, px2), Math.max(py1, py2)], color: cur.color };
        }
      }
      if (valid && item) {
        pushUndo(cur.tab);
        (cur.tab.annots[cur.pageNum] = cur.tab.annots[cur.pageNum] || []).push(item);
        saveAnnots(); renderNotesPanel(); markDirty(cur.tab, true);
        if (cur.type === 'whiteout' || cur.type === 'redact') {
          state.selectedAnnot = { tab: cur.tab, pageNum: cur.pageNum, id: item.id };
          setEditorTool('select', true);
        }
      }
      redrawAnnotPage(cur.tab, cur.pageNum);
    }
  };

  viewerWrap.addEventListener('pointerup', finishPointer);
  viewerWrap.addEventListener('pointercancel', finishPointer);
}

// =====================================================================
//  FILL & SIGN (Local Signatures) + IMAGE + STAMPS
// =====================================================================
async function showSignatureModal() {
  if (!state.active) { toast('Open a PDF first to place a signature.'); return; }
  const savedHtml = state.signatures.length
    ? `<div class="sig-saved-list">${state.signatures.map((s, idx) => `
        <div class="sig-saved-item" data-idx="${idx}">
          <img src="${s.dataUrl}" alt="Saved signature">
          <button type="button" class="sig-use primary">Use</button>
          <button type="button" class="sig-del danger" title="Delete saved signature">×</button>
        </div>`).join('')}</div>`
    : '<p class="hint" style="margin:6px 0">No saved signatures yet. Create one below.</p>';

  showModal(`
    <h2 id="dialog-title">✍ Fill &amp; Sign</h2>
    <div class="sig-section">
      <strong>Saved Signatures</strong>
      ${savedHtml}
    </div>
    <div class="sig-tabs">
      <button type="button" class="sig-tab active" data-st="draw">Draw</button>
      <button type="button" class="sig-tab" data-st="type">Type</button>
      <button type="button" class="sig-tab" data-st="upload">Upload Image</button>
    </div>
    <div id="sig-pane-draw" class="sig-pane">
      <div class="sig-controls">
        <span>Ink:</span>
        <button type="button" class="sig-ink active" data-ink="#111827" style="background:#111827"></button>
        <button type="button" class="sig-ink" data-ink="#1d4ed8" style="background:#1d4ed8"></button>
        <button type="button" class="sig-ink" data-ink="#b91c1c" style="background:#b91c1c"></button>
        <button type="button" id="sig-clear" style="margin-left:auto">Clear</button>
      </div>
      <canvas id="sig-pad" width="640" height="200"></canvas>
    </div>
    <div id="sig-pane-type" class="sig-pane" hidden>
      <input type="text" id="sig-type-inp" placeholder="Type your full name or initials…">
      <div class="sig-type-row">
        <select id="sig-type-font">
          <option value="Segoe Script, Brush Script MT, cursive">Script (Cursive)</option>
          <option value="Georgia, Times New Roman, serif">Classic Serif</option>
          <option value="Segoe UI, Arial, sans-serif">Clean Sans</option>
        </select>
        <select id="sig-type-color">
          <option value="#111827">Black</option>
          <option value="#1d4ed8">Blue Ink</option>
          <option value="#b91c1c">Red Ink</option>
        </select>
      </div>
      <div id="sig-type-preview">Signature Preview</div>
    </div>
    <div id="sig-pane-upload" class="sig-pane" hidden>
      <button type="button" id="sig-upload-btn">Choose Signature Image (PNG / JPG)…</button>
      <label class="conv-chk-label" style="margin-top:8px"><input type="checkbox" id="sig-remove-bg" checked> Make white background transparent</label>
      <div id="sig-upload-preview"></div>
    </div>
    <div class="mbtns">
      <button type="button" id="sig-cancel">Cancel</button>
      <button type="button" id="sig-place" class="primary">Save &amp; Place on PDF</button>
    </div>
  `);

  setTimeout(() => {
    let activeTab = 'draw';
    let inkColor = '#111827';
    let uploadedDataUrl = null;
    const pad = $('#sig-pad');
    const ctx = pad.getContext('2d');
    ctx.lineCap = 'round'; ctx.lineJoin = 'round'; ctx.lineWidth = 2.8;
    let drawing = false, hasDrawn = false;

    const padPt = (e) => {
      const r = pad.getBoundingClientRect();
      return [(e.clientX - r.left) * (pad.width / r.width), (e.clientY - r.top) * (pad.height / r.height)];
    };
    pad.addEventListener('pointerdown', (e) => {
      drawing = true; hasDrawn = true;
      const [x, y] = padPt(e);
      ctx.strokeStyle = inkColor;
      ctx.beginPath(); ctx.moveTo(x, y);
      pad.setPointerCapture(e.pointerId);
    });
    pad.addEventListener('pointermove', (e) => {
      if (!drawing) return;
      const [x, y] = padPt(e);
      ctx.lineTo(x, y); ctx.stroke();
    });
    const endPad = () => { drawing = false; };
    pad.addEventListener('pointerup', endPad);
    pad.addEventListener('pointercancel', endPad);

    $('#sig-clear').onclick = () => { ctx.clearRect(0, 0, pad.width, pad.height); hasDrawn = false; };
    $$('.sig-ink').forEach(b => b.onclick = () => {
      $$('.sig-ink').forEach(x => x.classList.remove('active'));
      b.classList.add('active'); inkColor = b.dataset.ink;
    });

    const updateTypePreview = () => {
      const pv = $('#sig-type-preview');
      const val = $('#sig-type-inp').value || 'Signature Preview';
      pv.textContent = val;
      pv.style.fontFamily = $('#sig-type-font').value;
      pv.style.color = $('#sig-type-color').value;
      pv.style.fontSize = val.length > 26 ? '20px' : val.length > 18 ? '25px' : '32px';
    };
    $('#sig-type-inp').oninput = updateTypePreview;
    $('#sig-type-font').onchange = updateTypePreview;
    $('#sig-type-color').onchange = updateTypePreview;

    $$('.sig-tab').forEach(t => t.onclick = () => {
      $$('.sig-tab').forEach(x => x.classList.remove('active'));
      t.classList.add('active');
      activeTab = t.dataset.st;
      ['draw', 'type', 'upload'].forEach(n => { $('#sig-pane-' + n).hidden = n !== activeTab; });
    });

    $('#sig-upload-btn').onclick = async () => {
      const files = await vra.openImageDialog();
      if (!files || !files.length) return;
      const bytes = await vra.readFile(files[0]);
      const ext = files[0].split('.').pop().toLowerCase();
      const mime = ext === 'png' ? 'image/png' : ext === 'svg' ? 'image/svg+xml' : 'image/jpeg';
      const url = URL.createObjectURL(new Blob([bytes], { type: mime }));
      try {
        const im = await loadImgEl(url);
        const c = document.createElement('canvas');
        const maxW = 480;
        const scale = im.naturalWidth > maxW ? maxW / im.naturalWidth : 1;
        c.width = Math.max(1, Math.round(im.naturalWidth * scale));
        c.height = Math.max(1, Math.round(im.naturalHeight * scale));
        const cctx = c.getContext('2d');
        cctx.drawImage(im, 0, 0, c.width, c.height);
        if ($('#sig-remove-bg').checked) {
          const imgD = cctx.getImageData(0, 0, c.width, c.height);
          const d = imgD.data;
          for (let i = 0; i < d.length; i += 4) {
            if (d[i] > 225 && d[i + 1] > 225 && d[i + 2] > 225) d[i + 3] = 0;
          }
          cctx.putImageData(imgD, 0, 0);
        }
        uploadedDataUrl = c.toDataURL('image/png');
        $('#sig-upload-preview').innerHTML = `<img src="${uploadedDataUrl}" style="max-height:90px;max-width:100%;margin-top:8px;">`;
      } finally { URL.revokeObjectURL(url); }
    };

    $$('.sig-saved-item').forEach(row => {
      const idx = +row.dataset.idx;
      row.querySelector('.sig-use').onclick = () => {
        state.pendingImage = state.signatures[idx].dataUrl;
        closeModal();
        setEditorTool('sign', true);
        toast('Click anywhere on a page to place your signature.', 2800);
      };
      row.querySelector('.sig-del').onclick = () => {
        state.signatures.splice(idx, 1);
        saveSignatures();
        closeModal();
        showSignatureModal();
      };
    });

    $('#sig-cancel').onclick = () => closeModal(null);
    $('#sig-place').onclick = () => {
      let dataUrl = null;
      if (activeTab === 'draw') {
        if (!hasDrawn) { toast('Please draw your signature first.'); return; }
        dataUrl = trimCanvasDataUrl(pad);
      } else if (activeTab === 'type') {
        const txt = $('#sig-type-inp').value.trim();
        if (!txt) { toast('Please type your signature.'); return; }
        const fontSpec = `italic 56px ${$('#sig-type-font').value}`;
        const mCanvas = document.createElement('canvas');
        const mCtx = mCanvas.getContext('2d');
        mCtx.font = fontSpec;
        const metrics = mCtx.measureText(txt);
        const leftExtra = Math.max(0, metrics.actualBoundingBoxLeft || 0);
        const rightExtra = Math.max(metrics.width, metrics.actualBoundingBoxRight || 0);
        const ascent = Math.max(48, metrics.actualBoundingBoxAscent || 48);
        const descent = Math.max(18, metrics.actualBoundingBoxDescent || 18);

        const c = document.createElement('canvas');
        c.width = Math.ceil(leftExtra + rightExtra + 80);
        c.height = Math.ceil(ascent + descent + 64);
        const cctx = c.getContext('2d');
        cctx.font = fontSpec;
        cctx.fillStyle = $('#sig-type-color').value;
        cctx.textBaseline = 'alphabetic';
        cctx.fillText(txt, Math.ceil(leftExtra + 40), Math.ceil(ascent + 32));
        dataUrl = trimCanvasDataUrl(c);
      } else {
        if (!uploadedDataUrl) { toast('Please upload a signature image.'); return; }
        dataUrl = uploadedDataUrl;
      }
      state.signatures.unshift({ id: uid(), dataUrl });
      state.signatures = state.signatures.slice(0, 8);
      saveSignatures();
      state.pendingImage = dataUrl;
      closeModal();
      setEditorTool('sign', true);
      toast('Click anywhere on a page to place your signature.', 2800);
    };
  }, 0);
}

function trimCanvasDataUrl(canvas) {
  const ctx = canvas.getContext('2d');
  const { width, height } = canvas;
  const data = ctx.getImageData(0, 0, width, height).data;
  let minX = width, minY = height, maxX = 0, maxY = 0;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (data[(y * width + x) * 4 + 3] > 5) {
        if (x < minX) minX = x; if (x > maxX) maxX = x;
        if (y < minY) minY = y; if (y > maxY) maxY = y;
      }
    }
  }
  if (maxX < minX) return canvas.toDataURL('image/png');
  const pad = 12;
  minX = Math.max(0, minX - pad); minY = Math.max(0, minY - pad);
  maxX = Math.min(width - 1, maxX + pad); maxY = Math.min(height - 1, maxY + pad);
  const out = document.createElement('canvas');
  out.width = maxX - minX + 1; out.height = maxY - minY + 1;
  out.getContext('2d').drawImage(canvas, minX, minY, out.width, out.height, 0, 0, out.width, out.height);
  return out.toDataURL('image/png');
}

async function insertImageTool() {
  if (!state.active) { toast('Open a PDF first to insert an image.'); return; }
  const files = await vra.openImageDialog();
  if (!files || !files.length) return;
  try {
    const bytes = await vra.readFile(files[0]);
    const ext = files[0].split('.').pop().toLowerCase();
    const mime = ext === 'png' ? 'image/png' : ext === 'svg' ? 'image/svg+xml' : ext === 'webp' ? 'image/webp' : 'image/jpeg';
    const url = URL.createObjectURL(new Blob([bytes], { type: mime }));
    try {
      const im = await loadImgEl(url);
      const c = document.createElement('canvas');
      const maxDim = 1400;
      const scale = Math.min(1, maxDim / Math.max(im.naturalWidth || 1, im.naturalHeight || 1));
      c.width = Math.max(1, Math.round((im.naturalWidth || 200) * scale));
      c.height = Math.max(1, Math.round((im.naturalHeight || 200) * scale));
      c.getContext('2d').drawImage(im, 0, 0, c.width, c.height);
      state.pendingImage = c.toDataURL(ext === 'jpg' || ext === 'jpeg' ? 'image/jpeg' : 'image/png', 0.92);
      setEditorTool('image', true);
      toast('Click anywhere on a page to place the image.', 2800);
    } finally { URL.revokeObjectURL(url); }
  } catch (e) { toast('Could not load image: ' + (e.message || e)); }
}

async function placeImageAtViewport(tab, rec, vx, vy, dataUrl, kind) {
  const im = await loadImgEl(dataUrl);
  const natW = im.naturalWidth || 200, natH = im.naturalHeight || 80;
  const targetW = kind === 'sign' ? clamp(natW * 0.45, 130, 260) : 180;
  const targetH = Math.max(24, targetW * (natH / Math.max(1, natW)));
  const vp = rec.viewport;
  const boxWpx = targetW * vp.scale;
  const boxHpx = targetH * vp.scale;
  const safeVx = clamp(vx, 4, Math.max(4, vp.width - boxWpx - 4));
  const safeVy = clamp(vy, 4, Math.max(4, vp.height - boxHpx - 4));
  const [px1, py1] = vp.convertToPdfPoint(safeVx, safeVy);
  const [px2, py2] = vp.convertToPdfPoint(safeVx + boxWpx, safeVy + boxHpx);
  pushUndo(tab);
  const item = {
    id: uid(), type: kind, dataUrl,
    rect: [Math.min(px1, px2), Math.min(py1, py2), Math.max(px1, px2), Math.max(py1, py2)],
  };
  (tab.annots[rec.num] = tab.annots[rec.num] || []).push(item);
  state.pendingImage = null;
  state.selectedAnnot = { tab, pageNum: rec.num, id: item.id };
  setEditorTool('select', true);
  redrawAnnotPage(tab, rec.num);
  saveAnnots(); renderNotesPanel(); markDirty(tab, true);
}

function drawArcText(ctx, text, cx, cy, radius, bottom, fontSpec, color) {
  if (!text) return;
  ctx.save();
  ctx.font = fontSpec;
  ctx.fillStyle = color;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  const chars = Array.from(text);
  const widths = chars.map(ch => ctx.measureText(ch).width + 2);
  const totalW = widths.reduce((a, b) => a + b, 0);
  const totalAngle = totalW / radius;
  let angle = bottom ? (Math.PI / 2 + totalAngle / 2) : (-Math.PI / 2 - totalAngle / 2);

  for (let i = 0; i < chars.length; i++) {
    const step = widths[i] / radius;
    const mid = bottom ? (angle - step / 2) : (angle + step / 2);
    ctx.save();
    ctx.translate(cx + Math.cos(mid) * radius, cy + Math.sin(mid) * radius);
    ctx.rotate(bottom ? (mid - Math.PI / 2) : (mid + Math.PI / 2));
    ctx.fillText(chars[i], 0, 0);
    ctx.restore();
    angle += bottom ? -step : step;
  }
  ctx.restore();
}

function renderRoundSealPng({ topText = 'VIDYASAGAR ACADEMY', centerText = 'APPROVED', bottomText = '', sealStyle = 'classic', color = '#b91c1c' }) {
  const size = 480;
  const cx = size / 2, cy = size / 2;
  const c = document.createElement('canvas');
  c.width = size; c.height = size;
  const ctx = c.getContext('2d');

  ctx.strokeStyle = color;
  ctx.fillStyle = color;

  if (sealStyle === 'starburst') {
    // Scalloped / serrated outer vintage notary ring
    const teeth = 44, rOut = 228, rIn = 214;
    ctx.beginPath();
    for (let i = 0; i < teeth * 2; i++) {
      const r = i % 2 === 0 ? rOut : rIn;
      const a = (i * Math.PI) / teeth;
      const px = cx + Math.cos(a) * r, py = cy + Math.sin(a) * r;
      if (i === 0) ctx.moveTo(px, py); else ctx.lineTo(px, py);
    }
    ctx.closePath();
    ctx.lineWidth = 6;
    ctx.stroke();
  } else {
    // Outer thick ring
    ctx.lineWidth = 9;
    ctx.beginPath();
    ctx.arc(cx, cy, 222, 0, Math.PI * 2);
    ctx.stroke();
  }

  // Second outer thin ring
  ctx.lineWidth = 3;
  ctx.beginPath();
  ctx.arc(cx, cy, 206, 0, Math.PI * 2);
  ctx.stroke();

  // Inner circle
  ctx.lineWidth = 4;
  ctx.beginPath();
  if (sealStyle === 'crest') ctx.setLineDash([7, 5]);
  ctx.arc(cx, cy, 144, 0, Math.PI * 2);
  ctx.stroke();
  ctx.setLineDash([]);

  // Curved top & bottom text in ring track
  const topStr = (topText || '').toUpperCase().trim();
  const botStr = (bottomText || '').toUpperCase().trim();
  if (topStr) drawArcText(ctx, topStr, cx, cy, 175, false, 'bold 26px "Georgia", "Times New Roman", serif', color);
  if (botStr) drawArcText(ctx, botStr, cx, cy, 175, true, 'bold 24px "Georgia", "Times New Roman", serif', color);

  // Side stars on equator
  ctx.font = 'bold 24px "Segoe UI Symbol", Arial, sans-serif';
  ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  ctx.fillText('★', cx - 175, cy);
  ctx.fillText('★', cx + 175, cy);

  // Center double bars (classic rubber seal look)
  const barHalfW = 132;
  ctx.lineWidth = 4;
  ctx.beginPath();
  ctx.moveTo(cx - barHalfW, cy - 40); ctx.lineTo(cx + barHalfW, cy - 40);
  ctx.moveTo(cx - barHalfW, cy + 40); ctx.lineTo(cx + barHalfW, cy + 40);
  ctx.stroke();

  // Center bold text auto-fitted inside circle
  const label = (centerText || 'APPROVED').toUpperCase().trim();
  let fs = 46;
  while (fs > 16) {
    ctx.font = `900 ${fs}px "Georgia", "Times New Roman", serif`;
    if (ctx.measureText(label).width <= 245) break;
    fs -= 2;
  }
  ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  ctx.fillText(label, cx, cy + 1);

  // Subtle vintage rubber-stamp ink texture
  ctx.save();
  ctx.globalCompositeOperation = 'destination-out';
  ctx.fillStyle = 'rgba(0,0,0,0.22)';
  let seed = 1337;
  const rand = () => { seed = (seed * 16807) % 2147483647; return (seed - 1) / 2147483646; };
  for (let i = 0; i < 420; i++) {
    const rx = rand() * size, ry = rand() * size, rr = 0.6 + rand() * 1.4;
    ctx.beginPath(); ctx.arc(rx, ry, rr, 0, Math.PI * 2); ctx.fill();
  }
  ctx.restore();

  return c.toDataURL('image/png');
}

function showStampPicker() {
  if (!state.active) { toast('Open a PDF first to add a stamp.'); return; }
  const presets = [
    { label: 'APPROVED', color: '#15803d' },
    { label: 'CONFIDENTIAL', color: '#b91c1c' },
    { label: 'DRAFT', color: '#1d4ed8' },
    { label: 'REVIEWED', color: '#7e22ce' },
    { label: 'RECEIVED', color: '#0369a1' },
    { label: 'COMPLETED', color: '#15803d' },
    { label: 'URGENT', color: '#dc2626' },
    { label: 'VOID', color: '#475569' },
  ];
  const todayStr = new Date().toLocaleDateString();
  showModal(`
    <h2 id="dialog-title">🏷️ Add Stamp / Round Seal</h2>
    <div class="sig-tabs">
      <button type="button" class="stamp-mode-tab active" data-sm="rect">Rectangular Stamp</button>
      <button type="button" class="stamp-mode-tab" data-sm="round">Old-Style Round Seal</button>
    </div>

    <div id="stamp-pane-rect">
      <div class="stamp-grid">
        ${presets.map(p => `<button type="button" class="stamp-preset" data-lbl="${p.label}" data-clr="${p.color}" style="border-color:${p.color};color:${p.color}">${p.label}</button>`).join('')}
      </div>
      <div class="srow" style="margin-top:12px">
        <label for="st-custom-lbl">Custom stamp text</label>
        <input type="text" id="st-custom-lbl" placeholder="e.g. FINAL COPY" style="width:190px">
      </div>
      <div class="srow">
        <label for="st-custom-clr">Color</label>
        <input type="color" id="st-custom-clr" value="#b91c1c">
      </div>
      <div class="srow">
        <label for="st-include-date">Include today's date</label>
        <input type="checkbox" id="st-include-date" checked>
      </div>
      <div class="mbtns">
        <button type="button" class="st-cancel-btn">Cancel</button>
        <button type="button" id="st-use-custom" class="primary">Use Custom Stamp</button>
      </div>
    </div>

    <div id="stamp-pane-round" hidden>
      <div class="seal-studio">
        <div class="seal-preview-box">
          <img id="seal-preview-img" alt="Round seal preview">
        </div>
        <div class="seal-fields">
          <div class="srow"><label for="seal-top">Top Arc Text</label><input type="text" id="seal-top" value="EAZY PDF EDITOR" style="width:190px"></div>
          <div class="srow"><label for="seal-center">Center Text</label><input type="text" id="seal-center" value="APPROVED" style="width:190px"></div>
          <div class="srow"><label for="seal-bottom">Bottom Arc Text</label><input type="text" id="seal-bottom" value="${esc(todayStr)}" style="width:190px"></div>
          <div class="srow">
            <label for="seal-style">Seal Style</label>
            <select id="seal-style">
              <option value="classic">Classic Double-Ring</option>
              <option value="starburst">Vintage Starburst Seal</option>
              <option value="crest">Dotted Crest Seal</option>
            </select>
          </div>
          <div class="srow">
            <label for="seal-color">Ink Color</label>
            <select id="seal-color">
              <option value="#b91c1c" selected>Classic Stamp Red</option>
              <option value="#1e3a8a">Royal Ink Blue</option>
              <option value="#15803d">Official Green</option>
              <option value="#6b21a8">Purple Ink</option>
              <option value="#334155">Charcoal Ink</option>
            </select>
          </div>
        </div>
      </div>
      <div class="mbtns">
        <button type="button" class="st-cancel-btn">Cancel</button>
        <button type="button" id="seal-place" class="primary">Place Round Seal on PDF</button>
      </div>
    </div>
  `, { wide: true });
  setTimeout(() => {
    const updateSealPreview = () => {
      const url = renderRoundSealPng({
        topText: $('#seal-top').value,
        centerText: $('#seal-center').value || 'APPROVED',
        bottomText: $('#seal-bottom').value,
        sealStyle: $('#seal-style').value,
        color: $('#seal-color').value,
      });
      const img = $('#seal-preview-img');
      if (img) img.src = url;
      return url;
    };
    updateSealPreview();
    ['#seal-top', '#seal-center', '#seal-bottom'].forEach(sel => { $(sel).oninput = updateSealPreview; });
    ['#seal-style', '#seal-color'].forEach(sel => { $(sel).onchange = updateSealPreview; });

    $$('.stamp-mode-tab').forEach(tabBtn => tabBtn.onclick = () => {
      $$('.stamp-mode-tab').forEach(b => b.classList.remove('active'));
      tabBtn.classList.add('active');
      const m = tabBtn.dataset.sm;
      $('#stamp-pane-rect').hidden = m !== 'rect';
      $('#stamp-pane-round').hidden = m !== 'round';
    });

    const pickRect = (label, color) => {
      const sub = $('#st-include-date').checked ? new Date().toLocaleDateString() : '';
      state.pendingStamp = { shape: 'rect', label, color, sub };
      closeModal();
      setEditorTool('stamp', true);
      toast(`Click anywhere on a page to place "${label}" stamp.`, 2600);
    };
    $$('.stamp-preset').forEach(b => b.onclick = () => pickRect(b.dataset.lbl, b.dataset.clr));
    $('#st-use-custom').onclick = () => {
      const lbl = $('#st-custom-lbl').value.trim();
      if (!lbl) { toast('Enter stamp text or click a preset.'); return; }
      pickRect(lbl.toUpperCase(), $('#st-custom-clr').value);
    };

    $('#seal-place').onclick = () => {
      const centerText = ($('#seal-center').value.trim() || 'APPROVED').toUpperCase();
      const dataUrl = updateSealPreview();
      state.pendingStamp = {
        shape: 'round',
        label: centerText,
        color: $('#seal-color').value,
        dataUrl,
      };
      closeModal();
      setEditorTool('stamp', true);
      toast(`Click anywhere on a page to place "${centerText}" round seal.`, 2600);
    };

    $$('.st-cancel-btn').forEach(b => b.onclick = () => closeModal());
  }, 0);
}

function placeStampAtViewport(tab, rec, vx, vy, stamp) {
  const vp = rec.viewport;
  let w, h;
  if (stamp.shape === 'round') {
    w = 135 * vp.scale;
    h = 135 * vp.scale;
  } else {
    const c = placeStampAtViewport._c || (placeStampAtViewport._c = document.createElement('canvas'));
    const ctx = c.getContext('2d');
    ctx.font = '800 15px "Segoe UI", Arial, sans-serif';
    const measuredW = ctx.measureText(stamp.label || 'APPROVED').width;
    const baseW = Math.max(150, Math.ceil(measuredW + 38));
    w = baseW * vp.scale;
    h = (stamp.sub ? 50 : 36) * vp.scale;
  }
  const safeVx = clamp(vx, 4, Math.max(4, vp.width - w - 4));
  const safeVy = clamp(vy, 4, Math.max(4, vp.height - h - 4));
  const [px1, py1] = vp.convertToPdfPoint(safeVx, safeVy);
  const [px2, py2] = vp.convertToPdfPoint(safeVx + w, safeVy + h);
  pushUndo(tab);
  const item = {
    id: uid(), type: 'stamp', shape: stamp.shape || 'rect',
    label: stamp.label, sub: stamp.sub || '', color: stamp.color,
    ...(stamp.dataUrl ? { dataUrl: stamp.dataUrl } : {}),
    rect: [Math.min(px1, px2), Math.min(py1, py2), Math.max(px1, px2), Math.max(py1, py2)],
  };
  (tab.annots[rec.num] = tab.annots[rec.num] || []).push(item);
  state.pendingStamp = null;
  state.selectedAnnot = { tab, pageNum: rec.num, id: item.id };
  setEditorTool('select', true);
  redrawAnnotPage(tab, rec.num);
  saveAnnots(); renderNotesPanel(); markDirty(tab, true);
}

// =====================================================================
//  PAGE ORGANIZER (Reorder, Rotate, Duplicate, Insert, Extract, Split, Delete)
// =====================================================================
async function showPageOrganizer(tab) {
  if (!tab) return;
  const baseBytes = tab.pdfBytes || await vra.readFile(tab.path);
  // Each entry tracks original 1-based page number (or external doc), rotation delta, and thumbnail
  let items = Array.from({ length: tab.numPages }, (_, i) => ({
    uid: uid(), src: 'self', origPage: i + 1, rotDelta: 0, externalBytes: null, externalPageIdx: null, selected: i + 1 === tab.page, thumb: null, label: `Page ${i + 1}`,
  }));

  showModal(`
    <h2 id="dialog-title">🗂️ Organize Pages — ${esc(tab.name)}</h2>
    <div class="org-toolbar">
      <button type="button" id="org-sel-all" class="tb-btn small">Select All</button>
      <button type="button" id="org-sel-none" class="tb-btn small">Clear</button>
      <span class="sep"></span>
      <button type="button" id="org-rot-ccw" class="tb-btn small">↺ Rotate</button>
      <button type="button" id="org-rot-cw" class="tb-btn small">↻ Rotate</button>
      <button type="button" id="org-dup" class="tb-btn small">⧉ Duplicate</button>
      <button type="button" id="org-blank" class="tb-btn small">➕ Blank Page</button>
      <button type="button" id="org-insert-pdf" class="tb-btn small">📄 Insert PDF…</button>
      <button type="button" id="org-extract" class="tb-btn small">📤 Extract…</button>
      <button type="button" id="org-split" class="tb-btn small">✂️ Split…</button>
      <button type="button" id="org-del" class="tb-btn small danger">🗑️ Delete</button>
    </div>
    <p class="hint" style="margin:6px 0 10px;text-align:left">Drag cards (or use ◀ ▶ buttons) to reorder pages. Click checkboxes to select multiple pages.</p>
    <div id="org-grid" class="org-grid"></div>
    <div class="mbtns">
      <span id="org-summary" style="margin-right:auto;color:var(--muted);font-size:12.5px;align-self:center"></span>
      <button type="button" id="org-cancel">Cancel</button>
      <button type="button" id="org-apply" class="primary">Apply Changes to Document</button>
    </div>
  `, { wide: true });

  setTimeout(async () => {
    const grid = $('#org-grid');
    const summary = $('#org-summary');
    let dragUid = null;

    async function renderThumbFor(item) {
      if (item.thumb) return item.thumb;
      try {
        let pdfDoc = tab.pdf;
        let pNum = item.origPage;
        if (item.src === 'blank') return null;
        if (item.src === 'ext') {
          pdfDoc = await pdfLoad({ data: item.externalBytes.slice(0) }).promise;
          pNum = item.externalPageIdx + 1;
        }
        const page = await pdfDoc.getPage(pNum);
        const thumbRatio = Math.min(Math.max(window.devicePixelRatio || 1, 1), 3);
        const vp = page.getViewport({ scale: 0.28 * thumbRatio, rotation: (page.rotate + item.rotDelta) % 360 });
        const c = document.createElement('canvas');
        c.width = Math.max(1, Math.floor(vp.width)); c.height = Math.max(1, Math.floor(vp.height));
        await page.render({ canvasContext: c.getContext('2d', { alpha: false }), viewport: vp, optionalContentConfigPromise: hideEpeLayer(pdfDoc) }).promise;
        item.thumb = c.toDataURL('image/jpeg', 0.8);
        return item.thumb;
      } catch (e) { return null; }
    }

    function updateSummary() {
      const selCount = items.filter(x => x.selected).length;
      summary.textContent = `${items.length} page(s) total · ${selCount} selected`;
    }

    function renderGrid() {
      grid.innerHTML = '';
      items.forEach((it, idx) => {
        const card = document.createElement('div');
        card.className = 'org-card' + (it.selected ? ' selected' : '');
        card.draggable = true;
        card.dataset.uid = it.uid;
        card.innerHTML = `
          <div class="org-card-top">
            <input type="checkbox" class="org-chk" ${it.selected ? 'checked' : ''}>
            <span class="org-num">#${idx + 1}</span>
            <span class="org-rot">${it.rotDelta ? '↻' + it.rotDelta + '°' : ''}</span>
          </div>
          <div class="org-thumb-box">
            ${it.src === 'blank' ? '<div class="org-blank-thumb">Blank Page</div>' : (it.thumb ? `<img src="${it.thumb}" alt="Page ${idx + 1}">` : '<div class="org-blank-thumb">…</div>')}
          </div>
          <div class="org-card-foot">
            <button type="button" class="org-mv-l" title="Move left" ${idx === 0 ? 'disabled' : ''}>◀</button>
            <span class="org-orig">${esc(it.label)}</span>
            <button type="button" class="org-mv-r" title="Move right" ${idx === items.length - 1 ? 'disabled' : ''}>▶</button>
          </div>
        `;
        card.querySelector('.org-chk').onchange = (e) => { it.selected = e.target.checked; card.classList.toggle('selected', it.selected); updateSummary(); };
        card.querySelector('.org-thumb-box').onclick = () => { it.selected = !it.selected; renderGrid(); };
        card.querySelector('.org-mv-l').onclick = (e) => {
          e.stopPropagation();
          if (idx > 0) { [items[idx - 1], items[idx]] = [items[idx], items[idx - 1]]; renderGrid(); }
        };
        card.querySelector('.org-mv-r').onclick = (e) => {
          e.stopPropagation();
          if (idx < items.length - 1) { [items[idx + 1], items[idx]] = [items[idx], items[idx + 1]]; renderGrid(); }
        };
        card.addEventListener('dragstart', () => { dragUid = it.uid; card.classList.add('dragging'); });
        card.addEventListener('dragend', () => { dragUid = null; card.classList.remove('dragging'); });
        card.addEventListener('dragover', (e) => { e.preventDefault(); });
        card.addEventListener('drop', (e) => {
          e.preventDefault();
          if (!dragUid || dragUid === it.uid) return;
          const fromIdx = items.findIndex(x => x.uid === dragUid);
          const toIdx = items.findIndex(x => x.uid === it.uid);
          if (fromIdx < 0 || toIdx < 0) return;
          const [moved] = items.splice(fromIdx, 1);
          items.splice(toIdx, 0, moved);
          renderGrid();
        });
        grid.appendChild(card);

        if (!it.thumb && it.src !== 'blank') {
          renderThumbFor(it).then(url => {
            if (url && card.isConnected) {
              const box = card.querySelector('.org-thumb-box');
              if (box) box.innerHTML = `<img src="${url}" alt="Page ${idx + 1}">`;
            }
          });
        }
      });
      updateSummary();
    }

    renderGrid();

    const selectedItems = () => items.filter(x => x.selected);
    $('#org-sel-all').onclick = () => { items.forEach(x => x.selected = true); renderGrid(); };
    $('#org-sel-none').onclick = () => { items.forEach(x => x.selected = false); renderGrid(); };

    const rotateSel = (deg) => {
      const sel = selectedItems();
      if (!sel.length) { toast('Select at least one page.'); return; }
      sel.forEach(x => { x.rotDelta = (x.rotDelta + deg + 360) % 360; x.thumb = null; });
      renderGrid();
    };
    $('#org-rot-ccw').onclick = () => rotateSel(-90);
    $('#org-rot-cw').onclick = () => rotateSel(90);

    $('#org-dup').onclick = () => {
      const sel = selectedItems();
      if (!sel.length) { toast('Select pages to duplicate.'); return; }
      const next = [];
      for (const it of items) {
        next.push(it);
        if (it.selected) next.push({ ...it, uid: uid(), selected: false });
      }
      items = next;
      renderGrid();
    };

    $('#org-blank').onclick = () => {
      const lastSelIdx = items.map(x => x.selected).lastIndexOf(true);
      const pos = lastSelIdx >= 0 ? lastSelIdx + 1 : items.length;
      items.splice(pos, 0, { uid: uid(), src: 'blank', origPage: null, rotDelta: 0, selected: false, thumb: null, label: 'Blank' });
      renderGrid();
    };

    $('#org-insert-pdf').onclick = async () => {
      const paths = await vra.openDialog();
      if (!paths || !paths.length) return;
      try {
        const unlocked = await readPdfUnlocked(paths[0]);
        if (!unlocked) return;
        const extBytes = unlocked.bytes;
        const extDoc = await loadPdfLib(extBytes);
        const n = extDoc.getPageCount();
        const lastSelIdx = items.map(x => x.selected).lastIndexOf(true);
        const pos = lastSelIdx >= 0 ? lastSelIdx + 1 : items.length;
        const added = [];
        const bName = baseName(paths[0]);
        for (let i = 0; i < n; i++) {
          added.push({
            uid: uid(), src: 'ext', origPage: null, rotDelta: 0,
            externalBytes: extBytes, externalPageIdx: i, selected: false, thumb: null,
            label: `${bName.slice(0, 10)} p.${i + 1}`,
          });
        }
        items.splice(pos, 0, ...added);
        renderGrid();
        toast(`Added ${n} page(s) from ${bName}. Click Apply Changes to save into document.`, 3000);
      } catch (e) { toast('Could not insert PDF: ' + (e.message || e)); }
    };

    $('#org-del').onclick = () => {
      const sel = selectedItems();
      if (!sel.length) { toast('Select pages to delete.'); return; }
      if (items.length - sel.length < 1) { toast('Document must keep at least 1 page.'); return; }
      items = items.filter(x => !x.selected);
      renderGrid();
    };

    const buildFromItems = async (targetItems) => {
      const { PDFDocument, degrees } = PDFLib;
      const srcSelf = await loadPdfLib(baseBytes);
      const extCache = new Map();
      const outDoc = await PDFDocument.create();
      const firstSize = srcSelf.getPage(0).getSize();

      for (const it of targetItems) {
        if (it.src === 'blank') {
          outDoc.addPage([firstSize.width || 595.28, firstSize.height || 841.89]);
        } else if (it.src === 'self') {
          const [p] = await outDoc.copyPages(srcSelf, [it.origPage - 1]);
          if (it.rotDelta) p.setRotation(degrees((p.getRotation().angle + it.rotDelta) % 360));
          outDoc.addPage(p);
        } else if (it.src === 'ext') {
          let extDoc = extCache.get(it.externalBytes);
          if (!extDoc) {
            extDoc = await loadPdfLib(it.externalBytes);
            extCache.set(it.externalBytes, extDoc);
          }
          const [p] = await outDoc.copyPages(extDoc, [it.externalPageIdx]);
          if (it.rotDelta) p.setRotation(degrees((p.getRotation().angle + it.rotDelta) % 360));
          outDoc.addPage(p);
        }
      }
      return outDoc.save({ useObjectStreams: false });
    };

    // Apply works on the document itself (pages are moved, not rebuilt), so bookmarks,
    // form fields, page labels, named destinations, metadata and attachments are kept.
    const applyInPlace = async (targetItems) => {
      const { degrees, PDFName, PDFRef, PDFArray, PDFDict, PDFPage } = PDFLib;
      const doc = await loadPdfLib(baseBytes);
      const orig = doc.getPages();
      const inheritable = ['Resources', 'MediaBox', 'CropBox', 'Rotate'];
      for (const p of orig) {
        for (const k of inheritable) {
          const key = PDFName.of(k);
          if (!p.node.get(key)) {
            const v = p.node.getInheritableAttribute(key);
            if (v) p.node.set(key, v);
          }
        }
      }
      const firstSize = orig[0].getSize();
      const extCache = new Map();
      const used = new Set();
      const stripWidgets = (page) => {
        const annots = page.node.Annots();
        if (!annots) return;
        for (let i = annots.size() - 1; i >= 0; i--) {
          const a = doc.context.lookup(annots.get(i));
          if (a instanceof PDFDict && a.get(PDFName.of('Subtype')) === PDFName.of('Widget')) annots.remove(i);
        }
      };
      const pages = [];
      for (const it of targetItems) {
        let page;
        if (it.src === 'blank') {
          page = PDFPage.create(doc);
          page.setSize(firstSize.width || 595.28, firstSize.height || 841.89);
        } else if (it.src === 'self') {
          const idx = it.origPage - 1;
          if (!used.has(idx)) { page = orig[idx]; used.add(idx); }
          else { [page] = await doc.copyPages(doc, [idx]); stripWidgets(page); }   // a second copy of a page
        } else if (it.src === 'ext') {
          let extDoc = extCache.get(it.externalBytes);
          if (!extDoc) { extDoc = await loadPdfLib(it.externalBytes); extCache.set(it.externalBytes, extDoc); }
          [page] = await doc.copyPages(extDoc, [it.externalPageIdx]);
        }
        if (!page) continue;
        if (it.rotDelta) page.setRotation(degrees(((page.getRotation().angle + it.rotDelta) % 360 + 360) % 360));
        pages.push(page);
      }
      // Empty the page tree, then put the pages back in the new order.
      for (let i = doc.getPageCount() - 1; i >= 0; i--) doc.removePage(i);
      const root = doc.catalog.Pages();
      root.set(PDFName.of('Kids'), doc.context.obj([]));
      root.set(PDFName.of('Count'), doc.context.obj(0));
      for (const p of pages) doc.addPage(p);

      // Bookmarks that pointed to a deleted page would open nothing: remove their target.
      const removed = new Set(orig.filter((_, i) => !used.has(i)).map(p => p.ref.toString()));
      if (removed.size) {
        const pointsToRemoved = (dest) => {
          const arr = dest instanceof PDFRef ? doc.context.lookup(dest) : dest;
          return arr instanceof PDFArray && arr.size() && arr.get(0) instanceof PDFRef && removed.has(arr.get(0).toString());
        };
        const seen = new Set();
        const walk = (ref) => {
          while (ref && !seen.has(ref.toString())) {
            seen.add(ref.toString());
            const item = doc.context.lookup(ref);
            if (!(item instanceof PDFDict)) break;
            if (pointsToRemoved(item.get(PDFName.of('Dest')))) item.delete(PDFName.of('Dest'));
            const act = item.get(PDFName.of('A')) && doc.context.lookup(item.get(PDFName.of('A')));
            if (act instanceof PDFDict && pointsToRemoved(act.get(PDFName.of('D')))) item.delete(PDFName.of('A'));
            walk(item.get(PDFName.of('First')));
            ref = item.get(PDFName.of('Next'));
          }
        };
        const outlines = doc.catalog.get(PDFName.of('Outlines'));
        const ol = outlines && doc.context.lookup(outlines);
        if (ol instanceof PDFDict) walk(ol.get(PDFName.of('First')));
      }
      // Deleted pages and the old page-tree nodes must not stay hidden inside the file.
      if (typeof dropUnusedObjects === 'function') dropUnusedObjects(doc);
      return doc.save({ useObjectStreams: false });
    };

    $('#org-extract').onclick = async () => {
      const sel = selectedItems();
      if (!sel.length) { toast('Select the pages you want to extract.'); return; }
      toast('Extracting pages…', 20000);
      try {
        const bytes = await buildFromItems(sel);
        const def = tab.name.replace(/\.pdf$/i, '') + ' (extracted).pdf';
        const saved = await vra.saveCopy(def, bytes, 'Save Extracted Pages');
        if (saved) toast('Extracted PDF saved: ' + baseName(saved));
        else $('#toast').hidden = true;
      } catch (e) { toast('Extract failed: ' + (e.message || e)); }
    };

    $('#org-split').onclick = async () => {
      const dir = await vra.pickFolder('Select folder for split PDF pages');
      if (!dir) return;
      toast('Splitting PDF pages…', 60000);
      try {
        const stem = tab.name.replace(/\.pdf$/i, '');
        for (let i = 0; i < items.length; i++) {
          const bytes = await buildFromItems([items[i]]);
          const fname = `${stem}_page_${String(i + 1).padStart(3, '0')}.pdf`;
          await vra.writeFileInDir(dir, fname, bytes);
        }
        toast(`Split ${items.length} PDF files into ${dir}`, 3500);
      } catch (e) { toast('Split failed: ' + (e.message || e)); }
    };

    $('#org-cancel').onclick = () => closeModal();
    $('#org-apply').onclick = async () => {
      closeModal();
      toast('Applying page changes…', 30000);
      try {
        pushUndo(tab, true);
        const newBytes = await applyInPlace(items);
        // Remap annotations to new 1-based page numbers. A duplicated page gets its own
        // copies of the edits, with new ids, so select and delete act on the right copy.
        const nextAnnots = {};
        const copied = new Set();
        items.forEach((it, idx) => {
          if (it.src === 'self' && tab.annots[it.origPage] && tab.annots[it.origPage].length) {
            const list = JSON.parse(JSON.stringify(tab.annots[it.origPage]));
            if (copied.has(it.origPage)) list.forEach(a => { a.id = uid(); });
            copied.add(it.origPage);
            nextAnnots[idx + 1] = list;
          }
        });
        tab.annots = state.annots[tab.key] = nextAnnots;
        saveAnnots();
        await reloadTabBytes(tab, newBytes);
        markDirty(tab, true);
        toast(`Applied changes (${tab.numPages} pages).`, 2500);
      } catch (e) { toast('Could not apply page changes: ' + (e.message || e)); }
    };
  }, 0);
}

// =====================================================================
//  CROP PAGES
// =====================================================================
function showCropModal(tab) {
  if (!tab) return;
  showModal(`
    <h2 id="dialog-title">✂️ Crop Pages</h2>
    <p class="hint" style="text-align:left;margin:0 0 12px">Trim page margins in millimeters (mm) from each edge.</p>
    <div class="crop-grid">
      <div><label>Top (mm)</label><input type="number" id="crop-top" value="0" min="0" max="150"></div>
      <div><label>Bottom (mm)</label><input type="number" id="crop-bottom" value="0" min="0" max="150"></div>
      <div><label>Left (mm)</label><input type="number" id="crop-left" value="0" min="0" max="150"></div>
      <div><label>Right (mm)</label><input type="number" id="crop-right" value="0" min="0" max="150"></div>
    </div>
    <div class="srow" style="margin-top:10px">
      <label for="crop-scope">Apply to</label>
      <select id="crop-scope">
        <option value="current">Current page only (Page ${tab.page})</option>
        <option value="all">All pages (1–${tab.numPages})</option>
      </select>
    </div>
    <div class="mbtns">
      <button type="button" id="crop-cancel">Cancel</button>
      <button type="button" id="crop-apply" class="primary">Apply Crop</button>
    </div>
  `);
  setTimeout(() => {
    $('#crop-cancel').onclick = () => closeModal();
    $('#crop-apply').onclick = async () => {
      const ptPerMm = 2.83465;
      const top = Math.max(0, parseFloat($('#crop-top').value) || 0) * ptPerMm;
      const bottom = Math.max(0, parseFloat($('#crop-bottom').value) || 0) * ptPerMm;
      const left = Math.max(0, parseFloat($('#crop-left').value) || 0) * ptPerMm;
      const right = Math.max(0, parseFloat($('#crop-right').value) || 0) * ptPerMm;
      const scope = $('#crop-scope').value;
      closeModal();
      toast('Cropping pages…', 20000);
      try {
        pushUndo(tab, true);
        const baseBytes = tab.pdfBytes || await vra.readFile(tab.path);
        const doc = await loadPdfLib(baseBytes);
        const start = scope === 'all' ? 0 : tab.page - 1;
        const end = scope === 'all' ? doc.getPageCount() - 1 : tab.page - 1;
        for (let i = start; i <= end; i++) {
          const p = doc.getPage(i);
          const box = p.getCropBox() || p.getMediaBox();
          const nw = Math.max(36, box.width - left - right);
          const nh = Math.max(36, box.height - top - bottom);
          p.setCropBox(box.x + left, box.y + bottom, nw, nh);
        }
        const newBytes = await doc.save({ useObjectStreams: false });
        await reloadTabBytes(tab, newBytes);
        markDirty(tab, true);
        toast('Crop applied.', 2200);
      } catch (e) { toast('Crop failed: ' + (e.message || e)); }
    };
  }, 0);
}

// =====================================================================
//  ADD WATERMARK
// =====================================================================
function showWatermarkModal(tab) {
  if (!tab) return;
  showModal(`
    <h2 id="dialog-title">💧 Add Watermark</h2>
    <div class="srow"><label>Text</label><input type="text" id="wm-text" value="CONFIDENTIAL" style="width:210px"></div>
    <div class="srow"><label>Font Size (pt)</label><input type="number" id="wm-size" value="54" min="12" max="140" style="width:90px"></div>
    <div class="srow"><label>Angle</label><select id="wm-angle"><option value="45" selected>Diagonal (45°)</option><option value="0">Horizontal (0°)</option><option value="-45">Reverse Diagonal (-45°)</option></select></div>
    <div class="srow"><label>Opacity</label><select id="wm-op"><option value="0.12">Light (12%)</option><option value="0.22" selected>Medium (22%)</option><option value="0.4">Strong (40%)</option></select></div>
    <div class="srow"><label>Color</label><input type="color" id="wm-color" value="#b91c1c"></div>
    <div class="srow"><label>Pages</label><input type="text" id="wm-pages" value="all" placeholder="e.g. all or 1-3, 5" style="width:150px"></div>
    <div class="mbtns">
      <button type="button" id="wm-cancel">Cancel</button>
      <button type="button" id="wm-apply" class="primary">Apply Watermark</button>
    </div>
  `);
  setTimeout(() => {
    $('#wm-cancel').onclick = () => closeModal();
    $('#wm-apply').onclick = async () => {
      const txt = $('#wm-text').value.trim();
      if (!txt) { toast('Enter watermark text.'); return; }
      const size = clamp(parseInt($('#wm-size').value, 10) || 54, 10, 180);
      const angle = parseInt($('#wm-angle').value, 10) || 0;
      const opacity = parseFloat($('#wm-op').value) || 0.22;
      const [r, g, b] = hexRgb($('#wm-color').value);
      const pageRange = $('#wm-pages').value.trim() || 'all';
      closeModal();
      toast('Adding watermark…', 20000);
      try {
        pushUndo(tab, true);
        const baseBytes = tab.pdfBytes || await vra.readFile(tab.path);
        const { PDFDocument, StandardFonts, rgb, degrees } = PDFLib;
        const doc = await loadPdfLib(baseBytes);
        const font = await doc.embedFont(StandardFonts.HelveticaBold);
        const total = doc.getPageCount();
        const indices = typeof parsePageRange === 'function' ? parsePageRange(pageRange, total) : Array.from({ length: total }, (_, i) => i);
        const wmLine = await PdfText.line(doc, txt, font, { bold: true });
        const tw = wmLine.width(size);
        const rad = angle * Math.PI / 180;
        for (const i of indices) {
          const p = doc.getPage(i);
          const { width, height } = p.getSize();
          const cx = width / 2, cy = height / 2;
          const x = cx - (tw / 2) * Math.cos(rad) + (size * 0.35) * Math.sin(rad);
          const y = cy - (tw / 2) * Math.sin(rad) - (size * 0.35) * Math.cos(rad);
          wmLine.draw(p, { x, y, size, color: rgb(r, g, b), opacity, rotate: degrees(angle) });
        }
        const newBytes = await doc.save({ useObjectStreams: false });
        await reloadTabBytes(tab, newBytes);
        markDirty(tab, true);
        toast('Watermark added.', 2200);
      } catch (e) { toast('Watermark failed: ' + (e.message || e)); }
    };
  }, 0);
}

// =====================================================================
//  ADD HEADER / FOOTER / PAGE NUMBERS TO OPEN PDF
// =====================================================================
function showHeaderFooterModal(tab) {
  if (!tab) return;
  showModal(`
    <h2 id="dialog-title">📑 Header, Footer &amp; Page Numbers</h2>
    <p class="hint" style="text-align:left;margin:0 0 10px">Tokens: <code>[page]</code>, <code>[total]</code>, <code>[date]</code></p>
    <div class="conv-subheading"><strong>Header</strong></div>
    <div class="conv-hf-grid">
      <input type="text" id="ed-hf-hl" placeholder="Left…">
      <input type="text" id="ed-hf-hc" placeholder="Center…">
      <input type="text" id="ed-hf-hr" placeholder="Right…">
    </div>
    <div class="conv-subheading"><strong>Footer</strong></div>
    <div class="conv-hf-grid">
      <input type="text" id="ed-hf-fl" placeholder="Left…">
      <input type="text" id="ed-hf-fc" value="Page [page] of [total]" placeholder="Center…">
      <input type="text" id="ed-hf-fr" placeholder="Right…">
    </div>
    <div class="srow" style="margin-top:10px">
      <label>Font size</label>
      <select id="ed-hf-size"><option value="8">8 pt</option><option value="9" selected>9 pt</option><option value="10">10 pt</option><option value="12">12 pt</option></select>
    </div>
    <div class="srow">
      <label for="ed-hf-skip">Skip first (cover) page</label>
      <input type="checkbox" id="ed-hf-skip">
    </div>
    <div class="mbtns">
      <button type="button" id="ed-hf-cancel">Cancel</button>
      <button type="button" id="ed-hf-apply" class="primary">Apply to PDF</button>
    </div>
  `);
  setTimeout(() => {
    $('#ed-hf-cancel').onclick = () => closeModal();
    $('#ed-hf-apply').onclick = async () => {
      const hl = $('#ed-hf-hl').value.trim(), hc = $('#ed-hf-hc').value.trim(), hr = $('#ed-hf-hr').value.trim();
      const fl = $('#ed-hf-fl').value.trim(), fc = $('#ed-hf-fc').value.trim(), fr = $('#ed-hf-fr').value.trim();
      if (!hl && !hc && !hr && !fl && !fc && !fr) { toast('Enter at least one header or footer field.'); return; }
      const size = parseInt($('#ed-hf-size').value, 10) || 9;
      const skip = $('#ed-hf-skip').checked;
      closeModal();
      toast('Adding headers & footers…', 20000);
      try {
        pushUndo(tab, true);
        const baseBytes = tab.pdfBytes || await vra.readFile(tab.path);
        const { PDFDocument, StandardFonts, rgb } = PDFLib;
        const doc = await loadPdfLib(baseBytes);
        const font = await doc.embedFont(StandardFonts.Helvetica);
        const total = doc.getPageCount();
        const now = new Date().toLocaleDateString();
        const clr = rgb(0.3, 0.3, 0.3);
        for (let i = skip ? 1 : 0; i < total; i++) {
          const p = doc.getPage(i);
          const fmt = (s) => s.replace(/\[page\]/gi, String(i + 1)).replace(/\[total\]/gi, String(total)).replace(/\[date\]/gi, now);
          await PdfText.headerFooter(doc, p, { hl: fmt(hl), hc: fmt(hc), hr: fmt(hr), fl: fmt(fl), fc: fmt(fc), fr: fmt(fr) }, { font, size, color: clr });
        }
        const newBytes = await doc.save({ useObjectStreams: false });
        await reloadTabBytes(tab, newBytes);
        markDirty(tab, true);
        toast('Header / Footer applied.', 2200);
      } catch (e) { toast('Failed: ' + (e.message || e)); }
    };
  }, 0);
}

// =====================================================================
//  INTERACTIVE ACROFORM FILLER
// =====================================================================
async function inspectTabFormFields(tab) {
  if (!tab) return;
  try {
    const baseBytes = tab.pdfBytes || await vra.readFile(tab.path);
    const doc = await loadPdfLib(baseBytes);
    const fields = doc.getForm().getFields();
    tab.formFields = fields.map(f => ({ name: f.getName(), type: f.constructor.name }));
  } catch (e) {
    tab.formFields = [];
  }
  const btn = $('#btn-forms');
  if (btn && state.active === tab) {
    btn.classList.toggle('has-forms', tab.formFields.length > 0);
    btn.title = tab.formFields.length ? `Fill PDF Form Fields (${tab.formFields.length} fields detected)` : 'Fill PDF Form Fields';
  }
}

async function showFormFillerModal(tab) {
  if (!tab) return;
  try {
    const baseBytes = tab.pdfBytes || await vra.readFile(tab.path);
    const { PDFDocument, PDFTextField, PDFCheckBox, PDFDropdown, PDFRadioGroup } = PDFLib;
    const doc = await loadPdfLib(baseBytes);
    const form = doc.getForm();
    const fields = form.getFields();
    if (!fields.length) {
      toast('No interactive AcroForm fields found in this PDF. Use "Add Text Box (T)" or "Fill & Sign" to fill flat PDFs.');
      return;
    }

    const rowsHtml = fields.map((f, idx) => {
      const name = f.getName();
      if (f instanceof PDFTextField) {
        const val = f.getText() || '';
        return `<div class="srow"><label>${esc(name)}<small>Text Field</small></label><input type="text" class="ff-ctrl" data-idx="${idx}" value="${esc(val)}" style="width:220px"></div>`;
      }
      if (f instanceof PDFCheckBox) {
        const chk = f.isChecked();
        return `<div class="srow"><label>${esc(name)}<small>Checkbox</small></label><input type="checkbox" class="ff-ctrl" data-idx="${idx}" ${chk ? 'checked' : ''}></div>`;
      }
      if (f instanceof PDFDropdown) {
        const opts = f.getOptions();
        const sel = f.getSelected()[0] || '';
        return `<div class="srow"><label>${esc(name)}<small>Dropdown</small></label><select class="ff-ctrl" data-idx="${idx}">${opts.map(o => `<option value="${esc(o)}" ${o === sel ? 'selected' : ''}>${esc(o)}</option>`).join('')}</select></div>`;
      }
      if (f instanceof PDFRadioGroup) {
        const opts = f.getOptions();
        const sel = f.getSelected() || '';
        return `<div class="srow"><label>${esc(name)}<small>Radio Group</small></label><select class="ff-ctrl" data-idx="${idx}"><option value="">(None)</option>${opts.map(o => `<option value="${esc(o)}" ${o === sel ? 'selected' : ''}>${esc(o)}</option>`).join('')}</select></div>`;
      }
      return `<div class="srow"><label>${esc(name)}<small>${esc(f.constructor.name)}</small></label><span style="color:var(--muted);font-size:12px">Read-only</span></div>`;
    }).join('');

    showModal(`
      <h2 id="dialog-title">📝 Fill PDF Form Fields (${fields.length})</h2>
      <div class="ff-list">${rowsHtml}</div>
      <div class="srow" style="margin-top:8px">
        <label for="ff-flatten">Flatten form fields after applying<small>Converts filled form fields into permanent non-editable text.</small></label>
        <input type="checkbox" id="ff-flatten">
      </div>
      <div class="mbtns">
        <button type="button" id="ff-cancel">Cancel</button>
        <button type="button" id="ff-apply" class="primary">Apply to PDF</button>
      </div>
    `, { wide: true });

    setTimeout(() => {
      $('#ff-cancel').onclick = () => closeModal();
      $('#ff-apply').onclick = async () => {
        const flatten = $('#ff-flatten').checked;
        $$('.ff-ctrl').forEach(ctrl => {
          const f = fields[+ctrl.dataset.idx];
          if (!f) return;
          try {
            if (f instanceof PDFTextField) f.setText(ctrl.value);
            else if (f instanceof PDFCheckBox) { if (ctrl.checked) f.check(); else f.uncheck(); }
            else if (f instanceof PDFDropdown && ctrl.value) f.select(ctrl.value);
            else if (f instanceof PDFRadioGroup && ctrl.value) f.select(ctrl.value);
          } catch (e) { /* skip unsupported */ }
        });
        if (flatten) { try { form.flatten(); } catch (e) { /* ignore */ } }
        closeModal();
        toast('Updating form fields…', 15000);
        const newBytes = await doc.save({ useObjectStreams: false });
        await reloadTabBytes(tab, newBytes);
        markDirty(tab, true);
        toast('Form fields updated.', 2200);
      };
    }, 0);
  } catch (e) { toast('Could not read form fields: ' + (e.message || e)); }
}

// =====================================================================
//  DOCUMENT PROPERTIES & METADATA EDITOR (Ctrl+D)
// =====================================================================
async function showPropertiesModal(tab) {
  if (!tab) return;
  try {
    const baseBytes = tab.pdfBytes || await vra.readFile(tab.path);
    const doc = await loadPdfLib(baseBytes);
    const title = doc.getTitle() || '';
    const author = doc.getAuthor() || '';
    const subject = doc.getSubject() || '';
    const keywords = doc.getKeywords() || '';
    const rec = tab.recs[0] || { w: 595.28, h: 841.89 };
    const mmW = Math.round(rec.w / 2.83465), mmH = Math.round(rec.h / 2.83465);
    const sizeKb = (baseBytes.byteLength / 1024).toFixed(1);

    showModal(`
      <h2 id="dialog-title">📄 Document Properties</h2>
      <div class="props-meta">
        <div><strong>File:</strong> ${esc(tab.name)}</div>
        <div><strong>Path:</strong> ${esc(tab.path)}</div>
        <div><strong>Pages:</strong> ${tab.numPages} &nbsp;·&nbsp; <strong>Size:</strong> ${sizeKb} KB &nbsp;·&nbsp; <strong>Page 1:</strong> ${mmW} × ${mmH} mm</div>
      </div>
      <div class="srow"><label>Title</label><input type="text" id="pr-title" value="${esc(title)}" style="width:250px"></div>
      <div class="srow"><label>Author</label><input type="text" id="pr-author" value="${esc(author)}" style="width:250px"></div>
      <div class="srow"><label>Subject</label><input type="text" id="pr-subject" value="${esc(subject)}" style="width:250px"></div>
      <div class="srow"><label>Keywords</label><input type="text" id="pr-keywords" value="${esc(keywords)}" style="width:250px"></div>
      <div class="mbtns">
        <button type="button" id="pr-cancel">Close</button>
        <button type="button" id="pr-save" class="primary">Update Metadata</button>
      </div>
    `);
    setTimeout(() => {
      $('#pr-cancel').onclick = () => closeModal();
      $('#pr-save').onclick = async () => {
        doc.setTitle($('#pr-title').value);
        doc.setAuthor($('#pr-author').value);
        doc.setSubject($('#pr-subject').value);
        doc.setKeywords($('#pr-keywords').value.split(',').map(s => s.trim()).filter(Boolean));
        doc.setProducer('Eazy PDF Editor (Vidyasagar Academy)');
        closeModal();
        const newBytes = await doc.save({ useObjectStreams: false });
        tab.pdfBytes = newBytes;
        markDirty(tab, true);
        toast('Document metadata updated. Save (Ctrl+S) to write to disk.', 2600);
      };
    }, 0);
  } catch (e) { toast('Could not load properties: ' + (e.message || e)); }
}

// =====================================================================
//  EXPORT PAGES AS IMAGES
// =====================================================================
async function exportPagesAsImages(tab) {
  if (!tab) return;
  showModal(`
    <h2 id="dialog-title">🖼️ Export Pages as Images</h2>
    <div class="srow"><label>Format</label><select id="exp-fmt"><option value="png" selected>PNG (Lossless)</option><option value="jpeg">JPEG (Compact)</option></select></div>
    <div class="srow"><label>Resolution</label><select id="exp-scale"><option value="1">Standard (72 DPI)</option><option value="2" selected>High (144 DPI)</option><option value="3">Ultra (216 DPI)</option></select></div>
    <div class="srow"><label>Pages</label><input type="text" id="exp-pages" value="all" placeholder="e.g. all or 1-3, 5" style="width:150px"></div>
    <div class="mbtns">
      <button type="button" id="exp-cancel">Cancel</button>
      <button type="button" id="exp-go" class="primary">Choose Folder &amp; Export</button>
    </div>
  `);
  setTimeout(() => {
    $('#exp-cancel').onclick = () => closeModal();
    $('#exp-go').onclick = async () => {
      const fmt = $('#exp-fmt').value;
      const scale = parseFloat($('#exp-scale').value) || 2;
      const pageRange = $('#exp-pages').value.trim() || 'all';
      closeModal();
      const dir = await vra.pickFolder('Select folder to export page images');
      if (!dir) return;
      const indices = typeof parsePageRange === 'function' ? parsePageRange(pageRange, tab.numPages) : Array.from({ length: tab.numPages }, (_, i) => i);
      const stem = tab.name.replace(/\.pdf$/i, '');
      try {
        for (let k = 0; k < indices.length; k++) {
          const pn = indices[k] + 1;
          toast(`Exporting page ${pn} (${k + 1}/${indices.length})…`, 30000);
          const page = await tab.pdf.getPage(pn);
          const vp = page.getViewport({ scale, rotation: (page.rotate + tab.rotation) % 360 });
          const c = document.createElement('canvas');
          c.width = Math.floor(vp.width); c.height = Math.floor(vp.height);
          const ctx = c.getContext('2d', { alpha: false });
          await page.render({ canvasContext: ctx, viewport: vp, optionalContentConfigPromise: hideEpeLayer(tab.pdf) }).promise;
          const mime = fmt === 'png' ? 'image/png' : 'image/jpeg';
          const blob = await new Promise(r => c.toBlob(r, mime, 0.92));
          const bytes = new Uint8Array(await blob.arrayBuffer());
          const ext = fmt === 'png' ? 'png' : 'jpg';
          await vra.writeFileInDir(dir, `${stem}_page_${String(pn).padStart(3, '0')}.${ext}`, bytes);
          c.width = c.height = 0;
        }
        toast(`Exported ${indices.length} image(s) to ${dir}`, 3500);
      } catch (e) { toast('Export failed: ' + (e.message || e)); }
    };
  }, 0);
}

// =====================================================================
//  AUTO-SCROLL & READ OUT LOUD & STATUS BAR
// =====================================================================
function stopAutoScroll() {
  if (!state.autoScroll.active) return;
  state.autoScroll.active = false;
  cancelAnimationFrame(state.autoScroll.raf);
  state.autoScroll.raf = 0;
  updateStatusBar();
}

function toggleAutoScroll() {
  if (!state.active) return;
  if (state.autoScroll.active) { stopAutoScroll(); toast('Auto-Scroll stopped', 1200); return; }
  state.autoScroll.active = true;
  state.autoScroll.lastTs = performance.now();
  toast('Auto-Scroll active (Up/Down to adjust speed, Esc to stop)', 2500);
  const step = (ts) => {
    if (!state.autoScroll.active || !state.active || !state.active.scroller) { stopAutoScroll(); return; }
    const dt = Math.min(50, ts - state.autoScroll.lastTs);
    state.autoScroll.lastTs = ts;
    const sc = state.active.scroller;
    sc.scrollTop += (state.autoScroll.speed * 0.045) * dt;
    if (sc.scrollTop + sc.clientHeight >= sc.scrollHeight - 1) { stopAutoScroll(); return; }
    state.autoScroll.raf = requestAnimationFrame(step);
  };
  state.autoScroll.raf = requestAnimationFrame(step);
  updateStatusBar();
}

async function readOutLoudCurrentPage() {
  const tab = state.active; if (!tab) return;
  if (!('speechSynthesis' in window)) { toast('Read Out Loud is not available in this environment.'); return; }
  window.speechSynthesis.cancel();
  try {
    const page = await tab.pdf.getPage(tab.page);
    const tc = await page.getTextContent();
    const txt = tc.items.map(i => i.str).join(' ').replace(/\s+/g, ' ').trim();
    if (!txt) { toast('No selectable text found on this page to read aloud.'); return; }
    const utter = new SpeechSynthesisUtterance(txt);
    utter.onend = () => updateStatusBar();
    window.speechSynthesis.speak(utter);
    toast(`Reading Page ${tab.page} aloud… (Use View → Stop Reading to stop)`, 3000);
    updateStatusBar();
  } catch (e) { toast('Could not read page aloud: ' + (e.message || e)); }
}

function stopReadOutLoud() {
  if ('speechSynthesis' in window) window.speechSynthesis.cancel();
  updateStatusBar();
}

const TOOL_HINTS = {
  select: 'Click an edit to select it; drag to move it. Double-click text to change it.',
  hand: 'Drag the page to scroll.',
  text: 'Click on a page where the text box should go.',
  draw: 'Hold the mouse button and draw on the page.',
  whiteout: 'Drag over the area to cover with white.',
  redact: 'Drag over the content to remove permanently when saved.',
  rect: 'Drag on a page to draw a rectangle.',
  ellipse: 'Drag on a page to draw an ellipse.',
  line: 'Drag on a page to draw a line.',
  arrow: 'Drag on a page to draw an arrow.',
  note: 'Click on the page where the sticky note should go.',
  stamp: 'Click on the page to place the stamp.',
  sign: 'Click on the page to place your signature.',
  image: 'Click on the page to place the image.',
};

function updateStatusBar() {
  const sb = $('#statusbar');
  if (!sb) return;
  if (state.presentation) { sb.hidden = true; return; }
  sb.hidden = false;
  const conv = $('#converter-view') && !$('#converter-view').hidden;
  const tab = state.active;
  if (conv) {
    setStatusBase('PDF Creator: add files, then choose Convert to PDF.');
    $('#sb-info').textContent = '';
    return;
  }
  if (!tab) {
    setStatusBase('Ready. Open a PDF with Ctrl+O, or drop files on the window.');
    $('#sb-info').textContent = '';
    return;
  }
  const rec = tab.recs[tab.page - 1];
  const dims = rec ? `${Math.round(rec.w / 2.83465)} × ${Math.round(rec.h / 2.83465)} mm` : '';
  const pct = Math.round((tab.scale || 1) * 100) + '%';
  const toolLbl = TOOL_LABELS[state.tool] || 'Select';
  const extra = state.autoScroll.active ? ` · Auto-Scroll (${state.autoScroll.speed}x)` : '';
  const speaking = ('speechSynthesis' in window && window.speechSynthesis.speaking) ? ' · Reading aloud' : '';
  setStatusBase(`${toolLbl}: ${TOOL_HINTS[state.tool] || TOOL_HINTS.select}${extra}${speaking}`);
  $('#sb-info').textContent = `Page ${tab.page} of ${tab.numPages}${dims ? ' · ' + dims : ''} · ${pct}${tab.dirty ? ' · Unsaved changes' : ''}`;
}
