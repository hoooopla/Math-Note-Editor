import { expect, test } from 'playwright/test';

test('direct-folder relabel history restores exact source and refuses an external edit before any write', async ({ page }) => {
    await page.goto('/');
    const result = await page.evaluate(async () => {
        const apiUrl = '/src/store/api.ts';
        const { api } = await import(apiUrl) as typeof import('../src/store/api');
        const root = await (navigator.storage as any).getDirectory() as FileSystemDirectoryHandle;
        const directory = await root.getDirectoryHandle('history-relabel', { create: true });
        const write = async (file: FileSystemFileHandle, text: string) => {
            const writer = await file.createWritable(); await writer.write(text); await writer.close();
        };
        const original = '---\nid: relabel-history\ntitle: Before title\nlabel: Geometry/Manifold/Example\n---\n[[@../Definition || manifold∨]]';
        const file = await directory.getFileHandle('Stable name.md', { create: true });
        await write(file, original);
        Object.defineProperty(window, 'showDirectoryPicker', { configurable: true, value: async () => directory });
        if (!await api.connectLocalFS()) throw new Error('Folder did not connect');
        const moved = await api.commitRelabel(await api.previewRelabel('Geometry/Manifold/Example', 'Geometry/Metric/Example'));
        const inverse = await api.previewRelabel('Geometry/Metric/Example', 'Geometry/Manifold/Example');
        inverse.historyRestore = { expected: moved.updatedBlocks, desired: moved.previousBlocks! };
        await api.commitRelabel(inverse);
        const restored = await api.loadBlockContent('relabel-history');
        const forward = await api.previewRelabel('Geometry/Manifold/Example', 'Geometry/Metric/Example');
        forward.historyRestore = { expected: moved.previousBlocks!, desired: moved.updatedBlocks };
        const external = (await (await file.getFile()).text()).replace('manifold∨', 'external∨');
        await write(file, external);
        let rejected = false;
        try { await api.commitRelabel(forward); } catch { rejected = true; }
        return { restored, rejected, current: await (await file.getFile()).text(), external };
    });
    expect(result.restored).toMatchObject({ title: 'Before title', label: 'Geometry/Manifold/Example', content: '[[@../Definition || manifold∨]]' });
    expect(result.rejected).toBe(true);
    expect(result.current).toBe(result.external);
});

