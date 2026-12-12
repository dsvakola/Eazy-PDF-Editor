// Eazy PDF Editor - qpdf (WebAssembly) in a background worker, so the window never freezes.
// Copyright (C) 2026 Vidyasagar Academy - GPL-3.0-or-later
//
// pdf-lib cannot decrypt. Every encrypted PDF is unlocked here first with the password the
// user typed, edited as a normal PDF, and on save the original protection (same passwords,
// same permissions) is copied back. The original bytes and the password stay in this worker.
import createModule from '@neslinesli93/qpdf-wasm';
import wasmUrl from '@neslinesli93/qpdf-wasm/dist/qpdf.wasm?url';

interface Run { code: number; messages: string[]; out: Uint8Array | null }
interface QpdfMod {
  callMain(args: string[]): number;
  FS: { mkdir(p: string): void; writeFile(p: string, d: Uint8Array): void; readFile(p: string): Uint8Array };
}
type Factory = (opts: Record<string, unknown>) => Promise<QpdfMod>;

let wasmBinary: Promise<ArrayBuffer> | null = null;
function wasm(): Promise<ArrayBuffer> {
  if (!wasmBinary) wasmBinary = fetch(wasmUrl).then((r) => { if (!r.ok) throw new Error('qpdf.wasm is missing'); return r.arrayBuffer(); });
  return wasmBinary;
}

// One qpdf run in a fresh instance (qpdf's main() may only run once per instance).
async function runQpdf(args: string[], inputs: Record<string, Uint8Array>, outName?: string): Promise<Run> {
  const messages: string[] = [];
  const binary = await wasm();
  // This qpdf build binds console.log / console.error while it starts, so capture them then.
  const keepLog = console.log, keepErr = console.error;
  console.log = (...a: unknown[]) => { messages.push(a.join(' ')); };
  console.error = (...a: unknown[]) => { messages.push(a.join(' ')); };
  let mod: QpdfMod;
  try {
    mod = await (createModule as unknown as Factory)({
      wasmBinary: binary, locateFile: () => wasmUrl, noInitialRun: true, thisProgram: 'qpdf',
      print: (t: string) => messages.push(t), printErr: (t: string) => messages.push(t),
    });
  } finally {
    console.log = keepLog; console.error = keepErr;
  }
  mod.FS.mkdir('/w');
  for (const [name, bytes] of Object.entries(inputs)) mod.FS.writeFile('/w/' + name, bytes);
  let code: number;
  try { code = mod.callMain(args); }
  catch (e) {
    const st = (e as { status?: unknown }).status;
    code = typeof st === 'number' ? st : -1;
    if (code === -1) messages.push(String((e as Error).message || e));
  }
  let out: Uint8Array | null = null;
  if (outName) { try { out = mod.FS.readFile('/w/' + outName); } catch { out = null; } }
  return { code, messages, out };
}

const ok = (r: Run): r is Run & { out: Uint8Array } => (r.code === 0 || r.code === 3) && !!r.out && r.out.length > 0;

// An encrypted PDF always names /Encrypt in a trailer (plain text, never compressed).
function looksEncrypted(b: Uint8Array): boolean {
  const needle = [0x2f, 0x45, 0x6e, 0x63, 0x72, 0x79, 0x70, 0x74]; // "/Encrypt"
  outer: for (let i = 0; i + needle.length <= b.length; i++) {
    for (let j = 0; j < needle.length; j++) if (b[i + j] !== needle[j]) continue outer;
    return true;
  }
  return false;
}

function friendly(messages: string[]): string {
  const text = messages.join(' ').replace(/[\w.]+:\s*\/w\/\S+:\s*/g, '').trim();
  return text || 'qpdf could not read this file';
}

const locks = new Map<string, { original: Uint8Array; password: string }>();
let nextToken = 1;

function randomPassword(): string {
  const a = new Uint8Array(16); crypto.getRandomValues(a);
  return Array.from(a, (x) => x.toString(16).padStart(2, '0')).join('');
}

