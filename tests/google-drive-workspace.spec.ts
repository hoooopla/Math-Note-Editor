import { createHash } from 'node:crypto';
import { expect, test, type Page, type Route } from 'playwright/test';
import { mkdir, writeFile, readFile } from 'node:fs/promises';

const note = `---\nid: drive-note\ntitle: Drive Note\nlabel: cloud/note\n---\nOriginal Drive content`;
const imageSvg = '<svg xmlns="http://www.w3.org/2000/svg" width="2" height="2"><rect width="2" height="2"/></svg>';
const imageGif = Buffer.from('R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==', 'base64');

async function installGoogleDriveMock(
    page: Page,
    nestedSettings?: string,
    withAssets = false,
    options: { keepServerWorkspace?: boolean; failRootListing?: boolean } = {}
) {
    let patched = 0;
    const metadata: Record<string, unknown> = {};
    const fileInfo = () => ({ id: 'file-1', name: 'Drive Note.md', version: remoteVersion,
        parents: ['folder-1'], trashed: false, capabilities: { canModifyContent: true },
        sha256Checksum: createHash('sha256').update(noteText).digest('hex'), ...metadata });
    let remoteVersion = '1';
    let noteText = withAssets ? `${note}\n<img src="assets/figures/test-image.svg" width="2" />\n<img src="/api/assets/figures/test-image.svg" width="2" />` : note;
    let settingsText: string | null = nestedSettings ?? null;
    let settingsVersion = nestedSettings ? 1 : 0;
    let settingsWrites = 0;
    let uploadedImage = false;
    let trashedNote = false;
    const settingsName = nestedSettings ? 'settings.json' : '.math-note-settings.json';
    const uploadedSettings = (body: string | null) => {
        const match = body?.match(/Content-Type: application\/json; charset=UTF-8\r\n\r\n([\s\S]*?)\r\n--math-note-/g);
        const last = match?.at(-1)?.match(/\r\n\r\n([\s\S]*?)\r\n--math-note-/);
        return last?.[1] || '{}';
    };
    if (!options.keepServerWorkspace) {
        await page.route('**/api/blocks?metaOnly=true', route => route.abort());
    }
    await page.route('https://accounts.google.com/gsi/client', route => route.fulfill({
        contentType: 'application/javascript',
        body: `window.google={accounts:{oauth2:{initTokenClient:(options)=>({callback:options.callback,requestAccessToken(){window.__driveRequestHadUserActivation=navigator.userActivation.isActive;this.callback({access_token:'test-token',expires_in:3600})}}),revoke:(_,done)=>done()}},picker:{ViewId:{FOLDERS:'folders'},DocsViewMode:{LIST:'list'},Action:{PICKED:'picked',CANCEL:'cancel'},DocsView:class{setIncludeFolders(){return this}setSelectFolderEnabled(){return this}setMode(){return this}},PickerBuilder:class{setAppId(){return this}setDeveloperKey(){return this}setOAuthToken(){return this}addView(){return this}setCallback(callback){this.callback=callback;return this}build(){return{setVisible:()=>this.callback({action:'picked',docs:[{id:'folder-1',name:'Shared Math Notes'}]})}}}}};`
    }));
    await page.route('https://apis.google.com/js/api.js', route => route.fulfill({
        contentType: 'application/javascript',
        body: `window.gapi={load:(_,options)=>options.callback()};`
    }));
    await page.route('https://www.googleapis.com/**', async (route: Route) => {
        const request = route.request();
        const url = new URL(request.url());
        if (url.pathname === '/drive/v3/files' && request.method() === 'GET') {
            const query = url.searchParams.get('q') || '';
            const rootQuery = query.includes("'folder-1' in parents");
            if (options.failRootListing && rootQuery) {
                return route.fulfill({ status: 503, body: 'Temporary Drive listing failure' });
            }
            const settingFolderQuery = query.includes("'setting-folder' in parents");
            const assetsQuery = query.includes("'assets-folder' in parents");
            const figuresQuery = query.includes("'figures-folder' in parents");
            return route.fulfill({ json: { files: [
                ...(rootQuery ? [{ ...fileInfo(), mimeType: 'text/markdown' }] : []),
                ...(nestedSettings && rootQuery ? [{ id: 'setting-folder', name: 'setting', mimeType: 'application/vnd.google-apps.folder' }] : []),
                ...(settingsText && (nestedSettings ? settingFolderQuery : rootQuery) ? [{ id: 'settings-1', name: settingsName, mimeType: 'application/json', version: String(settingsVersion) }] : []),
                ...(withAssets && rootQuery ? [{ id: 'assets-folder', name: 'assets', mimeType: 'application/vnd.google-apps.folder' }] : []),
                ...(withAssets && assetsQuery ? [{ id: 'figures-folder', name: 'figures', mimeType: 'application/vnd.google-apps.folder' }] : []),
                ...(withAssets && figuresQuery ? [{ id: 'image-1', name: 'test-image.svg', mimeType: 'image/svg+xml', version: '1' }] : []),
                ...(uploadedImage && figuresQuery ? [{ id: 'image-2', name: 'new.gif', mimeType: 'image/gif', version: '1' }] : [])
            ] } });
        }
        if (url.pathname === '/drive/v3/files/file-1' && url.searchParams.get('alt') === 'media') {
            return route.fulfill({ contentType: 'text/plain', body: noteText });
        }
        if (url.pathname === '/drive/v3/files/image-1' && url.searchParams.get('alt') === 'media') {
            return route.fulfill({ contentType: 'image/svg+xml', body: imageSvg });
        }
        if (url.pathname === '/drive/v3/files/image-2' && url.searchParams.get('alt') === 'media') {
            return route.fulfill({ contentType: 'image/gif', body: imageGif });
        }
        if (url.pathname === '/drive/v3/files/file-1' && request.method() === 'PATCH') {
            trashedNote = request.postDataJSON()?.trashed === true;
            return route.fulfill({ json: { id: 'file-1' } });
        }
        if (url.pathname === '/drive/v3/files/file-1') {
            return route.fulfill({ json: fileInfo() });
        }
        if (url.pathname === '/drive/v3/files/settings-1' && url.searchParams.get('alt') === 'media') {
            return route.fulfill({ contentType: 'application/json', body: settingsText || '{}' });
        }
        if (url.pathname === '/drive/v3/files/settings-1') {
            return route.fulfill({ json: { id: 'settings-1', name: settingsName, version: String(settingsVersion) } });
        }
        if (url.pathname === '/upload/drive/v3/files/file-1' && request.method() === 'PATCH') {
            patched += 1;
            remoteVersion = String(Number(remoteVersion) + 1);
            const match = request.postData()?.match(/Content-Type: text\/markdown; charset=UTF-8\r\n\r\n([\s\S]*?)\r\n--math-note-/);
            if (match) noteText = match[1];
            return route.fulfill({ json: fileInfo() });
        }
        if (url.pathname === '/upload/drive/v3/files' && request.method() === 'POST') {
            if (withAssets && request.postData()?.includes('"name":"new.gif"')) {
                expect(request.postData()).toContain('"parents":["figures-folder"]');
                expect(request.postDataBuffer()?.includes(imageGif)).toBe(true);
                uploadedImage = true;
                return route.fulfill({ json: { id: 'image-2', name: 'new.gif', version: '1' } });
            }
            settingsText = uploadedSettings(request.postData());
            settingsVersion += 1;
            settingsWrites += 1;
            return route.fulfill({ json: { id: 'settings-1', name: settingsName, version: '1' } });
        }
        if (url.pathname === '/upload/drive/v3/files/settings-1' && request.method() === 'PATCH') {
            settingsText = uploadedSettings(request.postData());
            settingsVersion += 1;
            settingsWrites += 1;
            return route.fulfill({ json: { id: 'settings-1', name: settingsName, version: String(settingsVersion) } });
        }
        return route.fulfill({ status: 404, body: 'Unexpected mocked Drive request' });
    });
    return {
        metadata, patched: () => patched, settings: () => settingsText, settingsWrites: () => settingsWrites,
        trashedNote: () => trashedNote,
        uploadedImage: () => uploadedImage,
        setRemoteVersion: (value: string) => { remoteVersion = value; },
        setRemoteNote: (value: string) => { noteText = value; remoteVersion = String(Number(remoteVersion) + 1); },
        note: () => noteText,
        setRemoteSettings: (text: string) => { settingsText = text; settingsVersion += 1; }
    };
}

