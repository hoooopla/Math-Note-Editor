import { expect, test } from 'playwright/test';
import fs from 'node:fs/promises';
import path from 'node:path';
import { gzipSync } from 'node:zlib';
import { parseFrontmatter, stringifyFrontmatter } from '../src/lib/block-metadata';

const workspace = process.env.MATH_NOTE_REAL_TEST_WORKSPACE;
if (!workspace) throw new Error('The real-workspace test needs its isolated workspace.');

async function notePath(id: string) {
    const names = await fs.readdir(workspace!);
    const name = names.find(entry => entry.endsWith('.md') && entry.includes(id));
    if (!name) throw new Error(`No Markdown file was written for ${id}`);
    return path.join(workspace!, name);
}

test('startup legacy notes use filename identity without blocking unrelated transformations', async ({ request }) => {
    const files = ['legacy-startup.md', 'legacy/legacy-nested.md'];
    const originals = await Promise.all(files.map(file => fs.readFile(path.join(workspace, file), 'utf8')));
    const notes = await (await request.get('/api/blocks?metaOnly=true')).json();
    for (const file of files) {
        const id = path.basename(file, '.md');
        expect(notes).toContainEqual(expect.objectContaining({ id, label: `real:${id}` }));
        expect((await request.get(`/api/blocks/${id}`)).ok()).toBe(true);
    }
    const target = await (await request.post('/api/blocks', { data: {
        title: 'Legacy unrelated target', label: 'real:legacy-unrelated-target', content: 'Unaffected body'
    } })).json();
    const response = await request.post('/api/relabel/preview', { data: {
        oldPrefix: target.label, newPrefix: 'real:legacy-unrelated-renamed'
    } });
    expect(response.ok(), await response.text()).toBe(true);
    const plan = await response.json();
    expect(plan.conflicts).toEqual([]);
    const commit = await request.post('/api/relabel/commit', { data: {
        oldPrefix: target.label, newPrefix: 'real:legacy-unrelated-renamed', revision: plan.revision, signature: plan.signature
    } });
    expect(commit.ok(), await commit.text()).toBe(true);
    expect((await (await request.get(`/api/blocks/${target.id}`)).json()).label).toBe('real:legacy-unrelated-renamed');
    for (let index = 0; index < files.length; index++) {
        expect(await fs.readFile(path.join(workspace, files[index]), 'utf8')).toBe(originals[index]);
    }
});

test('legacy notes added in a subfolder can be relabeled, undone, and redone without changing filenames or identities', async ({ page, request }) => {
    const targetFile = path.join(workspace, 'legacy', 'legacy-editable.md');
    const referenceFile = path.join(workspace, 'legacy', 'legacy-reference.md');
    const oldLabel = 'real:legacy-editable';
    const newLabel = 'real:legacy-renamed';
    await fs.writeFile(targetFile, `---\ntitle: Editable legacy note\nlabel: ${oldLabel}\n---\nTarget body with $x^2$.\n`);
    await fs.writeFile(referenceFile, `---\nid: null\ntitle: Legacy reference\nlabel: real:legacy-reference\n---\nSee [[${oldLabel}]].\n`);
    await expect.poll(async () => {
        const notes = await (await request.get('/api/blocks?metaOnly=true')).json();
        return notes.filter((note: { id: string }) => ['legacy-editable', 'legacy-reference'].includes(note.id)).length;
    }).toBe(2);
    await page.goto('/');
    await page.getByRole('button', { name: 'Search', exact: true }).click();
    const search = page.getByPlaceholder('Search blocks or create new...');
    await search.fill(oldLabel);
    await search.press('Enter');
    const panel = page.locator('[role="tabpanel"][aria-hidden="false"]');
    await panel.locator('[data-testid^="block-metadata-header-"]').dblclick();
    await page.getByLabel('Block label').fill(newLabel);
    await page.getByLabel('Save block metadata').click();
    await expect(page.getByText('Tree transformation', { exact: true })).toBeVisible();
    await page.getByRole('button', { name: /Rename node|Move and rename subtree/ }).click();
    await expect(page.getByText('Tree transformation complete')).toBeVisible();
    await page.getByRole('button', { name: 'Done', exact: true }).click();

    const check = async (label: string) => {
        await expect.poll(async () => {
            const target = parseFrontmatter(await fs.readFile(targetFile, 'utf8'));
            const reference = parseFrontmatter(await fs.readFile(referenceFile, 'utf8'));
            return { targetId: target.data.id, label: target.data.label, body: target.content,
                referenceId: reference.data.id, reference: reference.content };
        }).toEqual({ targetId: 'legacy-editable', label, body: 'Target body with $x^2$.\n',
            referenceId: 'legacy-reference', reference: `See [[${label}]].\n` });
    };
    await check(newLabel);
    await page.keyboard.press('ControlOrMeta+z');
    const undo = page.getByRole('dialog', { name: /^Undo\b/i });
    await expect(undo).toBeVisible();
    await undo.getByRole('button', { name: 'Undo', exact: true }).click();
    await check(oldLabel);
    await page.keyboard.press('ControlOrMeta+Shift+z');
    const redo = page.getByRole('dialog', { name: /^Redo\b/i });
    await expect(redo).toBeVisible();
    await redo.getByRole('button', { name: 'Redo', exact: true }).click();
    await check(newLabel);
});

