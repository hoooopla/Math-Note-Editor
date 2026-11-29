import { expect, test } from 'playwright/test';
import { api } from '../src/store/api';
import { ALL_NOTES_BODY_CACHE_BYTES, ALL_NOTES_BODY_CACHE_ENTRIES, cachedBody, findTextMatches, invalidateIndexedBodies, matchExcerpt, readIndexedBody, resetContentFindCache, scanAllNoteSources } from '../src/lib/content-find';

test.beforeEach(async ({ request }) => {
    expect((await request.post('/api/test/reset')).ok()).toBeTruthy();
});

test('external edits refresh indexed search and an open embedded outline', async ({ page, request }) => {
    for (let index = 0; index < 3; index++) {
        const response = await request.post('/api/blocks', { data: {
            title: `Refresh child ${index}`, label: `find:refresh-child-${index}`,
            content: `# Child heading ${index}\nA distinct child.`
        } });
        expect(response.ok()).toBeTruthy();
    }
    const lastResponse = await request.post('/api/blocks', { data: {
        title: 'Refresh child 3', label: 'find:refresh-child-3',
        content: '# Old index heading\noldindexneedle'
    } });
    expect(lastResponse.ok()).toBeTruthy();
    const last = await lastResponse.json();
    const rootResponse = await request.post('/api/blocks', { data: {
        title: 'Refresh root', label: 'find:refresh-root',
        content: [
            ...Array.from({ length: 3 }, (_, index) => `[[@find:refresh-child-${index}∨]]`),
            ...Array.from({ length: 240 }, (_, index) => `Spacer line ${index} keeps the last child offscreen.`),
            '[[@find:refresh-child-3∨]]'
        ].join('\n')
    } });
    expect(rootResponse.ok()).toBeTruthy();

    await page.goto('/');
    await page.getByRole('button', { name: 'Search', exact: true }).click();
    const search = page.getByPlaceholder('Search blocks or create new...');
    await search.fill('find:refresh-root');
    await search.press('Enter');
    await page.getByRole('button', { name: 'Open content outline' }).click();
    const outline = page.getByRole('tree', { name: 'Sections in reading order' });
    await expect(outline.getByRole('button', { name: 'Old index heading' })).toBeVisible();

    await page.keyboard.press('ControlOrMeta+f');
    const find = page.getByTestId('content-find-panel');
    await find.getByLabel('Search scope').selectOption('all');
    const input = find.getByLabel('Find in content');
    await input.fill('oldindexneedle');
    await expect(find.getByRole('listbox').getByRole('option')).toHaveCount(1);

    const updated = await request.put(`/api/blocks/${last.id}`, { data: {
        baseRevision: last.revision,
        content: '# New index heading\nnewindexneedle'
    } });
    expect(updated.ok()).toBeTruthy();
    await expect(outline.getByRole('button', { name: 'New index heading' })).toBeVisible();
    await expect(outline.getByRole('button', { name: 'Old index heading' })).toHaveCount(0);
    await expect(find.getByRole('listbox').getByRole('option')).toHaveCount(0);
    await input.fill('newindexneedle');
    await expect(find.getByRole('listbox').getByRole('option')).toHaveCount(1);
});

test('an old in-flight source response cannot replace a newer embedded heading', async ({ page, request }) => {
    for (let index = 0; index < 3; index++) {
        expect((await request.post('/api/blocks', { data: {
            title: `Race child ${index}`, label: `find:race-child-${index}`, content: `# Earlier heading ${index}`
        } })).ok()).toBeTruthy();
    }
    const lastResponse = await request.post('/api/blocks', { data: {
        title: 'Race child 3', label: 'find:race-child-3', content: '# Stale race heading'
    } });
    const last = await lastResponse.json();
    expect((await request.post('/api/blocks', { data: {
        title: 'Race root', label: 'find:race-root',
        content: [
            ...Array.from({ length: 3 }, (_, index) => `[[@find:race-child-${index}∨]]`),
            ...Array.from({ length: 240 }, (_, index) => `Spacer line ${index} keeps the last child offscreen.`),
            '[[@find:race-child-3∨]]'
        ].join('\n')
    } })).ok()).toBeTruthy();

    let signalStarted!: () => void;
    let releaseOld!: () => void;
    const oldRequestStarted = new Promise<void>(resolve => { signalStarted = resolve; });
    const holdOldResponse = new Promise<void>(resolve => { releaseOld = resolve; });
    let holdFirst = true;
    await page.route(`**/api/blocks/${last.id}`, async route => {
        if (route.request().method() !== 'GET' || !holdFirst) return route.continue();
        holdFirst = false;
        const oldResponse = await route.fetch();
        signalStarted();
        await holdOldResponse;
        await route.fulfill({ response: oldResponse });
    });

    await page.goto('/');
    await page.getByRole('button', { name: 'Search', exact: true }).click();
    const search = page.getByPlaceholder('Search blocks or create new...');
    await search.fill('find:race-root');
    await search.press('Enter');
    await page.getByRole('button', { name: 'Open content outline' }).click();
    await oldRequestStarted;
    const updated = await request.put(`/api/blocks/${last.id}`, { data: {
        baseRevision: last.revision, content: '# Fresh race heading'
    } });
    expect(updated.ok()).toBeTruthy();
    releaseOld();
    const outline = page.getByRole('tree', { name: 'Sections in reading order' });
    await expect(outline.getByRole('button', { name: 'Fresh race heading' })).toBeVisible();
    await expect(outline.getByRole('button', { name: 'Stale race heading' })).toHaveCount(0);
});

test('a newer embedded body response updates its title before the metadata event arrives', async ({ page, request }) => {
    const child = await (await request.post('/api/blocks', { data: {
        title: 'Old embedded title', label: 'find:body-ahead-child', content: 'Old embedded body.'
    } })).json();
    expect((await request.post('/api/blocks', { data: {
        title: 'Body ahead root', label: 'find:body-ahead-root',
        content: '[[@find:body-ahead-child]]'
    } })).ok()).toBeTruthy();

    // Keep the initial metadata snapshot in the page while the server changes.
    // Opening the closed embed then receives a newer full block than that snapshot.
    await page.route('**/api/events', route => route.abort());
    let childGets = 0;
    await page.route(`**/api/blocks/${child.id}`, route => {
        if (route.request().method() === 'GET') childGets++;
        return route.continue();
    });
    await page.goto('/');
    await page.getByRole('button', { name: 'Search', exact: true }).click();
    const search = page.getByPlaceholder('Search blocks or create new...');
    await search.fill('find:body-ahead-root');
    await search.press('Enter');

    const tab = page.locator('[role="tabpanel"][aria-hidden="false"]');
    const oldTitle = tab.locator('[data-embed-nav-title]').filter({ hasText: 'Old embedded title' });
    await expect(oldTitle).toBeVisible();
    expect(childGets).toBe(0);

    const updated = await request.put(`/api/blocks/${child.id}`, { data: {
        baseRevision: child.revision,
        title: 'Fresh embedded title',
        content: 'Fresh embedded body.'
    } });
    expect(updated.ok()).toBeTruthy();
    await expect(oldTitle).toBeVisible();

    await oldTitle.click();
    const host = tab.getByTestId(`embedded-editor-host-${child.id}`);
    await expect(host.locator('.cm-content')).toContainText('Fresh embedded body.');
    await expect(tab.locator('[data-embed-nav-title]').filter({ hasText: 'Fresh embedded title' })).toBeVisible();
    await expect(tab.getByTestId(`standout-label-${child.id}`)).toHaveAttribute('aria-label', 'Label find:body-ahead-child');
    await expect(oldTitle).toHaveCount(0);
    expect(childGets).toBeGreaterThan(0);
});

