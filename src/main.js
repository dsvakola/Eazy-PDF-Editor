// Eazy PDF Editor - main process
// Free software under GPL. Copyright (C) 2026 Vidyasagar Academy.
// Developed by Prof. Dattaraj S. Vidyasagar & Prof. Yash D. Vidyasagar.
const { app, BrowserWindow, ipcMain, dialog, shell, Menu, session } = require('electron');
const { protectPdf } = require('./pdf-protect');
const { unlockPdf, relockPdf, linearizePdf, forgetLock } = require('./pdf-crypto');
const { convertFileToPdf } = require('./converter-engine');
const path = require('path');
const fs = require('fs');

const ICON = fs.existsSync(path.join(__dirname, '..', 'build', 'icon.ico'))
  ? path.join(__dirname, '..', 'build', 'icon.ico')
  : (fs.existsSync(path.join(__dirname, '..', 'assets', 'app-icon.png'))
      ? path.join(__dirname, '..', 'assets', 'app-icon.png')
      : path.join(__dirname, '..', 'assets', 'logo.png'));
let win = null;
let pendingFiles = [];
let allowAppClose = false;

// ---------- safe file writing ----------
// Data is written to a temporary file in the same folder, flushed to disk, and only then
// renamed over the target. A crash, power cut or full disk can no longer destroy the original.
function friendlyFsError(e, what) {
  const c = e && e.code;
  if (c === 'EBUSY' || c === 'EPERM') return `${what} is open in another program or locked. Close it there and try again.`;
  if (c === 'EACCES' || c === 'EROFS') return `${what} is read-only or you do not have permission to change it.`;
  if (c === 'ENOSPC') return 'The disk is full. Free some space and try again. Your original file was not changed.';
  if (c === 'ENOENT') return 'The folder no longer exists.';
  return `Could not write ${what}: ${(e && e.message) || e}`;
}

async function writeFileAtomic(target, data) {
  const buf = Buffer.isBuffer(data) ? data : Buffer.from(data);
  const dir = path.dirname(target);
  const tmp = path.join(dir, '.' + path.basename(target) + '.' + process.pid + '.' + Date.now() + '.tmp');
  const label = '"' + path.basename(target) + '"';
  let fh;
  try {
    fh = await fs.promises.open(tmp, 'w');
    await fh.writeFile(buf);
    await fh.sync();
    await fh.close(); fh = null;
    const st = await fs.promises.stat(tmp);
    if (st.size !== buf.length) throw Object.assign(new Error('short write'), { code: 'ENOSPC' });
    let lastErr;
    for (let i = 0; i < 6; i++) {            // antivirus / indexers may hold the file for a moment
      try { await fs.promises.rename(tmp, target); lastErr = null; break; }
      catch (e) { lastErr = e; if (!['EBUSY', 'EPERM', 'EACCES'].includes(e.code)) break; await new Promise(r => setTimeout(r, 150 * (i + 1))); }
    }
    if (lastErr) throw lastErr;
  } catch (e) {
    if (fh) { try { await fh.close(); } catch (_) { /* ignore */ } }
    try { await fs.promises.unlink(tmp); } catch (_) { /* ignore */ }
    throw new Error(friendlyFsError(e, label));
  }
}

