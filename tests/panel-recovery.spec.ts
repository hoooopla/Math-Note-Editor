import { test, expect } from 'playwright/test';

test.beforeEach(async ({ request }) => { await request.post('/api/test/reset'); });

for (const [module, label, trigger, success] of [
    ['GraphModal', 'graph view', 'Open graph view', 'Graph View'],
    ['BlockMapModal', 'blocks view', 'Open blocks view', 'Blocks View'],
    ['SettingsModal', 'settings', 'Open settings', 'Editor Settings'],
    ['SearchModal', 'search', 'Search', 'Search blocks'],
    ['FindPanel', 'content search', 'Find in content', 'Find in notes']
]) test(`${label} load failure keeps the editor and retries a fresh request`, async ({ page }) => {
    let blocked = true, attempts = 0;
    await page.route(new RegExp(`/src/components/${module}\\.tsx(?:\\?|$)`), route => {
        attempts++;
        return blocked ? route.abort() : route.continue();
    });
    await page.goto('/');
    const editor = page.locator('[role="tabpanel"][aria-hidden="false"] .cm-content').first();
    await editor.fill('Keep this draft and this editor mounted.');
    await editor.evaluate(el => el.setAttribute('data-recovery-probe', 'original'));
    const button = page.getByRole('button', { name: trigger, exact: true });
    await button.click();
    const error = page.getByRole('dialog', { name: `Could not open ${label}`, exact: true });
    await expect(error).toBeVisible();
    await expect(editor).toHaveAttribute('data-recovery-probe', 'original');
    await expect(editor).toContainText('Keep this draft');
    await expect(error.getByRole('button', { name: 'Retry', exact: true })).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(error.getByRole('button', { name: 'Reload app' })).toBeFocused();
    blocked = false;
    await error.getByRole('button', { name: 'Retry', exact: true }).click();
    await expect(error).toHaveCount(0);
    await expect(page.getByRole(module === 'FindPanel' ? 'search' : 'dialog', { name: success, exact: true })).toBeVisible();
    expect(attempts).toBeGreaterThan(1);
    await expect(editor).toHaveAttribute('data-recovery-probe', 'original');
});

test('Close and Escape recover focus, and reopening a failed feature can retry', async ({ page }) => {
    let blocked = true;
    await page.route(/\/src\/components\/GraphModal\.tsx(?:\?|$)/, route => blocked ? route.abort() : route.continue());
    await page.goto('/');
    const trigger = page.getByLabel('Open graph view', { exact: true });
    await trigger.click();
    let error = page.getByRole('dialog', { name: 'Could not open graph view', exact: true });
    await error.getByRole('button', { name: 'Close', exact: true }).click();
    await expect(trigger).toBeFocused();
    await trigger.click();
    error = page.getByRole('dialog', { name: 'Could not open graph view', exact: true });
    await expect(error).toBeVisible(); await page.keyboard.press('Escape');
    await expect(trigger).toBeFocused();
    blocked = false;
    await trigger.click();
    await expect(page.getByRole('dialog', { name: 'Graph View', exact: true })).toBeVisible();
});

test('failed explanation download can retry from the keyboard without losing the note', async ({ page }) => {
    let blocked = true;
    await page.route(/\/src\/components\/MathExplanationPopover\.tsx(?:\?|$)/, route => blocked ? route.abort() : route.continue());
    await page.goto('/');
    const editor = page.locator('[role="tabpanel"][aria-hidden="false"] .cm-content').first();
    await editor.fill(String.raw`$a \tooltip{=}{The explanation remains available.} b$`);
    await page.getByLabel('Open settings').click(); await page.keyboard.press('Escape');
    const symbol = page.locator('.cm-math-explanation-trigger');
    await symbol.focus(); await page.keyboard.press('Enter');
    const error = page.getByRole('dialog', { name: 'Could not open explanation', exact: true });
    await expect(error).toBeVisible(); blocked = false;
    await error.getByRole('button', { name: 'Retry', exact: true }).click();
    const card = page.getByRole('dialog', { name: /Explanation for/ });
    await expect(card).toContainText('The explanation remains available.');
    await expect(card).toBeFocused();
    await page.keyboard.press('Escape'); await expect(symbol).toBeFocused();
});

