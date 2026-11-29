import { expect, test } from 'playwright/test';

test.beforeEach(async ({ request }) => {
    expect((await request.post('/api/test/reset')).ok()).toBeTruthy();
});

test('server draft deletion rejects an obsolete review timestamp', async ({ request }) => {
    const id = 'conditional-recovery';
    const draft = { id, title: 'Conditional draft', label: 'recovery:conditional', content: 'New draft', updatedAt: 2 };
    expect((await request.put(`/api/recovery/${id}`, { data: draft })).ok()).toBeTruthy();
    expect((await request.delete(`/api/recovery/${id}`, { data: { expectedUpdatedAt: 1 } })).status()).toBe(409);
    expect((await (await request.get('/api/recovery')).json()).drafts).toEqual([draft]);
    expect((await request.delete(`/api/recovery/${id}`, { data: { expectedUpdatedAt: 2 } })).ok()).toBeTruthy();
    expect((await (await request.get('/api/recovery')).json()).drafts).toEqual([]);
    expect((await request.put(`/api/recovery/${id}`, { data: { ...draft, updatedAt: 1 } })).ok()).toBeTruthy();
    expect((await request.delete(`/api/recovery/${id}`, { data: { expectedUpdatedAt: 2 } })).ok()).toBeTruthy();
    expect((await (await request.get('/api/recovery')).json()).drafts).toEqual([]);
});

test('reviewing a saved snapshot preserves a draft typed during the saved-note read', async ({ page, request }) => {
    const note = await (await request.post('/api/blocks', { data: {
        title: 'Review race', label: 'recovery:review-race', content: 'Saved body'
    } })).json();
    await page.goto('/');
    await expect.poll(() => page.evaluate(async () => {
        const moduleUrl = '/src/store/index.ts';
        const { useStore } = await import(moduleUrl) as typeof import('../src/store');
        return useStore.getState().backendMode;
    })).toBe('server');
    let release!: () => void;
    let readStarted!: () => void;
    const waiting = new Promise<void>(resolve => { release = resolve; });
    const started = new Promise<void>(resolve => { readStarted = resolve; });
    await page.route(`**/api/blocks/${note.id}`, async route => {
        const response = await route.fetch();
        readStarted();
        await waiting;
        await route.fulfill({ response });
    });
    const reviewing = page.evaluate(async note => {
        const storeUrl = '/src/store/index.ts';
        const recoveryUrl = '/src/lib/draft-recovery.ts';
        const { useStore } = await import(storeUrl) as typeof import('../src/store');
        const { saveRecoveryDraft } = await import(recoveryUrl) as typeof import('../src/lib/draft-recovery');
        saveRecoveryDraft({ mode: 'server', name: useStore.getState().workspaceName || 'default' },
            { ...note, updatedAt: 1 }, error => { throw error; });
        await useStore.getState().reviewRecoveryDrafts();
    }, note);
    await started;
    await page.evaluate(async note => {
        const storeUrl = '/src/store/index.ts';
        const recoveryUrl = '/src/lib/draft-recovery.ts';
        const { useStore } = await import(storeUrl) as typeof import('../src/store');
        const { saveRecoveryDraft } = await import(recoveryUrl) as typeof import('../src/lib/draft-recovery');
        saveRecoveryDraft({ mode: 'server', name: useStore.getState().workspaceName || 'default' },
            { ...note, content: 'Newly typed draft', updatedAt: 2 }, error => { throw error; });
    }, note);
    release();
    await reviewing;
    await expect(page.getByRole('dialog', { name: 'Review saved drafts' })).toContainText('Newly typed draft');
    await expect.poll(async () => (await (await request.get('/api/recovery')).json()).drafts[0]?.content).toBe('Newly typed draft');
});