function writeFileAtomicSync(target, text) {
  const tmp = target + '.' + process.pid + '.tmp';
  const fd = fs.openSync(tmp, 'w');
  try { fs.writeSync(fd, text); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
  try { fs.copyFileSync(target, target + '.bak'); } catch (_) { /* first write */ }
  fs.renameSync(tmp, target);
}

// ---------- tiny JSON store (settings, recent files, last pages, annotations) ----------
const STORE_NAMES = new Set(['settings', 'recent', 'lastpages', 'annots', 'signatures', 'window', 'printer']);
const storeCache = {};
function storePath(name) { return path.join(app.getPath('userData'), name + '.json'); }
function readJson(file) { return JSON.parse(fs.readFileSync(file, 'utf8')); }
function storeGet(name) {
  if (!STORE_NAMES.has(name)) return {};
  if (storeCache[name] !== undefined) return storeCache[name];
  const file = storePath(name);
  try { storeCache[name] = readJson(file); }
  catch (e) {
    if (e.code !== 'ENOENT') {
      // Damaged file: keep it aside for recovery and fall back to the last good copy.
      try { fs.renameSync(file, file + '.damaged-' + Date.now()); } catch (_) { /* ignore */ }
      try { storeCache[name] = readJson(file + '.bak'); } catch (_) { storeCache[name] = {}; }
    } else storeCache[name] = {};
  }
  return storeCache[name];
}
function storeSet(name, data) {
  if (!STORE_NAMES.has(name)) return;
  storeCache[name] = data;
  try {
    const text = JSON.stringify(data);
    if (text.length > 64 * 1024 * 1024) return;
    fs.mkdirSync(app.getPath('userData'), { recursive: true });
    writeFileAtomicSync(storePath(name), text);
  } catch (e) { console.error('store write failed', e); }
}

// ---------- path permissions ----------
// The window may only read or write files the user chose (open / save dialog, drag and drop,
// double-click in Explorer) and folders picked in the folder dialog.
const approvedFiles = new Set();      // normalised file paths (persisted, see below)
const approvedDirs = new Set();       // folders picked this session
const normPath = (p) => path.resolve(String(p)).toLowerCase();
function approvedStorePath() { return path.join(app.getPath('userData'), 'approved-paths.json'); }
function loadApproved() {
  try { for (const p of readJson(approvedStorePath())) approvedFiles.add(p); return; } catch (_) { /* first run */ }
  // First start of this version: trust the existing recent-files list once.
  try { for (const p of (readJson(storePath('recent')).list || [])) if (typeof p === 'string') approvedFiles.add(normPath(p)); } catch (_) { /* none */ }
}
let approvedTimer = null;
function saveApprovedSoon() {
  clearTimeout(approvedTimer);
  approvedTimer = setTimeout(() => {
    try {
      fs.mkdirSync(app.getPath('userData'), { recursive: true });
      writeFileAtomicSync(approvedStorePath(), JSON.stringify(Array.from(approvedFiles).slice(-500)));
    } catch (_) { /* ignore */ }
  }, 500);
}
function approveFile(p) { if (typeof p === 'string' && p) { approvedFiles.add(normPath(p)); saveApprovedSoon(); } return p; }
function approveFiles(list) { (list || []).forEach(approveFile); return list; }
function requireApproved(p) {
  if (typeof p !== 'string' || !approvedFiles.has(normPath(p))) throw new Error('This file was not selected by you in this application, so it cannot be used. Please choose it again with Open.');
  return p;
}

const PDF_SINK_EXT = new Set(['.pdf', '.png', '.jpg', '.jpeg']);
const ALLOWED_LINKS = [/^https:\/\/(www\.)?vsa\.edu\.in(\/|$)/i, /^https:\/\/github\.com\/dsvakola\/Eazy-PDF-Editor(\/|$)/i, /^mailto:softinquiry@vsa\.edu\.in$/i];
const linkAllowed = (u) => typeof u === 'string' && ALLOWED_LINKS.some(re => re.test(u));

function pdfArgs(argv) {
  const rest = argv.slice(app.isPackaged ? 1 : 2);
  return rest
    .filter((a, i) => !a.startsWith('--') && rest[i - 1] !== '--printed' && /\.pdf$/i.test(a) && fs.existsSync(a))
    .map(a => path.resolve(a));
}

// ---------- documents printed to the "Eazy PDF Editor" printer ----------
// The printer helper leaves each printed PDF in the incoming folder and starts the app with
// --printed <file>. The first time, the user chooses a folder; after that every printed
// document goes to that folder without asking again. The folder can be changed from the File menu.
const PRINT_INCOMING = path.join(process.env.LOCALAPPDATA || app.getPath('temp'), 'EazyPDFEditor', 'incoming');
const samePath = (a, b) => path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase();

function printedArgs(argv) {
  const rest = argv.slice(app.isPackaged ? 1 : 2);
  const out = [];
  rest.forEach((a, i) => { if (rest[i - 1] === '--printed' && /\.pdf$/i.test(a)) out.push(path.resolve(a)); });
  return out.filter(f => samePath(path.dirname(f), PRINT_INCOMING) && fs.existsSync(f));
}

function isDirectory(p) { try { return fs.statSync(p).isDirectory(); } catch (_) { return false; } }

async function chooseSaveFolder(title) {
  const saved = (storeGet('printer') || {}).folder;
  const r = await dialog.showOpenDialog(win || undefined, {
    title: title || 'Choose the folder where printed documents are saved',
    defaultPath: saved && isDirectory(saved) ? saved : app.getPath('documents'),
    buttonLabel: 'Use this folder',
    properties: ['openDirectory', 'createDirectory'],
  });
  if (r.canceled || !r.filePaths.length) return null;
  const folder = r.filePaths[0];
  approvedDirs.add(normPath(folder));
  storeSet('printer', { ...(storeGet('printer') || {}), folder });
  return folder;
}

function freeName(dir, name) {
  const ext = path.extname(name), stem = path.basename(name, ext);
  let target = path.join(dir, name);
  for (let n = 2; fs.existsSync(target) && n < 10000; n++) target = path.join(dir, `${stem} (${n})${ext}`);
  return target;
}

let printQueue = Promise.resolve();
function handlePrinted(files) {
  for (const file of files) {
    printQueue = printQueue.then(async () => {
      if (!fs.existsSync(file)) return;
      let folder = (storeGet('printer') || {}).folder;
      if (!folder || !isDirectory(folder)) {
        folder = await chooseSaveFolder();
        if (!folder) folder = path.join(app.getPath('documents'), 'Eazy PDF Editor', 'Printed'); // asked again next time
      }
      let target;
      try {
        fs.mkdirSync(folder, { recursive: true });
        target = freeName(folder, path.basename(file));
        try { fs.renameSync(file, target); } catch (_) { fs.copyFileSync(file, target); fs.unlinkSync(file); }
      } catch (e) {
        dialog.showErrorBox('Eazy PDF Editor', `The printed document could not be saved in\n${folder}\n\n${e.message}\n\nIt was kept in ${PRINT_INCOMING}`);
        target = file;
      }
      approveFile(target);
      if (win && win.webContents.isLoading()) await new Promise(r => win.webContents.once('did-finish-load', () => setTimeout(r, 400)));
      if (win) { if (win.isMinimized()) win.restore(); win.focus(); win.webContents.send('open-files', [target]); }
      else pendingFiles.push(target);
    }).catch(() => {});
  }
}

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', (_e, argv) => {
    const files = approveFiles(pdfArgs(argv));
    handlePrinted(printedArgs(argv));
    if (win) {
      if (win.isMinimized()) win.restore();
      win.focus();
      if (files.length) win.webContents.send('open-files', files);
    }
  });
  app.whenReady().then(() => {
    loadApproved();
    pendingFiles = approveFiles(pdfArgs(process.argv));
    lockDownSession();
    createWindow();
    startPrintWatcher();
    handlePrinted(printedArgs(process.argv));
  });
}

