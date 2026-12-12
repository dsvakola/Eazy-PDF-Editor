import * as vra from './api';
import { $, $$, baseName, hideMenu, openFile, renderRecent, saveRecent, showMenu, state, toast } from './core';
import { copySelectedAnnot, cutSelectedAnnot, deleteSelectedAnnot, exportPagesAsImages, getSelectedAnnotObj, insertImageTool, pasteClipboardAnnot, readOutLoudCurrentPage, redoEdit, setEditorTool, showCropModal, showFormFillerModal, showHeaderFooterModal, showPageOrganizer, showPropertiesModal, showSignatureModal, showStampPicker, showWatermarkModal, stopReadOutLoud, toggleAutoScroll, undoEdit } from './editor';
import { pickFiles } from './ui';
import { addFilesToConverter, setAppMode } from './converter';
import { addMarkup, cycleTheme, deleteActivePage, enterPresentation, exitPresentation, insertBlankPage, openSearch, printDocument, saveDocument, saveDocumentAs, searchNext, showAbout, showPrinterFolder, showProtect, showSettings, togglePane } from './features';
import { rotate, setViewMode, setZoom, setZoomMode, zoomStep } from './viewer';
// Eazy PDF Editor — Desktop Menu Bar Manager
// Copyright (C) 2026 Vidyasagar Academy — GPL-3.0-or-later

let activeMenu: Element | null = null;

function updateMenuStates() {
  const convView = $('#converter-view');
  const inEditor = !convView || convView.hidden;
  const tab = state.active;
  const hasDoc = !!(tab && inEditor);
  const canUndo = hasDoc && !!(tab.undoStack && tab.undoStack.length);
  const canRedo = hasDoc && !!(tab.redoStack && tab.redoStack.length);
  const hasSelText = hasDoc && !!(window.getSelection()?.toString()?.trim());
  const hasSelObj = hasDoc && typeof getSelectedAnnotObj === 'function' && !!getSelectedAnnotObj();
  const hasForms = hasDoc && !!(tab.formFields && tab.formFields.length);
  const hasAnnots = hasDoc && Object.values(tab.annots || {}).some(l => l && l.length);
  const canSave = hasDoc && (tab.dirty || hasAnnots || tab.isConverted);
  const canPaste = hasDoc && !!state.clipboardAnnot;
  const isSpeaking = ('speechSynthesis' in window && window.speechSynthesis.speaking);
  const hasRecent = !!(state.recent && state.recent.length);

  const rules = {
    // File
    'ma-open': true,
    'ma-open-converter': true,
    'ma-recent': hasRecent,
    'ma-clear-recent': hasRecent,
    'ma-save': canSave,
    'ma-save-as': hasDoc,
    'ma-save-flat': hasDoc,
    'ma-protect': hasDoc,
    'ma-export-imgs': hasDoc,
    'ma-properties': hasDoc,
    'ma-print': hasDoc,
    'ma-printer-folder': true,
    'ma-exit': true,

    // Edit
    'ma-undo': canUndo,
    'ma-redo': canRedo,
    'ma-cut-sel': hasSelObj,
    'ma-copy': hasSelText || hasSelObj,
    'ma-paste-sel': canPaste,
    'ma-delete-sel': hasSelObj,
    'ma-find': hasDoc,
    'ma-find-next': hasDoc && !!(tab.search && tab.search.total > 0),
    'ma-goto': hasDoc,

    // View
    'ma-mode-viewer': true,
    'ma-mode-converter': true,
    'ma-view-continuous': hasDoc,
    'ma-view-single': hasDoc,
    'ma-view-facing': hasDoc,
    'ma-tool-hand': hasDoc,
    'ma-autoscroll': hasDoc,
    'ma-read-aloud': hasDoc && !isSpeaking,
    'ma-read-stop': isSpeaking,
    'ma-fit-width': hasDoc,
    'ma-fit-page': hasDoc,
    'ma-actual-size': hasDoc,
    'ma-zoom-in': hasDoc,
    'ma-zoom-out': hasDoc,
    'ma-rotate-cw': hasDoc,
    'ma-rotate-ccw': hasDoc,
    'ma-sidebar': inEditor,
    'ma-fullscreen': hasDoc,
    'ma-theme-cycle': true,

    // Tools
    'ma-tool-select': hasDoc,
    'ma-tool-text': hasDoc,
    'ma-tool-draw': hasDoc,
    'ma-tool-whiteout': hasDoc,
    'ma-tool-shape': hasDoc,
    'ma-tool-stamp': hasDoc,
    'ma-tool-sign': hasDoc,
    'ma-tool-image': hasDoc,
    'ma-tool-note': hasDoc,
    'ma-tool-highlight': hasSelText,
    'ma-tool-underline': hasSelText,
    'ma-tool-strike': hasSelText,
    'ma-tool-organize': hasDoc,
    'ma-tool-add-page': hasDoc,
    'ma-tool-crop': hasDoc,
    'ma-tool-del-page': hasDoc && tab.numPages > 1,
    'ma-tool-watermark': hasDoc,
    'ma-tool-hf': hasDoc,
    'ma-tool-forms': hasForms,
    'ma-tool-protect': hasDoc,
    'ma-tool-convert': true,
    'ma-settings': true,
  };

  for (const [id, enabled] of Object.entries(rules)) {
    const el = $('#' + id);
    if (!el) continue;
    el.classList.toggle('disabled', !enabled);
    el.setAttribute('aria-disabled', String(enabled ? 'false' : 'true'));
  }
}