test('literal matches keep source offsets after Unicode case folding and excerpt the correct occurrence', () => {
    expect(findTextMatches('İ x needle', 'needle')).toEqual([{ from: 4, to: 10 }]);
    expect(findTextMatches('a [x] b', '[x]')).toEqual([{ from: 2, to: 5 }]);
    const source = 'word then word then word';
    const matches = findTextMatches(source, 'word');
    expect(matches).toHaveLength(3);
    expect(matchExcerpt(source, matches[1])).toEqual({ before: 'word then ', matched: 'word', after: ' then word' });
});

test('all-notes scanning retains compact excerpts and stops reading at its ordered result cap', async () => {
    const notes = Array.from({ length: 20 }, (_, index) => ({ id: `note-${index}`, title: `Note ${index}`, label: `notes/${index}` }));
    let reads = 0;
    let retained = [] as Parameters<Parameters<typeof scanAllNoteSources>[0]['publish']>[0];
    await scanAllNoteSources({
        notes, query: 'violetlimit', caseSensitive: false, wholeWord: false,
        cancelled: () => false,
        loadBody: async () => { reads++; return `${'background '.repeat(100_000)}${'violetlimit '.repeat(210)}`; },
        publish: results => { retained = results; }
    });
    expect(retained).toHaveLength(1000);
    expect(reads).toBe(8);
    expect(retained[0].blockId).toBe('note-0');
    expect(retained[999].blockId).toBe('note-4');
    expect(retained.every(result => result.content === '' && result.excerpt.matched === 'violetlimit')).toBe(true);
    // Eight megabytes of input become fewer than 400 KB of retained results.
    expect(JSON.stringify(retained).length).toBeLessThan(400_000);
});

test('transient all-notes source reads do not populate the shared outline body cache', async () => {
    const original = api.loadBlockContent;
    resetContentFindCache(987654321);
    api.loadBlockContent = async id => ({ id, title: 'Temporary', label: 'temporary', content: 'x'.repeat(1_000_000) });
    try {
        expect((await readIndexedBody('transient', 987654321, false))?.length).toBe(1_000_000);
        expect(cachedBody('transient')).toBeUndefined();
        await readIndexedBody('retained', 987654321);
        expect(cachedBody('retained')?.length).toBe(1_000_000);
    } finally { api.loadBlockContent = original; }
});

test('all-notes source reuse stays separate and expires after source or workspace changes', async () => {
    const original = api.loadBlockContent;
    resetContentFindCache(987654326);
    let reads = 0;
    api.loadBlockContent = async id => ({ id, title: 'Reuse', label: id, content: `version ${++reads}` });
    try {
        expect(await readIndexedBody('reuse', 987654326, false)).toBe('version 1');
        expect(await readIndexedBody('reuse', 987654326, false)).toBe('version 1');
        expect(reads).toBe(1);
        expect(cachedBody('reuse')).toBeUndefined();
        invalidateIndexedBodies(['reuse']);
        expect(await readIndexedBody('reuse', 987654326, false)).toBe('version 2');
        resetContentFindCache(987654327);
        expect(await readIndexedBody('reuse', 987654327, false)).toBe('version 3');
    } finally { api.loadBlockContent = original; }
});

test('all-notes source cache evicts the least-recently-used body within its byte budget and skips oversized bodies', async () => {
    const original = api.loadBlockContent;
    resetContentFindCache(987654328);
    let reads = 0;
    api.loadBlockContent = async id => {
        reads++;
        const characters = id === 'oversized' ? ALL_NOTES_BODY_CACHE_BYTES / 2 + 1 : ALL_NOTES_BODY_CACHE_BYTES / 4;
        return { id, title: 'Budget', label: id, content: 'x'.repeat(characters) };
    };
    try {
        await readIndexedBody('a', 987654328, false);
        await readIndexedBody('b', 987654328, false);
        await readIndexedBody('a', 987654328, false);
        expect(reads).toBe(2);
        await readIndexedBody('c', 987654328, false);
        await readIndexedBody('a', 987654328, false);
        expect(reads).toBe(3);
        await readIndexedBody('b', 987654328, false);
        expect(reads).toBe(4);
        await readIndexedBody('oversized', 987654328, false);
        await readIndexedBody('oversized', 987654328, false);
        expect(reads).toBe(6);
    } finally { api.loadBlockContent = original; }
});

test('all-notes source cache also bounds the number of tiny entries', async () => {
    const original = api.loadBlockContent;
    resetContentFindCache(987654329);
    let reads = 0;
    api.loadBlockContent = async id => { reads++; return { id, title: 'Tiny', label: id, content: 'x' }; };
    try {
        for (let index = 0; index <= ALL_NOTES_BODY_CACHE_ENTRIES; index++) {
            await readIndexedBody(`tiny-${index}`, 987654329, false);
        }
        expect(reads).toBe(ALL_NOTES_BODY_CACHE_ENTRIES + 1);
        await readIndexedBody('tiny-1', 987654329, false);
        expect(reads).toBe(ALL_NOTES_BODY_CACHE_ENTRIES + 1);
        await readIndexedBody('tiny-0', 987654329, false);
        expect(reads).toBe(ALL_NOTES_BODY_CACHE_ENTRIES + 2);
    } finally { api.loadBlockContent = original; }
});

