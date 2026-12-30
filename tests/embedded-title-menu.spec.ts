import { test, expect } from 'playwright/test';

test('embedded title menu separates shared titles and local aliases', async ({ page, request }) => {
    await request.post('/api/test/reset');
    const create = async (title: string, label: string, content: string) =>
        (await request.post('/api/blocks', { data: { title, label, content } })).json();
    const child = await create('Original $M$', 'menu-root/child', 'Body to preserve');
    const parent = await create('Menu example', 'menu-root', 'Intro [[/child || Local]] here\n[[@/child]]\n');
    const read = async (id: string) => (await request.get('/api/blocks/' + id)).json();
    await page.goto('/');
    await page.getByRole('button', { name: 'Search', exact: true }).click();
    const search = page.getByPlaceholder('Search blocks or create new...');
    await search.fill(parent.label);
    await search.press('Enter');
    const titles = page.locator('#block-tab-panel-' + parent.id).locator('[data-embed-nav-title]');
    const choose = async (i: number, name: string) => {
        await titles.nth(i).click({ button: 'right' });
        await page.getByRole('menuitem', { name }).click();
    };
    await page.getByTitle('Lock for view-only').first().click();
    await titles.first().click({ button: 'right' });
    await expect(page.getByRole('menuitem', { name: 'Edit block title' })).toBeDisabled();
    await expect(page.getByRole('menuitem', { name: 'Edit alias' })).toBeDisabled();
    await page.keyboard.press('Escape');
    await page.getByTitle('Unlock for editing').first().click();
    await choose(0, 'Show backlinks');
    const backlinks = page.getByRole('dialog', { name: 'Backlinks to menu-root/child' });
    await expect(backlinks.getByTestId('backlink-source-' + parent.id)).toContainText('2 mentions');
    await page.keyboard.press('Escape');
    await expect(backlinks).toBeHidden();
    await choose(0, 'Edit block title');
    const field = page.getByRole('textbox', { name: 'Block title', exact: true });
    await expect(field).toHaveValue(child.title);
    await field.fill('New title');
    await field.press('Enter');
    const dialog = page.getByRole('dialog', { name: 'Change title' });
    await dialog.getByRole('button', { name: 'Change title' }).click();
    await expect(titles.nth(0)).toContainText('Local');
    await expect(titles.nth(1)).toContainText('New title');
    await expect.poll(() => read(child.id)).toMatchObject({ title: 'New title', label: child.label, content: child.content });
    await expect.poll(async () => (await read(parent.id)).content).toBe(parent.content);
    for (const direction of ['Undo', 'Redo']) {
        await page.keyboard.press(direction === 'Undo' ? 'ControlOrMeta+z' : 'ControlOrMeta+Shift+z');
        await page.getByRole('dialog').getByRole('button', { name: direction, exact: true }).click();
        await expect.poll(() => read(child.id)).toMatchObject({
            title: direction === 'Undo' ? child.title : 'New title', content: child.content
        });
    }
    await titles.nth(1).click();
    await expect(page.getByText(child.content, { exact: true }).first()).toBeVisible();
    await choose(1, 'Edit alias');
    const alias = page.getByRole('textbox', { name: 'Alias', exact: true });
    await alias.fill('One use');
    await alias.press('Enter');
    await expect(titles.nth(1)).toContainText('One use');
    await expect(page.getByText(child.content, { exact: true }).first()).toBeVisible();
    await choose(0, 'Edit alias');
    await alias.fill('');
    await alias.press('Enter');
    await expect(titles.nth(0)).toContainText('New title');
    await expect.poll(async () => (await read(parent.id)).content).toContain('[[@/child || One use∨]]');
    await choose(1, 'Switch to inline');
    await expect.poll(async () => (await read(parent.id)).content).toContain('[[/child || One use∨]]');
    await expect(titles.nth(1)).toContainText('One use');
    await expect(page.getByText(child.content, { exact: true }).first()).toBeVisible();
    await choose(1, 'Switch to standout');
    await expect.poll(async () => (await read(parent.id)).content).toContain('[[@/child || One use∨]]');
    await choose(0, 'Switch to standout');
    await expect.poll(async () => (await read(parent.id)).content).toContain('Intro [[@/child]] here');
    await choose(0, 'Switch to inline');
    await expect.poll(async () => (await read(parent.id)).content).toContain('Intro [[/child]] here');
    await titles.nth(0).click();
    await choose(0, 'Edit block title');
    await field.fill('Discard');
    await field.press('Escape');
    await expect(titles.nth(0)).toContainText('New title');
    await choose(0, 'Open in new tab');
    await expect(page.locator('#block-tab-panel-' + child.id)).toBeVisible();
});

