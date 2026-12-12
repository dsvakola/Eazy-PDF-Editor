// Eazy PDF Editor - unlock and re-lock password-protected PDFs (qpdf compiled to WebAssembly).
// Free software under GPL. Copyright (C) 2026 Vidyasagar Academy.
//
// Why: pdf-lib cannot decrypt. Editing an encrypted PDF with pdf-lib writes still-encrypted
// streams next to new plain ones, which corrupts the file. So every encrypted PDF is unlocked
// here first (with the password the user typed), edited as a normal PDF, and on save the
// original protection (same passwords, same permissions) is copied back with qpdf.
'use strict';
const fs = require('fs');
const path = require('path');

let wasmBinary = null;
let createModule = null;

function load() {
  if (!createModule) {
    const pkgDir = path.dirname(require.resolve('@neslinesli93/qpdf-wasm/package.json'));
    createModule = require('@neslinesli93/qpdf-wasm');
    wasmBinary = fs.readFileSync(path.join(pkgDir, 'dist', 'qpdf.wasm'));
  }
}

// One qpdf run in a fresh WebAssembly instance (qpdf's main() may only run once per instance).
async function runQpdf(args, inputs, outName) {
  load();
  const messages = [];
  const keepLog = console.log, keepErr = console.error;
  // This qpdf build prints through console.log / console.error captured at start-up.
  console.log = (...a) => messages.push(a.join(' '));
  console.error = (...a) => messages.push(a.join(' '));
  let mod;
  try {
    mod = await createModule({ wasmBinary, noInitialRun: true, thisProgram: 'qpdf' });
  } finally {
    console.log = keepLog; console.error = keepErr;
  }
  mod.FS.mkdir('/w');
  for (const [name, bytes] of Object.entries(inputs)) mod.FS.writeFile('/w/' + name, bytes);
  let code;
  const keepExit = process.exitCode;   // the wasm runtime sets process.exitCode on a non-zero exit
  try { code = mod.callMain(args); }
  catch (e) { code = (e && typeof e.status === 'number') ? e.status : -1; if (code === -1) messages.push(String(e && e.message || e)); }
  process.exitCode = keepExit;
  let out = null;
  if (outName) { try { out = mod.FS.readFile('/w/' + outName); } catch (e) { out = null; } }
  return { code, messages, out };
}

// Cheap check: an encrypted PDF always names /Encrypt in a trailer (plain text, never compressed).
function looksEncrypted(buf) {
  return Buffer.from(buf.buffer, buf.byteOffset, buf.byteLength).indexOf('/Encrypt') !== -1;
}

function friendly(messages) {
  const text = messages.join(' ').replace(/[\w.]+:\s*\/w\/\S+:\s*/g, '').trim();
  return text || 'qpdf could not read this file';
}

// Original encrypted bytes + password, kept in the main process only, per open document.
const locks = new Map();
let nextToken = 1;

/**
 * Unlock a PDF.
 * Returns { encrypted:false } for a normal PDF,
 *         { needPassword:true } when the password is missing or wrong,
 *         { encrypted:true, bytes, token } on success,
 *         { error } when the file is damaged beyond what qpdf can repair.
 */
async function unlockPdf(bytes, password) {
  const input = Buffer.from(bytes);
  if (!looksEncrypted(input)) return { encrypted: false };
  const pw = String(password || '');
  const r = await runQpdf(['--password=' + pw, '--decrypt', '/w/in.pdf', '/w/out.pdf'], { 'in.pdf': input }, 'out.pdf');
  // qpdf exit codes: 0 = ok, 3 = ok with warnings (file was repaired), 2 = error
  if ((r.code === 0 || r.code === 3) && r.out && r.out.length) {
    const check = await runQpdf(['--show-encryption', '/w/in.pdf'], { 'in.pdf': input });
    if (check.messages.some(m => /File is not encrypted/i.test(m))) return { encrypted: false };
    const token = 'k' + (nextToken++);
    locks.set(token, { original: input, password: pw });
    return { encrypted: true, bytes: r.out, token };
  }
  if (r.messages.some(m => /invalid password/i.test(m))) return { needPassword: true };
  return { error: 'This protected PDF could not be unlocked: ' + friendly(r.messages) };
}

/** Put the original protection back on edited bytes. Throws if the token is unknown. */
async function relockPdf(token, bytes) {
  const lock = locks.get(token);
  if (!lock) throw new Error('The password protection details of this document are no longer available. Use Save As and Protect PDF.');
  const r = await runQpdf([
    '--copy-encryption=/w/orig.pdf', '--encryption-file-password=' + lock.password,
    '/w/edited.pdf', '/w/out.pdf',
  ], { 'orig.pdf': lock.original, 'edited.pdf': Buffer.from(bytes) }, 'out.pdf');
  if ((r.code === 0 || r.code === 3) && r.out && r.out.length) return Buffer.from(r.out);
  throw new Error('Could not re-apply the password protection: ' + friendly(r.messages));
}

/**
 * Fast Web View: rewrite the file in linearized form (first page and page index first, so a
 * viewer can show page 1 while the rest still downloads). An encrypted file keeps its
 * encryption; `password` is the opening password (empty when only restrictions are set).
 * Returns the new bytes, or null if qpdf could not do it (the caller keeps the original).
 */
async function linearizePdf(bytes, password) {
  const r = await runQpdf(['--password=' + String(password || ''), '--linearize', '/w/in.pdf', '/w/out.pdf'], { 'in.pdf': Buffer.from(bytes) }, 'out.pdf');
  if ((r.code === 0 || r.code === 3) && r.out && r.out.length) return Buffer.from(r.out);
  return null;
}

function forgetLock(token) { locks.delete(token); }
function hasLock(token) { return locks.has(token); }

module.exports = { unlockPdf, relockPdf, linearizePdf, forgetLock, hasLock, looksEncrypted, runQpdf };