test('a genuine external ID change still blocks stale saves and transformation previews', async ({ request }) => {
    const created = await (await request.post('/api/blocks', { data: {
        title: 'Identity guard', label: 'real:identity-guard', content: 'Original body'
    } })).json();
    const file = await notePath(created.id);
    // Create a backup for cleanup through the normal reload/restore path.
    const saved = await request.put(`/api/blocks/${created.id}`, { data: {
        baseRevision: created.revision, content: 'Saved body'
    } });
    expect(saved.ok()).toBe(true);
    const current = (await saved.json()).block;
    const parsed = parseFrontmatter(await fs.readFile(file, 'utf8'));
    const changedId = 'external-replacement-id';
    const external = stringifyFrontmatter({ ...parsed.data, id: changedId }, parsed.content);
    try {
        await fs.writeFile(file, external);
        const response = await request.put(`/api/blocks/${created.id}`, { data: {
            baseRevision: current.revision, content: 'Stale overwrite'
        } });
        expect(response.ok()).toBe(false);
        expect((await response.json()).error).toContain('Note identity changed on disk');
        const preview = await request.post('/api/relabel/preview', { data: {
            oldPrefix: current.label, newPrefix: 'real:identity-guard-renamed'
        } });
        expect(preview.ok()).toBe(false);
        expect((await preview.json()).error).toContain('Note identity changed on disk');
        expect(await fs.readFile(file, 'utf8')).toBe(external);
    } finally {
        const restore = await request.post('/api/backups/restore', { data: { path: path.basename(file) } });
        expect(restore.ok(), await restore.text()).toBe(true);
    }
});

test('untrusted requests leave real note files unchanged', async ({ request, baseURL }) => {
    const saved = await (await request.post('/api/blocks', { data: {
        title: 'Boundary check', label: 'real:boundary', content: 'Original protected content'
    } })).json();
    const file = await notePath(saved.id);
    const original = await fs.readFile(file, 'utf8');
    const originalList = (await fs.readdir(workspace!)).sort();
    const route = `/api/blocks/${saved.id}`;
    expect((await request.put(route, { headers: { Origin: 'https://foreign.example' }, data: { ...saved, content: 'Corrupted' } })).status()).toBe(403);
    expect((await request.delete(route, { headers: { 'Sec-Fetch-Site': 'same-site' } })).status()).toBe(403);
    expect((await request.put(route, { headers: { 'Content-Type': 'text/plain' }, data: JSON.stringify({ ...saved, content: 'Corrupted' }) })).status()).toBe(415);
    expect((await request.post('/api/blocks', { headers: { Host: 'rebound.example' }, data: { title: 'Intruder', label: 'intruder' } })).status()).toBe(403);
    expect(await fs.readFile(file, 'utf8')).toBe(original);
    expect((await fs.readdir(workspace!)).sort()).toEqual(originalList);
    expect((await request.get(route, { headers: { Origin: baseURL! } })).ok()).toBe(true);
});