// Starts the printer helper for this user if the installer added the "Eazy PDF Editor" printer.
// The helper keeps one copy per user and opens every printed document in this app.
function startPrintWatcher() {
  if (process.platform !== 'win32' || !app.isPackaged || process.env.PORTABLE_EXECUTABLE_DIR) return;
  const exe = path.join(process.resourcesPath, 'EazyPrintWatcher.exe');
  const spool = path.join(process.env.ProgramData || 'C:\\ProgramData', 'EazyPDFEditor', 'Print');
  if (!fs.existsSync(exe) || !fs.existsSync(spool)) return;
  try {
    require('child_process').spawn(exe, [], { detached: true, stdio: 'ignore', windowsHide: true }).unref();
  } catch { /* the printer simply stays inactive until the next sign-in */ }
}

const RENDERER_DIR = path.join(__dirname, 'renderer');
const APP_URL_PREFIX = require('url').pathToFileURL(RENDERER_DIR).href.toLowerCase();

// No permissions (camera, location, notifications...) and no network traffic from the app window.
function lockDownSession() {
  const ses = session.defaultSession;
  ses.setPermissionRequestHandler((_wc, _perm, cb) => cb(false));
  ses.setPermissionCheckHandler(() => false);
  ses.webRequest.onBeforeRequest((details, cb) => {
    const u = details.url;
    const ok = /^(file|data|blob|devtools|chrome-extension):/i.test(u);
    cb({ cancel: !ok });
  });
}