test('a failed label-preview download cannot commit a relabel', async ({ page, request }) => {
    let blocked = true;
    await page.route(/\/src\/components\/SafeRelabelModal\.tsx(?:\?|$)/, route => blocked ? route.abort() : route.continue());
    await page.goto('/');
    await page.locator('[data-testid^="block-metadata-header-"]').first().dblclick();
    await page.getByLabel('Block label', { exact: true }).fill('recovery:renamed');
    await page.getByLabel('Save block metadata').click();
    const error = page.getByRole('dialog', { name: 'Could not open label change preview', exact: true });
    await expect(error).toBeVisible();
    expect((await (await request.get('/api/blocks?metaOnly=true')).json()).some((note: { label: string }) => note.label === 'recovery:renamed')).toBe(false);
    blocked = false; await error.getByRole('button', { name: 'Retry', exact: true }).click();
    await expect(page.getByText('Tree transformation', { exact: true })).toBeVisible();
    await page.keyboard.press('Escape');
    expect((await (await request.get('/api/blocks?metaOnly=true')).json()).some((note: { label: string }) => note.label === 'recovery:renamed')).toBe(false);
});

test('image picker download can recover without inserting or losing source text', async ({ page }) => {
    let blocked = true;
    await page.route(/\/src\/components\/ImageUploadModal\.tsx(?:\?|$)/, route => blocked ? route.abort() : route.continue());
    await page.goto('/');
    const editor = page.locator('[role="tabpanel"][aria-hidden="false"] .cm-content').first();
    await editor.fill('Keep the original image insertion location.'); await editor.focus();
    await page.keyboard.press('ControlOrMeta+i');
    const error = page.getByRole('dialog', { name: 'Could not open image upload', exact: true });
    await expect(error).toBeVisible(); blocked = false;
    await error.getByRole('button', { name: 'Retry', exact: true }).click();
    await expect(page.getByRole('dialog', { name: 'Insert image', exact: true })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(editor).toContainText('Keep the original image insertion location.');
});

test('reload is blocked while note changes cannot be saved', async ({ page }) => {
    await page.route(/\/src\/components\/GraphModal\.tsx(?:\?|$)/, route => route.abort());
    await page.route('**/api/blocks/*', route => route.request().method() === 'PUT'
        ? route.fulfill({ status: 500, json: { error: 'Test save failure' } }) : route.continue());
    await page.goto('/');
    const editor = page.locator('[role="tabpanel"][aria-hidden="false"] .cm-content').first();
    await editor.fill('This unsaved draft must stay in the editor.');
    await page.getByLabel('Open graph view', { exact: true }).click();
    const error = page.getByRole('dialog', { name: 'Could not open graph view', exact: true });
    await error.getByRole('button', { name: 'Reload app' }).click();
    await expect(error.getByRole('alert')).toContainText('Some changes could not be saved');
    await error.getByRole('button', { name: 'Close', exact: true }).click();
    await expect(editor).toContainText('This unsaved draft must stay in the editor.');
});

test('workspace issue review can recover without changing conflicted notes', async ({ page, request }) => {
    let blocked = true;
    await request.post('/api/test/duplicate-labels', { data: { label: 'recovery:duplicate' } });
    await page.route(/\/src\/components\/WorkspaceIssuesModal\.tsx(?:\?|$)/, route => blocked ? route.abort() : route.continue());
    await page.goto('/');
    const error = page.getByRole('dialog', { name: 'Could not open workspace issues', exact: true });
    await expect(error).toBeVisible(); blocked = false;
    await error.getByRole('button', { name: 'Retry', exact: true }).click();
    await expect(page.getByRole('dialog', { name: 'Duplicate labels need attention' })).toBeVisible();
    const notes = await (await request.get('/api/blocks?metaOnly=true')).json();
    expect(notes.filter((note: { label: string }) => note.label === 'recovery:duplicate')).toHaveLength(2);
});
