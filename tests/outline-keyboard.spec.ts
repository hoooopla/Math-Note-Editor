import { expect, test, type Page } from 'playwright/test';

test.beforeEach(async ({ request }) => {
    expect((await request.post('/api/test/reset')).ok()).toBe(true);
});

async function openOutline(page: Page, content: string) {
    const response = await page.request.post('/api/blocks', { data: {
        title: 'Keyboard outline', label: 'keyboard:outline', content
    } });
    expect(response.ok()).toBe(true);
    const note = await response.json();
    await page.goto('/');
    await page.getByRole('button', { name: 'Search', exact: true }).click();
    const search = page.getByPlaceholder('Search blocks or create new...');
    await search.fill('keyboard:outline');
    await search.press('Enter');
    await expect(search).toBeHidden();
    const panel = page.locator(`#block-tab-panel-${note.id}[aria-hidden="false"]`);
    await expect(panel.locator('.cm-content').first()).toBeVisible();
    const trigger = page.getByRole('button', { name: 'Open content outline' });
    await trigger.focus();
    await expect(trigger).toBeFocused();
    await page.keyboard.press('Enter');
    const tree = page.getByRole('tree', { name: 'Sections in reading order' });
    await expect(tree).toBeVisible();
    return { note, tree, panel };
}

test('one Tab stop supports tree keys without navigating until Enter', async ({ page }) => {
    const content = '# Alpha\nOpening.\n## Beta\nDetail.\n### Gamma\n' +
        Array.from({ length: 160 }, (_, i) => `Paragraph ${i}.`).join('\n') + '\n# Omega\nEnd.';
    const { tree, panel } = await openOutline(page, content);
    const alpha = tree.getByRole('treeitem', { name: 'Alpha', exact: true });
    const beta = tree.getByRole('treeitem', { name: 'Beta', exact: true });
    const gamma = tree.getByRole('treeitem', { name: 'Gamma', exact: true });
    const omega = tree.getByRole('treeitem', { name: 'Omega', exact: true });
    await expect(alpha).toBeFocused();
    await expect(tree.locator('[tabindex="0"]')).toHaveCount(1);
    await expect(alpha.locator(':scope > [data-outline-row]')).toHaveCSS('outline-style', 'solid');
    const before = await panel.evaluate(element => element.scrollTop);
    await page.keyboard.press('ArrowRight');
    await expect(beta).toBeFocused();
    await page.keyboard.press('ArrowDown');
    await expect(gamma).toBeFocused();
    await page.keyboard.press('ArrowLeft');
    await expect(beta).toBeFocused();
    await page.keyboard.press('ArrowLeft');
    await expect(beta).toHaveAttribute('aria-expanded', 'false');
    await expect(gamma).toHaveCount(0);
    await page.keyboard.press('ArrowDown');
    await expect(omega).toBeFocused();
    await page.keyboard.press('ArrowUp');
    await expect(beta).toBeFocused();
    await page.keyboard.press('ArrowRight');
    await expect(beta).toBeFocused();
    await expect(beta).toHaveAttribute('aria-expanded', 'true');
    await page.keyboard.press('ArrowRight');
    await expect(gamma).toBeFocused();
    await expect(gamma).toHaveAttribute('aria-level', '3');
    await page.keyboard.press('Home');
    await expect(alpha).toBeFocused();
    await page.keyboard.press('ArrowUp');
    await expect(alpha).toBeFocused();
    await page.keyboard.press('End');
    await page.keyboard.press('ArrowDown');
    await expect(omega).toBeFocused();
    expect(await panel.evaluate(element => element.scrollTop)).toBe(before);
    await expect(tree.locator('[aria-selected="true"]')).toHaveCount(0);
    await page.keyboard.press('Enter');
    await expect(omega).toHaveAttribute('aria-selected', 'true');
    await expect.poll(() => panel.evaluate(element => element.scrollTop)).toBeGreaterThan(before + 500);
    await expect(omega).toBeFocused();
    await page.keyboard.press('Home');
    await expect(alpha).toBeFocused();
    await expect(omega).toHaveAttribute('aria-selected', 'true');
    await page.keyboard.press('Tab');
    expect(await tree.evaluate(element => element.contains(document.activeElement))).toBe(false);
    await page.keyboard.press('Shift+Tab');
    await expect(alpha).toBeFocused();
});

