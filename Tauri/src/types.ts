// Eazy PDF Editor - shared data shapes. Copyright (C) 2026 Vidyasagar Academy - GPL-3.0-or-later
import type { PDFDocumentProxy, PageViewport, RenderTask } from 'pdfjs-dist';

export type Point = [number, number];

/** One annotation or edit placed on a page (PDF points, origin bottom-left unless noted). */
export interface Annot {
  id: string;
  type: string;
  p?: number;
  rect?: number[];
  rects?: number[][];
  pt?: number[];
  points?: number[][];
  color?: string;
  textColor?: string;
  fillColor?: string;
  opacity?: number;
  strokeWidth?: number;
  text?: string;
  sub?: string;
  dataUrl?: string;
  label?: string;
  bold?: boolean;
  italic?: boolean;
  fontSize?: number;
  fontFamily?: string;
  shape?: string;
  fromPdf?: boolean;
  w?: number;
  h?: number;
  rotation?: number;
  p1?: number[];
  p2?: number[];
  _preview?: boolean;
  _startVx?: number;
  _startVy?: number;
}

/** Edits per page number (keys are page numbers, also as strings after JSON). */
export type AnnotMap = Record<string, Annot[]>;

export interface PageRec {
  num: number;
  div: HTMLDivElement;
  w: number;
  h: number;
  known: boolean;
  key: string | null;
  rendering: boolean;
  canvas: HTMLCanvasElement | null;
  textDiv: HTMLDivElement | null;
  annotDiv: HTMLDivElement | null;
  noteDiv: HTMLDivElement | null;
  viewport: PageViewport | null;
  token: number;
  textReady: Promise<void> | null;
  wpx?: number;
  hpx?: number;
  task?: RenderTask | null;
  onRendered?: (() => void) | null;
}

export interface SearchState {
  open: boolean;
  query: string;
  counts: number[];
  total: number;
  cur: number;
  curPage: number;
  curK: number;
  scanning: boolean;
  done: boolean;
}

export interface UndoEntry { annots: AnnotMap; pdfBytes: Uint8Array | null }

export interface Tab {
  id: number;
  path: string;
  name: string;
  key: string;
  pdf: PDFDocumentProxy;
  pdfBytes: Uint8Array | null;
  numPages: number;
  fileSize: number;
  isConverted: boolean;
  dirty: boolean;
  initialAnnots: AnnotMap;
  page: number;
  zoomMode: string;
  scale: number;
  rotation: number;
  viewMode: string;
  recs: PageRec[];
  annots: AnnotMap;
  importedNotePages: Set<number>;
  undoStack: UndoEntry[];
  redoStack: UndoEntry[];
  formFields: unknown[];
  search: SearchState | null;
  outline: Awaited<ReturnType<PDFDocumentProxy['getOutline']>> | undefined;
  scroller: HTMLDivElement;
  pagesEl: HTMLDivElement;
  thumbsEl: HTMLDivElement | null;
  outlineEl: HTMLDivElement | null;
  savedScroll: number;
  tops: number[];
  laidOut: boolean;
  lockToken?: string | null;
  signatureOverwriteOk?: boolean;
  sigNames?: string[];
  sigCheckFor?: Uint8Array | null;
  _raf?: number;
  _pan?: { x: number; y: number; sl: number; st: number } | null;
  _flip?: number;
}

export interface Settings {
  leftPane: boolean;
  sideTab: string;
  escClose: boolean;
  rememberLast: boolean;
  theme: string;
  viewMode: string;
}

export interface EditorOpts {
  color: string;
  textColor: string;
  fillColor: string;
  fontFamily: string;
  fontSize: number;
  bold: boolean;
  italic: boolean;
  strokeWidth: number;
  opacity: number;
  whiteoutKind: string;
  shapeKind: string;
}

export interface SelectedAnnot { tab: Tab; pageNum: number; id: string }
export interface PendingStamp { shape: string; label: string; color: string; sub?: string; dataUrl?: string }
export interface Signature { dataUrl: string; name?: string; [k: string]: unknown }
export interface CtxPlace { tab: Tab; rec: PageRec; vx: number; vy: number; t: number }

export interface AppState {
  tabs: Tab[];
  active: Tab | null;
  nextId: number;
  settings: Settings;
  recent: string[];
  lastPages: Record<string, number>;
  annots: Record<string, AnnotMap>;
  signatures: Signature[];
  presentation: boolean;
  noteMode: boolean;
  textMode: boolean;
  drawMode: boolean;
  whiteoutMode: boolean;
  tool: string;
  selectedAnnot: SelectedAnnot | null;
  pendingStamp: PendingStamp | null;
  pendingImage: string | null;
  pendingSignature: string | null;
  clipboardAnnot: Annot | null;
  editorOpts: EditorOpts;
  autoScroll: { active: boolean; speed: number; raf: number; lastTs: number };
  presBackup: { viewMode: string; zoomMode: string; scale: number } | null;
  ctxPlace?: CtxPlace | null;
  zoomModeNeedsRefit?: boolean;
}
