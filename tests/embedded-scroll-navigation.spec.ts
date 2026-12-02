import { expect, test } from 'playwright/test';

for (const input of ['pointer', 'keyboard'] as const) {
    test(`outline ${input} navigation overrides a recent note wheel gesture`, async ({ page, request }) => {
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
        if (input === 'pointer') await destination.click();
        else await destination.press('Enter');
        await expect.poll(() => panel.evaluate(element => element.scrollTop), { timeout: 600 }).toBeGreaterThan(2000);
    });
}
