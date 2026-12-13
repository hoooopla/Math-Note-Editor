import { test, expect } from 'playwright/test';
import { parseEmbeddedText, resolveEmbeddedLabel, encodeEmbeddedLabel, relativeEmbeddedLabel } from '../src/lib/embedded-link-syntax';
import { buildBacklinkIndex, findBacklinkOccurrences } from '../src/lib/backlinks';
import { buildSafeRelabelPlan, applySafeRelabelPlan } from '../src/lib/safe-relabel';
import { computeReferences } from '../src/lib/block-metadata';
import { buildContentOutline } from '../src/lib/content-outline';
import { buildBlockMapModel } from '../src/lib/block-map';

test('relative targets share math-aware paths, escaping, backlinks and outline destinations', () => {
    const source = 'Geometry/$A/B$/Example';
    for (const [input, target] of [
        ['../Definition', 'Geometry/$A/B$/Definition'], ['../', 'Geometry/$A/B$'],
        ['../../Metric', 'Geometry/Metric'], ['../../../../wrong', ''], ['/child', source + '/child'],
        [String.raw`\../literal`, '../literal']
    ]) expect(resolveEmbeddedLabel(parseEmbeddedText(input), source)).toBe(target);
    expect(relativeEmbeddedLabel(source, 'Geometry/$A/B$/Definition')).toBe('../Definition');
    expect(parseEmbeddedText(encodeEmbeddedLabel('../literal')).relative).toBe(false);
    const content = '[[@../Definition || Local definition∨]] and [[../Definition]]';
    const notes = [
        { id: 's', label: source, title: 'Example', content, references: computeReferences(content) },
        { id: 't', label: 'Geometry/$A/B$/Definition', title: 'Definition', content: 'Definition body', references: [] }
    ];
    expect(buildBacklinkIndex(notes)[notes[1].label]).toEqual(['s']);
    expect(findBacklinkOccurrences(content, source, notes[1].label)).toHaveLength(2);
    const outline = buildContentOutline('s', Object.fromEntries(notes.map(n => [n.id, n])), Object.fromEntries(notes.map(n => [n.label, n.id])));
    expect(outline[0].title).toBe('Local definition');
    expect(outline[0].path).toEqual([]);
    const model = buildBlockMapModel(notes);
    expect(model.edges.some(e => e.sourceId === 's' && e.targetId === 't' && e.kind === 'reference')).toBe(true);
});

test('moving a source preserves its original definition even when a new sibling exists', () => {
    const notes = [
        { id: 's', title: 'Example', label: 'Geometry/Manifold/Examples', content: '[[@../Definition || manifold∨]]' },
        { id: 't', title: 'Definition', label: 'Geometry/Manifold/Definition', content: 'original' },
        { id: 'other', title: 'Definition', label: 'Geometry/Metric/Definition', content: 'different' }
    ];
    const plan = buildSafeRelabelPlan(notes, notes[0].label, 'Geometry/Metric/Examples');
    expect(plan.conflicts).toEqual([]);
    const changed = applySafeRelabelPlan(notes, plan);
    expect(changed[0].content).toBe('[[@../../Manifold/Definition || manifold∨]]');
    expect(resolveEmbeddedLabel(parseEmbeddedText('../../Manifold/Definition'), changed[0].label)).toBe(notes[1].label);
    const together = buildSafeRelabelPlan(notes, 'Geometry/Manifold', 'Analysis/Manifold');
    expect(applySafeRelabelPlan(notes, together)[0].content).toBe(notes[0].content);
    const renamed = buildSafeRelabelPlan(notes, notes[1].label, 'Geometry/Manifold/Formal definition');
    expect(applySafeRelabelPlan(notes, renamed)[0].content).toBe('[[@../Formal definition || manifold∨]]');
});