test('a direct-folder failed save survives reload and can only be copied safely', async ({ page }) => {
    await page.route('**/api/blocks?metaOnly=true', route => route.abort());
    await page.addInitScript(() => {
        type MockFile = { kind: 'file'; name: string; textValue: string; getFile: () => Promise<File>; createWritable: () => Promise<{ write: (value: string | Blob) => Promise<void>; close: () => Promise<void>; abort: () => Promise<void> }> };
        type MockDirectory = { kind: 'directory'; name: string; entries: Map<string, MockFile | MockDirectory>; values: () => AsyncIterableIterator<MockFile | MockDirectory>; getDirectoryHandle: (name: string, options?: { create?: boolean }) => Promise<MockDirectory>; getFileHandle: (name: string, options?: { create?: boolean }) => Promise<MockFile>; removeEntry: (name: string) => Promise<void> };
        const missing = () => new DOMException('Entry not found', 'NotFoundError');
        const makeFile = (name: string, initial = ''): MockFile => {
            const file: MockFile = {
                kind: 'file', name, textValue: initial,
                getFile: async () => new File([file.textValue], name, { type: 'text/markdown' }),
                createWritable: async () => ({
                    write: async value => {
                        if (name.endsWith('.md') && (window as any).__failLocalNoteWrites) throw new Error('Simulated folder write failure');
                        file.textValue = typeof value === 'string' ? value : await value.text();
                    },
                    close: async () => {}, abort: async () => {}
                })
            };
            return file;
        };
        const makeDirectory = (name: string): MockDirectory => {
            const directory: MockDirectory = {
                kind: 'directory', name, entries: new Map(),
                async *values() { yield* directory.entries.values(); },
                async getDirectoryHandle(child, options) {
                    let entry = directory.entries.get(child);
                    if (!entry && options?.create) { entry = makeDirectory(child); directory.entries.set(child, entry); }
                    if (!entry || entry.kind !== 'directory') throw missing();
                    return entry;
                },
                async getFileHandle(child, options) {
                    let entry = directory.entries.get(child);
                    if (!entry && options?.create) { entry = makeFile(child); directory.entries.set(child, entry); }
                    if (!entry || entry.kind !== 'file') throw missing();
                    return entry;
                },
                async removeEntry(child) { if (!directory.entries.delete(child)) throw missing(); }
            };
            return directory;
        };
        const root = makeDirectory('Recovery folder');
        root.entries.set('Local note.md', makeFile('Local note.md', '---\nid: local-recovery-note\ntitle: Local note\nlabel: local/recovery\n---\nSaved folder content'));
        Object.defineProperty(window, 'showDirectoryPicker', { configurable: true, value: async () => root });
        (window as any).__localRoot = root;
    });

    await page.goto('/');
    await expect(page.getByText('Connect a workspace folder to begin.')).toBeVisible();
    await page.getByRole('button', { name: 'Open Local Folder' }).first().click();
    await expect(page.getByText('Connect a workspace folder to begin.')).toHaveCount(0);
    await page.getByRole('button', { name: 'Search', exact: true }).click();
    const search = page.getByPlaceholder('Search blocks or create new...');
    await search.fill('local/recovery');
    await search.press('Enter');
    const editor = page.locator('[role="tabpanel"][aria-hidden="false"] .cm-content').first();
    await expect(editor).toContainText('Saved folder content');
    const conflict = await page.evaluate(async () => {
        const apiUrl = '/src/store/api.ts';
        const { api } = await import(apiUrl) as typeof import('../src/store/api');
        const block = await api.loadBlockContent('local-recovery-note');
        const root = (window as any).__localRoot as { entries: Map<string, { textValue: string }> };
        const file = root.entries.get('Local note.md')!;
        const original = file.textValue;
        file.textValue = original.replace('Saved folder content', 'Edited outside the app');
        try {
            await api.updateBlock(block!.id, { ...block!, content: 'Stale overwrite' });
            return { rejected: false, saved: file.textValue };
        } catch {
            return { rejected: true, saved: file.textValue };
        } finally {
            file.textValue = original;
        }
    });
    expect(conflict.rejected).toBe(true);
    expect(conflict.saved).toContain('Edited outside the app');
    await page.evaluate(() => { (window as any).__failLocalNoteWrites = true; });
    await editor.fill('Retried folder content');
    await expect(page.getByRole('alert')).toContainText('Simulated folder write failure');
    await page.evaluate(() => { (window as any).__failLocalNoteWrites = false; });
    await page.getByRole('button', { name: 'Retry save' }).click();
    await expect.poll(() => page.evaluate(() => {
        const root = (window as any).__localRoot as { entries: Map<string, { textValue: string }> };
        return root.entries.get('Local note.md')!.textValue;
    })).toContain('Retried folder content');
    await page.evaluate(() => { (window as any).__failLocalNoteWrites = true; });
    await editor.fill('Unsaved folder content');
    await expect(page.getByRole('alert')).toContainText('Simulated folder write failure');
    await page.reload();
    await expect(page.getByText('Connect a workspace folder to begin.')).toBeVisible();
    await page.evaluate(() => {
        const root = (window as any).__localRoot as { entries: Map<string, { textValue: string }> };
        root.entries.get('Local note.md')!.textValue = '---\nid: local-recovery-note\ntitle: Local note\nlabel: local/recovery\n---\nChanged outside the app';
    });
    await page.getByRole('button', { name: 'Open Local Folder' }).first().click();
    const review = page.getByRole('dialog', { name: 'Review saved drafts' });
    await expect(review).toContainText('Unsaved folder content');
    await expect(review.getByRole('button', { name: 'Restore in note' })).toHaveCount(0);
    await review.getByRole('button', { name: 'Save as new note' }).click();
    await expect(review).toBeHidden();
    const result = await page.evaluate(async () => {
        const storeUrl = '/src/store/index.ts';
        const { useStore } = await import(storeUrl) as typeof import('../src/store');
        const notes = Object.values(useStore.getState().blocksById);
        const root = (window as any).__localRoot as { entries: Map<string, { textValue?: string }> };
        return { notes, original: root.entries.get('Local note.md')?.textValue };
    });
    expect(result.original).toContain('Changed outside the app');
    expect(result.notes).toEqual(expect.arrayContaining([expect.objectContaining({ title: 'Local note (recovered)', content: 'Unsaved folder content' })]));
});

