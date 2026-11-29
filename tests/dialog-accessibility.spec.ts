import { expect, test } from 'playwright/test';

test.beforeEach(async ({ request }) => {
    expect((await request.post('/api/test/reset')).ok()).toBeTruthy();
});

test('workspace confirmation keeps focus inside and returns it to its trigger', async ({ page }) => {
    await page.goto('/');
    const trigger = page.getByRole('button', { name: 'Create new block' });
    await trigger.focus();
    await trigger.click();
    const dialog = page.getByRole('dialog', { name: 'Create note' });
    await expect(dialog).toBeVisible();
    const confirm = dialog.getByRole('button', { name: 'Create note' });
    const cancel = dialog.getByRole('button', { name: 'Cancel' });
    await expect(confirm).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(cancel).toBeFocused();
    await page.keyboard.press('Shift+Tab');
    await expect(confirm).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
    await expect(trigger).toBeFocused();
});

test('block search is a dialog with keyboard reachable results and focus return', async ({ page }) => {
    await page.goto('/');
    const trigger = page.getByRole('button', { name: 'Search', exact: true });
    await trigger.focus();
    await trigger.click();
    const dialog = page.getByRole('dialog', { name: 'Search blocks' });
    await expect(dialog).toBeVisible();
    const input = dialog.getByRole('textbox', { name: 'Search blocks' });
    await expect(input).toBeFocused();
    await input.fill('Welcome');
    await expect(dialog.getByRole('button', { name: /Welcome to Math Note Editor/ })).toBeVisible();
    await page.keyboard.press('Tab');
    await expect(dialog.getByRole('button', { name: /Welcome to Math Note Editor/ })).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
    await expect(trigger).toBeFocused();
});

test('graph dialog closes with Escape and returns focus', async ({ page }) => {
    await page.goto('/');
    const trigger = page.getByRole('button', { name: 'Open graph view' });
    await trigger.focus();
    await trigger.click();
    const dialog = page.getByRole('dialog', { name: 'Graph View' });
    await expect(dialog).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
    await expect(trigger).toBeFocused();
});

test('compact toolbar views return focus to More tools', async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 740 });
    await page.goto('/');
    const more = page.getByRole('button', { name: 'More tools' });

    await more.click();
    await page.getByRole('button', { name: 'Graph View' }).click();
    const graph = page.getByRole('dialog', { name: 'Graph View' });
    await expect(graph).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(graph).toHaveCount(0);
    await expect(more).toBeFocused();

    await more.click();
    await page.getByRole('button', { name: 'Blocks View' }).click();
    const blocks = page.getByRole('dialog', { name: 'Blocks View' });
    await expect(blocks).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(blocks).toHaveCount(0);
    await expect(more).toBeFocused();
});