test('Drive relabel history restores a combined title and rejects a later remote edit', async ({ page }) => {
    const drive = await installGoogleDriveMock(page);
    await page.goto('/');
    await page.getByRole('button', { name: 'Choose Google Drive Folder' }).click();
    await expect(page.getByRole('tab', { name: /Drive Note/ })).toBeVisible();
    await page.evaluate(async () => {
        const apiUrl = '/src/store/api.ts';
        const { api } = await import(apiUrl) as typeof import('../src/store/api');
        const moved = await api.commitRelabel(await api.previewRelabel('cloud/note', 'cloud/renamed'));
        const saved = await api.updateBlock('drive-note', { ...moved.updatedBlocks[0], title: 'Combined title' });
        const inverse = await api.previewRelabel('cloud/renamed', 'cloud/note');
        inverse.historyRestore = { expected: [saved.block], desired: moved.previousBlocks! };
        await api.commitRelabel(inverse);
    });
    expect(drive.note()).toContain('title: Drive Note');
    expect(drive.note()).toContain('label: cloud/note');
    const changed = drive.note().replace('Original Drive content', 'Remote content must survive');
    const plan = await page.evaluate(async () => {
        const apiUrl = '/src/store/api.ts';
        const { api } = await import(apiUrl) as typeof import('../src/store/api');
        const block = (await api.loadBlockContent('drive-note'))!;
        const plan = await api.previewRelabel('cloud/note', 'cloud/renamed');
        plan.historyRestore = { expected: [block], desired: [{ ...block, label: 'cloud/renamed' }] };
        return plan;
    });
    const writes = drive.patched();
    drive.setRemoteNote(changed);
    const rejected = await page.evaluate(async plan => {
        const apiUrl = '/src/store/api.ts';
        const { api } = await import(apiUrl) as typeof import('../src/store/api');
        try { await api.commitRelabel(plan); return false; } catch { return true; }
    }, plan);
    expect(rejected).toBe(true);
    expect(drive.patched()).toBe(writes);
    expect(drive.note()).toBe(changed);
});

test('clears the previous workspace before a newly selected Drive folder loads', async ({ page }) => {
    await installGoogleDriveMock(page, undefined, false, { keepServerWorkspace: true, failRootListing: true });
    await page.goto('/');
    await expect(page.getByRole('tab').first()).toBeVisible();
    const previousTabCount = await page.getByRole('tab').count();
    expect(previousTabCount).toBeGreaterThan(0);

    await page.getByRole('button', { name: 'Google Drive', exact: true }).click();

    await expect(page.getByText('Shared Math Notes')).toBeVisible();
    await expect(page.getByRole('tab')).toHaveCount(0);
    await expect(page.locator('[role="tabpanel"]')).toHaveCount(0);
    await expect(page.getByRole('alert')).toContainText(/failed|failure/i);
});

test('signs in, picks a folder, loads a note, and saves edits to Drive', async ({ page }) => {
    const drive = await installGoogleDriveMock(page);
    await page.goto('/');
    await expect(page.getByRole('button', { name: 'Choose Google Drive Folder' })).toBeVisible();
    await page.getByRole('button', { name: 'Choose Google Drive Folder' }).click();
    expect(await page.evaluate(() => (window as any).__driveRequestHadUserActivation)).toBe(true);

    await expect(page.getByText('Shared Math Notes')).toBeVisible();
    await expect(page.getByRole('tab', { name: /Drive Note/ })).toBeVisible();
    const editor = page.locator('[role="tabpanel"][aria-hidden="false"] .cm-content').first();
    await expect(editor).toContainText('Original Drive content');
    await editor.fill('Edited in the browser');
    await editor.blur();
    await expect.poll(drive.patched).toBeGreaterThan(0);

    await editor.fill('Edited a second time');
    await editor.blur();
    await expect.poll(drive.patched).toBe(2);
    await expect(page.getByRole('alert')).toHaveCount(0);

    await page.getByRole('button', { name: 'Disconnect Google Drive' }).click();
    await expect(page.getByRole('button', { name: 'Choose Google Drive Folder' })).toBeVisible();
});