test('lazy expansion announces loading and keeps focus when children arrive', async ({ page, request }) => {
    const leaf = await (await request.post('/api/blocks', { data: {
        title: 'Leaf note', label: 'keyboard:leaf', content: '# Leaf section'
    } })).json();
    const child = await (await request.post('/api/blocks', { data: {
        title: 'Child note', label: 'keyboard:child', content: '# Inner section\n[[@keyboard:leaf]]'
    } })).json();
    let release!: () => void;
    const waiting = new Promise<void>(resolve => { release = resolve; });
    let leafReads = 0;
    page.on('request', request => { if (request.url().endsWith(`/api/blocks/${leaf.id}`)) leafReads++; });
    await page.route(`**/api/blocks/${child.id}`, async route => { await waiting; await route.continue(); });
    try {
        const { tree, panel } = await openOutline(page, '# Root section\n[[@keyboard:child]]');
        const branch = tree.getByRole('treeitem', { name: 'Child note', exact: true });
        await page.keyboard.press('ArrowDown');
        await expect(branch).toBeFocused();
        await page.keyboard.press('ArrowRight');
        await expect(branch).toHaveAttribute('aria-expanded', 'true');
        await expect(branch).toHaveAttribute('aria-busy', 'true');
        await expect(page.getByTestId('content-outline').getByRole('status')).toHaveText('Loading sections for Child note.');
        await page.keyboard.press('ArrowRight');
        await expect(branch).toBeFocused();
        release();
        const inner = tree.getByRole('treeitem', { name: 'Inner section', exact: true });
        await expect(inner).toBeVisible();
        await expect(branch).not.toHaveAttribute('aria-busy', 'true');
        await expect(branch).toBeFocused();
        await expect(panel.locator(`[data-testid="embedded-editor-host-${child.id}"]`)).toHaveCount(0);
        expect(leafReads).toBe(0);
        await page.keyboard.press('ArrowRight');
        await expect(inner).toBeFocused();
        await page.keyboard.press('ArrowLeft');
        await page.keyboard.press('ArrowLeft');
        await expect(branch).toBeFocused();
        await page.keyboard.press('ArrowLeft');
        await expect(inner).toHaveCount(0);
        await page.keyboard.press('ArrowRight');
        await expect(inner).toBeVisible();
        expect(leafReads).toBe(0);
    } finally { release(); }
});

test('a failed branch retries by keyboard and a late response cannot reopen a collapsed branch', async ({ page, request }) => {
    const child = await (await request.post('/api/blocks', { data: {
        title: 'Retry note', label: 'keyboard:retry', content: '# Retried section'
    } })).json();
    let reads = 0;
    let release!: () => void;
    const waiting = new Promise<void>(resolve => { release = resolve; });
    await page.route(`**/api/blocks/${child.id}`, async route => {
        reads++;
        if (reads === 1) return route.fulfill({ status: 503, contentType: 'application/json', body: '{"error":"Temporary failure"}' });
        await waiting;
        await route.continue();
    });
    try {
        const { tree } = await openOutline(page, '[[@keyboard:retry]]');
        const branch = tree.getByRole('treeitem', { name: 'Retry note', exact: true });
        await expect(branch).toBeFocused();
        await page.keyboard.press('ArrowRight');
        await expect(tree.getByRole('button', { name: 'Retry loading Retry note' })).toBeVisible();
        await expect(page.getByTestId('content-outline').getByRole('status')).toContainText('Press Right arrow to retry');
        await page.keyboard.press('ArrowRight');
        await expect(branch).toHaveAttribute('aria-busy', 'true');
        await page.keyboard.press('ArrowLeft');
        await expect(branch).toHaveAttribute('aria-expanded', 'false');
        release();
        await expect(branch).not.toHaveAttribute('aria-busy', 'true');
        await expect(branch).toBeFocused();
        await expect(tree.getByRole('treeitem', { name: 'Retried section', exact: true })).toHaveCount(0);
        await page.keyboard.press('ArrowRight');
        await expect(tree.getByRole('treeitem', { name: 'Retried section', exact: true })).toBeVisible();
        expect(reads).toBe(2);
    } finally { release(); }
});