test('copying a snapshot keeps a newer draft for the same original note', async ({ page, request }) => {
    const note = await (await request.post('/api/blocks', { data: {
        title: 'Copy race', label: 'recovery:copy-race', content: 'Saved body'
    } })).json();
    expect((await request.put(`/api/recovery/${note.id}`, { data: { ...note, content: 'Copy this snapshot', updatedAt: 1 } })).ok()).toBeTruthy();
    await page.goto('/');
    const review = page.getByRole('dialog', { name: 'Review saved drafts' });
    await expect(review).toContainText('Copy this snapshot');
    let release!: () => void;
    let copyStarted!: () => void;
    const waiting = new Promise<void>(resolve => { release = resolve; });
    const started = new Promise<void>(resolve => { copyStarted = resolve; });
    await page.route('**/api/blocks', async route => {
        if (route.request().method() !== 'POST') { await route.continue(); return; }
        copyStarted();
        await waiting;
        await route.continue();
    });
    await review.getByRole('button', { name: 'Save as new note' }).click();
    await started;
    await page.evaluate(async note => {
        const storeUrl = '/src/store/index.ts';
        const recoveryUrl = '/src/lib/draft-recovery.ts';
        const { useStore } = await import(storeUrl) as typeof import('../src/store');
        const { saveRecoveryDraft } = await import(recoveryUrl) as typeof import('../src/lib/draft-recovery');
        saveRecoveryDraft({ mode: 'server', name: useStore.getState().workspaceName || 'default' },
            { ...note, content: 'Keep this newer draft', updatedAt: 2 }, error => { throw error; });
    }, note);
    release();
    await expect(review).toContainText('Keep this newer draft');
    await expect.poll(async () => (await (await request.get('/api/recovery')).json()).drafts[0]?.content).toBe('Keep this newer draft');
    expect((await (await request.get(`/api/blocks/${note.id}`)).json()).content).toBe('Saved body');
});

test('migrates workspace drafts and writes only the edited note afterward', async ({ page }) => {
    await page.goto('/');
    const result = await page.evaluate(async () => {
        const moduleUrl = '/src/lib/draft-recovery.ts';
        const { loadRecoveryDrafts, saveRecoveryDraft } = await import(moduleUrl) as typeof import('../src/lib/draft-recovery');
        const workspace = { mode: 'local' as const, name: 'migration:notes' };
        const first = { id: 'first', title: 'First', label: 'first', content: 'Old first', updatedAt: 1 };
        const second = { id: 'second', title: 'Second', label: 'second', content: 'Second draft', updatedAt: 2 };
        const oldKey = 'math-note-recovery:v1:local:migration:notes';
        localStorage.setItem(oldKey, JSON.stringify({ first, second }));
        saveRecoveryDraft(workspace, { ...first, content: 'New first', updatedAt: 3 }, error => { throw error; });
        const migrated = await loadRecoveryDrafts(workspace);
        const before = new Map(Object.keys(localStorage).map(key => [key, localStorage.getItem(key)]));
        const setItem = Storage.prototype.setItem;
        const writes: string[] = [];
        Storage.prototype.setItem = function (key, value) { writes.push(key); return setItem.call(this, key, value); };
        try { saveRecoveryDraft(workspace, { ...first, content: 'Edited first', updatedAt: 4 }, error => { throw error; }); }
        finally { Storage.prototype.setItem = setItem; }
        return { migrated, old: localStorage.getItem(oldKey), writes,
            changed: Object.keys(localStorage).filter(key => before.get(key) !== localStorage.getItem(key)),
            after: await loadRecoveryDrafts(workspace) };
    });
    expect(result.migrated).toEqual([
        expect.objectContaining({ id: 'first', content: 'New first' }),
        expect.objectContaining({ id: 'second', content: 'Second draft' })
    ]);
    expect(result.old).toBeNull();
    expect(result.writes).toHaveLength(1);
    expect(result.changed).toEqual(result.writes);
    expect(result.after).toEqual([
        expect.objectContaining({ id: 'first', content: 'Edited first' }),
        expect.objectContaining({ id: 'second', content: 'Second draft' })
    ]);
});