test('connected Drive controls fit a medium-width toolbar', async ({ page }) => {
    await installGoogleDriveMock(page);
    await page.setViewportSize({ width: 768, height: 700 });
    await page.goto('/');
    await page.getByRole('button', { name: 'Choose Google Drive Folder' }).click();
    await expect(page.getByText('Shared Math Notes', { exact: true })).toBeVisible();
    const widths = await page.getByTestId('app-toolbar').evaluate(element => ({ visible: element.clientWidth, total: element.scrollWidth }));
    expect(widths.total).toBeLessThanOrEqual(widths.visible + 1);
});

test('reports a blocked Google sign-in popup', async ({ page }) => {
    await page.route('**/api/blocks?metaOnly=true', route => route.abort());
    await page.route('https://accounts.google.com/gsi/client', route => route.fulfill({
        contentType: 'application/javascript',
        body: `window.google={accounts:{oauth2:{initTokenClient:(options)=>({requestAccessToken(){options.error_callback({type:'popup_failed_to_open'})}})}}};`
    }));
    await page.goto('/');
    await page.getByRole('button', { name: 'Choose Google Drive Folder' }).click();
    await expect(page.getByRole('alert')).toContainText('Google sign-in popup was blocked');
});

test('renders existing Drive images and uploads new images into the assets folder', async ({ page }) => {
    const drive = await installGoogleDriveMock(page, undefined, true);
    await page.goto('/');
    await page.getByRole('button', { name: 'Choose Google Drive Folder' }).click();

    const editor = page.locator('[role="tabpanel"][aria-hidden="false"] .cm-content').first();
    await expect(editor).toContainText('Original Drive content');
    const images = page.locator('.cm-image-widget img');
    await expect(images).toHaveCount(2);
    await expect.poll(() => images.evaluateAll(elements => elements.map(element => (element as HTMLImageElement).naturalWidth)))
        .toEqual([2, 2]);

    await editor.focus();
    await editor.evaluate((element, bytes) => {
        const data = new DataTransfer();
        data.items.add(new File([new Uint8Array(bytes)], 'new.gif', { type: 'image/gif' }));
        element.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: data }));
    }, Array.from(imageGif));
    const dialog = page.getByRole('dialog', { name: 'Insert image' });
    await expect(dialog).toBeVisible();
    await dialog.getByRole('button', { name: 'assets', exact: true }).click();
    await dialog.getByRole('button', { name: 'figures', exact: true }).click();
    await dialog.getByRole('button', { name: 'Save & insert' }).click();
    await expect.poll(drive.uploadedImage).toBe(true);
    await expect(dialog).toBeHidden();
    await expect.poll(drive.patched).toBeGreaterThan(0);
    await editor.press('ArrowRight');
    await expect(images).toHaveCount(3);
    await expect.poll(() => images.evaluateAll(elements => elements.map(element => (element as HTMLImageElement).naturalWidth)))
        .toEqual([1, 2, 2]);
    await page.keyboard.press('ControlOrMeta+z');
    const waitForReplay = async () => expect.poll(() => page.evaluate(async () => {
        const modulePath = '/src/store/index.ts';
        const { useStore } = await import(/* @vite-ignore */ modulePath);
        const history = useStore.getState().historyState;
        return !history.busy && !history.selectionRestore;
    })).toBe(true);
    await waitForReplay();
    await expect(images).toHaveCount(2);
    await page.keyboard.press('ControlOrMeta+Shift+z');
    await waitForReplay();
    await expect.poll(() => editor.evaluate(async element => {
        const modulePath = '/node_modules/.vite/deps/@codemirror_view.js';
        const { EditorView } = await import(modulePath);
        const view = EditorView.findFromDOM(element.closest('.cm-editor')!);
        return view.state.selection.main.head === view.state.doc.toString().indexOf('>') + 1;
    })).toBe(true);
    // Redo correctly restores the insertion caret at the image source edge.
    // Move into the following prose to return that image to preview mode.
    await editor.press('ArrowRight');
    await expect(images).toHaveCount(3);
});

test('stops instead of overwriting a newer Drive file', async ({ page }) => {
    const drive = await installGoogleDriveMock(page);
    await page.goto('/');
    await page.getByRole('button', { name: 'Choose Google Drive Folder' }).click();
    const editor = page.locator('[role="tabpanel"][aria-hidden="false"] .cm-content').first();
    await expect(editor).toContainText('Original Drive content');

    drive.setRemoteNote(note + ' remote change');
    await editor.fill('This must not overwrite the remote edit');
    await editor.blur();

    await expect(page.getByRole('alert')).toContainText('changed in Google Drive');
    expect(drive.patched()).toBe(0);
});

test('rejects an older in-app revision and trashes only a verified Drive version', async ({ page }) => {
    const drive = await installGoogleDriveMock(page);
    await page.goto('/');
    await page.getByRole('button', { name: 'Choose Google Drive Folder' }).click();
    await expect(page.locator('[role="tabpanel"][aria-hidden="false"] .cm-content').first()).toContainText('Original Drive content');
    const block = await page.evaluate(async () => {
        const apiUrl = '/src/store/api.ts';
        const { api } = await import(apiUrl) as typeof import('../src/store/api');
        return await api.loadBlockContent('drive-note');
    });
    expect(block?.revision).toBe('1');
    const editor = page.locator('[role="tabpanel"][aria-hidden="false"] .cm-content').first();
    await editor.fill('Newer in-app edit');
    await editor.blur();
    await expect.poll(drive.patched).toBe(1);
    const staleRejected = await page.evaluate(async older => {
        const apiUrl = '/src/store/api.ts';
        const { api } = await import(apiUrl) as typeof import('../src/store/api');
        try { await api.updateBlock(older!.id, { ...older!, content: 'Stale overwrite' }); return false; }
        catch { return true; }
    }, block);
    expect(staleRejected).toBe(true);
    expect(drive.patched()).toBe(1);
    drive.setRemoteVersion('3');
    const deleteRejected = await page.evaluate(async () => {
        const apiUrl = '/src/store/api.ts';
        const { api } = await import(apiUrl) as typeof import('../src/store/api');
        try { await api.deleteBlock('drive-note', '2'); return false; }
        catch { return true; }
    });
    expect(deleteRejected).toBe(true);
    expect(drive.trashedNote()).toBe(false);
    drive.setRemoteVersion('2');
    await page.evaluate(async () => {
        const apiUrl = '/src/store/api.ts';
        const { api } = await import(apiUrl) as typeof import('../src/store/api');
        await api.deleteBlock('drive-note', '2');
    });
    expect(drive.trashedNote()).toBe(true);
});

