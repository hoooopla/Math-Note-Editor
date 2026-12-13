import { test, expect, type APIRequestContext, type Page } from 'playwright/test';
import { applySafeRelabelPlan, buildSafeRelabelPlan } from '../src/lib/safe-relabel';
import { openEditor } from './helpers/editor';

async function create(request: APIRequestContext, label: string, content: string) {
    const response = await request.post('/api/blocks', { data: { label, title: label, content } });
    expect(response.ok()).toBe(true);
    return response.json();
}
async function open(page: Page, label: string) {
    await page.getByRole('button', { name: 'Search', exact: true }).click();
    const search = page.getByPlaceholder('Search blocks or create new...');
    await search.fill(label); await search.press('Enter');
}

for (const first of ['Undo', 'Redo'] as const) {
    test(`a failed old ${first} cannot reverse a newer ${first} with identical text`, async ({ page, request }) => {
        await request.post('/api/test/reset');
        const note = await create(request, 'history/repeated-replay', 'abcdef');
        await openEditor(page); await open(page, note.label);
        const content = page.locator(`#block-tab-panel-${note.id} .cm-content`).first();
        const read = () => content.evaluate(el => (el as any).cmTile.view.state.doc.toString());
        await content.click(); await page.keyboard.press('ControlOrMeta+End'); await page.keyboard.type('X');
        await expect.poll(async () => (await (await request.get('/api/blocks/' + note.id)).json()).content).toBe('abcdefX');
        if (first === 'Redo') {
            await page.keyboard.press('ControlOrMeta+z');
            await expect.poll(async () => (await (await request.get('/api/blocks/' + note.id)).json()).content).toBe('abcdef');
        }
        const replacement = first === 'Undo' ? 'abcdef' : 'abcdefX';
        const key = first === 'Undo' ? 'ControlOrMeta+z' : 'ControlOrMeta+Shift+z';
        const opposite = first === 'Undo' ? 'ControlOrMeta+Shift+z' : 'ControlOrMeta+z';
        let release!: () => void;
        const held = new Promise<void>(resolve => { release = resolve; });
        let started!: () => void;
        const pending = new Promise<void>(resolve => { started = resolve; });
        let intercepted = false;
        await page.route('**/api/blocks/' + note.id, async route => {
            if (!intercepted && route.request().method() === 'PUT' && route.request().postDataJSON()?.content === replacement) {
                intercepted = true; started(); await held;
                await route.fulfill({ status: 500, json: { error: 'Old replay failed' } });
            } else await route.continue();
        });
        try {
            await page.keyboard.press(key); await pending;
            // All three changes must be local and immediate even with storage held.
            await expect.poll(read).toBe(replacement);
            await page.keyboard.press(opposite);
            await expect.poll(read).toBe(first === 'Undo' ? 'abcdefX' : 'abcdef');
            await page.keyboard.press(key); await expect.poll(read).toBe(replacement);
            release();
            await expect.poll(async () => (await (await request.get('/api/blocks/' + note.id)).json()).content).toBe(replacement);
            await expect.poll(read).toBe(replacement);
            await expect(page.getByRole('alert').filter({ hasText: 'Old replay failed' })).toHaveCount(0);
            await page.keyboard.press(opposite);
            await expect.poll(read).toBe(first === 'Undo' ? 'abcdefX' : 'abcdef');
        } finally { release(); }
    });
}

test('relabel Undo rejects an external edit even with a stale cached source', async ({ page, request }) => {
    await request.post('/api/test/reset');
    const target = await create(request, 'history/old', 'body');
    const source = await create(request, 'history/source', 'Original text [[history/old]]');
    await page.route('**/api/events', route => route.abort());
    await openEditor(page); await open(page, source.label); await open(page, target.label);
    await page.getByTestId(`block-metadata-header-${target.id}`).dblclick();
    await page.getByLabel('Block label', { exact: true }).fill('history/new');
    await page.getByLabel('Save block metadata').click();
    await page.getByRole('button', { name: /Rename node|Move and rename subtree/ }).click();
    await page.getByRole('dialog', { name: 'Tree transformation complete' }).getByRole('button', { name: 'Done' }).click();
    const fresh = await (await request.get('/api/blocks/' + source.id)).json();
    const external = 'External edit that must survive [[history/new]]';
    expect((await request.put('/api/blocks/' + source.id, {
        data: { ...fresh, baseRevision: fresh.revision, content: external }
    })).ok()).toBe(true);
    await page.getByRole('button', { name: 'Undo', exact: true }).click();
    await page.getByRole('dialog', { name: /^Undo/ }).getByRole('button', { name: 'Undo', exact: true }).click();
    await expect(page.getByRole('alert')).toContainText('changed');
    expect((await (await request.get('/api/blocks/' + source.id)).json()).content).toBe(external);
    expect((await (await request.get('/api/blocks/' + target.id)).json()).label).toBe('history/new');
});

for (const change of ['body', 'title', 'new referring note'] as const) {
    test(`relabel history checks a ${change} change made after preview before writing any note`, async ({ request }) => {
        await request.post('/api/test/reset');
        const target = await create(request, 'history/old', 'target');
        const source = await create(request, 'history/source', 'Before [[history/old]]');
        const preview = async (oldPrefix: string, newPrefix: string) =>
            (await (await request.post('/api/relabel/preview', { data: { oldPrefix, newPrefix } })).json());
        const movedResponse = await request.post('/api/relabel/commit', { data: await preview('history/old', 'history/new') });
        expect(movedResponse.ok()).toBe(true);
        const moved = await movedResponse.json();
        const inverse = await preview('history/new', 'history/old');
        inverse.historyRestore = { expected: moved.updatedBlocks, desired: moved.previousBlocks };
        if (change === 'new referring note') await create(request, 'history/another', 'New [[history/new]]');
        else {
            const fresh = await (await request.get('/api/blocks/' + source.id)).json();
            const edits = change === 'body' ? { content: 'Before [[history/new]] External edit after the link' } : { title: 'External title' };
            expect((await request.put('/api/blocks/' + source.id, { data: { ...fresh, ...edits, baseRevision: fresh.revision } })).ok()).toBe(true);
        }
        const before = await (await request.get('/api/blocks/' + source.id)).json();
        expect((await request.post('/api/relabel/commit', { data: inverse })).status()).toBe(409);
        expect(await (await request.get('/api/blocks/' + source.id)).json()).toEqual(before);
        expect((await (await request.get('/api/blocks/' + target.id)).json()).label).toBe('history/new');
    });
}

test('guarded restoration preserves exact relative source and combined titles, and rejects malformed snapshots', () => {
    const before = [
        { id: 's', title: 'Example', label: 'Geometry/Manifold/Example', content: '[[@../Definition || manifold∨]]' },
        { id: 't', title: 'Definition', label: 'Geometry/Manifold/Definition', content: 'body' }
    ];
    const after = applySafeRelabelPlan(before, buildSafeRelabelPlan(before, before[0].label, 'Geometry/Metric/Example'));
    after[0].title = 'Changed title';
    const inverse = buildSafeRelabelPlan(after, after[0].label, before[0].label);
    inverse.historyRestore = { expected: after, desired: before };
    expect(applySafeRelabelPlan(after, inverse)).toEqual(before);
    expect(() => applySafeRelabelPlan([{ ...after[0], content: 'External' }, after[1]], inverse)).toThrow('changed');
    for (const invalid of [null, {}, { expected: [null], desired: before }, { expected: after, desired: [before[0], before[0]] }]) {
        expect(() => applySafeRelabelPlan(after, { ...inverse, historyRestore: invalid as any })).toThrow('Invalid');
    }
});