test('filtering repairs focus to a surviving parent without stealing it from filter controls', async ({ page, request }) => {
    await request.post('/api/blocks', { data: {
        title: 'Filtered note', label: 'keyboard:filter', content: '# Inner heading'
    } });
    const { tree } = await openOutline(page, '# Parent\n[[@keyboard:filter]]\n# Sibling');
    const aside = page.getByTestId('content-outline');
    const branch = tree.getByRole('treeitem', { name: 'Filtered note', exact: true });
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('ArrowRight');
    const inner = tree.getByRole('treeitem', { name: 'Inner heading', exact: true });
    await expect(inner).toBeVisible();
    // A surviving row can be reparented when its heading is filtered away.
    // Programmatic filter activation keeps focus in the tree for that change.
    await aside.getByRole('button', { name: 'Filter outline' }).evaluate((button: HTMLButtonElement) => button.click());
    await aside.getByLabel('Headings', { exact: true }).evaluate((input: HTMLInputElement) => input.click());
    await expect(branch).toBeFocused();
    await aside.getByLabel('Headings', { exact: true }).evaluate((input: HTMLInputElement) => input.click());
    await expect(branch).toBeFocused();
    await page.keyboard.press('ArrowRight');
    await expect(inner).toBeFocused();
    await aside.getByLabel('Headings', { exact: true }).evaluate((input: HTMLInputElement) => input.click());
    await expect(branch).toBeFocused();
    await expect(branch).toHaveAttribute('aria-level', '1');
    await aside.getByLabel('Standout titles', { exact: true }).uncheck();
    await expect(aside.getByLabel('Standout titles', { exact: true })).toBeFocused();
    await expect(tree.getByRole('treeitem')).toHaveCount(0);
    await expect(tree).toHaveAttribute('tabindex', '0');
    await tree.focus();
    await expect(tree).toBeFocused();
    await page.keyboard.press('Tab');
    expect(await tree.evaluate(element => element.contains(document.activeElement))).toBe(false);
});