test('Drive conflict draft survives reload and keeps the newer file when copied', async ({ page }) => {
    const drive = await installGoogleDriveMock(page);
    await page.goto('/');
    await page.getByRole('button', { name: 'Choose Google Drive Folder' }).click();
    const editor = page.locator('[role="tabpanel"][aria-hidden="false"] .cm-content').first();
    await expect(editor).toContainText('Original Drive content');
    drive.setRemoteNote(note + ' remote change');
    await editor.fill('Unsent Drive draft');
    await expect(page.getByRole('alert')).toContainText('changed in Google Drive');
    await page.reload();
    await page.getByRole('button', { name: 'Choose Google Drive Folder' }).click();
    const review = page.getByRole('dialog', { name: 'Review saved drafts' });
    await expect(review).toContainText('Unsent Drive draft');
    await expect(review.getByRole('button', { name: 'Restore in note' })).toHaveCount(0);
    await review.getByRole('button', { name: 'Save as new note' }).click();
    await expect(page.getByRole('tab', { name: /Drive Note \(recovered\)/ })).toBeVisible();
    expect(drive.patched()).toBe(0);
});

test('shows the Drive folder and imports local preferences without importing tabs', async ({ page }) => {
    const drive = await installGoogleDriveMock(page);
    await page.goto('/');
    await page.getByRole('button', { name: 'Choose Google Drive Folder' }).click();
    await page.getByLabel('Open settings').click();
    await expect(page.getByLabel('Current workspace')).toHaveText('Google Drive · Shared Math Notes');
    await page.locator('input[accept=".json,application/json"]').setInputFiles({
        name: 'settings.json', mimeType: 'application/json',
        buffer: Buffer.from(JSON.stringify({ macros: { '\\Z': '\\mathbb{Z}' }, customCommands: ['\\Z'], textCommands: [], workspaceSession: { openTabs: ['other-note'], activeTab: 'other-note' } }))
    });
    await expect(page.getByRole('status')).toContainText('Settings imported into this Google Drive folder');
    await expect.poll(() => drive.settings()).toContain('\\\\Z');
    expect(JSON.parse(drive.settings() || '{}').workspaceSession).toBeUndefined();
    await page.getByLabel('Close settings').click();
    await page.getByRole('button', { name: 'Disconnect Google Drive' }).click();
    await page.getByRole('button', { name: 'Choose Google Drive Folder' }).click();
    await page.getByLabel('Open settings').click();
    await page.getByRole('tab', { name: 'Math Macros' }).click();
    await expect(page.getByLabel('Macro 1 name')).toHaveValue('\\Z');
});

test('keeps Drive tab and lock state on this device without writing preferences', async ({ page }) => {
    const drive = await installGoogleDriveMock(page, JSON.stringify({
        macros: {}, customCommands: [], textCommands: [],
        workspaceSession: { openTabs: ['drive-note'], activeTab: 'drive-note', lockedTabs: ['drive-note'] }
    }));
    await page.goto('/');
    await page.getByRole('button', { name: 'Choose Google Drive Folder' }).click();
    await expect(page.getByRole('tab', { name: /Drive Note/ })).toBeVisible();
    await expect(page.getByTitle('Unlock for editing')).toBeVisible();
    await page.getByTitle('Unlock for editing').click();
    await expect(page.getByTitle('Lock for view-only')).toBeVisible();
    await expect.poll(() => page.evaluate(() => JSON.parse(sessionStorage.getItem('math-note:drive-session:v1:folder-1') || 'null')?.lockedTabs)).toEqual([]);
    expect(drive.settingsWrites()).toBe(0);
    expect(JSON.parse(drive.settings() || '{}').workspaceSession.lockedTabs).toEqual(['drive-note']);

    await page.getByRole('button', { name: 'Disconnect Google Drive' }).click();
    await page.getByRole('button', { name: 'Choose Google Drive Folder' }).click();
    await expect(page.getByTitle('Lock for view-only')).toBeVisible();
    await page.evaluate(() => sessionStorage.removeItem('math-note:drive-session:v1:folder-1'));
    await page.getByRole('button', { name: 'Disconnect Google Drive' }).click();
    await page.getByRole('button', { name: 'Choose Google Drive Folder' }).click();
    await expect(page.getByTitle('Lock for view-only')).toBeVisible();
    expect(drive.settingsWrites()).toBe(0);
});

test('retains genuine Drive preference conflicts and reloads without losing the local tab', async ({ page }) => {
    const original = { macros: { '\\Q': '\\mathbb{Q}' }, customCommands: [], textCommands: [] };
    const drive = await installGoogleDriveMock(page, JSON.stringify(original));
    await page.goto('/');
    await page.getByRole('button', { name: 'Choose Google Drive Folder' }).click();
    await expect(page.getByRole('tab', { name: /Drive Note/ })).toBeVisible();
    await page.getByTitle('Lock for view-only').click();
    await expect(page.getByTitle('Unlock for editing')).toBeVisible();
    await page.getByLabel('Open settings').click();
    await page.getByRole('tab', { name: 'Math Macros' }).click();
    await expect(page.getByLabel('Macro 1 replacement')).toHaveValue('\\mathbb{Q}');
    drive.setRemoteSettings(JSON.stringify({ ...original, macros: { '\\Q': '\\mathbf{Q}' } }));
    await page.getByLabel('Macro 1 replacement').fill('Q');
    await page.getByRole('button', { name: 'Save Settings' }).click();
    expect(drive.settingsWrites()).toBe(0);
    await expect(page.getByRole('alert')).toContainText('changed in Google Drive');
    await expect(page.getByRole('button', { name: 'Save Settings' })).toBeVisible();
    expect(drive.settingsWrites()).toBe(0);
    page.once('dialog', dialog => dialog.accept());
    await page.getByRole('button', { name: 'Reload Drive preferences' }).click();
    await expect(page.getByRole('alert')).toHaveCount(0);
    await expect(page.getByRole('tab', { name: /Drive Note/ })).toBeVisible();
    await expect(page.getByTitle('Unlock for editing')).toBeVisible();
    await page.getByLabel('Open settings').click();
    await page.getByRole('tab', { name: 'Math Macros' }).click();
    await expect(page.getByLabel('Macro 1 replacement')).toHaveValue('\\mathbf{Q}');
});