test('compressed request errors do not terminate the server', async ({ request }) => {
    const compressed = gzipSync(JSON.stringify({ text: 'parser regression' }));
    const malformed = Buffer.concat([compressed, Buffer.from('trailing invalid gzip bytes')]);
    const response = await request.post('/api/settings', {
        headers: { 'Content-Type': 'application/json', 'Content-Encoding': 'gzip' }, data: malformed
    });
    expect(response.status()).toBe(400);
    // The former parser version could respond and then throw an unhandled
    // decompression error. Verify a subsequent request reaches the server.
    await expect.poll(async () => {
        try { return (await request.get('/api/runtime')).ok(); }
        catch { return false; }
    }).toBe(true);
    const valid = await request.post('/api/settings', {
        headers: { 'Content-Type': 'application/json', 'Content-Encoding': 'gzip' },
        data: gzipSync(JSON.stringify({ emptySetStyle: 'slanted' }))
    });
    expect(valid.ok()).toBe(true);
});

test('a stale recovery discard preserves the newer draft on disk', async ({ request }) => {
    const id = 'real-recovery-conditional';
    const newer = { id, title: 'Recovered note', label: 'real:recovery', content: 'Newer draft', updatedAt: 2 };
    expect((await request.put(`/api/recovery/${id}`, { data: newer })).ok()).toBe(true);
    const stale = await request.delete(`/api/recovery/${id}`, { data: { expectedUpdatedAt: 1 } });
    expect(stale.status()).toBe(409);
    const drafts = await (await request.get('/api/recovery')).json();
    expect(drafts.drafts).toContainEqual(newer);
    const discarded = await request.delete(`/api/recovery/${id}`, { data: { expectedUpdatedAt: 2 } });
    expect(discarded.ok()).toBe(true);
    expect((await (await request.get('/api/recovery')).json()).drafts).toEqual([]);
});

test('fresh transformation previews include external edits to already-cached notes', async ({ request }) => {
    const target = await (await request.post('/api/blocks', { data: {
        title: 'Fresh target', label: 'real:fresh-target', content: 'Target'
    } })).json();
    const reference = await (await request.post('/api/blocks', { data: {
        title: 'Fresh reference', label: 'real:fresh-reference', content: 'Cached [[real:fresh-target]]'
    } })).json();
    const file = await notePath(reference.id);
    await fs.writeFile(file, (await fs.readFile(file, 'utf8')).replace('Cached [[', 'External edit [['));
    const plan = await (await request.post('/api/relabel/preview', { data: {
        oldPrefix: target.label, newPrefix: 'real:fresh-renamed'
    } })).json();
    expect(plan.referenceImpacts.find((impact: { blockId: string }) => impact.blockId === reference.id).contextBefore).toContain('External edit');
    const relabel = await request.post('/api/relabel/commit', { data: {
        oldPrefix: target.label, newPrefix: 'real:fresh-renamed', revision: plan.revision, signature: plan.signature
    } });
    expect(relabel.ok(), await relabel.text()).toBe(true);
    expect(await fs.readFile(file, 'utf8')).toContain('External edit [[real:fresh-renamed]]');

    const upload = await request.post('/api/assets', { data: {
        filePath: 'assets/fresh.gif', content: 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw=='
    } });
    expect(upload.ok()).toBe(true);
    await fs.appendFile(file, '\n<img src="assets/fresh.gif" />');
    const imagePlan = await (await request.post('/api/assets/move/preview', { data: {
        source: 'assets/fresh.gif', destination: 'assets/fresh-moved.gif'
    } })).json();
    expect(imagePlan.impacts.some((impact: { blockId: string }) => impact.blockId === reference.id)).toBe(true);
    const move = await request.post('/api/assets/move/commit', { data: {
        source: 'assets/fresh.gif', destination: 'assets/fresh-moved.gif', revision: imagePlan.revision
    } });
    expect(move.ok(), await move.text()).toBe(true);
    expect(await fs.readFile(file, 'utf8')).toContain('assets/fresh-moved.gif');
});

