const { app, BrowserWindow, dialog, ipcMain, Menu, shell } = require('electron');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const http = require('node:http');
const net = require('node:net');
const path = require('node:path');
const { editorContextMenuTemplate } = require('./editor-context-menu.cjs');
const { AUTH_HEADER, createLocalSession, localRequestHeaders } = require('./local-server-session.cjs');

// Stress runs must not replace the installed app's remembered workspace.
// Both paths are supplied by the test harness and live in its temporary root.
const backgroundTest = Boolean(process.env.MATH_NOTE_STRESS_USER_DATA) &&
  process.env.MATH_NOTE_SHOW_TEST_WINDOW !== '1';
if (process.env.MATH_NOTE_STRESS_USER_DATA) {
  if (!process.env.MATH_NOTE_WORKSPACE) {
    throw new Error('An isolated desktop profile requires an isolated workspace.');
  }
  const isolatedProfile = path.resolve(process.env.MATH_NOTE_STRESS_USER_DATA);
  fs.mkdirSync(isolatedProfile, { recursive: true });
  app.setPath('userData', isolatedProfile);
  if (backgroundTest && process.platform === 'darwin') app.setActivationPolicy('accessory');
}

let mainWindow = null;
let serverProcess = null;
let activeServer = null;
let activeWorkspace = null;
let nextFlushRequestId = 1;
let quitStarted = false;
let allowQuit = false;
const flushRequests = new Map();
let noteShortcuts = {
  closeTab: 'mod+w',
  reopenTab: 'mod+shift+t',
  nextTab: 'ctrl+tab',
  previousTab: 'ctrl+shift+tab',
  goToParent: 'mod+shift+arrowup'
};

function toAccelerator(value, fallback) {
  const parts = String(value || fallback).toLowerCase().split('+').map(part => part.trim()).filter(Boolean);
  const key = parts.pop();
  if (!key || !/^(?:[a-z0-9]|tab|enter|space|escape|backspace|delete|arrow(?:up|down|left|right)|\/)$/.test(key)) {
    return toAccelerator(fallback, fallback);
  }
  const modifiers = parts.map(part => ({
    mod: 'CmdOrCtrl',
    cmd: 'Command',
    meta: 'Command',
    ctrl: 'Control',
    shift: 'Shift',
    alt: 'Alt'
  })[part]).filter(Boolean);
  if (modifiers.length !== parts.length || modifiers.length === 0) return toAccelerator(fallback, fallback);
  const electronKey = ({
    tab: 'Tab', enter: 'Enter', space: 'Space', escape: 'Escape', backspace: 'Backspace', delete: 'Delete',
    arrowup: 'Up', arrowdown: 'Down', arrowleft: 'Left', arrowright: 'Right', '/': '/'
  })[key] || key.toUpperCase();
  return [...modifiers, electronKey].join('+');
}

ipcMain.on('update-shortcuts', (_event, shortcuts) => {
  if (!shortcuts || typeof shortcuts !== 'object') return;
  noteShortcuts = { ...noteShortcuts, ...shortcuts };
  installMenu();
});

ipcMain.on('workspace-flush-complete', (_event, requestId, errorMessage) => {
  const request = flushRequests.get(requestId);
  if (!request) return;
  flushRequests.delete(requestId);
  clearTimeout(request.timeout);
  if (errorMessage) request.reject(new Error(errorMessage));
  else request.resolve();
});

function flushRenderer() {
  if (!mainWindow || mainWindow.isDestroyed()) return Promise.resolve();
  const requestId = nextFlushRequestId++;
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => {
      flushRequests.delete(requestId);
      reject(new Error('Timed out while saving pending workspace changes.'));
    }, 10000);
    flushRequests.set(requestId, { resolve, reject, timeout });
    mainWindow.webContents.send('prepare-workspace-change', requestId);
  });
}

function preferencesPath() {
  return path.join(app.getPath('userData'), 'desktop-settings.json');
}