test('reports when the browser cannot open a writable local folder', async ({ page }) => {
    await page.addInitScript(() => { Object.defineProperty(window, 'showDirectoryPicker', { value: undefined }); });
    await page.route('**/api/blocks?metaOnly=true', route => route.abort());
    await page.goto('/');
    await page.getByRole('button', { name: 'Open Local Folder' }).first().click();
    await expect(page.getByRole('alert')).toContainText('cannot open a writable local folder');
});

test('loads and saves settings from a Drive workspace setting folder', async ({ page }, testInfo) => {
    const drive = await installGoogleDriveMock(page, JSON.stringify({
        macros: { '\\Q': '\\mathbb{Q}' }, customCommands: [], textCommands: []
    }));
    await page.goto('/');
    await page.getByRole('button', { name: 'Choose Google Drive Folder' }).click();
    await page.getByLabel('Open settings').click();
    await page.getByRole('tab', { name: 'Math Macros' }).click();
    await expect(page.getByLabel('Macro 1 name')).toHaveValue('\\Q');
    await page.getByLabel('Macro 1 replacement').fill('\\mathbf{Q}');
    await page.getByRole('button', { name: 'Save Settings' }).click();
    await expect.poll(() => drive.settings()).toContain('\\\\mathbf{Q}');
    await page.getByLabel('Open settings').click();
    await page.getByRole('tab', { name: 'Math Macros' }).click();
    await page.getByLabel('Macro 1 replacement').fill('Q');
    await page.getByRole('button', { name: 'Save Settings' }).click();
    await expect.poll(() => drive.settings()).toContain('"\\\\Q": "Q"');
    expect(drive.settingsWrites()).toBe(2);
    await expect(page.getByRole('button', { name: 'Read-Only Viewer' })).toBeVisible();
    const viewerFolder = testInfo.outputPath('viewer-folder');
    await mkdir(viewerFolder, { recursive: true });
    await writeFile(`${viewerFolder}/Other.md`, '---\nid: other\ntitle: Other\nlabel: other\n---\nRead only');
    await page.locator('input[webkitdirectory]').first().setInputFiles(viewerFolder);
    await page.getByLabel('Open settings').click();
    await expect(page.getByLabel('Current workspace')).toContainText('Read-only folder');
});

test('Drive diagnostics survive reload and export only anonymous metadata on conflict', async ({ page }) => {
    const drive = await installGoogleDriveMock(page);
    await page.goto('/');
    await page.getByRole('button', { name: 'Choose Google Drive Folder' }).click();
    const editor = page.locator('[role="tabpanel"][aria-hidden="false"] .cm-content').first();
    await expect(editor).toContainText('Original Drive content');
    const settings = async () => {
        await page.getByLabel('Open settings').click();
        await page.getByRole('tab', { name: 'Diagnostics' }).click();
    };
    await settings();
    const toggle = page.getByLabel('Enable Drive diagnostics');
    await expect(toggle).not.toBeChecked();
    await expect(page.getByText('0 events', { exact: true })).toBeVisible();
    await toggle.check();
    await page.getByLabel('Close settings').click();
    await editor.fill('private saved text');
    await editor.blur();
    await expect.poll(drive.patched).toBe(1);
    await page.reload();
    await page.getByRole('button', { name: 'Choose Google Drive Folder' }).click();
    await expect(editor).toContainText('private saved text');
    drive.setRemoteNote(note + ' competing edit');
    await editor.fill('secret local draft');
    await editor.blur();
    await expect(page.getByRole('alert')).toContainText('changed in Google Drive');
    const download = page.waitForEvent('download');
    await page.getByRole('button', { name: 'Download diagnostics' }).click();
    const json = await readFile(await (await download).path(), 'utf8');
    for (const secret of ['private saved text', 'secret local draft', 'Original Drive content', 'Drive Note', 'cloud/note',
        'Shared Math Notes', 'file-1', 'folder-1', 'drive-note', 'test-token', 'Bearer', 'sha256Checksum', createHash('sha256').update(drive.note()).digest('hex')]) {
        expect(json).not.toContain(secret);
    }
    expect(JSON.parse(json).events).toEqual(expect.arrayContaining([
        expect.objectContaining({ kind: 'save-complete', driveVersion: '2' }),
        expect.objectContaining({ kind: 'conflict', cachedVersion: '2', driveVersion: '3', comparison: 'different' })
    ]));
    expect(drive.patched()).toBe(1);
    await settings();
    await expect(toggle).toBeChecked();
    await toggle.uncheck();
    await page.getByRole('button', { name: 'Clear log' }).click();
    await expect(page.getByText('0 events', { exact: true })).toBeVisible();
});

test('diagnostic overhead on Drive saves and editing', async ({ page }) => {
    await installGoogleDriveMock(page);
    await page.goto('/');
    await page.getByRole('button', { name: 'Choose Google Drive Folder' }).click();
    const editor = page.locator('[role="tabpanel"][aria-hidden="false"] .cm-content').first();
    await expect(editor).toContainText('Original Drive content');
    const { results, requests } = await page.evaluate(async () => {
        const url = '/src/lib/drive-diagnostics.ts';
        const driveUrl = '/src/lib/google-drive-workspace.ts';
        const { googleDriveWorkspace: drive } = await import(driveUrl);
        const log = await import(url);
        const modulePath = '/node_modules/.vite/deps/@codemirror_view.js';
        const { EditorView } = await import(modulePath);
        const view = EditorView.findFromDOM(document.querySelector('[role="tabpanel"][aria-hidden="false"] .cm-editor'));
        const times = { on: { edit: [] as number[], save: [] as number[] }, off: { edit: [] as number[], save: [] as number[] } };
        const body = 'math notes '.repeat(5000);
        const modes = [false, true, true, false, true, false];
        // Count only the measured saves, excluding initial reads and subsequent editor autosaves.
        let block = await drive.loadBlock('drive-note');
        let requests = 0;
        const fetch = window.fetch;
        window.fetch = (...args) => {
            if (String(args[0]).includes('/files/file-1?')) requests++;
            return fetch(...args);
        };
        try {
            for (const enabled of modes) {
                log.setRecording(enabled);
                const sample = enabled ? times.on : times.off;
                for (let i = 0; i < 6; i++) {
                    const start = performance.now();
                    block = await drive.updateBlock({ ...block, content: body + i });
                    sample.save.push(performance.now() - start);
                }
            }
        } finally {
            window.fetch = fetch;
        }
        // Keep editor transactions together so debounced autosaves cannot overlap the direct API benchmark.
        for (const enabled of modes) {
            log.setRecording(enabled);
            const sample = enabled ? times.on : times.off;
            for (let i = 0; i < 50; i++) {
                const start = performance.now();
                view.dispatch({ changes: { from: 0, insert: 'a' }, userEvent: 'input.type' });
                sample.edit.push(performance.now() - start);
            }
        }
        return { results: times, requests };
    });
    expect(requests).toBe(36 * 2);
    for (const [mode, samples] of Object.entries(results)) {
        for (const [kind, values] of Object.entries(samples)) {
            values.sort((a,b) => a-b);
            console.log(mode, kind, 'median ms', values[Math.floor(values.length/2)]);
        }
    }
});