function createWindow() {
  Menu.setApplicationMenu(null);
  const b = storeGet('window');
  win = new BrowserWindow({
    width: b.width || 1150, height: b.height || 800,
    minWidth: 520, minHeight: 400,
    icon: ICON,
    title: 'Eazy PDF Editor',
    backgroundColor: '#2b2f36',
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      allowRunningInsecureContent: false,
      webviewTag: false,
      devTools: !app.isPackaged,
    },
  });
  if (b.maximized) win.maximize();
  win.once('ready-to-show', () => win.show());
  win.loadFile(path.join(RENDERER_DIR, 'index.html'));
  win.on('close', (e) => {
    if (!allowAppClose && win && !win.isDestroyed()) {
      e.preventDefault();
      win.webContents.send('request-app-close');
      return;
    }
    if (!win.isFullScreen()) {
      const bounds = win.getBounds();
      storeSet('window', { width: bounds.width, height: bounds.height, maximized: win.isMaximized() });
    }
  });
  win.on('closed', () => { win = null; });
  // Links inside the app never navigate the window away; only the app's own links open outside.
  win.webContents.setWindowOpenHandler(({ url }) => { if (linkAllowed(url)) shell.openExternal(url); return { action: 'deny' }; });
  win.webContents.on('will-navigate', (e) => e.preventDefault());
  win.webContents.on('will-attach-webview', (e) => e.preventDefault());
}

app.on('window-all-closed', () => app.quit());

// ---------- IPC ----------
// Every handler first checks that the message really comes from the app's own page.
function fromApp(e) {
  try {
    const url = (e.senderFrame && e.senderFrame.url) || '';
    return !!win && e.sender === win.webContents && url.toLowerCase().startsWith(APP_URL_PREFIX);
  } catch (_) { return false; }
}
function handle(channel, fn) {
  ipcMain.handle(channel, async (e, ...args) => {
    if (!fromApp(e)) throw new Error('Request refused.');
    return fn(e, ...args);
  });
}
function on(channel, fn) {
  ipcMain.on(channel, (e, ...args) => { if (fromApp(e)) fn(e, ...args); });
}
const asBuffer = (bytes) => {
  if (!bytes) throw new Error('No data to write.');
  return Buffer.from(bytes.buffer ? new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength) : bytes);
};

handle('initial-files', () => { const f = pendingFiles; pendingFiles = []; return f; });

handle('allow-path', (_e, p) => { approveFile(p); });

handle('open-dialog', async () => {
  const r = await dialog.showOpenDialog(win, {
    title: 'Open PDF', properties: ['openFile', 'multiSelections'],
    filters: [{ name: 'PDF documents', extensions: ['pdf'] }, { name: 'All files', extensions: ['*'] }],
  });
  return r.canceled ? [] : approveFiles(r.filePaths);
});