test('rendering and autocomplete resolve a sibling from the containing block', async ({ page, request }) => {
    await request.post('/api/test/reset');
    const target = await (await request.post('/api/blocks', { data: { title: 'Definition', label: 'Geometry/Manifold/Definition', content: 'The original manifold definition.' } })).json();
    const source = await (await request.post('/api/blocks', { data: { title: 'Examples', label: 'Geometry/Manifold/Examples', content: 'Use [[../Definition || manifold∨]] here.' } })).json();
    await page.goto('/');
    await page.getByRole('button', { name: 'Search', exact: true }).click();
    const search = page.getByPlaceholder('Search blocks or create new...');
    await search.fill(source.label); await search.press('Enter');
    const panel = page.locator(`#block-tab-panel-${source.id}`);
    await expect(panel.getByTestId(`embedded-editor-host-${target.id}`)).toContainText('The original manifold definition.');
    const editor = panel.locator('.cm-editor').first();
    await editor.evaluate(async element => {
        const url = '/node_modules/.vite/deps/@codemirror_view.js';
        const { EditorView } = await import(url);
        const view = EditorView.findFromDOM(element);
        view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: '[[../Def]]' }, selection: { anchor: 8 } });
        view.focus();
    });
    await page.keyboard.press('Control+Space');
    const menu = page.locator('.cm-tooltip-autocomplete:not(.cm-tooltip-autocomplete-disabled)');
    await expect(menu).toBeVisible();
    const row = menu.getByRole('option').filter({ hasText: 'Definition' }).last();
    await row.click();
    await expect.poll(async () => (await (await request.get(`/api/blocks/${source.id}`)).json()).content).toBe('[[../Definition]]');
});

test('server relabel previews preserve relative targets and reject a stale plan', async ({ request }) => {
    await request.post('/api/test/reset');
    const create = async (label: string, content: string) => {
        const response = await request.post('/api/blocks', { data: { title: label, label, content } });
        expect(response.ok()).toBe(true);
        return response.json();
    };
    const source = await create('Geometry/Manifold/Example', 'See [[../Definition || manifold∨]].');
    await create('Geometry/Manifold/Definition', 'Original definition');
    await create('Geometry/Metric/Definition', 'Different definition');
    const response = await request.post('/api/relabel/preview', { data: { oldPrefix: source.label, newPrefix: 'Geometry/Metric/Example' } });
    expect(response.ok()).toBe(true);
    const plan = await response.json();
    expect(plan.conflicts).toEqual([]);
    const result = await request.post('/api/relabel/commit', { data: { oldPrefix: plan.oldPrefix, newPrefix: plan.newPrefix, revision: plan.revision } });
    expect(result.ok()).toBe(true);
    const changed = await (await request.get(`/api/blocks/${source.id}`)).json();
    expect(changed.content).toBe('See [[../../Manifold/Definition || manifold∨]].');
    expect(changed.references).toContain('../../Manifold/Definition');
    const stale = await request.post('/api/relabel/commit', { data: { oldPrefix: plan.oldPrefix, newPrefix: plan.newPrefix, revision: plan.revision } });
    expect(stale.ok()).toBe(false);
});

test('relative relabel is one undoable action with exact source restoration', async ({ page, request }) => {
    await request.post('/api/test/reset');
    for (const [label, content] of [
        ['Geometry/Manifold/Definition', 'Original definition.'],
        ['Geometry/Metric/Definition', 'Different definition.'],
        ['Geometry/Manifold/Examples', 'See [[../Definition || manifold]].']
    ]) await request.post('/api/blocks', { data: { title: label, label, content } });
    const blocks = await (await request.get('/api/blocks')).json();
    const source = blocks.find((b: { label: string }) => b.label === 'Geometry/Manifold/Examples');
    await page.goto('/');
    await page.getByRole('button', { name: 'Search', exact: true }).click();
    const search = page.getByPlaceholder('Search blocks or create new...');
    await search.fill(source.label); await search.press('Enter');
    await page.getByTestId(`block-metadata-header-${source.id}`).dblclick();
    await page.getByLabel('Block label', { exact: true }).fill('Geometry/Metric/Examples');
    await page.getByLabel('Save block metadata').click();
    await page.getByRole('button', { name: 'Move subtree', exact: true }).click();
    await page.getByRole('dialog', { name: 'Tree transformation complete' }).getByRole('button', { name: 'Done' }).click();
    const read = async () => (await (await request.get(`/api/blocks/${source.id}`)).json()).content;
    await expect.poll(read).toBe('See [[../../Manifold/Definition || manifold]].');
    await page.keyboard.press('ControlOrMeta+z');
    await page.getByRole('dialog', { name: /^Undo/ }).getByRole('button', { name: 'Undo', exact: true }).click();
    await expect.poll(read).toBe('See [[../Definition || manifold]].');
    await page.keyboard.press('ControlOrMeta+Shift+z');
    await page.getByRole('dialog', { name: /^Redo/ }).getByRole('button', { name: 'Redo', exact: true }).click();
    await expect.poll(read).toBe('See [[../../Manifold/Definition || manifold]].');
});