test('diagnostics keep only 1000 events and distinguish content changes', async ({ page }) => {
    await installGoogleDriveMock(page);
    await page.goto('/');
    const download = page.waitForEvent('download');
    await page.evaluate(async () => {
        const url = '/src/lib/drive-diagnostics.ts';
        const log = await import(url);
        log.setRecording(true);
        for (let i = 0; i < 1005; i++) log.driveEvent('load', 'private', { id: 'private-file', version: String(i) });
        log.driveEvent('conflict', 'private', { id: 'private-file', sha256Checksum: 'secret' }, { id: 'private-file', sha256Checksum: 'other' });
        await log.downloadLog();
    });
    const text = await readFile(await (await download).path(), 'utf8');
    const { events } = JSON.parse(text);
    expect(events).toHaveLength(1000);
    expect(events[0].cachedVersion).toBe('6');
    expect(events.at(-1).comparison).toBe('different');
    expect(text).not.toMatch(/secret|private-file/);
});

test('diagnostics storage failure never prevents a Drive save', async ({ page }) => {
    const drive = await installGoogleDriveMock(page);
    await page.addInitScript(() => {
        const open = indexedDB.open.bind(indexedDB);
        indexedDB.open = (name, version) => {
            if (name === 'math-notes-drive-diagnostics') throw new Error('storage blocked');
            return open(name, version);
        };
    });
    await page.goto('/');
    await page.getByRole('button', { name: 'Choose Google Drive Folder' }).click();
    const editor = page.locator('[role="tabpanel"][aria-hidden="false"] .cm-content').first();
    await expect(editor).toContainText('Original Drive content');
    await page.evaluate(async () => {
        const url = '/src/lib/drive-diagnostics.ts';
        (await import(url)).setRecording(true);
    });
    await editor.fill('Still saved');
    await editor.blur();
    await expect.poll(drive.note).toContain('Still saved');
    await expect.poll(() => page.evaluate(async () => {
        const url = '/src/lib/drive-diagnostics.ts';
        return (await import(url)).storageFailed();
    })).toBe(true);
});

test('mobile diagnostics omit Drive error bodies and credentials', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await installGoogleDriveMock(page);
    await page.goto('/');
    await page.getByRole('button', { name: 'Choose Google Drive Folder' }).click();
    const editor = page.locator('[role="tabpanel"][aria-hidden="false"] .cm-content').first();
    await expect(editor).toContainText('Original Drive content');
    await page.getByRole('button', { name: 'More tools' }).click();
    await page.getByRole('button', { name: 'Settings', exact: true }).click();
    await page.getByLabel('Settings section', { exact: true }).selectOption('diagnostics');
    await page.getByLabel('Enable Drive diagnostics').check();
    await page.getByLabel('Close settings').click();
    await page.route('**/upload/drive/v3/files/file-1?*', route =>
        route.fulfill({ status: 503, body: 'private server error with test-token' }));
    await editor.fill('Private unsaved content');
    await editor.blur();
    const button = page.getByRole('button', { name: 'Download diagnostics' });
    await expect(button).toBeInViewport();
    const download = page.waitForEvent('download');
    await button.click();
    const text = await readFile(await (await download).path(), 'utf8');
    expect(text).not.toMatch(/private|test-token|drive-note|cloud\/note/i);
    expect(JSON.parse(text).events).toEqual(expect.arrayContaining([
        expect.objectContaining({ kind: 'failure', status: 503 }),
        expect.objectContaining({ kind: 'save-start', editedAt: expect.any(Number) })
    ]));
});

async function openDriveEditor(page: Page) {
    const drive = await installGoogleDriveMock(page);
    await page.goto('/');
    await page.getByRole('button', { name: 'Choose Google Drive Folder' }).click();
    const editor = page.locator('[role="tabpanel"][aria-hidden="false"] .cm-content').first();
    await expect(editor).toContainText('Original Drive content');
    return { drive, editor };
}

test('mobile Drive version jumps preserve renames and typing during upload', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    const { drive, editor } = await openDriveEditor(page);
    drive.setRemoteVersion('578');
    drive.metadata.name = 'Renamed.md';
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    const uploads: string[] = [];
    await page.route('**/upload/drive/v3/files/file-1?*', async route => {
        uploads.push(route.request().postData() || '');
        await gate;
        await route.fallback();
    });
    await editor.fill('First draft');
    await editor.blur();
    try {
        await expect.poll(() => uploads.length).toBe(1);
        await editor.fill('Second draft typed during upload');
        await editor.blur();
    } finally { release(); }
    await expect.poll(drive.note).toContain('Second draft typed during upload');
    drive.setRemoteVersion('581');
    await editor.fill('Final draft');
    await editor.blur();
    await expect.poll(drive.note).toContain('Final draft');
    expect(uploads).toHaveLength(3);
    for (const body of uploads) expect(body).not.toContain('"name"');
    await expect(page.getByRole('alert')).toHaveCount(0);
});