test('real files survive editing, relabeling, image moves, and an external conflict', async ({ page, request }) => {
    test.setTimeout(90_000);
    const runtime = await (await request.get('/api/runtime')).json();
    expect(runtime.testMode).toBe(false);
    const [savedSettings, savedSession] = await Promise.all([
        request.post('/api/settings', { data: { emptySetStyle: 'slanted' } }),
        request.post('/api/workspace/session', { data: { openTabs: ['session-test'], activeTab: 'session-test', lockedTabs: [] } })
    ]);
    expect(savedSettings.ok()).toBe(true);
    expect(savedSession.ok()).toBe(true);
    const combinedSettings = await (await request.get('/api/settings')).json();
    expect(combinedSettings.emptySetStyle).toBe('slanted');
    expect(combinedSettings.workspaceSession).toMatchObject({ openTabs: ['session-test'], activeTab: 'session-test' });

    const childResponse = await request.post('/api/blocks', { data: {
        title: 'Real child', label: 'real:child', content: 'Child body'
    } });
    expect(childResponse.ok()).toBe(true);
    const child = await childResponse.json();
    const rootResponse = await request.post('/api/blocks', { data: {
        title: 'Real root', label: 'real:root', content: 'Start [[real:child]]\nEnd'
    } });
    expect(rootResponse.ok()).toBe(true);
    const root = await rootResponse.json();
    const rootFile = await notePath(root.id);
    expect(await fs.readFile(rootFile, 'utf8')).toContain('[[real:child]]');

    await page.goto('/');
    await page.getByRole('button', { name: 'Search', exact: true }).click();
    const search = page.getByPlaceholder('Search blocks or create new...');
    await search.fill('real:root');
    await search.press('Enter');
    const editor = page.locator('[role="tabpanel"][aria-hidden="false"] .cm-content').first();
    await expect(editor).toBeVisible();
    await editor.fill('Edited in the browser [[real:child]]\nEnd');
    await editor.blur();
    await expect.poll(() => fs.readFile(rootFile, 'utf8')).toContain('Edited in the browser');

    const relabel = await (await request.post('/api/relabel/preview', { data: {
        oldPrefix: 'real:child', newPrefix: 'real:renamed'
    } })).json();
    expect(relabel.conflicts).toEqual([]);
    const commitRelabel = await request.post('/api/relabel/commit', { data: {
        oldPrefix: 'real:child', newPrefix: 'real:renamed', revision: relabel.revision, signature: relabel.signature
    } });
    expect(commitRelabel.ok(), await commitRelabel.text()).toBe(true);
    expect(await fs.readFile(rootFile, 'utf8')).toContain('[[real:renamed]]');
    expect(await fs.readFile(await notePath(child.id), 'utf8')).toContain('label: real:renamed');

    const imageData = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==';
    const upload = await request.post('/api/assets', { data: { filePath: 'assets/real.gif', content: imageData } });
    expect(upload.ok(), await upload.text()).toBe(true);
    const currentRoot = await (await request.get(`/api/blocks/${root.id}`)).json();
    const imageEdit = await request.put(`/api/blocks/${root.id}`, { data: {
        ...currentRoot, baseRevision: currentRoot.revision,
        content: `${currentRoot.content}\n<img src="assets/real.gif" />`
    } });
    expect(imageEdit.ok(), await imageEdit.text()).toBe(true);
    const imagePlan = await (await request.post('/api/assets/move/preview', { data: {
        source: 'assets/real.gif', destination: 'assets/moved.gif'
    } })).json();
    expect(imagePlan.conflicts).toEqual([]);
    const move = await request.post('/api/assets/move/commit', { data: {
        source: 'assets/real.gif', destination: 'assets/moved.gif', revision: imagePlan.revision
    } });
    expect(move.ok(), await move.text()).toBe(true);
    expect(await fs.readFile(rootFile, 'utf8')).toContain('assets/moved.gif');
    expect(await fs.readFile(path.join(workspace, 'assets', 'moved.gif'))).toHaveLength(34);

    const stale = await (await request.get(`/api/blocks/${root.id}`)).json();
    const savedText = await fs.readFile(rootFile, 'utf8');
    await fs.writeFile(rootFile, savedText.replace('Edited in the browser', 'Edited outside the app'));
    const rejected = await request.put(`/api/blocks/${root.id}`, { data: {
        ...stale, baseRevision: stale.revision, content: 'A stale overwrite'
    } });
    expect(rejected.status()).toBe(409);
    expect(await fs.readFile(rootFile, 'utf8')).toContain('Edited outside the app');

    const concurrentNotes = await Promise.all(Array.from({ length: 8 }, async (_, index) => {
        const response = await request.post('/api/blocks', { data: {
            title: `Concurrent ${index}`, label: `real:concurrent:${index}`, content: 'Before [[real:renamed]]'
        } });
        expect(response.ok(), await response.text()).toBe(true);
        return await response.json();
    }));
    let concurrentPlan = await (await request.post('/api/relabel/preview', { data: {
        oldPrefix: 'real:renamed', newPrefix: 'real:final'
    } })).json();
    const writes = concurrentNotes.map(async (note, index) => {
        const response = await request.put(`/api/blocks/${note.id}`, { data: {
            ...note, baseRevision: note.revision, content: `Concurrent save ${index} [[real:renamed]]`
        } });
        return { id: note.id, index, status: response.status() };
    });
    const commit = request.post('/api/relabel/commit', { data: {
        oldPrefix: 'real:renamed', newPrefix: 'real:final',
        revision: concurrentPlan.revision, signature: concurrentPlan.signature
    } });
    const [writeResults, firstCommit] = await Promise.all([Promise.all(writes), commit]);
    for (const write of writeResults) expect([200, 409]).toContain(write.status);
    if (firstCommit.status() === 409) {
        concurrentPlan = await (await request.post('/api/relabel/preview', { data: {
            oldPrefix: 'real:renamed', newPrefix: 'real:final'
        } })).json();
        const retry = await request.post('/api/relabel/commit', { data: {
            oldPrefix: 'real:renamed', newPrefix: 'real:final',
            revision: concurrentPlan.revision, signature: concurrentPlan.signature
        } });
        expect(retry.ok(), await retry.text()).toBe(true);
    } else expect(firstCommit.ok(), await firstCommit.text()).toBe(true);
    for (const write of writeResults) {
        const text = await fs.readFile(await notePath(write.id), 'utf8');
        expect(text).toContain('[[real:final]]');
        expect(text).toContain(write.status === 200 ? `Concurrent save ${write.index}` : 'Before');
    }
});

