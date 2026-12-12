// Eazy PDF Editor - converting documents to PDF, with a progress panel, Pause and Cancel.
// Copyright (C) 2026 Vidyasagar Academy - GPL-3.0-or-later
//
// Word, Excel and PowerPoint files go to Microsoft Office when it is installed (Rust drives it).
// Everything else, and new-format Office files on a computer without Office, becomes an HTML
// page here (convert-html.ts, loaded on first use) that Rust prints to PDF offline.
import * as vra from './api';
import { $, baseName, errMsg, statusMsg } from './core';

export const CANCELLED = 'Conversion cancelled.';
const OFFICE_EXTS = ['docx', 'doc', 'dotx', 'dot', 'rtf', 'docm', 'xlsx', 'xls', 'xlsm', 'xlsb', 'pptx', 'ppt', 'ppsx', 'pps', 'pptm'];
/** Office formats the built-in converter can also read (used when Office fails on one). */
const BUILT_IN_READS = ['docx', 'dotx', 'xlsx', 'xls', 'xlsm', 'xlsb', 'pptx', 'ppsx'];

export const isCancelled = (e: unknown): boolean => errMsg(e) === CANCELLED;

let jobSeed = (Date.now() % 1_000_000) * 1000;

/**
 * One conversion run (one or more files) shown in the progress panel.
 * Pause takes effect at the next safe point; Cancel stops the current file at once
 * (a hidden Office started for it is closed) and skips the rest.
 */
export class ConvertJob {
  readonly id = (jobSeed++) % 2_000_000_000;
  paused = false;
  cancelled = false;
  private index = 0;
  private pct = 0;
  private name = '';
  private resumeWaiters: Array<() => void> = [];

  constructor(private readonly total: number) {
    const box = $('#conv-job');
    $('#cj-pause').onclick = () => { this.paused ? this.resume() : this.pause(); };
    $('#cj-cancel').onclick = () => { this.cancel(); };
    $<HTMLButtonElement>('#cj-pause').disabled = false;
    $<HTMLButtonElement>('#cj-cancel').disabled = false;
    $('#cj-pause').textContent = 'Pause';
    this.show(0, 'Preparing…');
    box.hidden = false;
  }

  setFile(index: number, name: string) {
    this.index = index;
    this.name = name;
    this.show(0, 'Preparing…');
  }

  progress(p: vra.ConvertProgress) {
    if (!this.cancelled) this.show(p.percent, p.message);
  }

  private show(pct: number, message: string) {
    this.pct = pct;
    const overall = this.total ? ((this.index + Math.min(100, pct) / 100) / this.total) * 100 : 0;
    $('#cj-title').textContent = this.name ? `Converting ${this.name}` : 'Converting to PDF';
    $('#cj-count').textContent = this.total > 1 ? `File ${this.index + 1} of ${this.total}` : '';
    $('#cj-stage').textContent = this.paused ? 'Paused. Press Resume to continue.' : message;
    $('#cj-fill').style.width = `${overall.toFixed(1)}%`;
    $('#conv-job').classList.toggle('paused', this.paused);
    statusMsg(this.paused ? `Conversion paused: ${this.name}` : `${this.name ? this.name + ': ' : ''}${message}`, 6000);
  }

  pause() {
    if (this.cancelled || this.paused) return;
    this.paused = true;
    $('#cj-pause').textContent = 'Resume';
    this.show(this.pct, '');
    vra.convertControl(this.id, 'pause').catch(() => {});
  }

  resume() {
    if (!this.paused) return;
    this.paused = false;
    $('#cj-pause').textContent = 'Pause';
    $('#cj-stage').textContent = 'Continuing…';
    $('#conv-job').classList.remove('paused');
    vra.convertControl(this.id, 'resume').catch(() => {});
    this.resumeWaiters.splice(0).forEach(r => r());
  }

  cancel() {
    if (this.cancelled) return;
    this.cancelled = true;
    this.paused = false;
    $('#cj-stage').textContent = 'Cancelling…';
    $<HTMLButtonElement>('#cj-pause').disabled = true;
    $<HTMLButtonElement>('#cj-cancel').disabled = true;
    vra.convertControl(this.id, 'cancel').catch(() => {});
    this.resumeWaiters.splice(0).forEach(r => r());
  }

  /** Between steps: waits while paused, and stops when cancelled. */
  async checkpoint() {
    while (this.paused && !this.cancelled) await new Promise<void>(r => this.resumeWaiters.push(r));
    if (this.cancelled) throw new Error(CANCELLED);
  }

  end() {
    $('#conv-job').hidden = true;
    vra.convertControl(this.id, 'end').catch(() => {});
    statusMsg(this.cancelled ? CANCELLED : 'Conversion finished.', 4000);
  }
}

/** Converts one file to PDF bytes. Without a job, a one-file job (and its panel) is used. */
export async function convertToPdf(p: string, opts: vra.ConvertOptions = {}, job?: ConvertJob): Promise<Uint8Array> {
  const j = job ?? new ConvertJob(1);
  const name = baseName(p);
  if (!job) j.setFile(0, name);
  const ext = (name.split('.').pop() || '').toLowerCase();
  try {
    await j.checkpoint();
    if (OFFICE_EXTS.includes(ext) && await vra.officeAvailable(ext)) {
      try {
        return await vra.convertOffice(p, opts, j.id, pr => j.progress(pr));
      } catch (e) {
        const m = errMsg(e);
        if (j.cancelled || m === CANCELLED || /protected with a password/.test(m) || !BUILT_IN_READS.includes(ext)) throw e;
        console.warn('Office could not convert, using the built-in converter:', m);
        j.progress({ percent: 5, message: 'Office could not convert it; using the built-in converter…' });
      }
    }
    await j.checkpoint();
    j.progress({ percent: 5, message: 'Reading the file…' });
    const bytes = await vra.readFile(p);
    const { buildHtml } = await import('./convert-html');
    await j.checkpoint();
    j.progress({ percent: 10, message: 'Preparing the pages…' });
    const page = await buildHtml(name, bytes, opts);
    await j.checkpoint();
    return await vra.htmlToPdf(page.html, page.landscape, j.id, pr => j.progress(pr));
  } catch (e) {
    if (j.cancelled) throw new Error(CANCELLED);
    throw e;
  } finally {
    if (!job) j.end();
  }
}