test('Drive version jumps require verified identity, checksum, membership and write access', async ({ page }) => {
    const { drive } = await openDriveEditor(page);
    drive.setRemoteVersion('2');
    for (const fields of [{ sha256Checksum: undefined }, { sha256Checksum: 'bad' }, { id: 'other' },
        { trashed: true }, { parents: ['other'] }, { capabilities: { canModifyContent: false } },
        { capabilities: undefined }, { name: 'other.txt' }, { version: undefined }, { version: '1', sha256Checksum: '0'.repeat(64) }]) {
        Object.assign(drive.metadata, fields);
        const result = await page.evaluate(async () => {
            const url = '/src/lib/google-drive-workspace.ts';
            const { googleDriveWorkspace } = await import(url);
            try {
                await googleDriveWorkspace.updateBlock({ id: 'drive-note', revision: '1', title: 'local', label: 'local', content: 'draft' });
                return 'saved';
            } catch (error) { return String(error); }
        });
        expect(result).toContain('changed in Google Drive');
        for (const key of Object.keys(fields)) delete drive.metadata[key];
    }
    expect(drive.patched()).toBe(0);
});

test('Drive precondition failure keeps the draft and never retries unconditionally', async ({ page }) => {
    const { drive, editor } = await openDriveEditor(page);
    await page.route('**/drive/v3/files/file-1?*', async route => {
        if (route.request().method() !== 'GET') return route.fallback();
        await route.fulfill({ headers: { etag: '"rev1"', 'access-control-expose-headers': 'etag' },
            json: { id: 'file-1', name: 'Drive Note.md', version: '1', parents: ['folder-1'], trashed: false,
                capabilities: { canModifyContent: true } } });
    });
    const conditions: (string | undefined)[] = [];
    await page.route('**/upload/drive/v3/files/file-1?*', async route => {
        conditions.push(route.request().headers()['if-match']);
        drive.setRemoteNote(note + ' concurrent edit');
        await route.fulfill({ status: 412 });
    });
    await editor.fill('Draft during conflict');
    await editor.blur();
    await expect(page.getByRole('alert')).toContainText('changed in Google Drive');
    expect(conditions).toEqual(['"rev1"']);
    expect(drive.note()).toContain('concurrent edit');
    await expect(editor).toContainText('Draft during conflict');
});

test('Drive records sampled input stages without content and saves untagged edits before blur', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    const { drive, editor } = await openDriveEditor(page);
    await editor.focus();
    await editor.evaluate(async el => {
        const url = '/src/lib/drive-diagnostics.ts';
        const log = await import(url);
        log.setRecording(true);
        const view = (el as any).cmTile.view;
        el.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true, data: 'privateIME' }));
        for (let i = 0; i < 5; i++) {
            el.dispatchEvent(new InputEvent('beforeinput', { bubbles: true, data: 'privateInput', isComposing: true }));
        }
        el.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: 'privateIME' }));
        view.dispatch({ changes: { from: 0, insert: 'untagged private edit' } });
    });
    await expect.poll(drive.note).toContain('untagged private edit');
    await expect(editor).toBeFocused();
    await editor.blur();
    const download = page.waitForEvent('download');
    await page.evaluate(async () => {
        const url = '/src/lib/drive-diagnostics.ts';
        const log = await import(url);
        document.dispatchEvent(new Event('visibilitychange'));
        log.setRecording(false);
        log.driveActivity('page-hidden');
        await log.downloadLog();
    });
    const text = await readFile(await (await download).path(), 'utf8');
    expect(text).not.toMatch(/private|untagged|file-1|drive-note|Original Drive content|test-token/i);
    const kinds = JSON.parse(text).events.map((event: { kind: string }) => event.kind);
    expect(kinds).toEqual(expect.arrayContaining(['composition-start', 'composition-end', 'editor-change',
        'autosave-scheduled', 'autosave-fired', 'save-start', 'page-visible']));
    expect(kinds.filter((kind: string) => kind === 'before-input')).toHaveLength(1);
    expect(kinds).not.toContain('page-hidden');
    expect(drive.patched()).toBe(1);
});

const resumeDrive = (page: Page) => page.evaluate(() => { document.dispatchEvent(new Event('visibilitychange')); });

test('visible Drive polling refreshes only changed files, retaining focus and selection', async ({ page }) => {
    const { drive, editor } = await openDriveEditor(page);
    await editor.focus();
    await editor.evaluate(el => (el as any).cmTile.view.dispatch({ selection: { anchor: 3, head: 8 } }));
    let reads = 0, listings = 0;
    page.on('request', request => {
        const url = new URL(request.url());
        if (url.pathname === '/drive/v3/files') listings++;
        if (url.searchParams.get('alt') === 'media') reads++;
    });
    await resumeDrive(page);
    await expect.poll(() => listings).toBe(1);
    drive.setRemoteNote(note + ' desktop update');
    await expect(editor).toContainText('desktop update', { timeout: 14500 });
    expect(reads).toBe(1);
    expect(listings).toBe(2);
    expect(drive.patched()).toBe(0);
    await expect(editor).toBeFocused();
    expect(await editor.evaluate(el => {
        const { anchor, head } = (el as any).cmTile.view.state.selection.main;
        return [anchor, head];
    })).toEqual([3, 8]);
    await page.keyboard.type('XYZ');
    await editor.blur();
    await expect.poll(drive.note).toContain('OriXYZ Drive content desktop update');
    expect(drive.patched()).toBe(1);
});

test('Drive refresh pauses while hidden, catches up on return and recovers from network errors', async ({ page }) => {
    const { drive, editor } = await openDriveEditor(page);
    let count = 0;
    await page.route('**/drive/v3/files?*', route => ++count === 1
        ? route.fulfill({ status: 503 }) : route.fallback());
    drive.setRemoteNote(note + ' from Mac');
    await page.evaluate(() => Object.defineProperty(document, 'hidden', { value: true, configurable: true }));
    await resumeDrive(page);
    await page.waitForTimeout(200);
    expect(count).toBe(0);
    await page.evaluate(() => Reflect.deleteProperty(document, 'hidden'));
    await resumeDrive(page);
    await expect(page.getByText(/Drive updates delayed/)).toBeVisible();
    await expect(editor).not.toContainText('from Mac');
    await resumeDrive(page);
    await expect(editor).toContainText('from Mac');
    await expect(page.getByText(/Drive updates delayed/)).toHaveCount(0);
    expect(drive.patched()).toBe(0);
});

test('typing during Drive refresh keeps the draft and the original save base', async ({ page }) => {
    const { drive, editor } = await openDriveEditor(page);
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    let reads = 0;
    await page.route('**/drive/v3/files/file-1?alt=media', async route => {
        reads++;
        await gate;
        await route.fallback();
    });
    drive.setRemoteNote(note + ' remote');
    await resumeDrive(page);
    try {
        await expect.poll(() => reads).toBe(1);
        await resumeDrive(page);
        await editor.fill('pending keyboard edit');
    } finally { release(); }
    await expect(page.getByRole('button', { name: 'Review conflict' })).toBeVisible();
    await expect(editor).toContainText('pending keyboard edit');
    expect(drive.note()).toBe(note + ' remote');
    expect(drive.patched()).toBe(0);
    expect(reads).toBe(1);
});