handle('open-converter-dialog', async () => {
  const r = await dialog.showOpenDialog(win, {
    title: 'Select documents, presentations, spreadsheets or images to convert',
    properties: ['openFile', 'multiSelections'],
    filters: [
      {
        name: 'All Supported Files (*.pdf, *.docx, *.xlsx, *.pptx, *.txt, *.md, images)',
        extensions: [
          'pdf',
          'docx', 'doc', 'rtf', 'dotx',
          'xlsx', 'xls', 'csv', 'tsv', 'xlsm', 'xlsb',
          'pptx', 'ppt', 'ppsx', 'pps',
          'txt', 'md', 'markdown', 'html', 'htm', 'json', 'xml', 'log',
          'jpg', 'jpeg', 'png', 'webp', 'bmp', 'gif', 'svg'
        ]
      },
      { name: 'Word Documents (*.docx, *.doc, *.rtf)', extensions: ['docx', 'doc', 'rtf', 'dotx'] },
      { name: 'Excel Spreadsheets (*.xlsx, *.xls, *.csv)', extensions: ['xlsx', 'xls', 'csv', 'tsv', 'xlsm', 'xlsb'] },
      { name: 'PowerPoint Presentations (*.pptx, *.ppt)', extensions: ['pptx', 'ppt', 'ppsx', 'pps'] },
      { name: 'Text & Markdown Files (*.txt, *.md, *.html, *.json)', extensions: ['txt', 'md', 'markdown', 'html', 'htm', 'json', 'xml', 'log'] },
      { name: 'Images (*.jpg, *.png, *.webp, *.bmp, *.gif, *.svg)', extensions: ['jpg', 'jpeg', 'png', 'webp', 'bmp', 'gif', 'svg'] },
      { name: 'PDF Documents (*.pdf)', extensions: ['pdf'] },
      { name: 'All files (*.*)', extensions: ['*'] },
    ],
  });
  return r.canceled ? [] : approveFiles(r.filePaths);
});

handle('convert-to-pdf', async (_e, filePath, options) => {
  requireApproved(filePath);
  return await convertFileToPdf(filePath, options);
});

handle('read-file', async (_e, p) => {
  requireApproved(p);
  const buf = await fs.promises.readFile(p);
  return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
});

handle('file-info', async (_e, p) => {
  try {
    requireApproved(p);
    const s = await fs.promises.stat(p);
    return { exists: true, size: s.size, mtime: s.mtimeMs };
  } catch (e) { return { exists: false }; }
});

// Password-protected PDFs: unlock for editing, put the protection back on save.
handle('unlock-pdf', (_e, bytes, password) => unlockPdf(asBuffer(bytes), password));
handle('relock-pdf', async (_e, token, bytes) => {
  const out = await relockPdf(token, asBuffer(bytes));
  return new Uint8Array(out.buffer, out.byteOffset, out.byteLength);
});
on('forget-lock', (_e, token) => forgetLock(token));
// Fast Web View for a PDF that is saved without protection. On any failure the caller keeps its bytes.
handle('linearize-pdf', async (_e, bytes) => {
  const out = await linearizePdf(asBuffer(bytes), '');
  return out ? new Uint8Array(out.buffer, out.byteOffset, out.byteLength) : null;
});

handle('store-get', (_e, name) => storeGet(name));
on('store-set', (_e, name, data) => storeSet(name, data));

handle('save-copy', async (_e, defaultName, bytes, dialogTitle) => {
  const r = await dialog.showSaveDialog(win, {
    title: dialogTitle || 'Save PDF', defaultPath: defaultName,
    filters: [{ name: 'PDF documents', extensions: ['pdf'] }],
  });
  if (r.canceled || !r.filePath) return null;
  const target = /\.pdf$/i.test(r.filePath) ? r.filePath : r.filePath + '.pdf';
  await writeFileAtomic(target, asBuffer(bytes));
  approveFile(target);
  return target;
});

