import { expect, test } from 'playwright/test';
import fs from 'node:fs/promises';
import path from 'node:path';
import { gzipSync } from 'node:zlib';

const workspace = process.env.MATH_NOTE_REAL_TEST_WORKSPACE;
if (!workspace) throw new Error('The real-workspace test needs its isolated workspace.');

async function notePath(id: string) {
    const names = await fs.readdir(workspace!);
    const name = names.find(entry => entry.endsWith('.md') && entry.includes(id));
    if (!name) throw new Error(`No Markdown file was written for ${id}`);
    return path.join(workspace!, name);
}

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
