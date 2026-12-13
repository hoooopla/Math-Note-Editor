import { expect, test } from 'playwright/test';
import { openEditor } from './helpers/editor';

test('large native cut and paste retain the exact text and can be undone', async ({ page, request }) => {
    await request.post('/api/test/reset');
    const source = Array.from({ length: 1800 }, (_, i) => `Paragraph ${i}: $x_${i}^2$ is a useful expression in this mathematical argument.\n\n`).join('');
    const note = await (await request.post('/api/blocks', { data: { title: 'Large cut', label: 'regression/cut', content: source } })).json();
    await openEditor(page);
    await page.getByRole('button', { name: 'Search', exact: true }).click();
    const search = page.getByPlaceholder('Search blocks or create new...');
    await search.fill(note.label); await search.press('Enter');
    const content = page.locator(`#block-tab-panel-${note.id} .cm-content`).first();
    await expect(content).toBeVisible();
    await content.evaluate(el => {
        const view = (el as any).cmTile.view;
        view.dispatch({ selection: { anchor: 0, head: 90000 }, scrollIntoView: true }); view.focus();
    });
    await expect.poll(() => content.evaluate(el => (el as any).cmTile.view.viewport.from)).toBeGreaterThan(0);
    const errors: string[] = [];
    page.on('pageerror', e => errors.push(e.message));
    await page.keyboard.press('ControlOrMeta+x');
    const read = () => content.evaluate(el => (el as any).cmTile.view.state.doc.toString());
    await expect.poll(read).toBe(source.slice(90000));
    await page.keyboard.press('ControlOrMeta+v');
    await expect.poll(read).toBe(source);
    await page.keyboard.press('ControlOrMeta+z');
    await expect.poll(read).toBe(source.slice(90000));
    await page.keyboard.press('ControlOrMeta+z');
    await expect.poll(read).toBe(source);
    expect(errors).toEqual([]);
});

test('typing immediately after Undo survives a delayed save', async ({ page, request }) => {
    await request.post('/api/test/reset');
    const note = await (await request.post('/api/blocks', { data: { title: 'Undo input', label: 'regression/undo', content: 'abcdef' } })).json();
    await openEditor(page);
    await page.getByRole('button', { name: 'Search', exact: true }).click();
    const search = page.getByPlaceholder('Search blocks or create new...');
    await search.fill(note.label); await search.press('Enter');
    const content = page.locator(`#block-tab-panel-${note.id} .cm-content`).first();
    await content.click();
    await page.keyboard.press('ControlOrMeta+End');
    await page.keyboard.type('X');
    await page.route('**/api/blocks/' + note.id, async route => {
        if (route.request().method() === 'PUT') await new Promise(resolve => setTimeout(resolve, 500));
        await route.continue();
    });
    await page.keyboard.press('ControlOrMeta+z');
    await page.keyboard.type('Y');
    await expect.poll(() => content.evaluate(el => (el as any).cmTile.view.state.doc.toString())).toBe('abcdefY');
    await expect.poll(async () => (await (await request.get('/api/blocks/' + note.id)).json()).content).toBe('abcdefY');
});

for (const nextAction of ['type', 'switch tab'] as const) {
test(`a failed asynchronous Undo preserves a later ${nextAction}`, async ({ page, request }) => {
    await request.post('/api/test/reset');
    const create = async (label: string, content: string) => (await (await request.post('/api/blocks', {
        data: { title: label, label, content }
    })).json());
    const note = await create('regression/failed-undo', 'abcdef');
    const other = await create('regression/destination', 'other');
    await openEditor(page);
    const open = async (label: string) => {
        await page.getByRole('button', { name: 'Search', exact: true }).click();
        const search = page.getByPlaceholder('Search blocks or create new...');
        await search.fill(label); await search.press('Enter');
    };
    await open(other.label);
    await open(note.label);
    const content = page.locator(`#block-tab-panel-${note.id} .cm-content`).first();
    await content.click();
    await page.keyboard.press('ControlOrMeta+End');
    await page.keyboard.type('X');
    let release!: () => void;
    const held = new Promise<void>(resolve => { release = resolve; });
    let started!: () => void;
    const pending = new Promise<void>(resolve => { started = resolve; });
    await page.route('**/api/blocks/' + note.id, async route => {
        if (route.request().method() === 'PUT' && route.request().postDataJSON()?.content === 'abcdef') {
            started(); await held;
            await route.fulfill({ status: 500, json: { error: 'Delayed undo failed' } });
        } else await route.continue();
    });
    try {
        await page.keyboard.press('ControlOrMeta+z');
        await pending;
        if (nextAction === 'type') await page.keyboard.type('Y');
        else await page.getByRole('tab', { name: other.label }).click();
        release();
        await expect(page.getByRole('alert')).toContainText('Delayed undo failed');
        if (nextAction === 'type') {
            await expect.poll(() => content.evaluate(el => (el as any).cmTile.view.state.doc.toString())).toBe('abcdefY');
            await expect.poll(async () => (await (await request.get('/api/blocks/' + note.id)).json()).content).toBe('abcdefY');
        } else {
            await expect(page.getByRole('tab', { name: other.label })).toHaveAttribute('aria-selected', 'true');
            await expect.poll(() => content.evaluate(el => (el as any).cmTile.view.state.doc.toString())).toBe('abcdefX');
        }
    } finally { release(); }
});
}
