// Eazy PDF Editor - talks to the qpdf worker. Copyright (C) 2026 Vidyasagar Academy - GPL-3.0-or-later
import QpdfWorker from './qpdf.worker.ts?worker';

export interface UnlockResult { encrypted?: boolean; bytes?: Uint8Array; token?: string; needPassword?: boolean; error?: string }

let worker: Worker | null = null;
let nextId = 1;
const pending = new Map<number, { resolve: (v: any) => void; reject: (e: Error) => void }>();

function getWorker(): Worker {
  if (!worker) {
    worker = new QpdfWorker();
    worker.onmessage = (ev: MessageEvent<{ id: number; result?: unknown; error?: string }>) => {
      const p = pending.get(ev.data.id);
      if (!p) return;
      pending.delete(ev.data.id);
      if (ev.data.error !== undefined) p.reject(new Error(ev.data.error)); else p.resolve(ev.data.result);
    };
    worker.onerror = (ev) => {
      const err = new Error('The PDF security engine stopped: ' + (ev.message || 'unknown error'));
      pending.forEach((p) => p.reject(err)); pending.clear();
    };
  }
  return worker;
}

function request<T>(op: string, data: Record<string, unknown>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const id = nextId++;
    pending.set(id, { resolve, reject });
    // A copy is sent, so the caller's bytes stay usable.
    getWorker().postMessage({ id, op, ...data });
  });
}

export const unlock = (bytes: Uint8Array, password: string) => request<UnlockResult>('unlock', { bytes, password });
export const relock = (token: string, bytes: Uint8Array) => request<Uint8Array>('relock', { token, bytes });
export const forget = (token: string) => { request('forget', { token }).catch(() => {}); };
export const linearize = (bytes: Uint8Array, password: string) => request<Uint8Array | null>('linearize', { bytes, password });
export const protect = (bytes: Uint8Array, opts: { userPassword?: string; lockPrinting?: boolean; lockCopying?: boolean; lockModifying?: boolean }) => request<Uint8Array>('protect', { bytes, opts });