export function initMenuBar() {
  const menuBar = $('#menubar');
  if (!menuBar) return;

  const items = $$('.menu-item', menuBar);

  function closeAllMenus() {
    if ($('#menu').dataset.sub === '1') { hideMenu(); $('#menu').dataset.sub = ''; }
    items.forEach(it => it.classList.remove('open'));
    activeMenu = null;
  }

  items.forEach(item => {
    item.addEventListener('click', (e) => {
      e.stopPropagation();
      const isOpen = item.classList.contains('open');
      closeAllMenus();
      if (!isOpen) {
        updateMenuStates();
        item.classList.add('open');
        activeMenu = item;
      }
    });

    item.addEventListener('mouseenter', () => {
      if (activeMenu && activeMenu !== item) {
        closeAllMenus();
        updateMenuStates();
        item.classList.add('open');
        activeMenu = item;
      }
    });
  });

  document.addEventListener('click', (e) => {
    if (!(e.target as Element).closest<HTMLElement>('#menubar')) {
      closeAllMenus();
    }
  });

  function onAction(id: string, fn: () => unknown) {
    const el = $('#' + id);
    if (!el) return;
    el.addEventListener('click', (e) => {
      e.stopPropagation();
      if (el.classList.contains('disabled')) return;
      closeAllMenus();
      fn();
    });
  }

  // File menu
  onAction('ma-open', () => pickFiles());
  onAction('ma-open-converter', async () => {
    setAppMode('converter');
    const f = await vra.openConverterDialog();
    if (f && f.length) addFilesToConverter(f);
  });
  // Recent Files opens beside its menu item as soon as the mouse is over it (no click needed).
  const recentEl = $('#ma-recent'), subMenu = $('#menu');
  let subTimer: ReturnType<typeof setTimeout> | undefined;
  const openRecent = () => {
    if (!recentEl || recentEl.classList.contains('disabled')) return;
    clearTimeout(subTimer);
    showMenu(recentEl, state.recent.map(p => ({ label: baseName(p), sub: p, action: () => openFile(p) })));
    const r = recentEl.getBoundingClientRect();
    subMenu.style.left = Math.max(8, Math.min(r.right - 2, window.innerWidth - subMenu.offsetWidth - 8)) + 'px';
    subMenu.style.top = Math.max(8, Math.min(r.top - 4, window.innerHeight - subMenu.offsetHeight - 8)) + 'px';
    subMenu.dataset.sub = '1';
  };
  const closeRecentSoon = () => {
    clearTimeout(subTimer);
    subTimer = setTimeout(() => { if (subMenu.dataset.sub === '1') { hideMenu(); subMenu.dataset.sub = ''; } }, 250);
  };
  if (recentEl) {
    recentEl.addEventListener('mouseenter', openRecent);
    recentEl.addEventListener('mouseleave', closeRecentSoon);
    subMenu.addEventListener('mouseenter', () => clearTimeout(subTimer));
    subMenu.addEventListener('mouseleave', closeRecentSoon);
  }
  onAction('ma-recent', openRecent);
  onAction('ma-clear-recent', () => { state.recent = []; saveRecent(); renderRecent(); toast('Recent files list cleared', 1800); });
  onAction('ma-printer-folder', () => showPrinterFolder());
  onAction('ma-save', () => saveDocument());
  onAction('ma-save-as', () => saveDocumentAs(false));
  onAction('ma-save-flat', () => saveDocumentAs(true));
  onAction('ma-protect', () => showProtect());
  onAction('ma-export-imgs', () => { if (state.active) exportPagesAsImages(state.active); });
  onAction('ma-properties', () => { if (state.active) showPropertiesModal(state.active); });
  onAction('ma-print', () => printDocument());
  onAction('ma-exit', () => vra.closeApp());

  // Edit menu
  onAction('ma-undo', () => undoEdit());
  onAction('ma-redo', () => redoEdit());
  onAction('ma-cut-sel', () => { if (typeof cutSelectedAnnot === 'function') cutSelectedAnnot(); });
  onAction('ma-copy', () => {
    const sel = window.getSelection()?.toString();
    if (sel) {
      navigator.clipboard.writeText(sel);
      toast('Text copied to clipboard', 1200);
    } else if (typeof copySelectedAnnot === 'function' && getSelectedAnnotObj()) {
      copySelectedAnnot();
    } else {
      toast('Select text or an object in the PDF first to copy.');
    }
  });
  onAction('ma-paste-sel', () => { if (typeof pasteClipboardAnnot === 'function') pasteClipboardAnnot(); });
  onAction('ma-delete-sel', () => deleteSelectedAnnot());
  onAction('ma-find', () => openSearch());
  onAction('ma-find-next', () => searchNext(1));
  onAction('ma-goto', () => {
    if (state.active) $<HTMLInputElement>('#page-input').focus();
  });

  // View menu
  onAction('ma-mode-viewer', () => setAppMode('viewer'));
  onAction('ma-mode-converter', () => setAppMode('converter'));
  onAction('ma-view-continuous', () => { if (state.active) setViewMode(state.active, 'continuous'); });
  onAction('ma-view-single', () => { if (state.active) setViewMode(state.active, 'single'); });
  onAction('ma-view-facing', () => { if (state.active) setViewMode(state.active, 'facing'); });
  onAction('ma-tool-hand', () => setEditorTool(state.tool === 'hand' ? 'select' : 'hand'));
  onAction('ma-autoscroll', () => toggleAutoScroll());
  onAction('ma-read-aloud', () => readOutLoudCurrentPage());
  onAction('ma-read-stop', () => stopReadOutLoud());
  onAction('ma-fit-width', () => { if (state.active) setZoomMode(state.active, 'fit-width'); });
  onAction('ma-fit-page', () => { if (state.active) setZoomMode(state.active, 'fit-page'); });
  onAction('ma-actual-size', () => { if (state.active) setZoom(state.active, 1); });
  onAction('ma-zoom-in', () => { if (state.active) zoomStep(state.active, 1); });
  onAction('ma-zoom-out', () => { if (state.active) zoomStep(state.active, -1); });
  onAction('ma-rotate-cw', () => { if (state.active) rotate(state.active, 90); });
  onAction('ma-rotate-ccw', () => { if (state.active) rotate(state.active, -90); });
  onAction('ma-sidebar', () => togglePane());
  onAction('ma-fullscreen', () => { state.presentation ? exitPresentation() : enterPresentation(); });
  onAction('ma-theme-cycle', () => cycleTheme());

  // Tools menu
  onAction('ma-tool-select', () => setEditorTool('select'));
  onAction('ma-tool-text', () => setEditorTool(state.tool === 'text' ? 'select' : 'text'));
  onAction('ma-tool-draw', () => setEditorTool(state.tool === 'draw' ? 'select' : 'draw'));
  onAction('ma-tool-whiteout', () => setEditorTool(state.tool === 'whiteout' ? 'select' : 'whiteout'));
  onAction('ma-tool-shape', () => setEditorTool('shape'));
  onAction('ma-tool-stamp', () => showStampPicker());
  onAction('ma-tool-sign', () => showSignatureModal());
  onAction('ma-tool-image', () => insertImageTool());
  onAction('ma-tool-note', () => setEditorTool(state.tool === 'note' ? 'select' : 'note'));
  onAction('ma-tool-highlight', () => addMarkup('highlight', '#ffe14d'));
  onAction('ma-tool-underline', () => addMarkup('underline', '#d62828'));
  onAction('ma-tool-strike', () => addMarkup('strike', '#d62828'));
  onAction('ma-tool-organize', () => { if (state.active) showPageOrganizer(state.active); });
  onAction('ma-tool-add-page', () => { if (state.active) insertBlankPage(state.active); });
  onAction('ma-tool-crop', () => { if (state.active) showCropModal(state.active); });
  onAction('ma-tool-del-page', () => { if (state.active) deleteActivePage(state.active); });
  onAction('ma-tool-watermark', () => { if (state.active) showWatermarkModal(state.active); });
  onAction('ma-tool-hf', () => { if (state.active) showHeaderFooterModal(state.active); });
  onAction('ma-tool-forms', () => { if (state.active) showFormFillerModal(state.active); });
  onAction('ma-tool-protect', () => showProtect());
  onAction('ma-tool-convert', () => setAppMode('converter'));
  onAction('ma-settings', () => showSettings());

  // Help menu
  onAction('ma-shortcuts', () => showAbout());
  onAction('ma-privacy', () => vra.openExternal('https://github.com/dsvakola/Eazy-PDF-Editor/blob/main/privacy-policy.md'));
  onAction('ma-website', () => vra.openExternal('https://vsa.edu.in/software/'));
  onAction('ma-about', () => showAbout());
}