test('a partially failed migration retains every original draft and retries safely', async ({ page }) => {
    await page.goto('/');
    const result = await page.evaluate(async () => {
        const moduleUrl = '/src/lib/draft-recovery.ts';
        const { loadRecoveryDrafts } = await import(moduleUrl) as typeof import('../src/lib/draft-recovery');
        const workspace = { mode: 'local' as const, name: 'quota-migration' };
        const first = { id: 'first', title: 'First', label: 'first', content: 'First draft', updatedAt: 1 };
        const second = { id: 'second', title: 'Second', label: 'second', content: 'Second draft', updatedAt: 2 };
        const oldKey = 'math-note-recovery:v1:local:quota-migration';
        const original = JSON.stringify({ first, second });
        localStorage.setItem(oldKey, original);
        const setItem = Storage.prototype.setItem;
        const warnings: string[] = [];
        Storage.prototype.setItem = function (key, value) {
            if (key.includes('quota-migration:note:second')) throw new DOMException('Storage full', 'QuotaExceededError');
            return setItem.call(this, key, value);
        };
        let drafts: Awaited<ReturnType<typeof loadRecoveryDrafts>>;
        try { drafts = await loadRecoveryDrafts(workspace, warning => warnings.push(warning)); }
        finally { Storage.prototype.setItem = setItem; }
        const retained = localStorage.getItem(oldKey);
        const retried = await loadRecoveryDrafts(workspace);
        return { drafts, warnings, retained, original, retried, oldAfterRetry: localStorage.getItem(oldKey) };
    });
    expect(result.drafts).toHaveLength(2);
    expect(result.warnings.join(' ')).toContain('QuotaExceededError');
    expect(result.retained).toBe(result.original);
    expect(result.retried).toEqual(result.drafts);
    expect(result.oldAfterRetry).toBeNull();
});

test('quota failure preserves the earlier draft and does not disturb other notes', async ({ page }) => {
    await page.goto('/');
    const result = await page.evaluate(async () => {
        const moduleUrl = '/src/lib/draft-recovery.ts';
        const { loadRecoveryDrafts, saveRecoveryDraft } = await import(moduleUrl) as typeof import('../src/lib/draft-recovery');
        const workspace = { mode: 'local' as const, name: 'quota-edit' };
        const first = { id: 'first', title: 'First', label: 'first', content: 'Prior safe draft', updatedAt: 1 };
        const second = { id: 'second', title: 'Second', label: 'second', content: 'Independent draft', updatedAt: 2 };
        saveRecoveryDraft(workspace, first, error => { throw error; });
        saveRecoveryDraft(workspace, second, error => { throw error; });
        const setItem = Storage.prototype.setItem;
        const errors: string[] = [];
        Storage.prototype.setItem = function () { throw new DOMException('Storage full', 'QuotaExceededError'); };
        try { saveRecoveryDraft(workspace, { ...first, content: 'Cannot store', updatedAt: 3 }, error => errors.push(error.message)); }
        finally { Storage.prototype.setItem = setItem; }
        return { drafts: await loadRecoveryDrafts(workspace), errors };
    });
    expect(result.errors.join(' ')).toContain('Browser draft storage is unavailable');
    expect(result.drafts).toEqual([
        expect.objectContaining({ id: 'second', content: 'Independent draft' }),
        expect.objectContaining({ id: 'first', content: 'Prior safe draft' })
    ]);
});

test('discarding an earlier version cannot remove a newer per-note draft', async ({ page }) => {
    await page.goto('/');
    const result = await page.evaluate(async () => {
        const moduleUrl = '/src/lib/draft-recovery.ts';
        const { loadRecoveryDrafts, saveRecoveryDraft, discardRecoveryDraft } = await import(moduleUrl) as typeof import('../src/lib/draft-recovery');
        const workspace = { mode: 'local' as const, name: 'discard-version' };
        const draft = { id: 'first', title: 'First', label: 'first', content: 'New draft', updatedAt: 2 };
        saveRecoveryDraft(workspace, draft, error => { throw error; });
        await discardRecoveryDraft(workspace, draft.id, 1);
        const before = await loadRecoveryDrafts(workspace);
        await discardRecoveryDraft(workspace, draft.id, 2);
        return { before, after: await loadRecoveryDrafts(workspace) };
    });
    expect(result.before).toEqual([expect.objectContaining({ content: 'New draft' })]);
    expect(result.after).toEqual([]);
});

