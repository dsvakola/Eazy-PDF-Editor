const { contextBridge, ipcRenderer, webUtils } = require('electron');

// Electron prefixes errors from the main process with "Error invoking remote method ...".
// Strip that so the user only sees the plain message.
const call = (channel, ...args) => ipcRenderer.invoke(channel, ...args).catch((e) => {
  const msg = String((e && e.message) || e).replace(/^Error invoking remote method '[^']+':\s*(Error:\s*)?/, '');
  throw new Error(msg);
});

contextBridge.exposeInMainWorld('vra', {
  initialFiles: () => call('initial-files'),
  openDialog: () => call('open-dialog'),
  openConverterDialog: () => call('open-converter-dialog'),
  convertToPdf: (p, opts) => call('convert-to-pdf', p, opts),
  readFile: (p) => call('read-file', p),
  fileInfo: (p) => call('file-info', p),
  unlockPdf: (bytes, password) => call('unlock-pdf', bytes, password),
  relockPdf: (token, bytes) => call('relock-pdf', token, bytes),
  forgetLock: (token) => ipcRenderer.send('forget-lock', token),
  linearizePdf: (bytes) => call('linearize-pdf', bytes),
  storeGet: (name) => call('store-get', name),
  storeSet: (name, data) => ipcRenderer.send('store-set', name, data),
  saveCopy: (name, bytes, title) => call('save-copy', name, bytes, title),
  saveDirect: (targetPath, bytes) => call('save-file-direct', targetPath, bytes),
  openImageDialog: () => call('open-image-dialog'),
  printerFolder: () => call('printer-folder'),
  printerChooseFolder: () => call('printer-choose-folder'),
  pickFolder: (title) => call('pick-folder', title),
  writeFileInDir: (dirPath, fileName, bytes) => call('write-file-in-dir', dirPath, fileName, bytes),
  print: () => call('print'),
  setFullscreen: (on) => ipcRenderer.send('set-fullscreen', on),
  setTitle: (t) => ipcRenderer.send('set-title', t),
  closeApp: () => ipcRenderer.send('close-app'),
  confirmAppClose: () => ipcRenderer.send('confirm-app-close'),
  onRequestAppClose: (cb) => ipcRenderer.on('request-app-close', () => cb()),
  showInFolder: (p) => ipcRenderer.send('show-in-folder', p),
  openDefaultApps: () => ipcRenderer.send('open-default-apps'),
  openExternal: (u) => ipcRenderer.send('open-external', u),
  version: () => call('app-version'),
  protectAndSave: (name, bytes, opts) => call('protect-and-save', name, bytes, opts),
  // Only files really dropped by the user have a path; the path is approved for use here.
  pathForFile: (file) => {
    const p = webUtils.getPathForFile(file);
    if (p) ipcRenderer.invoke('allow-path', p).catch(() => {});
    return p;
  },
  onOpenFiles: (cb) => ipcRenderer.on('open-files', (_e, files) => cb(files)),
});