function replaceFileSync(targetPath, contents) {
  const directory = path.dirname(targetPath);
  fs.mkdirSync(directory, { recursive: true });
  const temporaryPath = path.join(
    directory,
    `.${path.basename(targetPath)}.${process.pid}.${Date.now()}.${Math.random().toString(16).slice(2)}.tmp`
  );
  let descriptor = null;
  try {
    descriptor = fs.openSync(temporaryPath, 'wx');
    fs.writeFileSync(descriptor, contents);
    fs.fsyncSync(descriptor);
    fs.closeSync(descriptor);
    descriptor = null;
    fs.renameSync(temporaryPath, targetPath);
    try {
      const directoryDescriptor = fs.openSync(directory, 'r');
      try { fs.fsyncSync(directoryDescriptor); } finally { fs.closeSync(directoryDescriptor); }
    } catch {
      // Some platforms do not support flushing a directory handle.
    }
  } catch (error) {
    if (descriptor !== null) {
      try { fs.closeSync(descriptor); } catch {}
    }
    try { fs.unlinkSync(temporaryPath); } catch {}
    throw error;
  }
}

function atomicWriteFileSync(targetPath, contents, backupPath = `${targetPath}.bak`) {
  if (fs.existsSync(targetPath)) {
    replaceFileSync(backupPath, fs.readFileSync(targetPath));
    if (backupPath !== `${targetPath}.bak`) {
      try { fs.unlinkSync(`${targetPath}.bak`); } catch {}
    }
  }
  replaceFileSync(targetPath, contents);
}

function readSavedWorkspace() {
  try {
    const value = JSON.parse(fs.readFileSync(preferencesPath(), 'utf8'))?.workspace;
    return typeof value === 'string' && fs.existsSync(value) ? value : null;
  } catch {
    return null;
  }
}

function saveWorkspace(workspace) {
  const backupPath = path.join(app.getPath('userData'), '.math-note-backups', 'desktop-settings.json.bak');
  atomicWriteFileSync(preferencesPath(), JSON.stringify({ workspace }, null, 2), backupPath);
}

async function selectWorkspace() {
  const configured = process.env.MATH_NOTE_WORKSPACE;
  if (configured) {
    fs.mkdirSync(configured, { recursive: true });
    return path.resolve(configured);
  }

  const saved = readSavedWorkspace();
  if (saved) return saved;

  const result = await dialog.showOpenDialog({
    title: 'Choose your Math Notes workspace',
    buttonLabel: 'Use Workspace',
    properties: ['openDirectory', 'createDirectory']
  });
  if (result.canceled || !result.filePaths[0]) return null;
  saveWorkspace(result.filePaths[0]);
  return result.filePaths[0];
}

function availablePort() {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const address = probe.address();
      const port = typeof address === 'object' && address ? address.port : 0;
      probe.close(error => error ? reject(error) : resolve(port));
    });
  });
}

function runtimePaths() {
  if (app.isPackaged) {
    return {
      server: path.join(process.resourcesPath, 'desktop-server', 'server.cjs'),
      web: path.join(process.resourcesPath, 'web')
    };
  }
  return {
    server: path.join(__dirname, '..', 'desktop-server', 'server.cjs'),
    web: path.join(__dirname, '..', 'dist')
  };
}

function waitForServer(port, token, timeoutMs = 15000) {
  const deadline = Date.now() + timeoutMs;
  return new Promise((resolve, reject) => {
    const check = () => {
      const request = http.get(`http://127.0.0.1:${port}/api/runtime`, { headers: { [AUTH_HEADER]: token } }, response => {
        response.resume();
        if (response.statusCode === 200) resolve();
        else retry();
      });
      request.once('error', retry);
      request.setTimeout(1000, () => request.destroy());
    };
    const retry = () => {
      if (Date.now() >= deadline) reject(new Error('The local Math Notes service did not start.'));
      else setTimeout(check, 150);
    };
    check();
  });
}

