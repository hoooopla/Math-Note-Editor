import { expect, test } from 'playwright/test';

for (const input of ['pointer', 'keyboard'] as const) {
    for (const resize of [false, true]) {
        test(`outline ${input} navigation overrides a recent ${resize ? 'resize' : 'note wheel gesture'}`, async ({ page, request }) => {
            expect((await request.post('/api/test/reset')).ok()).toBe(true);
            const label = `scroll-navigation-${input}`;
            await request.post('/api/blocks', { data: { title: 'Scroll navigation', label,
                content: `# Start\n${'Ordinary reading text.\n'.repeat(240)}# Destination\nDestination body.` } });
            await page.goto('/');
            await page.getByRole('button', { name: 'Search', exact: true }).click();
            const search = page.getByPlaceholder('Search blocks or create new...');
            await search.fill(label);
            await search.press('Enter');
            await page.getByRole('button', { name: 'Open content outline' }).click();
            const destination = page.getByRole('tree', { name: 'Sections in reading order' })
                .getByRole('button', { name: 'Destination', exact: true });
            if (input === 'keyboard') await destination.focus();
            const panel = page.locator('[role="tabpanel"][aria-hidden="false"]');
            await panel.evaluate(element => {
                element.scrollTop = 100;
                element.dispatchEvent(new Event('scroll'));
                element.dispatchEvent(new WheelEvent('wheel', { deltaY: -12 }));
                element.scrollTop -= 12;
                element.dispatchEvent(new Event('scroll'));
            });
            if (resize) {
                await page.waitForTimeout(900);
                await page.setViewportSize({ width: 1100, height: 720 });
                await page.waitForTimeout(100);
            }
            if (input === 'pointer') await destination.click();
            else await destination.press('Enter');
            await expect.poll(() => panel.evaluate(element => element.scrollTop), { timeout: 600 }).toBeGreaterThan(2000);
            await page.waitForTimeout(1100);
            expect(await panel.evaluate(element => element.scrollTop)).toBeGreaterThan(2000);
        });
    }
}

for (const font of ['Arial', 'Times New Roman']) {
    test(`resize keeps nested reading stable and yields to wheel and edit (${font})`, async ({ page, request }) => {
        await request.post('/api/test/reset');
        const rows = Array.from({ length: 48 }, (_, i) =>
            `Passage ${i}. ${'A longer line of text about a smooth manifold. '.repeat(3)}`).join('\n');
        for (const [label, content] of [['inner', rows], ['middle', '[[@inner∨]]'], ['resize-root', '[[@middle∨]]']]) {
            expect((await request.post('/api/blocks', { data: { label, title: label, content } })).ok()).toBeTruthy();
        }
        await page.setViewportSize({ width: 880, height: 670 });
        await page.goto('/');
        await page.addStyleTag({ content: `:root { --font-sans: '${font}', serif !important; }` });
        await page.getByRole('button', { name: 'Search', exact: true }).click();
        const search = page.getByPlaceholder('Search blocks or create new...');
        await search.fill('resize-root');
        await search.press('Enter');
        const panel = page.locator('[role="tabpanel"][aria-hidden="false"]');
        const row = panel.getByText(/^Passage 10\./).first();
        await row.evaluate(el => el.scrollIntoView({ block: 'start' }));
        await page.waitForTimeout(1100);
        const y = () => row.evaluate(el => el.getBoundingClientRect().top);
        const start = await y();
        await page.setViewportSize({ width: 710, height: 670 });
        await page.waitForTimeout(1200);
        expect(Math.abs(await y() - start)).toBeLessThanOrEqual(80);
        await page.setViewportSize({ width: 880, height: 670 });
        await page.waitForTimeout(150);
        await panel.hover();
        const top = await panel.evaluate(el => el.scrollTop);
        await page.mouse.wheel(0, 230);
        await page.waitForTimeout(1150);
        expect(await panel.evaluate(el => el.scrollTop) - top).toBeGreaterThan(140);
        const next = panel.getByText(/^Passage 16\./).first();
        await next.click();
        await page.keyboard.type('editable');
        await expect(panel.locator('.cm-line').filter({ hasText: 'editable' }).last()).toBeVisible();
    });
}