test('nested rendering retains the source namespace and backlink excerpts', async ({ page, request }) => {
    await request.post('/api/test/reset');
    const create = async (title: string, label: string, content: string) =>
        (await (await request.post('/api/blocks', { data: { title, label, content } })).json());
    const definition = await create('Definition', 'Geometry/Manifold/Definition', 'Original manifold definition.');
    const source = await create('Example', 'Geometry/Manifold/Example', 'See [[../Definition || manifold∨]].');
    const reader = await create('Reader', 'Elsewhere/Reader', '[[@Geometry/Manifold/Example∨]]');
    await create('Other definition', 'Elsewhere/Definition', 'Incorrect destination.');
    await page.goto('/');
    const open = async (label: string) => {
        await page.getByRole('button', { name: 'Search', exact: true }).click();
        const search = page.getByPlaceholder('Search blocks or create new...');
        await search.fill(label); await search.press('Enter');
    };
    await open(reader.label);
    const panel = page.locator(`#block-tab-panel-${reader.id}`);
    await expect(panel.getByTestId(`embedded-editor-host-${source.id}`).getByTestId(`embedded-editor-host-${definition.id}`)).toContainText('Original manifold definition.');
    await expect(panel).not.toContainText('Incorrect destination.');
    await open(definition.label);
    const targetPanel = page.locator(`#block-tab-panel-${definition.id}`);
    const button = targetPanel.getByTestId('backlinks-button');
    await expect(button).toHaveAttribute('aria-label', 'Show 1 backlinks');
    await button.click();
    await expect(targetPanel.getByTestId('backlinks-popover')).toContainText('Example');
});

test('autocomplete creates a sibling with confirmation and blocks above-root creation', async ({ page, request }) => {
    await request.post('/api/test/reset');
    const source = await (await request.post('/api/blocks', { data: { title: 'Example', label: 'Geometry/Manifold/Example', content: 'Write a link here.' } })).json();
    await page.goto('/');
    await page.getByRole('button', { name: 'Search', exact: true }).click();
    const search = page.getByPlaceholder('Search blocks or create new...');
    await search.fill(source.label); await search.press('Enter');
    const editor = page.locator(`#block-tab-panel-${source.id} .cm-editor`).first();
    const write = async (target: string) => {
        await editor.evaluate(async (element, target) => {
            const url = '/node_modules/.vite/deps/@codemirror_view.js';
            const { EditorView } = await import(url);
            const view = EditorView.findFromDOM(element);
            view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: '[[' + target + ']]' }, selection: { anchor: target.length + 2 } });
            view.focus();
        }, target);
        await page.keyboard.press('Control+Space');
    };
    await write('../New lemma');
    await page.locator('.cm-tooltip-autocomplete:not(.cm-tooltip-autocomplete-disabled)').getByText('Create new block: "../New lemma"', { exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Create note' });
    await expect(dialog).toContainText('Geometry/Manifold/New lemma');
    await dialog.getByRole('button', { name: 'Create note', exact: true }).click();
    await expect.poll(async () => (await (await request.get('/api/blocks?metaOnly=true')).json()).some((b: { label: string }) => b.label === 'Geometry/Manifold/New lemma')).toBe(true);
    await expect(dialog).toBeHidden();
    await write('../../../../invalid');
    await expect(page.locator('.cm-tooltip-autocomplete:not(.cm-tooltip-autocomplete-disabled)')).toHaveCount(0);
});
