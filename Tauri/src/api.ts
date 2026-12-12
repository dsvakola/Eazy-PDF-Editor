// Eazy PDF Editor - the one bridge between the window and the Rust side.
// Copyright (C) 2026 Vidyasagar Academy - GPL-3.0-or-later
//
// Every call to Rust goes through this file. The function names are the same as in the
// earlier version, so the rest of the window code did not have to change.
// PDF bytes always travel as raw binary, never as JSON number lists.
import { Channel, invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { getCurrentWebview } from '@tauri-apps/api/webview';
import * as qpdf from './qpdf-client';

export type StoreName = 'settings' | 'recent' | 'lastpages' | 'annots' | 'signatures' | 'window' | 'printer';

export interface FileInfo { exists: boolean; size?: number; mtime?: number }

export interface ConvertOptions {
  excelSheets?: 'all' | 'first';
  excelGridlines?: boolean;
  excelFit?: 'fit-width' | 'fit-page' | 'actual';
}

export interface ProtectOptions {
  userPassword?: string;
  lockPrinting?: boolean;
  lockCopying?: boolean;
  lockModifying?: boolean;
  fastWebView?: boolean;
}

export type UnlockResult = qpdf.UnlockResult;

/** Plain message text from a Rust error (Rust sends a user-readable string). */
function messageOf(e: unknown): string {
  if (typeof e === 'string') return e;
  if (e instanceof Error) return e.message;
  if (e && typeof e === 'object' && 'message' in e) return String((e as { message: unknown }).message);
  return String(e);
}

async function call<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  try { return await invoke<T>(cmd, args); }
  catch (e) { throw new Error(messageOf(e)); }
}

/** Sends bytes as the raw request body; small text arguments go in headers (URI-encoded). */
async function callWithBytes<T>(cmd: string, bytes: Uint8Array, headers: Record<string, string>): Promise<T> {
  const h: Record<string, string> = {};
  for (const [k, v] of Object.entries(headers)) h[k] = encodeURIComponent(v);
  try { return await invoke<T>(cmd, bytes, { headers: h }); }
  catch (e) { throw new Error(messageOf(e)); }
}

const asBytes = (b: ArrayBuffer | Uint8Array): Uint8Array => (b instanceof Uint8Array ? b : new Uint8Array(b));

// ---------- files and dialogs ----------
export const initialFiles = (): Promise<string[]> => call('initial_files');
export const openDialog = (): Promise<string[]> => call('open_dialog');
export const openConverterDialog = (): Promise<string[]> => call('open_converter_dialog');
export const openImageDialog = (): Promise<string[]> => call('open_image_dialog');
export const pickFolder = (title?: string): Promise<string | null> => call('pick_folder', { title: title ?? null });
export const printerFolder = (): Promise<string> => call('printer_folder');
export const printerChooseFolder = (): Promise<string | null> => call('printer_choose_folder');

export async function readFile(p: string): Promise<Uint8Array> {
  return asBytes(await call<ArrayBuffer>('read_file', { path: p }));
}
export const fileInfo = (p: string): Promise<FileInfo> => call('file_info', { path: p });

export const saveCopy = (name: string, bytes: Uint8Array, title?: string): Promise<string | null> =>
  callWithBytes('save_copy', bytes, { 'x-name': name, 'x-title': title || 'Save PDF' });
export const saveDirect = (targetPath: string, bytes: Uint8Array): Promise<string | null> =>
  callWithBytes('save_direct', bytes, { 'x-path': targetPath });
export const writeFileInDir = (dirPath: string, fileName: string, bytes: Uint8Array): Promise<string> =>
  callWithBytes('write_file_in_dir', bytes, { 'x-dir': dirPath, 'x-name': fileName });

// ---------- converting documents (see convert.ts for the whole flow) ----------
export interface ConvertProgress { percent: number; message: string }
export type ConvertAction = 'pause' | 'resume' | 'cancel' | 'end';