test('collapsing an ancestor and external source removal retain a usable Tab stop', async ({ page, request }) => {
    const { note, tree } = await openOutline(page, '# Parent\n## Child\n# Peer');
    await page.keyboard.press('ArrowDown');
    await expect(tree.getByRole('treeitem', { name: 'Child', exact: true })).toBeFocused();
    await page.getByRole('button', { name: 'Collapse all', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Collapse all', exact: true })).toBeFocused();
    await expect(tree.getByRole('treeitem', { name: 'Parent', exact: true })).toHaveAttribute('tabindex', '0');
    await tree.getByRole('treeitem', { name: 'Peer', exact: true }).focus();
    const current = await (await request.get(`/api/blocks/${note.id}`)).json();
    expect((await request.put(`/api/blocks/${note.id}`, { data: {
        baseRevision: current.revision, content: '# Parent\n## Child'
    } })).ok()).toBe(true);
    await expect(tree.getByRole('treeitem', { name: 'Peer', exact: true })).toHaveCount(0);
    await expect(tree.getByRole('treeitem', { name: 'Parent', exact: true })).toBeFocused();
    await expect(tree.locator('[tabindex="0"]')).toHaveCount(1);
    await page.getByRole('button', { name: 'Close content outline' }).click();
    const trigger = page.getByRole('button', { name: 'Open content outline' });
    await expect(trigger).toBeFocused();
    await trigger.press('Enter');
    await expect(tree.getByRole('treeitem', { name: 'Parent', exact: true })).toBeFocused();
});

test('Enter reveals the exact repeated embedded occurrence and keeps keyboard focus', async ({ page, request }) => {
    const child = await (await request.post('/api/blocks', { data: {
        title: 'Repeated note', label: 'keyboard:repeat', content: '# Inner heading\nEmbedded text.'
    } })).json();
    const content = '# First\n[[@keyboard:repeat]]\n' + Array.from({ length: 130 }, (_, i) => `Spacer ${i}`).join('\n') +
        '\n# Last\n[[@keyboard:repeat]]';
    const { note, tree, panel } = await openOutline(page, content);
    await page.keyboard.press('End');
    const second = tree.getByRole('treeitem', { name: 'Repeated note', exact: true }).nth(1);
    await expect(second).toBeFocused();
    await page.keyboard.press('ArrowRight');
    const heading = second.getByRole('treeitem', { name: 'Inner heading', exact: true });
    await expect(heading).toBeVisible();
    await page.keyboard.press('ArrowRight');
    await expect(heading).toBeFocused();
    await page.keyboard.press('Enter');
    const host = panel.locator(`[data-testid="embedded-editor-host-${child.id}"]`);
    await expect(host).toHaveCount(1);
    await expect(host).toBeVisible();
    await expect(host).toHaveAttribute('data-occurrence-key', JSON.stringify([`${child.id}@${content.lastIndexOf('[[@keyboard:repeat]]')}`]));
    await expect(heading).toHaveAttribute('aria-selected', 'true');
    await expect(heading).toBeFocused();
    await expect.poll(async () => (await (await request.get(`/api/blocks/${note.id}`)).json()).content).toContain('[[@keyboard:repeat∨]]');
    await expect(page.getByRole('tab', { name: /Repeated note/ })).toHaveCount(0);
    await page.keyboard.press('ArrowLeft');
    await expect(second).toBeFocused();
});

test('mouse title and chevron actions still work without extra Tab stops', async ({ page }) => {
    const { tree } = await openOutline(page, '# Parent\n## Child\n# Peer');
    const parent = tree.getByRole('treeitem', { name: 'Parent', exact: true });
    await tree.getByRole('button', { name: 'Collapse Parent', exact: true }).click();
    await expect(parent).toHaveAttribute('aria-expanded', 'false');
    await tree.getByRole('button', { name: 'Expand Parent', exact: true }).click();
    await tree.getByRole('button', { name: 'Child', exact: true }).click();
    await expect(tree.getByRole('treeitem', { name: 'Child', exact: true })).toHaveAttribute('aria-selected', 'true');
    await expect(tree.locator('[tabindex="0"]')).toHaveCount(1);
    await expect(tree.locator('button:not([tabindex="-1"])')).toHaveCount(0);
});

test('keyboard re-entry reveals its remembered row in a long outline', async ({ page }) => {
    const { tree, panel } = await openOutline(page, '# Parent\n' + Array.from({ length: 100 }, (_, i) => `## Section ${i}\nBody ${i}.`).join('\n'));
    const documentTop = await panel.evaluate(element => element.scrollTop);
    await page.keyboard.press('End');
    const last = tree.getByRole('treeitem', { name: 'Section 99', exact: true });
    await expect(last).toBeFocused();
    // Scrolling the sidebar with a pointer does not change keyboard focus.
    await tree.evaluate(element => { element.scrollTop = 0; });
    await page.keyboard.press('Shift+Tab');
    const close = page.getByRole('button', { name: 'Close content outline' });
    await expect(close).toBeFocused();
    await close.press('Enter');
    const trigger = page.getByRole('button', { name: 'Open content outline' });
    await expect(trigger).toBeFocused();
    await trigger.press('Enter');
    await expect(last).toBeFocused();
    const rowBounds = await last.locator(':scope > [data-outline-row]').boundingBox();
    const treeBounds = await tree.boundingBox();
    expect(rowBounds!.y).toBeGreaterThanOrEqual(treeBounds!.y);
    expect(rowBounds!.y + rowBounds!.height).toBeLessThanOrEqual(treeBounds!.y + treeBounds!.height + 1);
    expect(await panel.evaluate(element => element.scrollTop)).toBe(documentTop);
});