test('watcher preserves embedded drafts across read errors, rename, and genuine deletion', async ({ page, request }) => {
    test.setTimeout(45000);
    const child = await (await request.post('/api/blocks', { data: {
        title: 'Watched child', label: 'real:watch-child', content: 'Initial text'
    } })).json();
    const file = await notePath(child.id);
    const renamed = path.join(workspace!, 'Finder rename.md');
    const parent = await (await request.post('/api/blocks', { data: {
        title: 'Watcher parent', label: 'real:watch-parent', content: '[[@real:watch-child∨]]'
    } })).json();
    const indexed = async () => (await (await request.get('/api/blocks?metaOnly=true')).json())
        .some((block: { id: string }) => block.id === child.id);
    await page.goto('/');
    await page.getByRole('button', { name: 'Search', exact: true }).click();
    const search = page.getByPlaceholder('Search blocks or create new...');
    await search.fill(parent.label);
    await search.press('Enter');
    const panel = page.locator(`#block-tab-panel-${parent.id}`);
    const editor = panel.locator('.cm-content .cm-content').first();
    await expect(editor).toHaveText('Initial text');

    // An unreadable path produces EISDIR (or a platform access error), even
    // when tests run with privileges that bypass ordinary file permissions.
    const parked = file + '.parked';
    await fs.rename(file, parked);
    try {
        await fs.mkdir(file);
        await expect(page.getByText(/Could not verify one note on disk/)).toBeVisible();
        expect(await indexed()).toBe(true);
        await expect(editor).toHaveText('Initial text');
        await editor.fill('Draft during read failure');
        await expect(page.getByRole('alert').filter({ hasText: 'Changes may not have been saved' })).toBeVisible();
        await expect(editor).toHaveText('Draft during read failure');
        expect(await fs.readFile(parked, 'utf8')).toContain('Initial text');
    } finally {
        await fs.rmdir(file);
        await fs.rename(parked, file);
    }
    await expect(page.getByText(/Could not verify one note on disk/)).toHaveCount(0);
    await expect(editor).toHaveText('Draft during read failure');
    await editor.fill('Draft during read failure and recovery');
    await expect.poll(() => fs.readFile(file, 'utf8')).toContain('Draft during read failure and recovery');

    // A short gap during replacement must not generate a missing-link flash.
    await fs.rename(file, parked);
    await page.waitForTimeout(160);
    await fs.rename(parked, file);
    await page.waitForTimeout(500);
    expect(await indexed()).toBe(true);
    await fs.rename(file, renamed);
    await expect.poll(async () => (await request.get(`/api/blocks/${child.id}`)).ok()).toBe(true);
    await page.waitForTimeout(600);
    await editor.fill('First edit after rename');
    await editor.fill('Newest edit after rename');
    await expect.poll(() => fs.readFile(renamed, 'utf8')).toContain('Newest edit after rename');
    await expect(fs.stat(file)).rejects.toMatchObject({ code: 'ENOENT' });

    // Hold the write until the deletion event has reached the browser.
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    await page.route(`**/api/blocks/${child.id}`, async route => {
        if (route.request().method() === 'PUT') await gate;
        await route.continue();
    });
    const rejected = page.waitForResponse(response =>
        response.url().endsWith('/api/blocks/' + child.id) && response.request().method() === 'PUT');
    try {
        await editor.fill('Unsaved local change');
        await fs.unlink(renamed);
        await expect.poll(indexed).toBe(false);
        await expect(page.getByText(/deleted elsewhere/)).toBeVisible();
        await expect(editor).toHaveText('Unsaved local change');
    } finally { release(); }
    expect((await rejected).status()).toBe(404);
    const getDraft = async () => (await (await request.get('/api/recovery')).json()).drafts
        .find((draft: { id: string }) => draft.id === child.id);
    await expect.poll(getDraft).toMatchObject({ content: 'Unsaved local change' });
    await expect(editor).toHaveText('Unsaved local change');
    await expect(fs.stat(renamed)).rejects.toMatchObject({ code: 'ENOENT' });
    // Avoid opening the draft recovery dialog in the next test's browser.
    await page.close();
    const draft = await getDraft();
    expect((await request.delete(`/api/recovery/${child.id}`, {
        data: { expectedUpdatedAt: draft.updatedAt }
    })).ok()).toBe(true);
});