const handlers: Record<string, (m: any) => Promise<unknown>> = {
  async unlock({ bytes, password }: { bytes: Uint8Array; password: string }) {
    if (!looksEncrypted(bytes)) return { encrypted: false };
    const pw = String(password || '');
    const r = await runQpdf(['--password=' + pw, '--decrypt', '/w/in.pdf', '/w/out.pdf'], { 'in.pdf': bytes }, 'out.pdf');
    if (ok(r)) {
      const check = await runQpdf(['--show-encryption', '/w/in.pdf'], { 'in.pdf': bytes });
      if (check.messages.some((m) => /File is not encrypted/i.test(m))) return { encrypted: false };
      const token = 'k' + (nextToken++);
      locks.set(token, { original: bytes, password: pw });
      return { encrypted: true, bytes: r.out, token };
    }
    if (r.messages.some((m) => /invalid password/i.test(m))) return { needPassword: true };
    return { error: 'This protected PDF could not be unlocked: ' + friendly(r.messages) };
  },
  async relock({ token, bytes }: { token: string; bytes: Uint8Array }) {
    const lock = locks.get(token);
    if (!lock) throw new Error('The password protection details of this document are no longer available. Use Save As and Protect PDF.');
    const r = await runQpdf(['--copy-encryption=/w/orig.pdf', '--encryption-file-password=' + lock.password, '/w/edited.pdf', '/w/out.pdf'],
      { 'orig.pdf': lock.original, 'edited.pdf': bytes }, 'out.pdf');
    if (ok(r)) return r.out;
    throw new Error('Could not re-apply the password protection: ' + friendly(r.messages));
  },
  async forget({ token }: { token: string }) { locks.delete(token); return null; },
  async linearize({ bytes, password }: { bytes: Uint8Array; password: string }) {
    const r = await runQpdf(['--password=' + String(password || ''), '--linearize', '/w/in.pdf', '/w/out.pdf'], { 'in.pdf': bytes }, 'out.pdf');
    return ok(r) ? r.out : null;
  },
  // AES-256 (PDF 2.0 / Acrobat X and later). The owner password is random: nobody can lift the locks.
  async protect({ bytes, opts }: { bytes: Uint8Array; opts: { userPassword?: string; lockPrinting?: boolean; lockCopying?: boolean; lockModifying?: boolean } }) {
    const args = ['--encrypt', opts.userPassword || '', randomPassword(), '256'];
    if (opts.lockPrinting) args.push('--print=none');
    if (opts.lockCopying) args.push('--extract=n');
    if (opts.lockModifying) args.push('--modify=none');
    args.push('--', '/w/in.pdf', '/w/out.pdf');
    const r = await runQpdf(args, { 'in.pdf': bytes }, 'out.pdf');
    if (ok(r)) return r.out;
    throw new Error('Could not protect the PDF: ' + friendly(r.messages));
  },
};

// Requests run one after another (the console capture above must not overlap).
let queue: Promise<void> = Promise.resolve();
self.onmessage = (ev: MessageEvent<{ id: number; op: string; [k: string]: unknown }>) => {
  queue = queue.then(() => handle(ev)).catch(() => {});
};

async function handle(ev: MessageEvent<{ id: number; op: string; [k: string]: unknown }>): Promise<void> {
  const { id, op } = ev.data;
  try {
    const h = handlers[op];
    if (!h) throw new Error('Unknown request');
    const result = await h(ev.data);
    const transfer = result instanceof Uint8Array ? [result.buffer as ArrayBuffer]
      : (result && typeof result === 'object' && (result as { bytes?: unknown }).bytes instanceof Uint8Array ? [((result as { bytes: Uint8Array }).bytes.buffer as ArrayBuffer)] : []);
    (self as unknown as Worker).postMessage({ id, result }, transfer);
  } catch (e) {
    (self as unknown as Worker).postMessage({ id, error: String((e as Error).message || e) });
  }
}
