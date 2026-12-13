import { expect, test, type Page } from 'playwright/test';
import { openEditor } from './helpers/editor';

async function openFixture(page: Page) {
    expect((await page.request.post('/api/test/reset')).ok()).toBe(true);
    for (const note of [
        { label: 'test:border-child', title: 'Nested lemma', content: 'Nested note body.\nMore detail.' },
        { label: 'test:border-parent', title: 'Original proof title', content: 'First proof paragraph.\n\n[[test:border-child∨]]\n\nLast proof paragraph.' },
        { label: 'test:border-main', title: 'Border hover example', content: '[[@test:border-parent||Proof of $x^2$∨]]\n\n' + 'Following paragraph.\n'.repeat(80) }
    ]) expect((await page.request.post('/api/blocks', { data: note })).ok()).toBe(true);
    await openEditor(page);
    await page.getByRole('button', { name: 'Search', exact: true }).click();
    const search = page.getByPlaceholder('Search blocks or create new...');
    await search.fill('test:border-main');
    await search.press('Enter');
    const panel = page.locator('[role="tabpanel"][aria-hidden="false"]');
    await expect(panel.getByText('Nested note body.', { exact: true })).toBeVisible();
    const bodies = panel.locator('[data-embed-nav-body]');
    const parent = (await bodies.first().boundingBox())!;
    const child = (await bodies.nth(1).boundingBox())!;
    return { panel, parent, child, hint: page.getByTestId('embedded-border-tooltip') };
}

test('identifies the hovered expanded block without covering it or changing editor focus', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 960 });
    const { panel, parent, child, hint } = await openFixture(page);
    const active = await page.evaluateHandle(() => document.activeElement);
    await page.mouse.move(parent.x + 1, parent.y + 12);
    await expect(hint).toContainText('Proof of');
    await expect(hint).toContainText('Original proof title');
    const label = hint.getByTestId('embedded-border-label');
    await expect(label).toHaveText('test:border-parent');
    expect((await label.boundingBox())!.y).toBeGreaterThan((await hint.getByText('Original proof title').boundingBox())!.y);
    await expect(hint.locator('.katex')).toHaveCount(1);
    await expect(hint).toHaveCSS('pointer-events', 'none');
    const box = (await hint.boundingBox())!;
    expect(box.x + box.width).toBeLessThan(parent.x);
    expect(await page.evaluate(el => document.activeElement === el, active)).toBe(true);

    await page.mouse.move(child.x + 1, child.y + 12);
    await expect(hint).toContainText('Nested lemma');
    await expect(label).toHaveText('test:border-child');
    await expect(hint).toHaveCount(1);
    await page.mouse.move(child.x + 30, child.y + 12);
    await expect(hint).toHaveCount(0);

    await page.mouse.move(parent.x + 1, parent.y + 12);
    await expect(hint).toBeVisible();
    await page.mouse.wheel(0, 100);
    await expect(hint).toHaveCount(0);
    await expect(panel.getByText('First proof paragraph.', { exact: true })).toBeVisible();
});

test('does not activate the border tooltip for touch input', async ({ browser }) => {
    const page = await browser.newPage({ viewport: { width: 390, height: 720 }, hasTouch: true, isMobile: true });
    try {
        const { child, hint } = await openFixture(page);
        await page.touchscreen.tap(child.x + 1, child.y + 12);
        await page.waitForTimeout(400);
        await expect(hint).toHaveCount(0);
    } finally {
        await page.close();
    }
});
