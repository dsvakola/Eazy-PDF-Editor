// Copies the PDF libraries into the renderer so the app works fully offline.
// pdf.js 4.x ships ES modules (.mjs) only; the renderer loads them with lib/pdfjs-loader.mjs.
const fs = require('fs');
const path = require('path');
const root = path.join(__dirname, '..');
const dest = path.join(root, 'src', 'renderer', 'lib');
fs.mkdirSync(dest, { recursive: true });

// Remove files left over from older pdf.js 3.x builds so they can never be loaded by mistake.
for (const old of ['pdf.min.js', 'pdf.worker.min.js']) {
  const p = path.join(dest, old);
  if (fs.existsSync(p)) { fs.rmSync(p); console.log('removed old', old); }
}

const files = [
  ['node_modules/pdfjs-dist/build/pdf.min.mjs', 'pdf.min.mjs'],
  ['node_modules/pdfjs-dist/build/pdf.worker.min.mjs', 'pdf.worker.min.mjs'],
  ['node_modules/pdfjs-dist/web/pdf_viewer.css', 'pdf_viewer.css'],
  ['node_modules/pdf-lib/dist/pdf-lib.min.js', 'pdf-lib.min.js'],
  // Unicode text in saved PDFs (Marathi, Hindi, symbols): fontkit does the shaping.
  ['node_modules/@pdf-lib/fontkit/dist/fontkit.umd.min.js', 'fontkit.umd.min.js'],
  ['node_modules/regenerator-runtime/runtime.js', 'regenerator-runtime.js'],
];
for (const [from, to] of files) {
  const src = path.join(root, from);
  if (!fs.existsSync(src)) {
    console.error('Missing ' + from + '. Run "pnpm install" again.');
    process.exit(1);
  }
  fs.copyFileSync(src, path.join(dest, to));
  console.log('copied', to);
}
for (const dir of ['cmaps', 'standard_fonts']) {
  const target = path.join(dest, dir);
  fs.rmSync(target, { recursive: true, force: true });
  fs.cpSync(path.join(root, 'node_modules/pdfjs-dist', dir), target, { recursive: true });
  console.log('copied folder', dir);
}
