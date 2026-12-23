import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { once } from 'node:events';
import { execFileSync } from 'node:child_process';
import { _electron as electron } from 'playwright';

const projectDir = path.resolve(import.meta.dirname, '..');
const { version } = JSON.parse(await fs.readFile(path.join(projectDir, 'package.json'), 'utf8'));
const root = await fs.mkdtemp(path.join(os.tmpdir(), 'math-note-desktop-security-'));
const workspace = path.join(root, 'first');
const otherWorkspace = path.join(root, 'second');
const profile = path.join(root, 'profile');
await Promise.all([workspace, otherWorkspace, profile].map(dir => fs.mkdir(dir)));
const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=';
const externalHeaders = [];
const external = http.createServer((req, res) => {
  externalHeaders.push(req.headers['x-math-note-session']);
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Headers', 'x-math-note-session');
  res.end('external resource');
});
external.listen(0, '127.0.0.1');
await once(external, 'listening');
const externalUrl = `http://127.0.0.1:${external.address().port}`;
let desktop;
let succeeded = false;
let stage = 'launch';
const checkpoint = name => { stage = name; console.log(`Desktop smoke: ${name}`); };
// Electron shutdown and main-process evaluation do not always inherit a
// Playwright timeout. A hung app must fail CI rather than keep it alive forever.
const watchdog = setTimeout(() => {
  console.error(`Desktop smoke timed out during ${stage}. Isolated test data: ${root}`);
  try { desktop?.process().kill('SIGKILL'); }
  finally { process.exit(1); }
}, 300_000);
try {
  const env = { ...process.env, MATH_NOTE_WORKSPACE: workspace, MATH_NOTE_STRESS_USER_DATA: profile };
  delete env.ELECTRON_RUN_AS_NODE;
  const executablePath = process.env.MATH_NOTE_PACKAGED_EXECUTABLE;
  desktop = await electron.launch({ executablePath, args: executablePath ? [] : [projectDir], cwd: projectDir, env, timeout: 45_000 });
  assert.equal(await desktop.evaluate(({ app }) => app.getVersion()), version);
  if (executablePath) assert.equal(await desktop.evaluate(({ app }) => app.isPackaged), true);
  const page = await desktop.firstWindow();
  if (env.MATH_NOTE_SHOW_TEST_WINDOW !== '1') {
    assert.deepEqual(await desktop.evaluate(({ BrowserWindow }) => {
      const [win] = BrowserWindow.getAllWindows();
      return [win.isVisible(), win.isFocused(), process.platform === 'linux' ? undefined : win.isFocusable(),
        win.webContents.getBackgroundThrottling()];
    }), [false, false, process.platform === 'linux' ? undefined : false, false]);
  }
  checkpoint('workspace checks');
  await desktop.evaluate(({ session }) => {
    globalThis.securityRequestDiagnostics = [];
    session.defaultSession.webRequest.onSendHeaders(details => {
      const { origin, pathname } = new URL(details.url);
      globalThis.securityRequestDiagnostics.push({ origin, path: pathname, initiator: details.initiatorOrigin,
        method: details.method, type: details.resourceType, contents: details.webContentsId,
        frame: details.frame?.url, parent: details.frame?.parent?.url,
        authenticated: Object.keys(details.requestHeaders).some(name => name.toLowerCase() === 'x-math-note-session') });
    });
  });
  const failures = [];
  page.on('pageerror', error => failures.push(error.message));
  page.on('dialog', dialog => {
    // Electron can cancel the unload before CDP handles its corresponding
    // beforeunload notification. Do not let Playwright's automatic handler
    // turn that already-closed notification into an unhandled rejection.
    void dialog.dismiss().catch(error => {
      if (!/No dialog is showing/.test(error.message)) failures.push(error.message);
    });
  });
  await page.waitForURL(/^http:\/\/127\.0\.0\.1:\d+\//, { timeout: 45_000 });
  await page.getByRole('button', { name: 'Search', exact: true }).waitFor();
  const origin = new URL(page.url()).origin;
  const runtime = await page.evaluate(async () => (await fetch('/api/runtime')).json());
  assert.equal(runtime.desktop, true);
  assert.equal(runtime.workspaceName, 'first');
  if (executablePath) {
    // A previous package can have the same release version. Verify its client
    // fingerprint too, so a stale unpacked app cannot pass this release check.
    const commit = process.env.GITHUB_SHA?.slice(0, 7) || execFileSync('git', ['rev-parse', '--short=7', 'HEAD'], { cwd: projectDir, encoding: 'utf8' }).trim();
    await page.getByLabel('Open settings', { exact: true }).click();
    assert.ok((await page.getByTestId('build-info').textContent()).includes(`Version ${version}`));
    assert.equal(await page.getByLabel(`View commit ${commit} on GitHub`).textContent(), commit);
    await page.keyboard.press('Escape');
  }
  for (const route of ['/', '/api/runtime', '/api/events', '/assets/missing.png']) {
    assert.equal((await fetch(origin + route)).status, 401, route);
  }
  const note = await page.evaluate(async () => {
    const events = new EventSource('/api/events');
    await new Promise((resolve, reject) => {
      events.onopen = resolve; events.onerror = () => reject(new Error('Live updates did not connect'));
    });
    const event = new Promise(resolve => { events.onmessage = () => resolve(true); });
    const response = await fetch('/api/blocks', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: 'Private desktop note', label: 'security:private', content: '# Heading\nSaved through the desktop.' })
    });
    if (!response.ok) throw new Error('Authenticated desktop save failed');
    const saved = await response.json();
    await Promise.race([event, new Promise((_, reject) => setTimeout(() => reject(new Error('Missing live update')), 5000))]);
    events.close();
    localStorage.setItem('security-draft-retained', 'draft');
    return saved;
  });
  const noteName = (await fs.readdir(workspace)).find(file => file.includes(note.id) && file.endsWith('.md'));
  assert.ok(noteName);
  assert.match(await fs.readFile(path.join(workspace, noteName), 'utf8'), /Saved through the desktop/);
  assert.equal(await page.evaluate(async image => {
    const saved = await fetch('/api/assets', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ filePath: 'assets/security.png', content: 'data:image/png;base64,' + image }) });
    if (!saved.ok) return false;
    return new Promise(resolve => {
      const img = document.createElement('img'); img.onload = () => resolve(true); img.onerror = () => resolve(false);
      img.src = '/api/assets/security.png'; document.body.append(img);
    });
  }, png), true);
  await page.reload();
  await page.getByRole('button', { name: 'Search', exact: true }).waitFor();
  assert.equal(await page.evaluate(() => localStorage.getItem('security-draft-retained')), 'draft');
  assert.equal(await page.evaluate(async () => (await navigator.serviceWorker.getRegistrations()).length), 0);
  assert.equal(await page.evaluate(() => Object.keys(window.mathNotesDesktop).some(key => /token|secret|credential/i.test(key))), false);
  await page.getByRole('button', { name: 'Search', exact: true }).click();
  const search = page.getByPlaceholder('Search blocks or create new...');
  await search.fill('security:private');
  await search.press('Enter');
  // Opening a cold tab loads its source asynchronously. Never fill whichever
  // editor is active while the search selection is still completing.
  const panel = page.locator('[role="tabpanel"][aria-hidden="false"]').filter({ has: page.getByTestId(`block-metadata-header-${note.id}`) });
  const editor = panel.locator('.cm-content').first();
  await editor.getByText('Saved through the desktop.', { exact: false }).waitFor();
  await editor.fill('An edit saved while reloading the desktop window.');
  await page.reload();
  await page.getByRole('button', { name: 'Search', exact: true }).waitFor();
  const deadline = Date.now() + 5000;
  while (!(await fs.readFile(path.join(workspace, noteName), 'utf8')).includes('An edit saved while reloading the desktop window.')) {
    if (Date.now() > deadline) throw new Error('The note edit did not reach its file across an immediate reload');
    await new Promise(resolve => setTimeout(resolve, 100));
  }

  // A failed flush cancels reload and keeps the actual editor available.
  await desktop.evaluate(({ dialog }) => {
    globalThis.originalReloadErrorBox = dialog.showErrorBox;
    globalThis.reloadError = null;
    dialog.showErrorBox = (title, message) => { globalThis.reloadError = { title, message }; };
  });
  const failedSaveRoute = `**/api/blocks/${note.id}`;
  await page.route(failedSaveRoute, route => route.request().method() === 'PUT'
    ? route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ error: 'Isolated test save failure' }) })
    : route.continue());
  await editor.fill('An unsaved edit must remain after a failed reload.');
  let reloads = 0;
  const countReload = () => { reloads++; };
  page.on('domcontentloaded', countReload);
  await page.evaluate(() => { window.location.reload(); });
  const failureDeadline = Date.now() + 6000;
  while (!(await desktop.evaluate(() => globalThis.reloadError))) {
    if (Date.now() > failureDeadline) throw new Error('A failed reload did not report its save error');
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  assert.equal(reloads, 0, 'A failed save must cancel reload');
  assert.equal(await editor.textContent(), 'An unsaved edit must remain after a failed reload.');
  page.off('domcontentloaded', countReload);
  await page.unroute(failedSaveRoute);
  await desktop.evaluate(({ dialog }) => { dialog.showErrorBox = globalThis.originalReloadErrorBox; });
  await page.reload();
  await editor.waitFor();
  assert.match(await fs.readFile(path.join(workspace, noteName), 'utf8'), /An unsaved edit must remain after a failed reload\./);

  // Native Edit-menu commands must restore the workspace editor's selection,
  // not just change text or invoke Chromium's independent DOM undo stack.
  await page.getByRole('button', { name: 'Search', exact: true }).click();
  await search.fill('security:private'); await search.press('Enter');
  await editor.fill('abc'); await editor.press('End'); await page.keyboard.type('de');
  for (const [label, text, caret] of [['Undo', 'abc', 3], ['Redo', 'abcde', 5]]) {
    await desktop.evaluate(({ Menu }, label) => {
      Menu.getApplicationMenu().items.find(item => item.label === 'Edit').submenu.items
        .find(item => item.label === label).click();
    }, label);
    await page.waitForFunction(({ text, caret }) => {
      const root = document.querySelector('[role="tabpanel"][aria-hidden="false"] .cm-content');
      const selection = window.getSelection();
      if (root?.textContent !== text || document.activeElement !== root || !root.contains(selection?.focusNode)) return false;
      const range = document.createRange(); range.selectNodeContents(root);
      range.setEnd(selection.focusNode, selection.focusOffset);
      return range.toString().length === caret;
    }, { text, caret }, { timeout: 5000 });
  }

  checkpoint('diagram compilation');
  // Exercise the actual isolated diagram frame and TeX worker under desktop
  // authentication, rather than assuming ordinary API/image tests cover it.
  assert.match(await page.evaluate(async () => {
    const frame = document.createElement('iframe'); frame.src = '/tikz-renderer.html'; document.body.append(frame);
    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error('Authenticated diagram timed out')), 45_000);
      window.addEventListener('message', function onMessage(event) {
        if (event.source !== frame.contentWindow || !event.data?.mathNoteTikz) return;
        if (event.data.ready) frame.contentWindow.postMessage({ mathNoteTikz: true, id: 1,
          source: String.raw`\begin{tikzcd}A \arrow[r, "f"] & B\end{tikzcd}` }, '*');
        else if (event.data.svg || event.data.error) {
          clearTimeout(timeout); window.removeEventListener('message', onMessage); frame.remove();
          if (event.data.error) reject(new Error(event.data.error)); else resolve(event.data.svg);
        }
      });
    });
  }), /<svg/);

  assert.equal(await page.evaluate(async url => (await fetch(url)).text(), externalUrl), 'external resource');
  assert.equal(await page.evaluate(async url => (await fetch(url, { headers: { 'X-Math-Note-Session': 'forged' } })).text(), externalUrl), 'external resource');
  assert.ok(externalHeaders.length >= 2);
  assert.ok(externalHeaders.every(header => header === undefined), 'Credential leaked to another server');

  checkpoint('window isolation');
  // A second window sharing the default session must not inherit app authority.
  assert.equal(await desktop.evaluate(async ({ BrowserWindow }, url) => {
    const untrusted = new BrowserWindow({ show: false, webPreferences: { contextIsolation: true, nodeIntegration: false } });
    try {
      await untrusted.loadURL(url + '/api/runtime');
      return await untrusted.webContents.executeJavaScript('document.body.textContent');
    } finally { untrusted.destroy(); }
  }, origin).then(text => JSON.parse(text).error), 'Open this workspace through the desktop app.');

  checkpoint('workspace switching');
  await desktop.evaluate(({ dialog, shell }, nextWorkspace) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [nextWorkspace] });
    shell.openExternal = async () => {};
  }, otherWorkspace);
  await Promise.allSettled([
    page.waitForURL(url => url.origin !== origin && url.hostname === '127.0.0.1', { timeout: 30_000 }),
    page.evaluate(() => window.mathNotesDesktop.chooseWorkspace())
  ]);
  assert.notEqual(new URL(page.url()).origin, origin);
  await page.getByRole('button', { name: 'Search', exact: true }).waitFor();
  const nextOrigin = new URL(page.url()).origin;
  const startupScripts = await desktop.evaluate((_, nextOrigin) => globalThis.securityRequestDiagnostics.filter(
    request => request.origin === nextOrigin && request.type === 'script' && request.path.startsWith('/assets/')
  ), nextOrigin);
  assert.ok(startupScripts.length > 0, 'The second workspace must load its own frontend bundle');
  assert.ok(startupScripts.every(request => request.authenticated), 'Second workspace bundle requests must be authenticated');
  assert.ok(startupScripts.some(request => request.initiator === nextOrigin), 'Chromium must identify the new document as the initiator');
  assert.equal(await page.evaluate(async () => (await (await fetch('/api/runtime')).json()).workspaceName), 'second');
  assert.equal(await page.evaluate(async () => (await fetch('/api/blocks')).ok), true);
  await page.evaluate(() => {
    const link = document.createElement('a'); link.href = '/?navigation=after-switch'; document.body.append(link); link.click();
  });
  await page.waitForURL(/navigation=after-switch/);
  await page.getByRole('button', { name: 'Search', exact: true }).waitFor();
  assert.deepEqual(failures, []);
  succeeded = true;
  console.log('Desktop security passed: automatic auth, private files, saves, guarded reloads and save failures, images, native undo/redo selections, TikZ diagrams, live updates, draft storage, external header isolation, window isolation, workspace switching and navigation.');
} catch (error) {
  console.error(`Desktop smoke failed during ${stage}:`, error);
  if (desktop) console.error('Request diagnostics:', await Promise.race([
    desktop.evaluate(() => globalThis.securityRequestDiagnostics?.slice(-30)).catch(() => 'unavailable'),
    new Promise(resolve => setTimeout(() => resolve('diagnostics timed out'), 5000))
  ]));
  throw error;
} finally {
  checkpoint('shutdown');
  if (desktop) {
    let closeTimer;
    await Promise.race([
      desktop.close().catch(() => {}),
      new Promise(resolve => { closeTimer = setTimeout(() => {
        console.error('Desktop shutdown stalled; terminating the isolated test app.');
        process.exitCode = 1;
        desktop.process().kill('SIGKILL');
        resolve();
      }, 10_000); })
    ]);
    clearTimeout(closeTimer);
  }
  external.closeAllConnections();
  await new Promise(resolve => external.close(resolve));
  if (succeeded && !process.exitCode) await fs.rm(root, { recursive: true, force: true });
  else console.error(`Isolated security test data retained: ${root}`);
  clearTimeout(watchdog);
}