async function startServer(workspace) {
  activeWorkspace = path.resolve(workspace);
  const port = await availablePort();
  const session = createLocalSession(port);
  const paths = runtimePaths();
  serverProcess = spawn(process.execPath, [paths.server, '--production', '--port', String(port)], {
    env: {
      ...process.env,
      HOST: '127.0.0.1',
      ELECTRON_RUN_AS_NODE: '1',
      MATH_NOTE_DESKTOP: 'true',
      MATH_NOTE_DESKTOP_TOKEN: session.token,
      MATH_NOTE_WORKSPACE: workspace,
      MATH_NOTE_DIST_DIR: paths.web
    },
    stdio: app.isPackaged ? 'ignore' : 'inherit'
  });
  const child = serverProcess;
  serverProcess.once('exit', () => {
    if (serverProcess === child) { serverProcess = null; activeServer = null; }
  });
  await waitForServer(port, session.token);
  activeServer = session;
  return port;
}

function stopServer() {
  activeServer = null;
  if (serverProcess && !serverProcess.killed) serverProcess.kill();
  serverProcess = null;
}

function sendNoteCommand(command) {
  mainWindow?.webContents.send('note-command', command);
}

async function chooseAndOpenWorkspace() {
  const result = await dialog.showOpenDialog(mainWindow, {
    title: 'Choose your Math Notes workspace',
    buttonLabel: 'Use Workspace',
    properties: ['openDirectory', 'createDirectory']
  });
  if (result.canceled || !result.filePaths[0]) return false;
  try {
    await flushRenderer();
  } catch (error) {
    dialog.showErrorBox('Workspace could not be changed', error instanceof Error ? error.message : String(error));
    return false;
  }
  saveWorkspace(result.filePaths[0]);
  stopServer();
  const port = await startServer(result.filePaths[0]);
  await clearDesktopWebCache();
  await mainWindow.loadURL(`http://127.0.0.1:${port}`);
  return true;
}

ipcMain.handle('choose-workspace', () => chooseAndOpenWorkspace());
ipcMain.handle('get-workspace-path', () => activeWorkspace);
ipcMain.handle('show-workspace-in-folder', () => {
  if (!activeWorkspace || !fs.existsSync(activeWorkspace)) return false;
  shell.showItemInFolder(activeWorkspace);
  return true;
});