test('settings use a full-width section chooser on narrow screens', async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 740 });
    await page.goto('/');
    const trigger = page.getByRole('button', { name: 'More tools' });
    await trigger.click();
    await page.getByRole('button', { name: 'Settings', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Editor Settings' });
    const section = dialog.getByLabel('Settings section', { exact: true });
    await expect(section).toBeVisible();
    await expect(dialog.getByRole('tablist', { name: 'Settings sections' })).toBeHidden();
    const panel = dialog.getByRole('tabpanel');
    const width = await panel.evaluate(element => element.getBoundingClientRect().width);
    expect(width).toBeGreaterThan(300);
    await section.selectOption('keyboard');
    await expect(dialog.getByRole('heading', { name: 'Keyboard Shortcuts' })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
    await expect(trigger).toBeFocused();
});

test('title and label editing works by keyboard and header double-click', async ({ page }) => {
    await page.goto('/');
    const edit = page.getByRole('button', { name: /Edit title and label for Welcome to Math Note Editor/ });
    await edit.focus();
    await edit.press('Enter');
    await expect(page.getByRole('textbox', { name: 'Block title' })).toBeFocused();
    const cancel = page.getByRole('button', { name: 'Cancel block metadata editing' });
    await cancel.focus();
    await cancel.press('Space');
    await expect(page.getByRole('textbox', { name: 'Block title' })).toHaveCount(0);

    const header = page.locator('[data-testid^="block-metadata-header-"]').first();
    await header.dblclick();
    await expect(page.getByRole('textbox', { name: 'Block title' })).toBeFocused();
    await page.getByRole('textbox', { name: 'Block title' }).fill('Keyboard title');
    const save = page.getByRole('button', { name: 'Save block metadata' });
    await save.focus();
    await save.press('Enter');
    await expect(page.getByRole('dialog', { name: 'Change title' })).toBeVisible();
});

test('Escape closes only the topmost tree transformation dialog', async ({ page, request }) => {
    const label = `focus-audit-${Date.now()}/path`;
    expect((await request.post('/api/blocks', { data: { title: 'Focus path', label, content: 'Body' } })).ok()).toBeTruthy();
    await page.goto('/');
    await page.getByRole('button', { name: 'Open graph view' }).click();
    const graph = page.getByRole('dialog', { name: 'Graph View' });
    await expect(graph).toBeVisible();
    const transform = graph.getByRole('button', { name: `Transform subtree ${label}` });
    await transform.focus();
    await transform.press('Enter');
    const pathDialog = page.getByRole('dialog', { name: 'Choose the new subtree path' });
    await expect(pathDialog.getByLabel('New path')).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(pathDialog).toHaveCount(0);
    await expect(graph).toBeVisible();
    await expect(transform).toBeFocused();

    await transform.click();
    await pathDialog.getByLabel('New path').fill(`${label}-renamed`);
    await pathDialog.getByRole('button', { name: 'Review transformation' }).click();
    const closePreview = page.getByRole('button', { name: 'Close tree transformation' });
    await expect(closePreview).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(closePreview).toHaveCount(0);
    await expect(graph).toBeVisible();
});

test('draft review fits a narrow screen, traps focus, and can be reopened', async ({ page, request }) => {
    await page.setViewportSize({ width: 390, height: 740 });
    const note = await (await request.post('/api/blocks', { data: {
        title: 'Mobile recovery', label: 'accessibility:recovery', content: 'saved'
    } })).json();
    expect((await request.put(`/api/recovery/${note.id}`, { data: {
        id: note.id, title: note.title, label: note.label, content: 'draft',
        baseRevision: note.revision, updatedAt: Date.now()
    } })).ok()).toBeTruthy();
    await page.goto('/');
    const dialog = page.getByRole('dialog', { name: 'Review saved drafts' });
    await expect(dialog).toBeVisible();
    const bounds = await dialog.boundingBox();
    expect(bounds).not.toBeNull();
    expect(bounds!.x).toBeGreaterThanOrEqual(0);
    expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(390);
    const close = dialog.getByRole('button', { name: 'Close draft review' });
    await expect(close).toBeFocused();
    await page.keyboard.press('Shift+Tab');
    await expect(dialog.getByRole('button', { name: 'Restore in note' })).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
    const reopen = page.getByRole('button', { name: 'Review drafts' });
    await reopen.focus();
    await reopen.click();
    await expect(dialog).toBeVisible();
    await close.click();
    await expect(reopen).toBeFocused();
});

test('image picker traps focus and returns it to the editor', async ({ page }) => {
    await page.goto('/');
    const editor = page.locator('[role="tabpanel"][aria-hidden="false"] .cm-content').first();
    await editor.focus();
    await page.keyboard.press('ControlOrMeta+i');
    const dialog = page.getByRole('dialog', { name: 'Insert image' });
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole('textbox', { name: 'Search assets' })).toBeFocused();
    await page.keyboard.press('Shift+Tab');
    expect(await dialog.evaluate(element => element.contains(document.activeElement))).toBe(true);
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
    await expect(editor).toBeFocused();
});

test('workspace issue review has a named dialog and keyboard reachable repair controls', async ({ page, request }) => {
    const label = `accessibility-duplicate-${Date.now()}`;
    expect((await request.post('/api/test/duplicate-labels', { data: { label } })).ok()).toBeTruthy();
    await page.goto('/');
    const dialog = page.getByRole('dialog', { name: 'Duplicate labels need attention' });
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole('button', { name: 'Close workspace issues' })).toBeFocused();
    // A deferred editor mount must not steal focus behind a modal after its
    // initial animation frame has already completed.
    await page.locator('[data-find-root="true"] .cm-content').first().evaluate(element => (element as HTMLElement).focus());
    await expect(dialog.getByRole('button', { name: 'Close workspace issues' })).toBeFocused();
    await page.keyboard.press('Shift+Tab');
    await expect(dialog.getByRole('button', { name: 'Review later' })).toBeFocused();
    await dialog.getByRole('button', { name: 'Open to rename' }).first().click();
    await expect(dialog.getByRole('textbox', { name: 'Block label' })).toBeFocused();
});

test('dialog Tab handling skips disabled controls even when they have a tabindex', async ({ page }) => {
    await page.goto('/');
    await page.getByRole('button', { name: 'Create new block' }).click();
    const dialog = page.getByRole('dialog', { name: 'Create note' });
    const confirm = dialog.getByRole('button', { name: 'Create note' });
    const cancel = dialog.getByRole('button', { name: 'Cancel' });
    await expect(confirm).toBeFocused();
    await cancel.evaluate((button: HTMLButtonElement) => { button.disabled = true; button.tabIndex = 0; });
    await page.keyboard.press('Tab'); await expect(confirm).toBeFocused();
    await page.keyboard.press('Shift+Tab'); await expect(confirm).toBeFocused();
    await confirm.evaluate((button: HTMLButtonElement) => { button.disabled = true; });
    await dialog.focus(); await page.keyboard.press('Tab'); await expect(dialog).toBeFocused();
    await page.keyboard.press('Shift+Tab'); await expect(dialog).toBeFocused();
});

test('dialog focus recovers after a focused control is removed', async ({ page }) => {
    await page.goto('/');
    const trigger = page.getByRole('button', { name: 'Create new block' });
    await trigger.click();
    const dialog = page.getByRole('dialog', { name: 'Create note' });
    const confirm = dialog.getByRole('button', { name: 'Create note' });
    await expect(confirm).toBeFocused();
    await confirm.evaluate(button => button.remove());
    await trigger.focus();
    await expect(dialog.getByRole('button', { name: 'Cancel' })).toBeFocused();
    await page.keyboard.press('Escape'); await expect(trigger).toBeFocused();
});