test('embedded title menu removes one link or deletes the shared note with confirmation', async ({ page, request }) => {
    await request.post('/api/test/reset');
    const create = async (label: string, title: string, content: string) =>
        (await request.post('/api/blocks', { data: { label, title, content } })).json();
    const child = await create('ref-target', 'Shared title', 'Original body');
    const nested = await create('ref-target/sub', 'Nested', 'Nested body');
    const parent = await create('ref-parent', 'Parent', 'A [[ref-target || Local]] B\n[[@ref-target∨]]');
    const read = async (id: string) => (await request.get('/api/blocks/' + id)).json();
    await page.goto('/');
    await page.getByRole('button', { name: 'Search', exact: true }).click();
    const search = page.getByPlaceholder('Search blocks or create new...');
    await search.fill(parent.label);
    await search.press('Enter');
    const titles = page.locator('#block-tab-panel-' + parent.id + ' [data-embed-nav-title]');
    await titles.first().click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'Remove reference' }).click();
    await expect.poll(async () => (await read(parent.id)).content).toBe('A  B\n[[@ref-target∨]]');
    expect((await read(child.id)).content).toBe(child.content);
    await page.keyboard.press('ControlOrMeta+z');
    await expect.poll(async () => (await read(parent.id)).content).toBe(parent.content);
    const dialog = page.getByRole('dialog', { name: 'Delete note' });
    for (const index of [0, 1]) {
        await titles.nth(index).click({ button: 'right' });
        await page.getByRole('menuitem', { name: 'Delete note…' }).click();
        await expect(dialog).toContainText(child.title);
        await expect(dialog).toContainText(child.label);
        await expect(dialog).toContainText('2 references in 1 other note');
        await expect(dialog).toContainText('Child notes will be kept');
        await dialog.getByText("Notes with broken references (1)").click();
        await dialog.getByRole("button", { name: "Parent", exact: true }).click();
        await expect(dialog.locator("mark")).toHaveCount(2);
        await dialog.getByText("Child notes kept (1)").click();
        await dialog.getByRole("button", { name: "Nested" }).click();
        await expect(dialog).toContainText("Nested body");
        await dialog.getByRole('button', { name: index ? 'Delete note' : 'Cancel', exact: true }).click();
    }
    await expect(titles).toHaveCount(0);
    expect((await read(nested.id)).content).toBe(nested.content);
    expect((await read(parent.id)).content).toBe(parent.content);
    await page.keyboard.press('ControlOrMeta+z');
    await page.getByRole('dialog').getByRole('button', { name: 'Undo', exact: true }).click();
    await expect(titles).toHaveCount(2);
    expect((await read(child.id)).content).toBe(child.content);
});

test('broken link caret and edit reference before alias', async ({ page, request }) => {
    await request.post('/api/test/reset');
    await request.post('/api/blocks', { data: { title: 'Target', label: 'caret-demo/item', content: 'Body' } });
    const content = 'above\n[[missing-demo]]\nafter\n[[@/item || Local∨]]';
    const parent = await (await request.post('/api/blocks', { data: { title: 'Caret demo', label: 'caret-demo', content } })).json();
    await page.goto('/');
    await page.getByRole('button', { name: 'Search', exact: true }).click();
    const search = page.getByPlaceholder('Search blocks or create new...');
    await search.fill(parent.label);
    await search.press('Enter');
    const panel = page.locator('#block-tab-panel-' + parent.id);
    await panel.locator('.cm-content').first().focus();
    await page.keyboard.press('ControlOrMeta+Home');
    await page.keyboard.press('ArrowDown');
    await expect(panel.getByTitle('Block not found').getByTestId('embedded-title-caret')).toBeVisible();
    await panel.locator('[data-embed-nav-title]').first().click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'Edit reference' }).click();
    await page.keyboard.type('X');
    await expect.poll(async () => (await (await request.get('/api/blocks/' + parent.id)).json()).content)
        .toBe(content.replace('/item', '/itemX'));
});

test('locked target protects shared actions in an unlocked parent', async ({ page, request }) => {
    await request.post('/api/test/reset');
    const create = async (label: string, content: string) =>
        (await request.post('/api/blocks', { data: { title: label, label, content } })).json();
    const child = await create('locked-target', 'Protected body');
    const parent = await create('editable-parent', 'Intro [[locked-target || Local]]\n[[@locked-target∨]]');
    await page.goto('/');
    const open = async (label: string) => {
        await page.getByRole('button', { name: 'Search', exact: true }).click();
        const search = page.getByPlaceholder('Search blocks or create new...');
        await search.fill(label);
        await search.press('Enter');
    };
    await open(child.label);
    const childPanel = page.locator('#block-tab-panel-' + child.id);
    await childPanel.getByTitle('Lock for view-only').click();
    await expect(childPanel.getByTitle('Unlock for editing')).toBeVisible();
    await open(parent.label);
    const titles = page.locator('#block-tab-panel-' + parent.id + ' [data-embed-nav-title]');
    const action = (name: string) => page.getByRole('menuitem', { name });
    for (const index of [0, 1]) {
        await titles.nth(index).click({ button: 'right' });
        await expect(action('Edit block title')).toBeDisabled();
        await expect(action('Delete note')).toBeDisabled();
        await expect(action('Edit alias')).toBeEnabled();
        await expect(action('Remove reference')).toBeEnabled();
        await page.keyboard.press('Escape');
    }
    await page.getByRole('tab', { name: /locked-target/ }).click();
    await childPanel.getByTitle('Unlock for editing').click();
    await page.getByRole('tab', { name: /editable-parent/ }).click();
    await titles.first().click({ button: 'right' });
    await expect(action('Edit block title')).toBeEnabled();
});

test('selected text menu cuts and pastes via editor handlers', async ({ page, request }) => {
    await request.post('/api/test/reset');
    await page.addInitScript(() => Object.defineProperty(navigator, 'clipboard', { value: { readText: async () => 'https://example.org' } }));
    await page.goto('/');
    const editor = page.locator('.cm-content[contenteditable=true]').first();
    await editor.click();
    await page.keyboard.press('ControlOrMeta+a');
    await page.keyboard.insertText('example');
    const select = async () => {
        await page.keyboard.press('ControlOrMeta+a');
        await editor.getByText('example', { exact: true }).click({ button: 'right', position: { x: 10, y: 8 } });
    };
    await select();
    await page.getByRole('menuitem', { name: 'Paste', exact: true }).click();
    await expect(editor).toContainText('example');
    await page.keyboard.press('ControlOrMeta+a');
    await expect(editor).toContainText('https://example.org');
    await page.keyboard.insertText('example');
    await select();
    await page.getByRole('menuitem', { name: 'Cut', exact: true }).click();
    await expect(editor).not.toContainText('example');
});