test('replacing an all-notes scan cannot exceed four backend reads', async () => {
    const original = api.loadBlockContent;
    resetContentFindCache(987654322);
    const notes = Array.from({ length: 16 }, (_, index) => ({ id: `queue-${index}`, title: `Queue ${index}`, label: `queue/${index}` }));
    let active = 0;
    let maxActive = 0;
    let held = 0;
    let signalHeld!: () => void;
    let release!: () => void;
    const oldBatchStarted = new Promise<void>(resolve => { signalHeld = resolve; });
    const hold = new Promise<void>(resolve => { release = resolve; });
    let oldCancelled = false;
    api.loadBlockContent = async id => {
        active++;
        maxActive = Math.max(maxActive, active);
        if (Number(id.slice(6)) >= 4 && !oldCancelled) {
            if (++held === 4) signalHeld();
            await hold;
        }
        await new Promise(resolve => setTimeout(resolve, 1));
        active--;
        return { id, title: 'Queue', label: id, content: 'freshviolet' };
    };
    try {
        const old = scanAllNoteSources({
            notes, query: 'oldviolet', caseSensitive: false, wholeWord: false,
            cancelled: () => oldCancelled,
            loadBody: id => readIndexedBody(id, 987654322, false, () => oldCancelled),
            publish: () => undefined
        });
        await oldBatchStarted;
        oldCancelled = true;
        let final = [] as Parameters<Parameters<typeof scanAllNoteSources>[0]['publish']>[0];
        const latest = scanAllNoteSources({
            notes, query: 'freshviolet', caseSensitive: false, wholeWord: false,
            cancelled: () => false,
            loadBody: id => readIndexedBody(id, 987654322, false),
            publish: results => { final = results; }
        });
        release();
        await Promise.all([old, latest]);
        expect(maxActive).toBe(4);
        expect(final).toHaveLength(notes.length);
        expect(final.every(result => result.excerpt.matched === 'freshviolet')).toBe(true);
    } finally { release(); api.loadBlockContent = original; }
});

test('a live source consumer keeps a queued read after its first query is cancelled', async () => {
    const original = api.loadBlockContent;
    resetContentFindCache(987654323);
    let release!: () => void;
    const hold = new Promise<void>(resolve => { release = resolve; });
    api.loadBlockContent = async id => {
        if (id.startsWith('held-')) await hold;
        return { id, title: 'Queued', label: id, content: 'current source' };
    };
    try {
        const held = Array.from({ length: 4 }, (_, index) => readIndexedBody(`held-${index}`, 987654323, false));
        resetContentFindCache(987654324);
        let obsolete = false;
        const abandoned = Array.from({ length: 4 }, (_, index) => readIndexedBody(`joined-${index}`, 987654324, false, () => obsolete));
        obsolete = true;
        const current = Array.from({ length: 4 }, (_, index) => readIndexedBody(`joined-${index}`, 987654324, true));
        release();
        expect(await Promise.all(current)).toEqual(Array(4).fill('current source'));
        await Promise.all([...held, ...abandoned]);
    } finally { release(); api.loadBlockContent = original; }
});

test('reordered live reads do not join skipped requests before their cleanup microtask', async () => {
    const original = api.loadBlockContent;
    resetContentFindCache(987654325);
    let release!: () => void;
    const hold = new Promise<void>(resolve => { release = resolve; });
    api.loadBlockContent = async id => {
        if (id.startsWith('held-')) await hold;
        return { id, title: 'Reordered', label: id, content: 'live source' };
    };
    try {
        const held = Array.from({ length: 4 }, (_, index) => readIndexedBody(`held-${index}`, 987654325, false));
        let obsolete = false;
        const abandoned = ['a', 'b', 'c', 'd'].map(id => readIndexedBody(id, 987654325, false, () => obsolete));
        obsolete = true;
        // Enqueuing z prunes a-d, before any promise cleanup microtask runs.
        const current = ['z', 'a', 'b', 'c'].map(id => readIndexedBody(id, 987654325, false));
        release();
        expect(await Promise.all(current)).toEqual(Array(4).fill('live source'));
        await Promise.all([...held, ...abandoned]);
    } finally { release(); api.loadBlockContent = original; }
});

test('all notes keeps a distant oversized-source match after scanning without retaining its body', async ({ page, request }) => {
    const source = `${'Ordinary line.\n'.repeat(70_000)}Distant violetsource match.`;
    const note = await (await request.post('/api/blocks', { data: {
        title: 'Oversized source', label: 'find:oversized-source', content: source
    } })).json();
    await page.goto('/');
    await page.keyboard.press('ControlOrMeta+f');
    const find = page.getByTestId('content-find-panel');
    await find.getByLabel('Search scope').selectOption('all');
    const input = find.getByLabel('Find in content');
    await input.fill('violetsource');
    const result = find.getByRole('listbox').getByRole('option');
    await expect(result).toHaveCount(1);
    await expect(result).toContainText('Distant violetsource match.');
    expect(await page.evaluate(async id => {
        const url = '/src/lib/content-find.ts';
        const { cachedBody } = await import(url);
        return cachedBody(id) === undefined;
    }, note.id)).toBe(true);
    await input.press('Enter');
    await expect(input).toBeFocused();
    await expect(page.locator('[role="tabpanel"][aria-hidden="false"] .cm-find-exact-match')).toHaveText('violetsource');
    await expect(result).toHaveCount(1);
});

test('all notes enforces the per-note and overall result limits', async ({ page, request }) => {
    for (let index = 0; index < 6; index++) {
        expect((await request.post('/api/blocks', { data: {
            title: `Limit note ${index}`, label: `find:limit-${index}`,
            content: Array.from({ length: 210 }, () => 'violetlimit').join(' ')
        } })).ok()).toBeTruthy();
    }
    await page.goto('/');
    await page.keyboard.press('ControlOrMeta+f');
    const find = page.getByTestId('content-find-panel');
    await find.getByLabel('Search scope').selectOption('all');
    const input = find.getByLabel('Find in content');
    await input.fill('violetlimit');
    await expect(find).toContainText('0/1000');
    await input.press('Shift+Enter');
    await expect(find).toContainText('1000/1000');
    const last = find.getByRole('listbox').getByRole('option', { selected: true });
    await expect(last).toHaveAttribute('aria-posinset', '1000');
});

test('a slower body response cannot bring back results from a replaced all-notes query', async ({ page, request }) => {
    const slow = await (await request.post('/api/blocks', { data: {
        title: 'Slow body', label: 'find:slow-body', content: 'oldvioletterm'
    } })).json();
    expect((await request.post('/api/blocks', { data: {
        title: 'Fast body', label: 'find:fast-body', content: 'newamberterm'
    } })).ok()).toBeTruthy();
    await page.route(`**/api/blocks/${slow.id}`, async route => {
        await new Promise(resolve => setTimeout(resolve, 450));
        await route.continue();
    });
    await page.goto('/');
    await expect(page.locator('[data-find-root="true"] .cm-content').first()).toBeVisible();
    await page.keyboard.press('ControlOrMeta+f');
    const find = page.getByTestId('content-find-panel');
    await find.getByLabel('Search scope').selectOption('all');
    const input = find.getByLabel('Find in content');
    await input.fill('oldvioletterm');
    await expect(find).toContainText('Searching notes');
    await input.fill('newamberterm');
    await expect(find).toContainText('0/1');
    await expect(find.getByRole('listbox').getByRole('option')).toHaveCount(1);
    await expect(find.getByRole('listbox').getByRole('option')).toContainText('newamberterm');
    await page.waitForTimeout(500);
    await expect(find).toContainText('0/1');
});