function installMenu() {
  const template = [
    ...(process.platform === 'darwin' ? [{
      label: app.name,
      submenu: [{ role: 'about' }, { type: 'separator' }, { role: 'quit' }]
    }] : []),
    {
      label: 'File',
      submenu: [
        {
          label: 'Open Workspace…',
          accelerator: 'CmdOrCtrl+O',
          click: () => { void chooseAndOpenWorkspace(); }
        },
        { type: 'separator' },
        { label: 'Close Note Tab', accelerator: toAccelerator(noteShortcuts.closeTab, 'mod+w'), click: () => sendNoteCommand('close-tab') },
        { label: 'Reopen Closed Note Tab', accelerator: toAccelerator(noteShortcuts.reopenTab, 'mod+shift+t'), click: () => sendNoteCommand('reopen-tab') },
        { type: 'separator' },
        { label: 'Close Window', accelerator: 'CmdOrCtrl+Shift+W', role: 'close' }
      ]
    },
    {
      label: 'Navigate',
      submenu: [
        { label: 'Go to Nearest Parent Block', accelerator: toAccelerator(noteShortcuts.goToParent, 'mod+shift+arrowup'), click: () => sendNoteCommand('go-to-parent') },
        { type: 'separator' },
        { label: 'Next Note Tab', accelerator: toAccelerator(noteShortcuts.nextTab, 'ctrl+tab'), click: () => sendNoteCommand('next-tab') },
        { label: 'Previous Note Tab', accelerator: toAccelerator(noteShortcuts.previousTab, 'ctrl+shift+tab'), click: () => sendNoteCommand('previous-tab') }
      ]
    },
    { label: 'Edit', submenu: [
      { label: 'Undo', accelerator: 'CmdOrCtrl+Z', click: () => { void routeUndoRedo('undo'); } },
      { label: 'Redo', accelerator: 'CmdOrCtrl+Shift+Z', click: () => { void routeUndoRedo('redo'); } },
      { type: 'separator' }, { role: 'cut' }, { role: 'copy' }, { role: 'paste' }, { role: 'selectAll' }
    ] },
    { label: 'View', submenu: [{ role: 'reload' }, { role: 'toggleDevTools' }, { type: 'separator' }, { role: 'resetZoom' }, { role: 'zoomIn' }, { role: 'zoomOut' }, { role: 'togglefullscreen' }] }
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

async function routeUndoRedo(direction) {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  const contents = mainWindow.webContents;
  try {
    const ordinaryFieldFocused = await contents.executeJavaScript(`(() => {
      const element = document.activeElement;
      return element instanceof HTMLElement && !!element.closest('input, textarea, select, [contenteditable="true"]') && !element.closest('.cm-content');
    })()`);
    if (ordinaryFieldFocused) {
      if (direction === 'undo') contents.undo();
      else contents.redo();
      return;
    }
  } catch { /* The renderer may be navigating; fall through to its command handler. */ }
  sendNoteCommand(direction);
}

async function clearDesktopWebCache() {
  // Keep localStorage/IndexedDB recovery drafts and user preferences. Desktop
  // loads its bundled files directly, so a PWA worker must not bypass auth.
  await mainWindow.webContents.session.clearStorageData({
    origin: activeServer.origin, storages: ['serviceworkers', 'cachestorage']
  });
}

async function createWindow() {
  const workspace = await selectWorkspace();
  if (!workspace) {
    app.quit();
    return;
  }
  saveWorkspace(workspace);
  const port = await startServer(workspace);
  mainWindow = new BrowserWindow({
    ...(backgroundTest ? { show: false, focusable: false, skipTaskbar: true } : {}),
    width: 1280,
    height: 820,
    minWidth: 760,
    minHeight: 520,
    title: 'Math Note Editor',
    webPreferences: {
      ...(backgroundTest ? { backgroundThrottling: false } : {}),
      contextIsolation: true,
      nodeIntegration: false,
      preload: path.join(__dirname, 'preload.cjs')
    }
  });
  mainWindow.webContents.session.webRequest.onBeforeSendHeaders(
    { urls: ['http://*/*', 'https://*/*'] },
    (details, callback) => callback({ requestHeaders: localRequestHeaders(details, activeServer,
      mainWindow && !mainWindow.isDestroyed() ? mainWindow.webContents.id : undefined) })
  );
  await clearDesktopWebCache();
  installMenu();
  mainWindow.webContents.on('context-menu', async (_event, params) => {
    let selectedSpelling = null;
    const contents = mainWindow.webContents;
    if (params.isEditable && contents.session.spellCheckerEnabled &&
        (!params.misspelledWord || !params.dictionarySuggestions?.length || !params.spellcheckEnabled)) {
      try {
        const args = [params.selectionText?.trim().slice(0, 81), params.x, params.y, params.misspelledWord];
        selectedSpelling = await contents.executeJavaScript(
          `window.mathNotesDesktop.checkSelectedSpelling(...${JSON.stringify(args)})`
        );
        if (Number.isSafeInteger(selectedSpelling?.id)) {
          const id = selectedSpelling.id;
          selectedSpelling.replace = async suggestion => {
            if (contents.isDestroyed()) return;
            const selected = await contents.executeJavaScript(`window.mathNotesDesktop.selectSpellingTarget(${id})`);
            if (selected) await contents.insertText(suggestion);
          };
        }
      } catch { /* Keep the ordinary edit menu if spelling lookup is unavailable. */ }
    }
    let workspaceHistory = null;
    if (params.isEditable) {
      try {
        const isWorkspaceEditor = await mainWindow.webContents.executeJavaScript(
          `!!document.elementFromPoint(${Number(params.x)}, ${Number(params.y)})?.closest('.cm-editor')`
        );
        if (isWorkspaceEditor) workspaceHistory = {
          undo: () => sendNoteCommand('undo'),
          redo: () => sendNoteCommand('redo')
        };
      } catch { /* Fall back to native edit actions if the renderer is unavailable. */ }
    }
    const template = editorContextMenuTemplate(params, mainWindow.webContents, selectedSpelling, workspaceHistory);
    if (workspaceHistory) {
      template.push({ type: 'separator' });
      ['Copy source reference', 'Copy source with text', 'Copy block reference'].forEach((label, index) => {
        if (index < 2 && !params.selectionText) return;
        template.push({ label, click: () => contents.executeJavaScript(
          `window.dispatchEvent(new CustomEvent('desktop-copy-source', { detail: ${index} }))`, true) });
      });
    }
    if (template.length) Menu.buildFromTemplate(template).popup({ window: mainWindow });
  });
  const openExternal = url => {
    try {
      const parsed = new URL(url);
      if (parsed.protocol === 'https:' || parsed.protocol === 'http:' || parsed.protocol === 'mailto:') {
        void shell.openExternal(parsed.href).catch(() => {});
      }
    } catch {}
  };
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    openExternal(url);
    return { action: 'deny' };
  });
  let pendingNavigation = null;
  let preparingNavigation = false;
  mainWindow.webContents.on('will-navigate', (event, url) => {
    try {
      if (new URL(url).origin === activeServer?.origin) { pendingNavigation = url; return; }
    } catch {}
    event.preventDefault();
    openExternal(url);
  });
  mainWindow.webContents.on('will-redirect', (event, url) => {
    try { if (new URL(url).origin === activeServer?.origin) return; } catch {}
    event.preventDefault();
  });
  mainWindow.webContents.on('did-finish-load', () => { pendingNavigation = null; });
  mainWindow.webContents.on('will-prevent-unload', event => {
    // Do not override the renderer's cancellation. Keep it alive while saving:
    // keepalive fetches can otherwise lose their frame identity and credential.
    if (allowQuit) { event.preventDefault(); return; }
    if (preparingNavigation || quitStarted) return;
    preparingNavigation = true;
    const contents = mainWindow.webContents;
    const origin = activeServer?.origin;
    const target = pendingNavigation || contents.getURL();
    void flushRenderer().finally(() => { preparingNavigation = false; pendingNavigation = null; }).then(() => {
      if (contents.isDestroyed() || activeServer?.origin !== origin) return;
      return contents.loadURL(target);
    }).catch(error => {
      if (!contents.isDestroyed() && error?.code !== 'ERR_ABORTED') {
        dialog.showErrorBox('Could not reload the workspace', error instanceof Error ? error.message : String(error));
      }
    });
  });
  await mainWindow.loadURL(`http://127.0.0.1:${port}`);
  mainWindow.on('close', event => {
    if (allowQuit) return;
    event.preventDefault();
    void requestQuit();
  });
}

async function requestQuit() {
  if (quitStarted) return;
  quitStarted = true;
  try {
    await flushRenderer();
  } catch (error) {
    if (backgroundTest) {
      console.error('Desktop test could not flush changes', error);
      app.exit(1);
      return;
    }
    const choice = dialog.showMessageBoxSync(mainWindow, {
      type: 'warning',
      buttons: ['Keep App Open', 'Quit Anyway'],
      defaultId: 0,
      cancelId: 0,
      message: 'Some workspace changes could not be saved.',
      detail: error instanceof Error ? error.message : String(error)
    });
    if (choice === 0) {
      quitStarted = false;
      return;
    }
  }
  allowQuit = true;
  stopServer();
  app.quit();
}

app.whenReady().then(createWindow).catch(error => {
  if (backgroundTest) { console.error(error); app.exit(1); return; }
  dialog.showErrorBox('Math Note Editor could not start', error instanceof Error ? error.message : String(error));
  app.quit();
});

app.on('before-quit', event => {
  if (allowQuit || !mainWindow || mainWindow.isDestroyed()) {
    stopServer();
    return;
  }
  event.preventDefault();
  void requestQuit();
});
app.on('window-all-closed', () => app.quit());