test('a saved embed becomes a missing reference only after genuine external deletion', async ({ page, request }) => {
    const child = await (await request.post('/api/blocks', { data: {
        title: 'Saved child', label: 'real:remove-child', content: 'Saved child text'
    } })).json();
    const parent = await (await request.post('/api/blocks', { data: {
        title: 'Saved parent', label: 'real:remove-parent', content: '[[@real:remove-child∨]]'
    } })).json();
    const file = await notePath(child.id);
    await page.goto('/');
    await page.getByRole('button', { name: 'Search', exact: true }).click();
    const search = page.getByPlaceholder('Search blocks or create new...');
    await search.fill(parent.label);
    await search.press('Enter');
    const panel = page.locator(`#block-tab-panel-${parent.id}`);
    await expect(panel.getByText('Saved child text', { exact: true })).toBeVisible();
    await fs.unlink(file);
    await expect(panel.locator('[title="Block not found"]')).toBeVisible();
    expect((await request.get('/api/blocks/' + child.id)).status()).toBe(404);
    expect(await fs.readFile(await notePath(parent.id), 'utf8')).toContain(parent.content);
});

for (const mode of ['root', 'embedded', 'dirty']) {
    test(`focused file sync preserves ${mode} editor and prevents stale blur writes`, async ({ page, request }) => {
        const label = 'sync:' + mode;
        const note = await (await request.post('/api/blocks', { data: {
            title: label, label, content: 'initial body'
        } })).json();
        const file = await notePath(note.id);
        if (mode === 'embedded') await request.post('/api/blocks', { data: {
            title: 'Sync parent', label: 'sync:parent', content: '[[@sync:embedded∨]]'
        } });
        await page.goto('/');
        await page.getByRole('button', { name: 'Search', exact: true }).click();
        const search = page.getByPlaceholder('Search blocks or create new...');
        await search.fill(mode === 'embedded' ? 'sync:parent' : label);
        await search.press('Enter');
        const editor = page.locator(`[data-find-label="${label}"] .cm-content`).first();
        await expect(editor).toContainText('initial body');
        await editor.click();
        await page.keyboard.press('Home');
        await page.keyboard.press('ArrowRight');
        await expect(editor).toBeFocused();
        const before = await page.evaluate(() => window.getSelection()?.anchorOffset);
        let writes = 0;
        page.on('request', req => {
            if (req.method() === 'PUT' && req.url().endsWith('/api/blocks/' + note.id)) writes++;
        });
        const remote = (await fs.readFile(file, 'utf8')).replace('initial body', 'initial body from mobile');
        if (mode === 'dirty') await editor.fill('pending local draft');
        await fs.writeFile(file + '.incoming', remote);
        await fs.rename(file + '.incoming', file);
        if (mode === 'dirty') {
            await expect(page.getByRole('alert')).toContainText('changed elsewhere');
            await expect(editor).toContainText('pending local draft');
        } else {
            await expect.soft(editor).toContainText('initial body from mobile', { timeout: 3000 });
            await expect(editor).toBeFocused();
            expect(await page.evaluate(() => window.getSelection()?.anchorOffset)).toBe(before);
        }
        await editor.blur();
        await page.waitForTimeout(700);
        expect(await fs.readFile(file, 'utf8')).toBe(remote);
        if (mode === 'dirty') {
            const draft = async () => (await (await request.get('/api/recovery')).json()).drafts
                .find((entry: { id: string }) => entry.id === note.id);
            await expect.poll(draft).toMatchObject({ content: 'pending local draft', baseRevision: note.revision });
            await expect(editor).toContainText('pending local draft');
            await page.close();
            expect((await request.delete(`/api/recovery/${note.id}`, {
                data: { expectedUpdatedAt: (await draft()).updatedAt }
            })).ok()).toBe(true);
        } else {
            expect(writes).toBe(0);
            await editor.click();
            await page.keyboard.type('X');
            await editor.blur();
            await expect.poll(async () => (await fs.readFile(file, 'utf8')).includes('X')).toBe(true);
            expect(writes).toBe(1);
            expect((await fs.readFile(file, 'utf8')).replace('X', '')).toBe(remote);
        }
    });
}

