// Copies pdf.js character maps and standard fonts into public/lib so the app works offline.
import { cpSync, rmSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const dest = join(root, 'public', 'lib');
mkdirSync(dest, { recursive: true });
for (const dir of ['cmaps', 'standard_fonts']) {
  rmSync(join(dest, dir), { recursive: true, force: true });
  cpSync(join(root, 'node_modules', 'pdfjs-dist', dir), join(dest, dir), { recursive: true });
}
console.log('pdf.js assets copied');
