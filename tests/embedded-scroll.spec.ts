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

test('reflow below the current passage cannot pull an upward gesture backward', async ({ page }) => {
    await page.goto('/');
    const result = await page.evaluate(async () => {
        const url = '/src/lib/embedded-scroll-coordinator.ts';
        const { registerEmbeddedPanelScrollGuard } = await import(url);
        const panel = document.createElement('div');
        Object.assign(panel.style, { position: 'fixed', zIndex: '9999', top: '0', left: '0', width: '300px',
            height: '400px', overflow: 'auto', overflowAnchor: 'none' });
        const above = document.createElement('div'); above.style.height = '800px';
        const upper = document.createElement('div'); upper.className = 'cm-line'; upper.style.height = '40px'; upper.textContent = 'The passage now being read';
        const between = document.createElement('div'); between.style.height = '160px';
        const lower = document.createElement('div'); lower.className = 'cm-line'; lower.style.height = '40px'; lower.textContent = 'The previous reading anchor';
        const below = document.createElement('div'); below.style.height = '2000px';
        panel.append(above, upper, between, lower, below); document.body.append(panel);
        const release = registerEmbeddedPanelScrollGuard(panel);
        const notify = () => panel.dispatchEvent(new Event('scroll'));
        try {
            panel.scrollTop = 900; notify();
            panel.dispatchEvent(new WheelEvent('wheel', { deltaY: -160 }));
            panel.scrollTop -= 160; notify();
            const before = upper.getBoundingClientRect().top;
            // The old anchor remains visible, but is below the current passage.
            // A math-height refinement there does not move the passage itself.
            between.style.height = '181.5px';
            panel.dispatchEvent(new WheelEvent('wheel', { deltaY: -16 }));
            panel.scrollTop -= 16; notify();
            return { top: panel.scrollTop, before, after: upper.getBoundingClientRect().top };
        } finally { release(); panel.remove(); }
    });
    expect(result.top).toBe(724);
    expect(result.after).toBe(result.before + 16);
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

for (const scenario of [
    { name: 'separately delivered reversal', input: [-100, -100, 5], delivered: [-100, -100, 5], layout: 0 },
    { name: 'partially coalesced reversals', input: [-100, 50, -100], delivered: [-100, -50], layout: 0 },
    { name: 'separately delivered alternating directions', input: [-100, 50, -100], delivered: [-100, 50, -100], layout: 0 },
    { name: 'coalesced input with taller ancestors', input: [-80, -80, -80, -4], delivered: [-244], layout: 207 },
    { name: 'coalesced input with shorter ancestors', input: [80, 80, 80, 4], delivered: [244], layout: -207 }
]) {
    test(`preserves ${scenario.name} while rejecting an extra correction`, async ({ page }) => {
        await page.goto('/');
        const movements = await page.evaluate(async scenario => {
            const moduleUrl = '/src/lib/embedded-scroll-coordinator.ts';
            const { registerEmbeddedPanelScrollGuard } = await import(moduleUrl);
            const panel = document.createElement('div');
            Object.assign(panel.style, { position: 'fixed', top: '0', left: '0', width: '300px', height: '200px', overflow: 'auto', overflowAnchor: 'none' });
            const above = document.createElement('div'); above.style.height = '2000px';
            const line = document.createElement('div'); line.className = 'cm-line'; line.textContent = 'Stable source position'; line.style.height = '40px';
            const below = document.createElement('div'); below.style.height = '6000px';
            panel.append(above, line, below); document.body.append(panel);
            const release = registerEmbeddedPanelScrollGuard(panel);
            const notify = () => panel.dispatchEvent(new Event('scroll'));
            try {
                panel.scrollTop = 1950; notify();
                for (const deltaY of scenario.input) panel.dispatchEvent(new WheelEvent('wheel', { deltaY }));
                above.style.height = `${2000 + scenario.layout}px`;
                let expected = 1950;
                const samples: Array<{ expected: number; actual: number }> = [];
                for (const [index, movement] of scenario.delivered.entries()) {
                    expected += movement + (index === 0 ? scenario.layout : 0);
                    panel.scrollTop = expected; notify();
                    samples.push({ expected, actual: panel.scrollTop });
                }
                const before = panel.scrollTop;
                panel.scrollTop += 207; notify();
                samples.push({ expected: before, actual: panel.scrollTop });
                return samples;
            } finally { release(); panel.remove(); }
        }, scenario);
        for (const movement of movements) expect(movement.actual).toBe(movement.expected);
    });
}

for (const deltas of [[-80, -80, -80, -4], [80, 80, 80, 4], [-100, -100, 5], [100, 100, -5]]) {
    test(`preserves coalesced wheel input across ${deltas.join(', ')}`, async ({ page }) => {
        await page.goto('/');
        const movement = await page.evaluate(async deltas => {
            const moduleUrl = '/src/lib/embedded-scroll-coordinator.ts';
            const { registerEmbeddedPanelScrollGuard } = await import(moduleUrl);
            const panel = document.createElement('div');
            Object.assign(panel.style, { position: 'fixed', top: '0', left: '0', width: '300px', height: '200px', overflow: 'auto', overflowAnchor: 'none' });
            const above = document.createElement('div'); above.style.height = '2000px';
            const line = document.createElement('div'); line.className = 'cm-line'; line.textContent = 'Stable reading anchor'; line.style.height = '40px';
            const below = document.createElement('div'); below.style.height = '6000px';
            panel.append(above, line, below); document.body.append(panel);
            const release = registerEmbeddedPanelScrollGuard(panel);
            try {
                panel.scrollTop = 1950; panel.dispatchEvent(new Event('scroll'));
                for (const deltaY of deltas) panel.dispatchEvent(new WheelEvent('wheel', { deltaY }));
                const expected = 1950 + deltas.reduce((a, b) => a + b, 0);
                panel.scrollTop = expected; panel.dispatchEvent(new Event('scroll'));
                return { expected, actual: panel.scrollTop };
            } finally { release(); panel.remove(); }
        }, deltas);
        expect(movement.actual).toBe(movement.expected);
    });
}

for (const scenario of [
    { edge: 'bottom', input: [200, -40], movement: -40 },
    { edge: 'top', input: [-200, 40], movement: 40 },
    { edge: 'bottom', input: [-20, 100, -40], movement: -40 },
    { edge: 'top', input: [20, -100, 40], movement: 40 }
]) {
    test(`reverses away from the ${scenario.edge} after clamped input ${scenario.input}`, async ({ page }) => {
        await page.goto('/');
        const result = await page.evaluate(async scenario => {
            const url = '/src/lib/embedded-scroll-coordinator.ts';
            const { registerEmbeddedPanelScrollGuard } = await import(url);
            const panel = document.createElement('div');
            Object.assign(panel.style, { position: 'fixed', top: '0', left: '0', width: '300px', height: '200px', overflow: 'auto', overflowAnchor: 'none' });
            const spacer = document.createElement('div'); spacer.style.height = '8000px';
            const line = document.createElement('div'); line.className = 'cm-line'; line.textContent = 'Reading at the edge'; line.style.height = '40px';
            panel.append(...(scenario.edge === 'top' ? [line, spacer] : [spacer, line])); document.body.append(panel);
            const release = registerEmbeddedPanelScrollGuard(panel);
            const notify = () => panel.dispatchEvent(new Event('scroll'));
            try {
                panel.scrollTop = scenario.edge === 'top' ? 0 : panel.scrollHeight; notify();
                const start = panel.scrollTop;
                for (const deltaY of scenario.input) panel.dispatchEvent(new WheelEvent('wheel', { deltaY }));
                panel.scrollTop += scenario.movement; notify();
                return { expected: start + scenario.movement, actual: panel.scrollTop };
            } finally { release(); panel.remove(); }
        }, scenario);
        expect(result.actual).toBe(result.expected);
    });
}

test('keeps unreported compositor movement when a rendering stall outlasts the idle window', async ({ page }) => {
    await page.goto('/');
    const result = await page.evaluate(async () => {
        const url = '/src/lib/embedded-scroll-coordinator.ts';
        const { registerEmbeddedPanelScrollGuard } = await import(url);
        const panel = document.createElement('div');
        Object.assign(panel.style, { position: 'fixed', top: '0', left: '0', width: '300px', height: '800px', overflow: 'auto', overflowAnchor: 'none' });
        const above = document.createElement('div'); above.style.height = '2000px';
        const line = document.createElement('div'); line.className = 'cm-line'; line.textContent = 'Stable reading anchor'; line.style.height = '40px';
        const below = document.createElement('div'); below.style.height = '6000px';
        panel.append(above, line, below); document.body.append(panel);
        const release = registerEmbeddedPanelScrollGuard(panel);
        const notify = () => panel.dispatchEvent(new Event('scroll'));
        try {
            panel.scrollTop = 1950; notify();
            panel.dispatchEvent(new WheelEvent('wheel', { deltaY: -244 }));
            panel.scrollTop -= 244;
            // The compositor moved, but its scroll event is still queued behind
            // a long main-thread task when the next wheel event arrives.
            const until = performance.now() + 720;
            while (performance.now() < until) { /* deliberate stall */ }
            panel.dispatchEvent(new WheelEvent('wheel', { deltaY: 5 }));
            panel.scrollTop += 5; notify();
            return { expected: 1950 - 244 + 5, actual: panel.scrollTop };
        } finally { release(); panel.remove(); }
    });
    expect(result.actual).toBe(result.expected);
});

test.describe('high-resolution scrolling', () => {
    test.use({ deviceScaleFactor: 2 });

test('accumulates fractional wheel input through pixel-rounded scrolling', async ({ page }) => {
    await page.goto('/');
    const result = await page.evaluate(async () => {
        const url = '/src/lib/embedded-scroll-coordinator.ts';
        const { registerEmbeddedPanelScrollGuard } = await import(url);
        const panel = document.createElement('div');
        Object.assign(panel.style, { position: 'fixed', top: '0', left: '0', width: '300px', height: '800px', overflow: 'auto', overflowAnchor: 'none' });
        const above = document.createElement('div'); above.style.height = '2000px';
        const line = document.createElement('div'); line.className = 'cm-line'; line.textContent = 'High resolution reading anchor'; line.style.height = '40px';
        const below = document.createElement('div'); below.style.height = '6000px';
        panel.append(above, line, below); document.body.append(panel);
        const release = registerEmbeddedPanelScrollGuard(panel);
        const notify = () => panel.dispatchEvent(new Event('scroll'));
        try {
            panel.scrollTop = 1950; notify();
            // Wheel input can remain fractional while the browser rounds its
            // scroll offsets. Four quarter-pixel inputs become one pixel.
            for (let i = 0; i < 20; i++) {
                for (let step = 0; step < 4; step++) panel.dispatchEvent(new WheelEvent('wheel', { deltaY: -0.25 }));
                panel.scrollTop -= 1; notify();
            }
            const intended = panel.scrollTop;
            panel.scrollTop -= 30; notify();
            return { intended, actual: panel.scrollTop };
        } finally { release(); panel.remove(); }
    });
    expect(result.intended).toBe(1930);
    expect(result.actual).toBe(result.intended);
});
});

test('does not guess pixel limits for line/page wheel input or a recycled anchor', async ({ page }) => {
    await page.goto('/');
    const results = await page.evaluate(async () => {
        const url = '/src/lib/embedded-scroll-coordinator.ts';
        const { registerEmbeddedPanelScrollGuard } = await import(url);
        const results: Array<{ expected: number; actual: number }> = [];
        for (const kind of ['lines', 'pages', 'recycled']) {
            const panel = document.createElement('div');
            Object.assign(panel.style, { position: 'fixed', top: '0', left: '0', width: '300px', height: '800px', overflow: 'auto', overflowAnchor: 'none' });
            const above = document.createElement('div'); above.style.height = '2000px';
            const line = document.createElement('div'); line.className = 'cm-line'; line.textContent = 'Unchanged visible source'; line.style.height = '40px';
            const below = document.createElement('div'); below.style.height = '6000px';
            panel.append(above, line, below); document.body.append(panel);
            const release = registerEmbeddedPanelScrollGuard(panel);
            const notify = () => panel.dispatchEvent(new Event('scroll'));
            try {
                panel.scrollTop = 1950; notify();
                panel.dispatchEvent(new WheelEvent('wheel', { deltaY: kind === 'lines' ? 4 : 1,
                    deltaMode: kind === 'lines' ? WheelEvent.DOM_DELTA_LINE : kind === 'pages' ? WheelEvent.DOM_DELTA_PAGE : WheelEvent.DOM_DELTA_PIXEL }));
                const movement = kind === 'lines' ? 400 : kind === 'pages' ? 800 : 207;
                if (kind === 'recycled') {
                    line.replaceWith(line.cloneNode(true));
                    above.style.height = '2207px';
                }
                panel.scrollTop += movement; notify();
                results.push({ expected: 1950 + movement, actual: panel.scrollTop });
            } finally { release(); panel.remove(); }
        }
        return results;
    });
    for (const result of results) expect(result.actual).toBe(result.expected);
});