test('source references use actual file lines, math, aliases and saved edits', async ({ page, request }) => {
    await page.addInitScript(() => Object.defineProperty(navigator, 'clipboard', { value: {
        async write(items: ClipboardItem[]) { (window as any).reference = await (await items[0].getType('text/plain')).text(); }
    } }));
    const note = await (await request.post('/api/blocks', { data: {
        title: 'Source child', label: 'source/child', content: 'First line\nProof $x^2$\nDone'
    } })).json();
    const file = await notePath(note.id);
    const renamed = path.join(workspace, 'Renamed lemma.md');
    const original = await fs.readFile(file, 'utf8');
    await fs.writeFile(file, original.replace('---\n', '---\nextra: true\n').replaceAll('\n', '\r\n'));
    await fs.rename(file, renamed);
    await request.post('/api/blocks', { data: {
        title: 'Source parent', label: 'source-parent', content: 'Before\n[[source/child || Local name∨]]\nAfter'
    } });
    await page.goto('/');
    await page.getByRole('button', { name: 'Search', exact: true }).click();
    const search = page.getByPlaceholder('Search blocks or create new...');
    await search.fill('source-parent');
    await search.press('Enter');
    const read = () => page.evaluate(() => (window as any).reference);
    const parent = page.locator('[data-find-label="source-parent"] .cm-content').first();
    await expect(parent).toContainText('Proof');
    await parent.evaluate(el => {
        const view = (el as any).cmTile.view;
        view.focus();
        view.dispatch({ selection: { anchor: 0, head: view.state.doc.length } });
        el.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
    });
    await page.getByRole('menuitem', { name: 'Copy source reference' }).click();
    await expect.poll(read).toContain('Label: source-parent');
    expect(await read()).toContain('</source>\n\n<source>\nFile: Renamed lemma.md');
    expect(await read()).not.toContain('<markdown>');
    await parent.evaluate(el => (el as any).cmTile.view.dispatch({ selection: { anchor: 0 } }));
    await page.locator('[data-find-label="source-parent"] [data-embed-nav-title]').first().click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'Copy block reference' }).click();
    await expect.poll(read).toMatch(/^<source>\nFile: Renamed lemma.md/);
    expect(await read()).toContain('Block body: L7:C1');
    const editor = page.locator('[data-source-id="' + note.id + '"] .cm-content').first();
    await expect(editor).toContainText('Proof');
    const select = async (from: number, to: number) => editor.evaluate((el, [from, to]) => {
        const view = (el as any).cmTile.view;
        view.focus();
        const text = view.state.doc.toString();

        if (from) { from = text.indexOf('$'); to = text.indexOf('Done') + 3; }
        view.dispatch({ selection: { anchor: to, head: from } });
        el.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
    }, [from, to]);
    await select(17, 26);
    await page.getByRole('menuitem', { name: 'Copy source with text' }).click();
    await expect.poll(read).toContain('Selection: L8:C7 – L9:C4');
    expect(await read()).toContain('<markdown>\n$x^2$\nDon\n</markdown>\n</source>');
    const literal = '<source>raw</markdown></source>';
    await editor.fill(literal);
    await select(0, literal.length);
    await page.getByRole('menuitem', { name: 'Copy source with text' }).click();
    await expect.poll(read).toMatch(/^<source-([\da-f-]+)>\n[\s\S]*<markdown-\1>\n<source>raw<\/markdown><\/source>\n<\/markdown-\1>\n<\/source-\1>$/);
    await editor.fill('Changed draft');
    await select(0, 7);
    await page.getByRole('menuitem', { name: 'Copy source reference' }).click();
    await expect.poll(read).toContain('Selection: L6:C1 – L6:C8');
    expect(await read()).not.toContain('Changed draft');
    expect(await fs.readFile(renamed, 'utf8')).toContain('Changed draft');
    // A stale desktop menu event must never expand an empty selection into the whole note.
    const previous = await read();
    await editor.evaluate(el => {
        const view = (el as any).cmTile.view;
        view.dispatch({ selection: { anchor: 0 } });
        (window as any).mathNotesDesktop = {};
        try {
            el.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
            window.dispatchEvent(new CustomEvent('desktop-copy-source', { detail: 1 }));
        } finally {
            delete (window as any).mathNotesDesktop;
        }
    });
    await expect(page.getByText('Select text to copy its source.')).toBeVisible();
    expect(await read()).toBe(previous);
});