handle('save-file-direct', async (_e, targetPath, bytes) => {
  if (!targetPath || !/\.pdf$/i.test(targetPath)) return null;
  requireApproved(targetPath);
  await writeFileAtomic(targetPath, asBuffer(bytes));
  return targetPath;
});

handle('open-image-dialog', async () => {
  const r = await dialog.showOpenDialog(win, {
    title: 'Select Image to Insert',
    properties: ['openFile'],
    filters: [
      { name: 'Images (*.png, *.jpg, *.webp, *.bmp, *.gif, *.svg)', extensions: ['png', 'jpg', 'jpeg', 'webp', 'bmp', 'gif', 'svg'] },
      { name: 'All files', extensions: ['*'] },
    ],
  });
  return r.canceled ? [] : approveFiles(r.filePaths);
});

handle('printer-folder', () => (storeGet('printer') || {}).folder || '');
handle('printer-choose-folder', async () => chooseSaveFolder('Choose the folder where printed documents are saved'));
handle('pick-folder', async (_e, title) => {
  const r = await dialog.showOpenDialog(win, {
    title: title || 'Select Output Folder',
    properties: ['openDirectory', 'createDirectory'],
  });
  if (r.canceled || !r.filePaths.length) return null;
  approvedDirs.add(normPath(r.filePaths[0]));
  return r.filePaths[0];
});

handle('write-file-in-dir', async (_e, dirPath, fileName, bytes) => {
  if (!dirPath || !fileName) throw new Error('Invalid output path');
  if (!approvedDirs.has(normPath(dirPath))) throw new Error('Please choose the output folder again with the folder dialog.');
  const safeName = path.basename(String(fileName));
  if (!PDF_SINK_EXT.has(path.extname(safeName).toLowerCase())) throw new Error('Only PDF and image files can be written here.');
  const fullPath = path.join(dirPath, safeName);
  await writeFileAtomic(fullPath, asBuffer(bytes));
  return fullPath;
});

handle('print', () => new Promise((resolve) => {
  win.webContents.print({ silent: false, printBackground: true }, (ok, reason) => resolve({ ok, reason }));
}));

on('set-fullscreen', (_e, v) => { if (win) win.setFullScreen(!!v); });
on('set-title', (_e, t) => { if (win) win.setTitle(String(t).slice(0, 300)); });
on('close-app', () => {
  if (win && !win.isDestroyed()) win.webContents.send('request-app-close');
  else app.quit();
});
on('confirm-app-close', () => {
  allowAppClose = true;
  if (win && !win.isDestroyed()) win.close();
  else app.quit();
});
on('show-in-folder', (_e, p) => { if (typeof p === 'string' && approvedFiles.has(normPath(p))) shell.showItemInFolder(p); });
on('open-default-apps', () => shell.openExternal('ms-settings:defaultapps'));
on('open-external', (_e, url) => { if (linkAllowed(url)) shell.openExternal(url); });
handle('app-version', () => app.getVersion());

handle('protect-and-save', async (_e, defaultName, bytes, opts) => {
  const r = await dialog.showSaveDialog(win, {
    title: 'Save protected PDF',
    defaultPath: defaultName,
    filters: [{ name: 'PDF documents', extensions: ['pdf'] }],
  });
  if (r.canceled || !r.filePath) return null;
  const target = /\.pdf$/i.test(r.filePath) ? r.filePath : r.filePath + '.pdf';
  let protected_ = protectPdf(asBuffer(bytes), opts);
  if (opts && opts.fastWebView) {
    try {
      const lin = await linearizePdf(protected_, opts.userPassword || '');
      if (lin) protected_ = lin;
    } catch (_) { /* keep the protected file as it is */ }
  }
  await writeFileAtomic(target, protected_);
  approveFile(target);
  return target;
});