function progressChannel(onProgress: (p: ConvertProgress) => void): Channel<ConvertProgress> {
  const ch = new Channel<ConvertProgress>();
  ch.onmessage = onProgress;
  return ch;
}
/** Can Microsoft Office convert files with this extension on this computer? */
export const officeAvailable = (ext: string): Promise<boolean> => call('office_available', { ext });
/** Word, Excel or PowerPoint file to PDF with Microsoft Office. */
export async function convertOffice(p: string, opts: ConvertOptions, job: number, onProgress: (p: ConvertProgress) => void): Promise<Uint8Array> {
  return asBytes(await call<ArrayBuffer>('convert_office', { path: p, options: opts, job, onProgress: progressChannel(onProgress) }));
}
/** A complete HTML page to PDF (A4, 15 mm margins), printed offline in a hidden window. */
export async function htmlToPdf(html: string, landscape: boolean, job: number, onProgress: (p: ConvertProgress) => void): Promise<Uint8Array> {
  return asBytes(await call<ArrayBuffer>('html_to_pdf', { html, landscape, job, onProgress: progressChannel(onProgress) }));
}
export const convertControl = (job: number, action: ConvertAction): Promise<void> => call('convert_control', { job, action });

// ---------- password protection, Fast Web View (qpdf, in a background worker) ----------
export const unlockPdf = (bytes: Uint8Array, password: string): Promise<UnlockResult> => qpdf.unlock(bytes, password);
export const relockPdf = (token: string, bytes: Uint8Array): Promise<Uint8Array> => qpdf.relock(token, bytes);
export const forgetLock = (token: string): void => { qpdf.forget(token); };
export const linearizePdf = (bytes: Uint8Array): Promise<Uint8Array | null> => qpdf.linearize(bytes, '');

/** Encrypts with AES-256 (qpdf), optionally linearizes, then asks where to save. */
export async function protectAndSave(name: string, bytes: Uint8Array, opts: ProtectOptions): Promise<string | null> {
  let out = await qpdf.protect(bytes, opts);
  if (opts.fastWebView) {
    const lin = await qpdf.linearize(out, opts.userPassword || '').catch(() => null);
    if (lin) out = lin;
  }
  return saveCopy(name, out, 'Save protected PDF');
}

// ---------- settings store ----------
export const storeGet = <T = any>(name: StoreName): Promise<T> => call('store_get', { name });
export function storeSet(name: StoreName, data: unknown): void {
  call('store_set', { name, data }).catch((e) => console.error('settings not saved', e));
}

// ---------- window ----------
const appWindow = getCurrentWindow();
let allowClose = false;
const closeHandlers: Array<() => void> = [];

export function print(): Promise<{ ok: boolean }> { window.print(); return Promise.resolve({ ok: true }); }
export function setFullscreen(on: boolean): void { appWindow.setFullscreen(!!on).catch(() => {}); }
export function setTitle(t: string): void { appWindow.setTitle(String(t).slice(0, 300)).catch(() => {}); }
/** Same as clicking the window's close button: the page asks about unsaved changes first. */
export function closeApp(): void { closeHandlers.forEach((cb) => cb()); }
/** Unsaved changes were handled: really close (window size is remembered by Rust). */
export function confirmAppClose(): void { allowClose = true; call('confirm_app_close').catch(() => {}); }
export function onRequestAppClose(cb: () => void): void {
  closeHandlers.push(cb);
  if (closeHandlers.length === 1) {
    appWindow.onCloseRequested((e) => { if (!allowClose) { e.preventDefault(); closeHandlers.forEach((h) => h()); } }).catch(() => {});
  }
}

// ---------- outside the app ----------
export function showInFolder(p: string): void { call('show_in_folder', { path: p }).catch(() => {}); }
export function openDefaultApps(): void { call('open_default_apps').catch(() => {}); }
export function openExternal(u: string): void { call('open_external', { url: u }).catch(() => {}); }
export const version = (): Promise<string> => call('app_version');

// ---------- files coming from outside (Explorer double-click, second start, drag and drop) ----------
export function onOpenFiles(cb: (files: string[]) => void): void {
  listen<string[]>('open-files', (e) => cb(e.payload)).catch(() => {});
}

export interface DropInfo { paths: string[]; x: number; y: number }
export interface DragHandlers {
  enter?: (count: number) => void;
  leave?: () => void;
  drop: (info: DropInfo) => void;
}
/**
 * Files dragged from Explorer. Rust approves the dropped paths before this is called.
 * x / y are CSS pixels inside the window, so the page can tell which area received the drop.
 */
export function onFileDrag(h: DragHandlers): void {
  getCurrentWebview().onDragDropEvent((e) => {
    const p = e.payload;
    if (p.type === 'enter') h.enter?.(p.paths.length);
    else if (p.type === 'leave') h.leave?.();
  }).catch(() => {});
  listen<DropInfo>('files-dropped', (e) => {
    const dpr = window.devicePixelRatio || 1;
    h.drop({ paths: e.payload.paths, x: e.payload.x / dpr, y: e.payload.y / dpr });
  }).catch(() => {});
}
