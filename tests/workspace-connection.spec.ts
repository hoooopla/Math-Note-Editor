import { expect, test, type Page } from 'playwright/test';
import { openEditor, replaceEditorText } from './helpers/editor';

test.beforeEach(async ({ page, request }) => {
    expect((await request.post('/api/test/reset')).ok()).toBeTruthy();
    await page.addInitScript(() => {
        // Keep real note reads and writes, control only the event stream.
        class TestStream extends EventTarget {
            onerror: (() => void) | null = null;
            onopen: (() => void) | null = null;
            constructor() {
                super();
                window.addEventListener('test-stream-error', () => this.onerror?.());
                window.addEventListener('test-stream-open', () => this.onopen?.());
            }
            close() {}
        }
        Object.defineProperty(window, 'EventSource', { value: TestStream });
    });
});

async function signal(page: Page, type: 'open' | 'error') {
    await page.evaluate(type => window.dispatchEvent(new Event('test-stream-' + type)), type);
}

test('live updates tolerate short outages and stay paused across successful saves', async ({ page }) => {
    await page.clock.install();
    const editor = await openEditor(page);
    const status = page.getByText(/Live workspace updates are paused/);
    await signal(page, 'error');
    await page.clock.fastForward(3000);
    await expect(status).toHaveCount(0);
    await expect(page.getByRole('alert')).toHaveCount(0);
    await signal(page, 'open');
    await page.clock.fastForward(5000);
    await expect(status).toHaveCount(0);
    await signal(page, 'error');
    await page.clock.fastForward(3000);
    await signal(page, 'error');
    await page.clock.fastForward(2000);
    await expect(status).toBeVisible();
    const save = page.waitForResponse(r => r.request().method() === 'PUT' && r.url().includes('/api/blocks/'));
    await replaceEditorText(page, editor, 'Editing while live updates are paused');
    await editor.evaluate(el => el.blur());
    expect((await save).ok()).toBeTruthy();
    await expect(status).toBeVisible();
    await signal(page, 'open');
    await expect(status).toHaveCount(0);
});

test('a write failure immediately takes priority and survives stream reconnection', async ({ page }) => {
    const editor = await openEditor(page);
    await page.route('**/api/blocks/*', route => route.request().method() === 'PUT'
        ? route.fulfill({ status: 500, json: { error: 'write rejected' } }) : route.continue());
    await signal(page, 'error');
    await replaceEditorText(page, editor, 'Unsaved');
    await editor.evaluate(el => el.blur());
    const alert = page.getByRole('alert').filter({ hasText: 'write rejected' });
    await expect(alert).toBeVisible({ timeout: 2000 });
    const refreshed = page.waitForResponse(r => new URL(r.url()).pathname === '/api/blocks');
    await signal(page, 'open');
    await refreshed;
    await expect(alert).toBeVisible();
    await expect(editor).toContainText('Unsaved');
});
