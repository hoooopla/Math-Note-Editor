import { test, expect } from 'playwright/test';
import fs from 'node:fs';
const { version } = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
test.beforeEach(async ({ request }) => { await request.post('/api/test/reset'); });

test('the production build reports the release version', async ({ page }) => {
    await page.goto('/'); await page.getByLabel('Open settings').click();
    await expect(page.getByTestId('build-info')).toContainText(`Version ${version}`);
    await expect(page.getByTestId('build-info')).not.toContainText('Development server');
});

test('a failed production JS chunk retries with a fresh URL without replacing the editor', async ({ page }) => {
    const errors: string[] = []; page.on('pageerror', error => errors.push(error.message));
    let blocked = true; const urls: string[] = [];
    await page.route(/\/assets\/GraphModal-[^/]+\.js(?:\?|$)/, route => {
        urls.push(route.request().url()); return blocked ? route.abort() : route.continue();
    });
    await page.goto('/');
    const editor = page.locator('[role="tabpanel"][aria-hidden="false"] .cm-content').first();
    await editor.fill('A production draft survives the failed download.');
    await editor.evaluate(el => el.setAttribute('data-editor-identity', 'retained'));
    await page.getByLabel('Open graph view', { exact: true }).click();
    const error = page.getByRole('dialog', { name: 'Could not open graph view', exact: true });
    await expect(error).toBeVisible();
    await expect(page.getByTestId('app-toolbar')).toBeVisible();
    blocked = false; await error.getByRole('button', { name: 'Retry', exact: true }).click();
    await expect(page.getByRole('dialog', { name: 'Graph View', exact: true })).toBeVisible();
    expect(urls.some(url => new URL(url).searchParams.has('panel_retry'))).toBe(true);
    await expect(editor).toHaveAttribute('data-editor-identity', 'retained');
    expect(errors).toEqual([]);
});

test('a failed production stylesheet is fetched again before the recovered panel opens', async ({ page }) => {
    let blocked = true; const urls: string[] = [];
    await page.route(/\/assets\/BlockMapModal-[^/]+\.css(?:\?|$)/, route => {
        urls.push(route.request().url()); return blocked ? route.abort() : route.continue();
    });
    await page.goto('/'); await page.getByLabel('Open blocks view', { exact: true }).click();
    const error = page.getByRole('dialog', { name: 'Could not open blocks view', exact: true });
    await expect(error).toBeVisible(); blocked = false;
    await error.getByRole('button', { name: 'Retry', exact: true }).click();
    await expect(page.getByRole('dialog', { name: 'Blocks View', exact: true })).toBeVisible();
    expect(urls.some(url => new URL(url).searchParams.has('panel_retry'))).toBe(true);
    expect(await page.evaluate(() => [...document.querySelectorAll<HTMLLinkElement>('link[rel="stylesheet"]')]
        .some(link => link.href.includes('panel_retry=') && link.sheet !== null))).toBe(true);
});

test('reload waits for a pending note save and restores its durable content', async ({ page }) => {
    await page.route(/\/assets\/GraphModal-[^/]+\.js(?:\?|$)/, route => route.abort());
    let release!: () => void;
    const held = new Promise<void>(resolve => { release = resolve; });
    let started!: () => void;
    const pending = new Promise<void>(resolve => { started = resolve; });
    await page.route('**/api/blocks/*', async route => {
        if (route.request().method() === 'PUT') { started(); await held; }
        await route.continue();
    });
    await page.goto('/');
    const editor = page.locator('[role="tabpanel"][aria-hidden="false"] .cm-content').first();
    await editor.fill('Saved before the recovery reload.');
    await page.getByLabel('Open graph view', { exact: true }).click(); await pending;
    const error = page.getByRole('dialog', { name: 'Could not open graph view', exact: true });
    await error.getByRole('button', { name: 'Reload app' }).click();
    await expect(error.getByRole('button', { name: 'Saving…' })).toBeDisabled();
    await expect(error).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(error).toBeVisible();
    const loaded = page.waitForEvent('domcontentloaded'); release(); await loaded;
    await expect(editor).toContainText('Saved before the recovery reload.');
});
