import * as PDFLib from 'pdf-lib';
import fontkit from '@pdf-lib/fontkit';
// Eazy PDF Editor - Unicode text for saved PDFs. Copyright (C) 2026 Vidyasagar Academy - GPL
//
// The 14 standard PDF fonts (Helvetica, Times, Courier) can only write the Windows-1252
// characters. Anything else (Marathi, Hindi, Greek, the rupee sign ...) used to be saved
// as "?". Text is now split into runs:
//   * characters the chosen standard font can write  -> that standard font (unchanged look)
//   * Devanagari (Marathi, Hindi, Sanskrit ...)       -> Noto Sans Devanagari (embedded)
//   * every other character                           -> Noto Sans (embedded)
// Fonts are embedded as subsets, so only the glyphs that are used go into the file.
// Shaping (conjuncts, matra re-ordering) is done by fontkit.

export interface TextRun { text: string; font: PDFLib.PDFFont }
export interface DrawOpts { x: number; y: number; size: number; color?: PDFLib.Color; opacity?: number; rotate?: PDFLib.Rotation }
export interface HeaderFooterSlots { hl?: string; hc?: string; hr?: string; fl?: string; fc?: string; fr?: string }
interface TextKit {
  runs(text: string, stdFont: PDFLib.PDFFont, style?: { bold?: boolean; italic?: boolean }): Promise<TextRun[]>;
  width(rs: TextRun[], size: number): number;
  draw(page: PDFLib.PDFPage, rs: TextRun[], opts: DrawOpts): void;
}
const kits = new WeakMap<PDFLib.PDFDocument, TextKit>();