test('one corrupt draft does not hide another note and its stored bytes remain available', async ({ page }) => {
    await page.goto('/');
    const result = await page.evaluate(async () => {
        const moduleUrl = '/src/lib/draft-recovery.ts';
        const { loadRecoveryDrafts, saveRecoveryDraft } = await import(moduleUrl) as typeof import('../src/lib/draft-recovery');
        const workspace = { mode: 'local' as const, name: 'corrupt-draft' };
        saveRecoveryDraft(workspace, { id: 'valid', title: 'Valid', label: 'valid', content: 'Still recoverable', updatedAt: 1 }, error => { throw error; });
        const key = 'math-note-recovery:v2:local:corrupt-draft:note:broken';
        localStorage.setItem(key, '{broken');
        const warnings: string[] = [];
        const drafts = await loadRecoveryDrafts(workspace, warning => warnings.push(warning));
        return { drafts, warnings, bytes: localStorage.getItem(key) };
    });
    expect(result.drafts).toEqual([expect.objectContaining({ content: 'Still recoverable' })]);
    expect(result.warnings.join(' ')).toContain('could not be read');
    expect(result.bytes).toBe('{broken');
});

test('per-note recovery updates avoid serializing unrelated large drafts', async ({ page }) => {
    await page.goto('/');
    const result = await page.evaluate(async () => {
        const moduleUrl = '/src/lib/draft-recovery.ts';
        const { saveRecoveryDraft } = await import(moduleUrl) as typeof import('../src/lib/draft-recovery');
        const workspace = { mode: 'local' as const, name: 'recovery-benchmark' };
        const records: Record<string, { id: string; title: string; label: string; content: string; updatedAt: number }> = {};
        for (let index = 0; index < 40; index++) {
            const id = `note-${index}`;
            records[id] = { id, title: id, label: id, content: 'x'.repeat(20_000), updatedAt: index };
            saveRecoveryDraft(workspace, records[id], error => { throw error; });
        }
        const legacyKey = 'math-note-recovery:v1:local:benchmark-baseline';
        localStorage.setItem(legacyKey, JSON.stringify(records));
        const oldSamples: number[] = [];
        const newSamples: number[] = [];
        let oldCharacters = 0;
        let newCharacters = 0;
        const setItem = Storage.prototype.setItem;
        let mode: 'old' | 'new' = 'old';
        Storage.prototype.setItem = function (key, value) {
            if (mode === 'old') oldCharacters += value.length;
            else newCharacters += value.length;
            return setItem.call(this, key, value);
        };
        try {
            for (let index = 0; index < 30; index++) {
                const draft = { ...records['note-0'], content: `${'y'.repeat(19_990)}${index}`, updatedAt: 100 + index };
                mode = 'old';
                let started = performance.now();
                const previous = JSON.parse(localStorage.getItem(legacyKey)!);
                previous[draft.id] = draft;
                localStorage.setItem(legacyKey, JSON.stringify(previous));
                oldSamples.push(performance.now() - started);
                mode = 'new';
                started = performance.now();
                saveRecoveryDraft(workspace, draft, error => { throw error; });
                newSamples.push(performance.now() - started);
            }
        } finally { Storage.prototype.setItem = setItem; }
        const median = (samples: number[]) => [...samples].sort((a, b) => a - b)[Math.floor(samples.length / 2)];
        return { drafts: 40, charactersPerDraft: 20_000, updates: 30,
            oldMedianMs: median(oldSamples), newMedianMs: median(newSamples), oldCharacters, newCharacters };
    });
    console.log('Recovery storage benchmark', JSON.stringify(result));
    expect(result.newCharacters).toBeLessThan(result.oldCharacters / 30);
});
