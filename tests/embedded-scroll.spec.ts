import { expect, test } from 'playwright/test';

test('tab scroll protection survives closing its last embedded editor', async ({ page, request }) => {
    expect((await request.post('/api/test/reset')).ok()).toBe(true);
    const childLabel = `scroll-guard-child-${Date.now()}`;
    await request.post('/api/blocks', { data: { title: 'Scroll guard child', label: childLabel, content: 'Child body $x^2$' } });
    const rootLabel = `scroll-guard-root-${Date.now()}`;
    await request.post('/api/blocks', { data: {
        title: 'Scroll guard root', label: rootLabel,
        content: `[[${childLabel}∨]]\n${Array.from({ length: 240 }, (_, index) => `Reading row ${index}`).join('\n')}`
    } });
    await page.goto('/');
    await page.getByRole('button', { name: 'Search', exact: true }).click();
    const search = page.getByPlaceholder('Search blocks or create new...');
    await search.fill(rootLabel);
    await search.press('Enter');
    const panel = page.locator('[role="tabpanel"][aria-hidden="false"]');
    await expect(panel.locator('.cm-editor')).toHaveCount(2);
    await panel.locator('[data-embed-nav-title="true"]').filter({ hasText: 'Scroll guard child' }).click();
    await expect(panel.locator('.cm-editor')).toHaveCount(1);
    await panel.evaluate(element => { element.scrollTop = 3000; });
    // The former widget-owned guard expired 1.5 seconds after the last child
    // unmounted. A long ordinary-text interval must not disable protection.
    await page.waitForTimeout(1800);
    const positions = await panel.evaluate(element => {
        const notify = () => element.dispatchEvent(new Event('scroll'));
        element.scrollTop = 2000;
        notify();
        element.dispatchEvent(new WheelEvent('wheel', { deltaY: -12 }));
        element.scrollTop -= 12;
        notify();
        const intended = element.scrollTop;
        // Reproduce the +207px CodeMirror correction observed during a small
        // upward gesture after the embedded section left the rendered area.
        element.scrollTop += 207;
        notify();
        return { intended, actual: element.scrollTop };
    });
    expect(positions.actual).toBe(positions.intended);

    // Deliberate navigation must still override the preceding wheel gesture.
    for (const intent of ['keydown', 'pointerdown', 'touchmove']) {
        const position = await panel.evaluate((element, intent) => {
            element.dispatchEvent(new WheelEvent('wheel', { deltaY: -12 }));
            element.dispatchEvent(new Event(intent, { bubbles: true }));
            element.scrollTop = 1000;
            element.dispatchEvent(new Event('scroll'));
            return element.scrollTop;
        }, intent);
        expect(position).toBe(1000);
    }
});

test('keeps registered ancestors hot when navigation promotes a child before it loads', async ({ page }) => {
    await page.goto('/');
    const phases = await page.evaluate(async () => {
        const moduleUrl = '/src/lib/embedded-editor-lifecycle.ts';
        const { registerEmbeddedOccurrence, promoteEmbeddedOccurrence, initialEmbeddedEditorPhase,
            demoteEmbeddedOccurrence, resetEmbeddedEditorLifecycle } = await import(moduleUrl);
        resetEmbeddedEditorLifecycle();
        const panel = document.createElement('div');
        panel.setAttribute('role', 'tabpanel');
        const parentHost = document.createElement('div');
        const childHost = document.createElement('div');
        panel.append(parentHost, childHost);
        document.body.append(panel);
        const parent = JSON.stringify(['test-root', 'middle@0']);
        const child = JSON.stringify(['test-root', 'middle@0', 'leaf@0']);
        // Both can be promoted before registration, as occurs during loading.
        promoteEmbeddedOccurrence(parent);
        const releaseParent = registerEmbeddedOccurrence(parent, parentHost);
        promoteEmbeddedOccurrence(child);
        const before = [initialEmbeddedEditorPhase(parent), initialEmbeddedEditorPhase(child)];
        const releaseChild = registerEmbeddedOccurrence(child, childHost);
        const after = [initialEmbeddedEditorPhase(parent), initialEmbeddedEditorPhase(child)];
        promoteEmbeddedOccurrence(parent);
        const returned = [initialEmbeddedEditorPhase(parent), initialEmbeddedEditorPhase(child)];
        demoteEmbeddedOccurrence(parent);
        releaseChild();
        releaseParent();
        panel.remove();
        resetEmbeddedEditorLifecycle();
        return { before, after, returned };
    });
    expect(phases.before).toEqual(['hot', 'hot']);
    expect(phases.after).toEqual(['hot', 'hot']);
    expect(phases.returned).toEqual(['hot', 'warm']);
});