test('a quick Enter searches all notes and opens a match after its body loads', async ({ page, request }) => {
    expect((await request.post('/api/blocks', { data: {
        title: 'Quick find note', label: 'find:quick-note', content: 'A singular bluedragon appears here.'
    } })).ok()).toBeTruthy();
    await page.goto('/');
    await page.keyboard.press('ControlOrMeta+f');
    const find = page.getByTestId('content-find-panel');
    await find.getByLabel('Search scope').selectOption('all');
    const input = find.getByLabel('Find in content');
    await input.fill('bluedragon');
    await input.press('Enter');
    await expect(find).toContainText('1/1');
    await expect(page.getByRole('tab', { name: /Quick find note/ })).toHaveAttribute('aria-selected', 'true');
    await expect(input).toBeFocused();
});

test('a long result list renders nearby rows and keeps the last keyboard match visible', async ({ page }) => {
    await page.goto('/');
    const editor = page.locator('[role="tabpanel"][aria-hidden="false"] .cm-content').first();
    await editor.fill(Array.from({ length: 40 }, (_, index) => `line ${index} violetneedle`).join('\n'));
    await page.keyboard.press('ControlOrMeta+f');
    const find = page.getByTestId('content-find-panel');
    const input = find.getByLabel('Find in content');
    await input.fill('violetneedle');
    await expect(find).toContainText('0/40');
    const options = find.getByRole('listbox').getByRole('option');
    expect(await options.count()).toBeLessThan(40);
    await input.press('Shift+Enter');
    await expect(find).toContainText('40/40');
    await expect(options.filter({ hasText: 'line 39 violetneedle' })).toHaveAttribute('aria-selected', 'true');
    await expect(input).toBeFocused();
});

test('open tabs discovers matches in an expanded child after a background root loads', async ({ page, request }) => {
    expect((await request.post('/api/blocks', { data: {
        title: 'Lazy child', label: 'find:lazy-child', content: 'A marmaladechild theorem.'
    } })).ok()).toBeTruthy();
    const parent = await (await request.post('/api/blocks', { data: {
        title: 'Lazy parent', label: 'find:lazy-parent', content: '[[find:lazy-child∨]]'
    } })).json();
    await page.route(`**/api/blocks/${parent.id}`, async route => {
        await new Promise(resolve => setTimeout(resolve, 400));
        await route.continue();
    });
    await page.goto('/');
    const original = page.getByRole('tab', { name: /Welcome to Math Note/ });
    await page.keyboard.press('ControlOrMeta+k');
    const search = page.getByPlaceholder('Search blocks or create new...');
    await search.fill('Lazy parent');
    await search.press('Enter');
    await original.click();
    await page.keyboard.press('ControlOrMeta+f');
    const find = page.getByTestId('content-find-panel');
    await find.getByLabel('Search scope').selectOption('tabs');
    await find.getByLabel('Find in content').fill('marmaladechild');
    await expect(find.getByRole('listbox').getByRole('option')).toHaveCount(1);
    await expect(find.getByRole('listbox').getByRole('option')).toContainText('Lazy child');
});