export const PdfText = (() => {
  const FONT_FILES: Record<string, string> = {
    'latin|0|0': 'NotoSans-Regular.ttf',
    'latin|1|0': 'NotoSans-Bold.ttf',
    'latin|0|1': 'NotoSans-Italic.ttf',
    'latin|1|1': 'NotoSans-BoldItalic.ttf',
    'deva|0|0': 'NotoSansDevanagari-Regular.ttf',
    'deva|1|0': 'NotoSansDevanagari-Bold.ttf',
    'deva|0|1': 'NotoSansDevanagari-Regular.ttf',
    'deva|1|1': 'NotoSansDevanagari-Bold.ttf',
  };
  const bytesCache = new Map<string, Promise<Uint8Array>>();

  // The fonts ship inside the app (public/fonts).
  function loadFontBytes(file: string): Promise<Uint8Array> {
    let p = bytesCache.get(file);
    if (!p) {
      p = fetch(new URL('fonts/' + file, location.href).href).then(async (r) => {
        const buf = r.ok ? await r.arrayBuffer() : null;
        if (!buf || !buf.byteLength) throw new Error('Font file is missing: ' + file);
        return new Uint8Array(buf);
      });
      bytesCache.set(file, p);
      p.catch(() => bytesCache.delete(file));
    }
    return p;
  }

  const isDeva = (cp: number) => (cp >= 0x0900 && cp <= 0x097F) || (cp >= 0xA8E0 && cp <= 0xA8FF) || (cp >= 0x1CD0 && cp <= 0x1CFF);
  const isJoiner = (cp: number) => cp === 0x200C || cp === 0x200D;
  // Characters that look the same in every font: they stay in the run they are in.
  const isNeutral = (ch: string) => /[\s0-9.,:;!?'"()\-[\]/%+=*#&]/.test(ch);

  // One kit per pdf-lib document: embeds each font at most once.
  function kit(doc: PDFLib.PDFDocument): TextKit {
    const have = kits.get(doc);
    if (have) return have;
    const embedded = new Map<string, Promise<PDFLib.PDFFont>>();
    let fontkitReady = false;
    function unicodeFont(script: string, bold: boolean, italic: boolean): Promise<PDFLib.PDFFont> {
      const key = `${script}|${bold ? 1 : 0}|${italic ? 1 : 0}`;
      let f = embedded.get(key);
      if (!f) {
        f = (async () => {
          if (!fontkitReady) {
            doc.registerFontkit(fontkit);
            fontkitReady = true;
          }
          const bytes = await loadFontBytes(FONT_FILES[key]);
          return doc.embedFont(bytes, { subset: true });
        })();
        embedded.set(key, f);
      }
      return f;
    }

    const charsetCache = new Map<PDFLib.PDFFont, Set<number>>();
    const charset = (font: PDFLib.PDFFont): Set<number> => {
      let c = charsetCache.get(font);
      if (!c) { c = new Set(font.getCharacterSet()); charsetCache.set(font, c); }
      return c;
    };

    /**
     * Split text into runs that can each be drawn with one font.
     * stdFont: the pdf-lib standard font the user chose. Returns [{ text, font }].
     */
    async function runs(text: string, stdFont: PDFLib.PDFFont, { bold = false, italic = false }: { bold?: boolean; italic?: boolean } = {}): Promise<TextRun[]> {
      const str = String(text == null ? '' : text).replace(/\r/g, '').replace(/\t/g, '    ');
      if (!str) return [];
      const std = charset(stdFont);
      const chars = Array.from(str);
      if (chars.every(ch => std.has(ch.codePointAt(0) ?? 0))) return [{ text: str, font: stdFont }];

      const latin = await unicodeFont('latin', bold, italic);
      const latinSet = charset(latin);
      let deva: PDFLib.PDFFont | null = null;
      const out: { kind: string; text: string }[] = [];
      let cur: { kind: string; text: string } | null = null;
      for (const ch of chars) {
        const cp = ch.codePointAt(0) ?? 0;
        let kind: string;
        if (isDeva(cp) || (isJoiner(cp) && cur && cur.kind === 'deva')) kind = 'deva';
        else if (cur && isNeutral(ch) && (cur.kind !== 'deva' || /[\s0-9.,:;!?()\-]/.test(ch))) kind = cur.kind;
        else if (std.has(cp)) kind = 'std';
        else if (latinSet.has(cp)) kind = 'latin';
        else kind = 'missing';
        let piece = ch;
        if (kind === 'missing') { kind = std.has(0x3F) ? 'std' : 'latin'; piece = '?'; }
        if (kind === 'deva' && !deva) deva = await unicodeFont('deva', bold, italic);
        if (!cur || cur.kind !== kind) { cur = { kind, text: '' }; out.push(cur); }
        cur.text += piece;
      }
      return out.map(r => ({ text: r.text, font: r.kind === 'std' ? stdFont : r.kind === 'deva' && deva ? deva : latin }));
    }

    const width = (rs: TextRun[], size: number) => rs.reduce((w, r) => w + r.font.widthOfTextAtSize(r.text, size), 0);

    /** Draw runs one after another along the baseline (any rotation). */
    function draw(page: PDFLib.PDFPage, rs: TextRun[], { x, y, size, color, opacity, rotate }: DrawOpts) {
      const ang = rotate ? (rotate.angle || 0) * Math.PI / 180 : 0;
      const cos = Math.cos(ang), sin = Math.sin(ang);
      let cx = x, cy = y;
      for (const r of rs) {
        if (r.text) {
          page.drawText(r.text, {
            x: cx, y: cy, size, font: r.font, color,
            ...(opacity != null ? { opacity } : {}),
            ...(rotate ? { rotate } : {}),
          });
        }
        const w = r.font.widthOfTextAtSize(r.text, size);
        cx += w * cos; cy += w * sin;
      }
    }

    const k: TextKit = { runs, width, draw };
    kits.set(doc, k);
    return k;
  }

  /**
   * Convenience: prepare one line of text.
   * Returns { width(size), draw(page, opts) } where opts = { x, y, size, color, opacity, rotate }.
   */
  async function line(doc: PDFLib.PDFDocument, text: string, stdFont: PDFLib.PDFFont, style?: { bold?: boolean; italic?: boolean }) {
    const k = kit(doc);
    const rs = await k.runs(text, stdFont, style);
    return { runs: rs, width: (size: number) => k.width(rs, size), draw: (page: PDFLib.PDFPage, opts: DrawOpts) => k.draw(page, rs, opts) };
  }

  /**
   * Header and footer text on one page. slots = { hl, hc, hr, fl, fc, fr } (already formatted).
   * Used by the editor (Header / Footer dialog) and by Creator Studio.
   */
  async function headerFooter(doc: PDFLib.PDFDocument, page: PDFLib.PDFPage, slots: HeaderFooterSlots,
    { font, size, color, margin = 36, top = 24, bottom = 18 }: { font: PDFLib.PDFFont; size: number; color?: PDFLib.Color; margin?: number; top?: number; bottom?: number }) {
    const { width, height } = page.getSize();
    const put = async (txt: string | undefined, where: string, y: number) => {
      if (!txt) return;
      const ln = await line(doc, txt, font, {});
      const w = ln.width(size);
      const x = where === 'l' ? margin : where === 'c' ? (width - w) / 2 : width - w - margin;
      ln.draw(page, { x, y, size, color });
    };
    await put(slots.hl, 'l', height - top); await put(slots.hc, 'c', height - top); await put(slots.hr, 'r', height - top);
    await put(slots.fl, 'l', bottom); await put(slots.fc, 'c', bottom); await put(slots.fr, 'r', bottom);
  }

  return { kit, line, headerFooter };
})();