test('folders with the same visible name keep separate recovery identities', async ({ page }) => {
    await page.goto('/');
    const result = await page.evaluate(async () => {
        const moduleUrl = '/src/lib/local-folder-identity.ts';
        const { localFolderRecoveryId } = await import(moduleUrl) as typeof import('../src/lib/local-folder-identity');
        const root = await (navigator.storage as any).getDirectory() as FileSystemDirectoryHandle;
        const firstParent = await root.getDirectoryHandle('first', { create: true });
        const secondParent = await root.getDirectoryHandle('second', { create: true });
        const first = await firstParent.getDirectoryHandle('Notes', { create: true });
        const second = await secondParent.getDirectoryHandle('Notes', { create: true });
        return {
            first: await localFolderRecoveryId(first),
            again: await localFolderRecoveryId(await firstParent.getDirectoryHandle('Notes')),
            second: await localFolderRecoveryId(second)
        };
    });
    expect(result.first).toBe(result.again);
    expect(result.first).not.toBe(result.second);
    expect(result.first).not.toContain('name:');
    await page.reload();
    const afterReload = await page.evaluate(async () => {
        const moduleUrl = '/src/lib/local-folder-identity.ts';
        const { localFolderRecoveryId } = await import(moduleUrl) as typeof import('../src/lib/local-folder-identity');
        const root = await (navigator.storage as any).getDirectory() as FileSystemDirectoryHandle;
        const parent = await root.getDirectoryHandle('first');
        return await localFolderRecoveryId(await parent.getDirectoryHandle('Notes'));
    });
    expect(afterReload).toBe(result.first);
});

test('older name-based drafts remain copy-only and can be dismissed per folder', async ({ page }) => {
    await page.goto('/');
    const result = await page.evaluate(async () => {
        const moduleUrl = '/src/lib/draft-recovery.ts';
        const { loadRecoveryDrafts, discardRecoveryDraft } = await import(moduleUrl) as typeof import('../src/lib/draft-recovery');
        const legacy = { id: 'old-note', title: 'Old note', label: 'old/note', content: 'Unsent', baseRevision: 'old', updatedAt: 1 };
        localStorage.setItem('math-note-recovery:v1:local:Same name', JSON.stringify({ 'old-note': legacy }));
        const first = { mode: 'local' as const, name: 'folder-one', legacyName: 'Same name' };
        const second = { mode: 'local' as const, name: 'folder-two', legacyName: 'Same name' };
        const before = await loadRecoveryDrafts(first);
        await discardRecoveryDraft(first, 'old-note');
        return { before, firstAfter: await loadRecoveryDrafts(first), secondAfter: await loadRecoveryDrafts(second) };
    });
    expect(result.before[0]).toMatchObject({ content: 'Unsent', legacyUnverified: true });
    expect(result.firstAfter).toHaveLength(0);
    expect(result.secondAfter[0]).toMatchObject({ content: 'Unsent', legacyUnverified: true });
});
