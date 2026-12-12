'use strict';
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

const PdfText = (() => {
  const FONT_FILES = {
    'latin|0|0': 'NotoSans-Regular.ttf',
    'latin|1|0': 'NotoSans-Bold.ttf',
    'latin|0|1': 'NotoSans-Italic.ttf',
    'latin|1|1': 'NotoSans-BoldItalic.ttf',
    'deva|0|0': 'NotoSansDevanagari-Regular.ttf',
    'deva|1|0': 'NotoSansDevanagari-Bold.ttf',
    'deva|0|1': 'NotoSansDevanagari-Regular.ttf',
    'deva|1|1': 'NotoSansDevanagari-Bold.ttf',
  };
  const bytesCache = new Map();

  // The fonts ship inside the app (renderer/fonts). XHR works for the app's own files.
  function loadFontBytes(file) {
    if (!bytesCache.has(file)) {
      bytesCache.set(file, new Promise((resolve, reject) => {
        const xhr = new XMLHttpRequest();
        xhr.open('GET', new URL('fonts/' + file, location.href).href);
        xhr.responseType = 'arraybuffer';
        xhr.onload = () => (xhr.response && xhr.response.byteLength
          ? resolve(new Uint8Array(xhr.response))
          : reject(new Error('Font file is missing: ' + file)));
        xhr.onerror = () => reject(new Error('Font file is missing: ' + file));
        xhr.send();
      }));
      bytesCache.get(file).catch(() => bytesCache.delete(file));
    }
    return bytesCache.get(file);
  }

  const isDeva = (cp) => (cp >= 0x0900 && cp <= 0x097F) || (cp >= 0xA8E0 && cp <= 0xA8FF) || (cp >= 0x1CD0 && cp <= 0x1CFF);
  const isJoiner = (cp) => cp === 0x200C || cp === 0x200D;
  // Characters that look the same in every font: they stay in the run they are in.
  const isNeutral = (ch) => /[\s0-9.,:;!?'"()\-[\]/%+=*#&]/.test(ch);

  // One kit per pdf-lib document: embeds each font at most once.
  function kit(doc) {
    if (doc.__eazyTextKit) return doc.__eazyTextKit;
    const embedded = new Map();
    let fontkitReady = false;
    async function unicodeFont(script, bold, italic) {
      const key = `${script}|${bold ? 1 : 0}|${italic ? 1 : 0}`;
      if (!embedded.has(key)) {
        embedded.set(key, (async () => {
          if (!fontkitReady) {
            if (typeof fontkit === 'undefined') throw new Error('The Unicode font engine is not available.');
            doc.registerFontkit(fontkit);
            fontkitReady = true;
          }
          const bytes = await loadFontBytes(FONT_FILES[key]);
          return doc.embedFont(bytes, { subset: true });
        })());
      }
      return embedded.get(key);
    }

    const charsetCache = new Map();
    const charset = (font) => {
      if (!charsetCache.has(font)) charsetCache.set(font, new Set(font.getCharacterSet()));
      return charsetCache.get(font);
    };

    /**
     * Split text into runs that can each be drawn with one font.
     * stdFont: the pdf-lib standard font the user chose. Returns [{ text, font }].
     */
    async function runs(text, stdFont, { bold = false, italic = false } = {}) {
      const str = String(text == null ? '' : text).replace(/\r/g, '').replace(/\t/g, '    ');
      if (!str) return [];
      const std = charset(stdFont);
      const chars = Array.from(str);
      if (chars.every(ch => std.has(ch.codePointAt(0)))) return [{ text: str, font: stdFont }];

      const latin = await unicodeFont('latin', bold, italic);
      const latinSet = charset(latin);
      let deva = null;
      const out = [];
      let cur = null;
      for (const ch of chars) {
        const cp = ch.codePointAt(0);
        let kind;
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
      return out.map(r => ({ text: r.text, font: r.kind === 'std' ? stdFont : r.kind === 'deva' ? deva : latin }));
    }

    const width = (rs, size) => rs.reduce((w, r) => w + r.font.widthOfTextAtSize(r.text, size), 0);

    /** Draw runs one after another along the baseline (any rotation). */
    function draw(page, rs, { x, y, size, color, opacity, rotate }) {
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

    const k = { runs, width, draw };
    doc.__eazyTextKit = k;
    return k;
  }

  /**
   * Convenience: prepare one line of text.
   * Returns { width(size), draw(page, opts) } where opts = { x, y, size, color, opacity, rotate }.
   */
  async function line(doc, text, stdFont, style) {
    const k = kit(doc);
    const rs = await k.runs(text, stdFont, style);
    return { runs: rs, width: (size) => k.width(rs, size), draw: (page, opts) => k.draw(page, rs, opts) };
  }

  /**
   * Header and footer text on one page. slots = { hl, hc, hr, fl, fc, fr } (already formatted).
   * Used by the editor (Header / Footer dialog) and by Creator Studio.
   */
  async function headerFooter(doc, page, slots, { font, size, color, margin = 36, top = 24, bottom = 18 }) {
    const { width, height } = page.getSize();
    const put = async (txt, where, y) => {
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