test('mobile Drive review preserves both versions across cancel, further typing, remote edits and copy failure', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    const { drive, editor } = await openDriveEditor(page);
    const copies: string[] = [];
    let fail = true;
    await page.route('**/upload/drive/v3/files?*', async route => {
        if (!route.request().postData()?.includes('text/markdown')) return route.fallback();
        if (fail) return route.fulfill({ status: 503 });
        copies.push(route.request().postData()!);
        await route.fulfill({ json: { id: 'copy-1', name: 'copy.md', version: '1' } });
    });
    drive.setRemoteNote(note + ' desktop version');
    await editor.fill('mobile draft');
    await editor.blur();
    const review = page.getByRole('button', { name: 'Review conflict' });
    const dialog = page.getByRole('dialog', { name: 'Review conflict' });
    await review.click();
    await expect(dialog).toContainText('desktop version');
    await expect(dialog).toContainText('mobile draft');
    await dialog.getByText('Cancel').click();
    await editor.fill('latest local version');
    await editor.blur();
    await review.click();
    await expect(dialog).toContainText('latest local version');
    const keep = dialog.getByRole('button', { name: 'Keep both' });
    await expect(keep).toBeEnabled();
    drive.setRemoteNote(note + ' newer desktop');
    await keep.click();
    await expect(dialog).toContainText('Review both versions again');
    await dialog.getByText('Refresh versions').click();
    await expect(dialog).toContainText('newer desktop');
    await keep.click();
    await expect(dialog).toContainText('Could not create');
    expect(copies).toHaveLength(0);
    fail = false;
    await dialog.getByText('Refresh versions').click();
    await keep.click();
    await expect(dialog).toHaveCount(0);
    await expect(editor).toContainText('latest local version');
    expect(copies).toHaveLength(1);
    expect(copies[0]).toContain('latest local version');
    await page.getByRole('tab', { name: /^Drive Note Close/ }).click();
    await expect(editor).toContainText('newer desktop');
    expect(drive.patched()).toBe(0);
    await expect(review).toHaveCount(0);
});

test('metadata-only Drive change avoids a download and a later edit still saves', async ({ page }) => {
    const { drive, editor } = await openDriveEditor(page);
    drive.setRemoteVersion('42');
    let downloads = 0;
    page.on('request', request => {
        if (request.url().includes('alt=media')) downloads++;
    });
    const listed = page.waitForResponse(r => new URL(r.url()).pathname === '/drive/v3/files');
    await resumeDrive(page);
    await listed;
    await editor.fill('still editable');
    await editor.blur();
    await expect.poll(drive.note).toContain('still editable');
    expect(downloads).toBe(0);
    expect(drive.patched()).toBe(1);
});

test('an incoming Drive update refreshes an expanded child without changing the parent tab', async ({ page }) => {
    const { drive, editor } = await openDriveEditor(page);
    const child = { id: 'child-file', name: 'Child.md', version: '1', parents: ['folder-1'], trashed: false };
    let childText = '---\nid: child-id\nlabel: child\ntitle: Child\n---\nFirst child';
    let rootDownloads = 0;
    await page.route('**/drive/v3/files?*', route => route.fulfill({ json: { files: [
        { id: 'file-1', name: 'Drive Note.md', version: '2' }, child
    ] } }));
    await page.route('**/drive/v3/files/child-file?*', route => route.request().url().includes('alt=media')
        ? route.fulfill({ body: childText }) : route.fulfill({ json: child }));
    page.on('request', req => { if (req.url().includes('file-1?alt=media')) rootDownloads++; });
    drive.setRemoteNote(note + '\n[[@child∨]]');
    await resumeDrive(page);
    await expect(editor).toContainText('First child');
    const before = rootDownloads;
    child.version = '2';
    childText = childText.replace('First child', 'Updated child');
    await resumeDrive(page);
    await expect(editor).toContainText('Updated child');
    expect(rootDownloads).toBe(before);
    expect(drive.patched()).toBe(0);
    await expect(page.getByRole('tab', { selected: true })).toHaveCount(1);
});

test('expired Drive polling requires a user gesture and resumes without reopening the workspace', async ({ page }) => {
    const { drive, editor } = await openDriveEditor(page);
    drive.setRemoteNote(note + ' session refreshed');
    await page.route('**/drive/v3/files?*', route => route.fulfill({ status: 401 }), { times: 1 });
    await resumeDrive(page);
    await expect(page.getByText(/Drive updates paused/)).toBeVisible();
    await page.getByRole('button', { name: 'Reconnect Drive' }).click();
    await expect(editor).toContainText('session refreshed');
    expect(await page.evaluate(() => (window as any).__driveRequestHadUserActivation)).toBe(true);
    expect(drive.patched()).toBe(0);
});

test('a pending upload is never overwritten by a Drive poll', async ({ page }) => {
    const { drive, editor } = await openDriveEditor(page);
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    let reads = 0;
    page.on('request', req => { if (req.url().includes('alt=media')) reads++; });
    await page.route('**/upload/drive/v3/files/file-1?*', async route => {
        await gate;
        await route.fallback();
    });
    const upload = page.waitForRequest(req => req.method() === 'PATCH');
    try {
        await editor.fill('in flight');
        await editor.blur();
        await upload;
        drive.setRemoteVersion('5');
        const listed = page.waitForResponse(r => new URL(r.url()).pathname === '/drive/v3/files');
        await resumeDrive(page);
        await listed;
        await editor.fill('new typing during save');
        await editor.blur();
    } finally { release(); }
    await expect.poll(drive.note).toContain('new typing during save');
    expect(reads).toBe(0);
    expect(drive.patched()).toBe(2);
});

test('overlapping Drive editor mounts share one note load', async ({ page }) => {
    let loads = 0;
    page.on('request', request => {
        const url = new URL(request.url());
        if (url.pathname === '/drive/v3/files/file-1' && url.searchParams.has('fields')) loads++;
    });
    await openDriveEditor(page);
    expect(loads).toBe(1);
});