test('Cmd/Ctrl+F finds visible source, changes scope, and leaves block search separate', async ({ page, request }) => {
    const distant = await request.post('/api/blocks', { data: { title: 'Far lemma', label: 'proof:far', content: 'A distant zebra lemma with $x^2$.' } });
    expect(distant.ok()).toBeTruthy();
    await page.goto('/');
    const editor = page.locator('[role="tabpanel"][aria-hidden="false"] .cm-content').first();
    await expect(editor).toBeVisible();
    await editor.fill('Visible zebra and $zebra^2$.');
    await page.keyboard.press('ControlOrMeta+f');
    const find = page.getByTestId('content-find-panel');
    await expect(find).toBeVisible();
    await expect(find.getByLabel('Search scope')).toHaveValue('visible');
    await expect(find).toContainText('Displayed text and titles in this tab');
    await find.getByLabel('Find in content').fill('zebra');
    await expect(find).toContainText('0/2');
    await expect(find.getByRole('listbox').getByRole('option')).toHaveCount(2);
    await find.getByLabel('Find in content').press('Enter');
    await expect(find).toContainText('1/2');
    await find.getByLabel('Find in content').press('Enter');
    await expect(find).toContainText('2/2');
    await find.getByLabel('Find in content').press('Shift+Enter');
    await expect(find).toContainText('1/2');
    await find.getByLabel('Search scope').selectOption('all');
    await expect(find.getByRole('listbox').getByRole('option').filter({ hasText: 'Far lemma' })).toBeVisible();
    await find.getByRole('listbox').getByRole('option').filter({ hasText: 'Far lemma' }).click();
    await expect(page.getByRole('tab', { name: /Far lemma/ })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(find).toHaveCount(0);
    await page.keyboard.press('ControlOrMeta+k');
    await expect(page.getByPlaceholder('Search blocks or create new...')).toBeVisible();
});

test('visible scope includes an open explanation', async ({ page }) => {
    await page.goto('/');
    const editor = page.locator('[role="tabpanel"][aria-hidden="false"] .cm-content').first();
    await editor.fill(String.raw`$a \tooltip{=}{rarelemma explanation} b$`);
    await page.getByLabel('Open settings').click();
    await page.keyboard.press('Escape');
    await page.keyboard.press('ControlOrMeta+f');
    const find = page.getByTestId('content-find-panel');
    await find.getByLabel('Find in content').fill('rarelemma');
    await expect(find).toContainText('0/0');
    await page.locator('.cm-math-explanation-trigger').first().click();
    await expect(find).toContainText('0/1');
});

test('visible scope finds a rendered math symbol', async ({ page }) => {
    await page.goto('/');
    const editor = page.locator('[role="tabpanel"][aria-hidden="false"] .cm-content').first();
    await editor.fill(String.raw`$a \le b$`);
    await page.getByLabel('Open settings').click();
    await page.keyboard.press('Escape');
    await expect(page.locator('.cm-math-inline .katex-html')).toBeVisible();
    await page.keyboard.press('ControlOrMeta+f');
    const find = page.getByTestId('content-find-panel');
    await find.getByLabel('Find in content').fill('≤');
    await expect(find).toContainText('0/1');
    await expect(find.getByRole('listbox').getByRole('option').locator('mark')).toHaveText('≤');
    await find.getByLabel('Find in content').press('Enter');
    await expect(page.locator('.cm-find-current-math')).toBeVisible();
});

test('visible scope includes an expanded embedded note', async ({ page }) => {
    await page.goto('/');
    await expect(page.locator('[role="tabpanel"][aria-hidden="false"] .embedded-editor-live .cm-content').first()).toBeVisible();
    await page.keyboard.press('ControlOrMeta+f');
    const find = page.getByTestId('content-find-panel');
    await find.getByLabel('Find in content').fill('Click here and type something');
    await expect(find).toContainText('0/1');
    await expect(find.getByRole('listbox').getByRole('option')).toHaveCount(1);
    await expect(find.getByRole('listbox').getByRole('option')).toContainText('An embedded note you can edit');
});

test('open tabs searches displayed titles while all notes also searches labels', async ({ page, request }) => {
    const created = await request.post('/api/blocks', { data: { title: 'Quokka theorem', label: 'proof:quokka', content: '' } });
    expect(created.ok()).toBeTruthy();
    await page.goto('/');
    await page.keyboard.press('ControlOrMeta+f');
    const find = page.getByTestId('content-find-panel');
    await find.getByLabel('Find in content').fill('quokka');
    await expect(find.getByRole('listbox').getByRole('option')).toHaveCount(0);
    await find.getByLabel('Search scope').selectOption('all');
    await expect(find.getByRole('listbox').getByRole('option')).toHaveCount(2);
    await expect(find.getByRole('listbox').getByRole('option').filter({ hasText: 'Title:' })).toBeVisible();
    await expect(find.getByRole('listbox').getByRole('option').filter({ hasText: 'Label:' })).toBeVisible();
    await find.getByRole('listbox').getByRole('option').filter({ hasText: 'Title:' }).click();
    await expect(page.getByRole('tab', { name: /Quokka theorem/ })).toBeVisible();
    await find.getByLabel('Search scope').selectOption('tabs');
    await expect(find.getByRole('listbox').getByRole('option')).toHaveCount(1);
    await find.getByLabel('Search scope').selectOption('visible');
    await expect(find.getByRole('listbox').getByRole('option')).toHaveCount(1);
    await find.getByLabel('Find in content').fill('proof:quokka');
    await expect(find.getByRole('listbox').getByRole('option')).toHaveCount(0);
    await find.getByLabel('Search scope').selectOption('tabs');
    await expect(find.getByRole('listbox').getByRole('option')).toHaveCount(0);
    await find.getByLabel('Search scope').selectOption('all');
    await expect(find.getByRole('listbox').getByRole('option').filter({ hasText: 'Label:' })).toBeVisible();
});

test('all notes keeps title, label, and source matches in note order without moving the editor cursor', async ({ page, request }) => {
    expect((await request.post('/api/blocks', { data: {
        title: 'Quokkafind theorem', label: 'proof:quokkafind', content: 'first quokkafind\nsecond quokkafind'
    } })).ok()).toBeTruthy();
    expect((await request.post('/api/blocks', { data: {
        title: 'Following theorem', label: 'proof:following', content: 'third quokkafind'
    } })).ok()).toBeTruthy();
    await page.goto('/');
    await page.keyboard.press('ControlOrMeta+f');
    const find = page.getByTestId('content-find-panel');
    const input = find.getByLabel('Find in content');
    await find.getByLabel('Search scope').selectOption('all');
    await input.fill('quokkafind');
    const results = find.getByRole('listbox').getByRole('option');
    await expect(results).toHaveCount(5);
    const lines = await results.allTextContents();
    const quokkaStart = lines.findIndex(line => line.includes('Title:'));
    expect(quokkaStart === 0 || quokkaStart === 1).toBeTruthy();
    expect(lines[quokkaStart + 1]).toContain('Label:');
    expect(lines[quokkaStart + 2]).toContain('first quokkafind');
    expect(lines[quokkaStart + 3]).toContain('second quokkafind');
    expect(lines[quokkaStart === 0 ? 4 : 0]).toContain('third quokkafind');
    for (let index = 0; index < 5; index++) {
        await input.press('Enter');
        await expect(results.nth(index)).toHaveAttribute('aria-selected', 'true');
        await expect(input).toBeFocused();
        const quokkaResult = index >= quokkaStart && index < quokkaStart + 4;
        await expect(page.getByRole('tab', { name: quokkaResult ? /Quokkafind theorem/ : /Following theorem/ })).toHaveAttribute('aria-selected', 'true');
        if (index === quokkaStart || index === quokkaStart + 1) {
            await expect(page.locator('[role="tabpanel"][aria-hidden="false"] .cm-find-current-metadata')).toBeVisible();
            await expect.poll(() => page.evaluate(() => CSS.highlights?.get('content-find-target')?.size || 0)).toBe(1);
        } else {
            await expect(page.locator('[role="tabpanel"][aria-hidden="false"] .cm-find-exact-match')).toBeVisible();
            await expect(page.locator('[role="tabpanel"][aria-hidden="false"] .cm-find-exact-match')).toHaveText('quokkafind');
        }
    }
    await input.press('Shift+Enter');
    await expect(results.nth(3)).toHaveAttribute('aria-selected', 'true');
    await expect(input).toBeFocused();
});

test('all notes reveals matches inside rendered math and an embedded link as source', async ({ page, request }) => {
    expect((await request.post('/api/blocks', { data: {
        title: 'Target note', label: 'find:quokkafind-target', content: 'An embedded note.'
    } })).ok()).toBeTruthy();
    expect((await request.post('/api/blocks', { data: {
        title: 'Source note', label: 'find:quokkafind-source',
        content: String.raw`Before $a \le b$ and [[find:quokkafind-target||Target title]].`
    } })).ok()).toBeTruthy();
    await page.goto('/');
    await page.keyboard.press('ControlOrMeta+f');
    const find = page.getByTestId('content-find-panel');
    const input = find.getByLabel('Find in content');
    await find.getByLabel('Search scope').selectOption('all');
    await input.fill(String.raw`\le`);
    const results = find.getByRole('listbox').getByRole('option');
    await expect(results).toHaveCount(1);
    await input.press('Enter');
    await expect(input).toBeFocused();
    await expect(page.locator('[role="tabpanel"][aria-hidden="false"] .cm-find-exact-match')).toHaveText(String.raw`\le`);
    await input.fill('quokkafind-target');
    await expect(results).toHaveCount(2);
    await results.filter({ hasText: 'Before' }).click();
    await expect(input).toBeFocused();
    await expect(page.getByRole('tab', { name: /Source note/ })).toHaveAttribute('aria-selected', 'true');
    await expect(page.locator('[role="tabpanel"][aria-hidden="false"] .cm-find-exact-match')).toHaveText('quokkafind-target');
});

test('open tabs follows current-view rules and reveals a closed title in another tab', async ({ page, request }) => {
    expect((await request.post('/api/blocks', { data: {
        title: 'Hidden source title', label: 'find:other-tab-target', content: 'A proof.'
    } })).ok()).toBeTruthy();
    expect((await request.post('/api/blocks', { data: {
        title: 'Second tab', label: 'find:second-tab', content: 'before needle\n[[find:other-tab-target||Visible needle title]]\nafter needle'
    } })).ok()).toBeTruthy();
    await page.goto('/');
    const originalTab = page.getByRole('tab', { name: /Welcome to Math Note Editor/ });
    await page.keyboard.press('ControlOrMeta+f');
    const find = page.getByTestId('content-find-panel');
    await find.getByLabel('Search scope').selectOption('all');
    await find.getByLabel('Find in content').fill('Second tab');
    await find.getByRole('listbox').getByRole('option').filter({ hasText: 'Title:' }).click();
    await expect(page.getByRole('tab', { name: /Second tab/ })).toBeVisible();
    await originalTab.click();
    await find.getByLabel('Search scope').selectOption('tabs');
    await find.getByLabel('Find in content').fill('find:other-tab-target');
    await expect(find.getByRole('listbox').getByRole('option')).toHaveCount(0);
    await find.getByLabel('Find in content').fill('needle');
    const results = find.getByRole('listbox').getByRole('option');
    await expect(results).toHaveCount(3);
    await expect(results.nth(0)).toContainText('before needle');
    await expect(results.nth(1)).toContainText('Visible needle title');
    await expect(results.nth(2)).toContainText('after needle');
    await results.nth(1).click();
    await expect(page.getByRole('tab', { name: /Second tab/ })).toHaveAttribute('aria-selected', 'true');
    await expect(page.locator('[role="tabpanel"][aria-hidden="false"] [data-embed-nav-title]').filter({ hasText: 'Visible needle title' })).toHaveClass(/cm-find-current-metadata/);
    await originalTab.click();
    await find.getByLabel('Find in content').press('Enter');
    await expect(page.getByRole('tab', { name: /Second tab/ })).toHaveAttribute('aria-selected', 'true');
    await expect(find.getByRole('listbox').getByRole('option').nth(2)).toHaveAttribute('aria-selected', 'true');
});

test('open tabs includes an expanded note in a background tab', async ({ page, request }) => {
    expect((await request.post('/api/blocks', { data: {
        title: 'Inner proof', label: 'find:tabs-inner', content: 'velvet axiom'
    } })).ok()).toBeTruthy();
    expect((await request.post('/api/blocks', { data: {
        title: 'Second tab', label: 'find:tabs-parent', content: '[[find:tabs-inner]]'
    } })).ok()).toBeTruthy();
    await page.goto('/');
    const originalTab = page.getByRole('tab', { name: /Welcome to Math Note Editor/ });
    await page.keyboard.press('ControlOrMeta+f');
    const find = page.getByTestId('content-find-panel');
    await find.getByLabel('Search scope').selectOption('all');
    await find.getByLabel('Find in content').fill('Second tab');
    await find.getByRole('listbox').getByRole('option').filter({ hasText: 'Title:' }).click();
    await page.locator('[role="tabpanel"][aria-hidden="false"] [data-embed-nav-title]').filter({ hasText: 'Inner proof' }).click();
    await expect(page.locator('[role="tabpanel"][aria-hidden="false"] .embedded-editor-live .cm-content')).toBeVisible();
    await originalTab.click();
    await find.getByLabel('Search scope').selectOption('tabs');
    await find.getByLabel('Find in content').fill('velvet axiom');
    await expect(find.getByRole('listbox').getByRole('option')).toHaveCount(1);
    await find.getByLabel('Find in content').press('Enter');
    await expect(page.getByRole('tab', { name: /Second tab/ })).toHaveAttribute('aria-selected', 'true');
    await expect(page.locator('[role="tabpanel"][aria-hidden="false"] .embedded-editor-live .cm-find-target .cm-selectionBackground').last()).toBeVisible();
});

test('open tabs finds rendered math in a background tab', async ({ page, request }) => {
    expect((await request.post('/api/blocks', { data: {
        title: 'Inequality note', label: 'find:math-tab', content: String.raw`$a \le b$`
    } })).ok()).toBeTruthy();
    await page.goto('/');
    const originalTab = page.getByRole('tab', { name: /Welcome to Math Note Editor/ });
    await page.keyboard.press('ControlOrMeta+f');
    const find = page.getByTestId('content-find-panel');
    await find.getByLabel('Search scope').selectOption('all');
    await find.getByLabel('Find in content').fill('Inequality note');
    await find.getByRole('listbox').getByRole('option').filter({ hasText: 'Title:' }).click();
    await page.getByRole('heading', { name: /Math Note Editor/ }).click();
    await expect(page.locator('[role="tabpanel"][aria-hidden="false"] .cm-math-inline .katex-html, [role="tabpanel"][aria-hidden="false"] .cm-math-block .katex-html')).toBeVisible();
    await originalTab.click();
    await find.getByLabel('Search scope').selectOption('tabs');
    await find.getByLabel('Find in content').fill('≤');
    await expect(find.getByRole('listbox').getByRole('option')).toHaveCount(1);
    await find.getByLabel('Find in content').press('Enter');
    await expect(page.getByRole('tab', { name: /Inequality note/ })).toHaveAttribute('aria-selected', 'true');
    await expect(page.locator('[role="tabpanel"][aria-hidden="false"] .cm-find-current-math')).toBeVisible();
});

test('open tabs keeps nested results stable as the active tab changes', async ({ page, request }) => {
    expect((await request.post('/api/blocks', { data: {
        title: 'Inner proof', label: 'find:stable-inner', content: 'inside marmalade'
    } })).ok()).toBeTruthy();
    expect((await request.post('/api/blocks', { data: {
        title: 'Second tab', label: 'find:stable-parent', content: 'before marmalade\n[[find:stable-inner∨]]\nafter marmalade'
    } })).ok()).toBeTruthy();
    await page.goto('/');
    const originalTab = page.getByRole('tab', { name: /Welcome to Math Note Editor/ });
    await page.keyboard.press('ControlOrMeta+f');
    const find = page.getByTestId('content-find-panel');
    await find.getByLabel('Search scope').selectOption('all');
    await find.getByLabel('Find in content').fill('Second tab');
    await find.getByRole('listbox').getByRole('option').filter({ hasText: 'Title:' }).click();
    await originalTab.click();
    await find.getByLabel('Search scope').selectOption('tabs');
    await find.getByLabel('Find in content').fill('marmalade');
    const results = find.getByRole('listbox').getByRole('option');
    await expect(results).toHaveCount(3);
    await expect(results.nth(1)).toContainText('inside marmalade');
    await results.nth(1).click();
    await expect(page.getByRole('tab', { name: /Second tab/ })).toHaveAttribute('aria-selected', 'true');
    await expect(page.locator('[role="tabpanel"][aria-hidden="false"] .embedded-editor-live .cm-find-target .cm-selectionBackground').last()).toBeVisible();
    await expect(results).toHaveCount(3);
    await originalTab.click();
    await expect(results).toHaveCount(3);
});

test('moving to another editor clears the previous selected match', async ({ page, request }) => {
    expect((await request.post('/api/blocks', { data: {
        title: 'Inner note', label: 'find:selection-inner', content: 'inside needle'
    } })).ok()).toBeTruthy();
    await page.goto('/');
    await page.locator('[role="tabpanel"][aria-hidden="false"] .cm-content').first().fill('before needle\n[[find:selection-inner∨]]');
    await expect(page.locator('[role="tabpanel"][aria-hidden="false"] .embedded-editor-live .cm-content')).toBeVisible();
    await page.keyboard.press('ControlOrMeta+f');
    const find = page.getByTestId('content-find-panel');
    await find.getByLabel('Find in content').fill('needle');
    const results = find.getByRole('listbox').getByRole('option');
    await expect(results).toHaveCount(2);
    await results.first().click();
    const rootEditor = page.locator('[role="tabpanel"][aria-hidden="false"] [data-find-root="true"] .cm-editor').first();
    const rootSelectionCount = () => rootEditor.evaluate(editor => [...editor.querySelectorAll('.cm-selectionBackground')].filter(element => element.closest('.cm-editor') === editor).length);
    await expect.poll(rootSelectionCount).toBe(1);
    await results.last().click();
    await expect.poll(rootSelectionCount).toBe(0);
    await expect(page.locator('[role="tabpanel"][aria-hidden="false"] .embedded-editor-live .cm-find-target .cm-selectionBackground').last()).toBeVisible();
});

test('Enter reveals the selected occurrence in a long note', async ({ page }) => {
    await page.goto('/');
    const editor = page.locator('[role="tabpanel"][aria-hidden="false"] .cm-content').first();
    await editor.fill(`needle first\n${'ordinary line\n'.repeat(100)}needle second`);
    await page.keyboard.press('ControlOrMeta+f');
    const find = page.getByTestId('content-find-panel');
    const input = find.getByLabel('Find in content');
    await input.fill('needle');
    await expect(find).toContainText('0/2');
    await input.press('Enter');
    await expect(find).toContainText('1/2');
    await input.press('Enter');
    await expect(find).toContainText('2/2');
    const selected = page.locator('[role="tabpanel"][aria-hidden="false"] .cm-selectionBackground').last();
    await expect(selected).toBeVisible();
    const box = await selected.boundingBox();
    const viewport = page.viewportSize();
    expect(box).not.toBeNull();
    expect(viewport).not.toBeNull();
    expect(box!.y).toBeGreaterThan(0);
    expect(box!.y).toBeLessThan(viewport!.height);
});

test('repeated words on one line highlight and select their own occurrence', async ({ page }) => {
    await page.goto('/');
    const editor = page.locator('[role="tabpanel"][aria-hidden="false"] .cm-content').first();
    await editor.fill('first needle then second needle');
    await page.keyboard.press('ControlOrMeta+f');
    const find = page.getByTestId('content-find-panel');
    const input = find.getByLabel('Find in content');
    await input.fill('needle');
    const rows = find.getByRole('listbox').getByRole('option');
    await expect(rows).toHaveCount(2);
    const beforeFirst = await rows.nth(0).locator('mark').evaluate(mark => mark.previousSibling?.textContent || '');
    const beforeSecond = await rows.nth(1).locator('mark').evaluate(mark => mark.previousSibling?.textContent || '');
    expect(beforeSecond.length).toBeGreaterThan(beforeFirst.length);
    await input.press('Enter');
    const selection = page.locator('[role="tabpanel"][aria-hidden="false"] .cm-selectionBackground').last();
    await expect(selection).toBeVisible();
    const firstBox = await selection.boundingBox();
    await input.press('Enter');
    await expect(rows.nth(1)).toHaveAttribute('aria-selected', 'true');
    const secondBox = await selection.boundingBox();
    expect(firstBox).not.toBeNull();
    expect(secondBox).not.toBeNull();
    expect(secondBox!.x).toBeGreaterThan(firstBox!.x);
});

test('current view results stay in the tab for an expanded embedded note', async ({ page, request }) => {
    const child = await request.post('/api/blocks', { data: {
        title: 'Unique embedded theorem', label: 'find:embedded-theorem', content: 'Inside this note is a velvet axiom.'
    } });
    expect(child.ok()).toBeTruthy();
    await page.goto('/');
    const root = page.locator('[role="tabpanel"][aria-hidden="false"] .cm-content').first();
    await root.fill('[[find:embedded-theorem]]');
    const title = page.locator('[role="tabpanel"][aria-hidden="false"] [data-embed-nav-title]').filter({ hasText: 'Unique embedded theorem' }).first();
    await expect(title).toBeVisible();
    await title.click();
    await expect(page.locator('[role="tabpanel"][aria-hidden="false"] .embedded-editor-live .cm-content').first()).toBeVisible();
    const originalTab = await page.locator('[role="tab"][aria-selected="true"]').getAttribute('id');
    const originalTabCount = await page.getByRole('tab').count();
    await page.keyboard.press('ControlOrMeta+f');
    const find = page.getByTestId('content-find-panel');
    await find.getByLabel('Find in content').fill('Unique embedded theorem');
    await find.getByLabel('Find in content').press('Enter');
    await expect(title).toHaveClass(/cm-find-current-metadata/);
    expect(await page.getByRole('tab').count()).toBe(originalTabCount);
    await find.getByRole('listbox').getByRole('option').filter({ hasText: 'Title:' }).click();
    await expect(title).toHaveClass(/cm-find-current-metadata/);
    expect(await page.getByRole('tab').count()).toBe(originalTabCount);
    expect(await page.locator('[role="tab"][aria-selected="true"]').getAttribute('id')).toBe(originalTab);
    await find.getByLabel('Find in content').fill('find:embedded-theorem');
    await expect(find.getByRole('listbox').getByRole('option')).toHaveCount(0);
    await find.getByLabel('Find in content').fill('embedded-theorem');
    await expect(find.getByRole('listbox').getByRole('option')).toHaveCount(0);
    await find.getByLabel('Find in content').fill('velvet axiom');
    await find.getByRole('listbox').getByRole('option').first().click();
    await expect(page.locator('[role="tabpanel"][aria-hidden="false"] .embedded-editor-live .cm-find-target .cm-selectionBackground').last()).toBeVisible();
    expect(await page.getByRole('tab').count()).toBe(originalTabCount);
    expect(await page.locator('[role="tab"][aria-selected="true"]').getAttribute('id')).toBe(originalTab);
});

test('current view distinguishes repeated embedded occurrences', async ({ page, request }) => {
    const child = await request.post('/api/blocks', { data: {
        title: 'Repeated local theorem', label: 'find:repeated-theorem', content: 'An embedded statement.'
    } });
    expect(child.ok()).toBeTruthy();
    await page.goto('/');
    await page.locator('[role="tabpanel"][aria-hidden="false"] .cm-content').first().fill('[[find:repeated-theorem]] and [[find:repeated-theorem]]');
    const titles = page.locator('[role="tabpanel"][aria-hidden="false"] [data-embed-nav-title]').filter({ hasText: 'Repeated local theorem' });
    await expect(titles).toHaveCount(2);
    await titles.first().click();
    await titles.last().click();
    await expect(page.locator('[role="tabpanel"][aria-hidden="false"] .embedded-editor-live .cm-content')).toHaveCount(2);
    const originalTabCount = await page.getByRole('tab').count();
    await page.keyboard.press('ControlOrMeta+f');
    const find = page.getByTestId('content-find-panel');
    await find.getByLabel('Find in content').fill('Repeated local theorem');
    const titleResults = find.getByRole('listbox').getByRole('option').filter({ hasText: 'Title:' });
    await expect(titleResults).toHaveCount(2);
    await titleResults.last().click();
    await expect(titles.last()).toHaveClass(/cm-find-current-metadata/);
    await expect(titles.first()).not.toHaveClass(/cm-find-current-metadata/);
    expect(await page.getByRole('tab').count()).toBe(originalTabCount);
});

test('closed embedded titles highlight in place, while hidden label paths do not match', async ({ page, request }) => {
    expect((await request.post('/api/blocks', { data: {
        title: 'Poisson equation', label: 'notes/Laplace/poisson', content: 'A related equation.'
    } })).ok()).toBeTruthy();
    await page.goto('/');
    await page.locator('[role="tabpanel"][aria-hidden="false"] .cm-content').first().fill('[[notes/Laplace/poisson]]');
    const title = page.locator('[role="tabpanel"][aria-hidden="false"] [data-embed-nav-title]').filter({ hasText: 'Poisson equation' });
    await expect(title).toBeVisible();
    const tabCount = await page.getByRole('tab').count();
    await page.keyboard.press('ControlOrMeta+f');
    const find = page.getByTestId('content-find-panel');
    await find.getByLabel('Find in content').fill('Laplace');
    await expect(find.getByRole('listbox').getByRole('option')).toHaveCount(0);
    await find.getByLabel('Find in content').fill('Poisson');
    await expect(find.getByRole('listbox').getByRole('option')).toHaveCount(1);
    await find.getByLabel('Find in content').press('Enter');
    await expect(title).toHaveClass(/cm-find-current-metadata/);
    expect(await page.getByRole('tab').count()).toBe(tabCount);
});

test('current view searches the displayed alias instead of its underlying title', async ({ page, request }) => {
    expect((await request.post('/api/blocks', { data: {
        title: 'Laplace equation', label: 'find:alias-target', content: 'A related equation.'
    } })).ok()).toBeTruthy();
    await page.goto('/');
    await page.locator('[role="tabpanel"][aria-hidden="false"] .cm-content').first().fill('[[find:alias-target||Heat equation]]');
    await expect(page.locator('[role="tabpanel"][aria-hidden="false"] [data-embed-nav-title]').filter({ hasText: 'Heat equation' })).toBeVisible();
    await page.keyboard.press('ControlOrMeta+f');
    const find = page.getByTestId('content-find-panel');
    await find.getByLabel('Find in content').fill('Laplace');
    await expect(find.getByRole('listbox').getByRole('option')).toHaveCount(0);
    await find.getByLabel('Find in content').fill('Heat');
    await expect(find.getByRole('listbox').getByRole('option')).toHaveCount(1);
    await find.getByLabel('Find in content').press('Enter');
    await expect(page.locator('[data-embed-nav-title]').filter({ hasText: 'Heat equation' })).toHaveClass(/cm-find-current-metadata/);
});

test('current view orders root and expanded embedded matches by page position', async ({ page, request }) => {
    expect((await request.post('/api/blocks', { data: {
        title: 'Inner note', label: 'find:visual-order', content: 'inside needle'
    } })).ok()).toBeTruthy();
    await page.goto('/');
    await page.locator('[role="tabpanel"][aria-hidden="false"] .cm-content').first().fill('before needle\n[[find:visual-order]]\nafter needle');
    await page.locator('[role="tabpanel"][aria-hidden="false"] [data-embed-nav-title]').filter({ hasText: 'Inner note' }).click();
    await expect(page.locator('.embedded-editor-live .cm-content')).toBeVisible();
    await page.keyboard.press('ControlOrMeta+f');
    const find = page.getByTestId('content-find-panel');
    await find.getByLabel('Find in content').fill('needle');
    await expect(find.getByRole('listbox').getByRole('option')).toHaveCount(3);
    const excerpts = await find.getByRole('listbox').getByRole('option').allTextContents();
    expect(excerpts[0]).toContain('before needle');
    expect(excerpts[1]).toContain('inside needle');
    expect(excerpts[2]).toContain('after needle');
});

test('current view includes a closed title beyond the mounted editor viewport', async ({ page, request }) => {
    expect((await request.post('/api/blocks', { data: {
        title: 'Distant Laplace lemma', label: 'find:distant-laplace', content: 'A short proof.'
    } })).ok()).toBeTruthy();
    await page.goto('/');
    const root = page.locator('[role="tabpanel"][aria-hidden="false"] .cm-content').first();
    await root.fill(`first Laplace\n${'ordinary line\n'.repeat(180)}[[find:distant-laplace]]`);
    await page.keyboard.press('ControlOrMeta+f');
    const find = page.getByTestId('content-find-panel');
    await find.getByLabel('Find in content').fill('Laplace');
    const results = find.getByRole('listbox').getByRole('option');
    await expect(results).toHaveCount(2);
    await expect(results.nth(0)).toContainText('first Laplace');
    await expect(results.nth(1)).toContainText('Distant Laplace lemma');
    await results.nth(1).click();
    await expect(page.locator('[role="tabpanel"][aria-hidden="false"] [data-embed-nav-title]').filter({ hasText: 'Distant Laplace lemma' })).toHaveClass(/cm-find-current-metadata/);
});

test('current view includes a closed title inside an expanded embedded note', async ({ page, request }) => {
    expect((await request.post('/api/blocks', { data: {
        title: 'Nested Laplace lemma', label: 'find:nested-laplace', content: 'A short proof.'
    } })).ok()).toBeTruthy();
    expect((await request.post('/api/blocks', { data: {
        title: 'Parent note', label: 'find:parent-note', content: 'Intro\n[[find:nested-laplace]]\nOutro'
    } })).ok()).toBeTruthy();
    await page.goto('/');
    await page.locator('[role="tabpanel"][aria-hidden="false"] .cm-content').first().fill('[[find:parent-note]]');
    await page.locator('[role="tabpanel"][aria-hidden="false"] [data-embed-nav-title]').filter({ hasText: 'Parent note' }).click();
    const nestedTitle = page.locator('[role="tabpanel"][aria-hidden="false"] [data-embed-nav-title]').filter({ hasText: 'Nested Laplace lemma' });
    await expect(nestedTitle).toBeVisible();
    await page.keyboard.press('ControlOrMeta+f');
    const find = page.getByTestId('content-find-panel');
    await find.getByLabel('Find in content').fill('Laplace');
    await expect(find.getByRole('listbox').getByRole('option')).toHaveCount(1);
    await find.getByLabel('Find in content').press('Enter');
    await expect(nestedTitle).toHaveClass(/cm-find-current-metadata/);
});