test('continues the wheel gesture from the actual position after content height clamps scrolling', async ({ page }) => {
    await page.goto('/');
    const movement = await page.evaluate(async () => {
        const moduleUrl = '/src/lib/embedded-scroll-coordinator.ts';
        const { registerEmbeddedPanelScrollGuard } = await import(moduleUrl);
        const panel = document.createElement('div');
        Object.assign(panel.style, {
            position: 'fixed', top: '0', left: '0', width: '300px', height: '200px',
            overflow: 'auto', overflowAnchor: 'none'
        });
        const content = document.createElement('div');
        content.style.height = '3000px';
        panel.append(content);
        document.body.append(panel);
        const release = registerEmbeddedPanelScrollGuard(panel);
        const wheelUp = () => panel.dispatchEvent(new WheelEvent('wheel', { deltaY: -40 }));
        try {
            panel.scrollTop = 2500;
            panel.dispatchEvent(new Event('scroll'));
            wheelUp();
            panel.scrollTop -= 40;
            panel.dispatchEvent(new Event('scroll'));

            // A recycled viewport can temporarily reduce the scroll range.
            // The browser clamps the requested old position to the new bottom.
            content.style.height = '1200px';
            const clamped = panel.scrollTop;
            panel.dispatchEvent(new Event('scroll'));
            content.style.height = '3000px';
            wheelUp();
            panel.scrollTop -= 40;
            panel.dispatchEvent(new Event('scroll'));
            return { clamped, afterNextWheel: panel.scrollTop };
        } finally {
            release();
            panel.remove();
        }
    });
    expect(movement.clamped).toBe(1000);
    expect(movement.afterNextWheel).toBe(960);
});

for (const direction of [-12, 12]) for (const layoutDelta of [-207, 207]) {
test(`preserves valid ${layoutDelta}px layout compensation during a ${direction}px wheel gesture`, async ({ page }) => {
    await page.goto('/');
    const movement = await page.evaluate(async ({ direction, layoutDelta }) => {
        const url = '/src/lib/embedded-scroll-coordinator.ts';
        const { registerEmbeddedPanelScrollGuard } = await import(url);
        const panel = document.createElement('div');
        panel.setAttribute('role', 'tabpanel');
        Object.assign(panel.style, { position: 'fixed', zIndex: '9999', top: '0', left: '0',
            width: '300px', height: '200px', overflow: 'auto', overflowAnchor: 'none' });
        const above = document.createElement('div');
        above.style.height = '1000px';
        const line = document.createElement('div');
        line.className = 'cm-line';
        line.textContent = 'The same text stays under the reader’s eye.';
        line.style.height = '50px';
        const below = document.createElement('div');
        below.style.height = '2000px';
        panel.append(above, line, below);
        document.body.append(panel);
        const release = registerEmbeddedPanelScrollGuard(panel);
        try {
            panel.scrollTop = 900;
            panel.dispatchEvent(new Event('scroll'));
            panel.dispatchEvent(new WheelEvent('wheel', { deltaY: direction }));
            panel.scrollTop += direction;
            panel.dispatchEvent(new Event('scroll'));
            const before = line.getBoundingClientRect().top;
            // Offscreen content gets taller; CodeMirror compensates by the
            // same amount. The numeric scroll offset reverses, but text does not.
            above.style.height = `${1000 + layoutDelta}px`;
            panel.scrollTop += layoutDelta;
            panel.dispatchEvent(new Event('scroll'));
            return { before, after: line.getBoundingClientRect().top, scrollTop: panel.scrollTop };
        } finally { release(); panel.remove(); }
    }, { direction, layoutDelta });
    expect(movement.scrollTop).toBe(900 + direction + layoutDelta);
    expect(movement.after).toBe(movement.before);
});
}
