import { devices, expect, test } from 'playwright/test';

const label = 'release:reading-continuity';

function section(index: number) {
    const sample = index % 2 ? 'WWWWWWWWWWWW' : 'iiiiiiiiiiii';
    const rows = Array.from({ length: 13 }, (_, row) => `Reading row ${index}-${row}. A long line wraps naturally on the phone while the expression $x_{${row}}^2+\\frac{1}{1+x_{${row}}}$ remains rendered. The explanation continues on a second and sometimes a third visual line.`);
    return [`## Section ${index}`, sample, ...rows.slice(0, 6),
        '\\[', `\\sum_{j=0}^{${index + 2}}\\frac{x_j^2+1}{1+x_j^2}`, '\\]', ...rows.slice(6), ''].join('\n');
}

const { defaultBrowserType: _, ...phone } = devices['iPhone 13'];
test.use(phone);

test('uses the same wrapping metrics for narrow and wide visible glyphs', async ({ page, request }) => {
    expect((await request.post('/api/test/reset')).ok()).toBe(true);
    const ids: string[] = [];
    for (const [name, content] of [['narrow', 'iiiiiiiiiiii'], ['wide', 'WWWWWWWWWWWW']]) {
        const note = await request.post('/api/blocks', { data: {
            title: `Metrics ${name}`, label: `release:metrics-${name}`, content
        } });
        expect(note.ok()).toBe(true);
        ids.push((await note.json()).id);
    }
    await page.goto('/');
    const widths: number[] = [];
    for (const [index, name] of ['narrow', 'wide'].entries()) {
        await page.getByRole('button', { name: 'Search', exact: true }).click();
        const search = page.getByPlaceholder('Search blocks or create new...');
        await search.fill(`release:metrics-${name}`);
        await search.press('Enter');
        const content = page.locator(`#block-tab-panel-${ids[index]} .cm-content`).first();
        await expect(content).toBeVisible();
        await expect(content).toHaveText(name === 'narrow' ? 'iiiiiiiiiiii' : 'WWWWWWWWWWWW');
        widths.push(await content.evaluate(async element => {
            await document.fonts.ready;
            const { view } = (element as HTMLElement & { cmTile: { view: {
                defaultCharacterWidth: number;
                requestMeasure: (request: { read: () => number; write: (width: number) => void }) => void;
            } } }).cmTile;
            // Read after CodeMirror measures the editor. Visibility alone can
            // precede the first layout pass, leaving the default 7px estimate.
            return new Promise<number>(resolve => view.requestMeasure({
                read: () => view.defaultCharacterWidth,
                write: resolve
            }));
        }));
    }
    expect(widths[0]).toBeGreaterThan(0);
    expect(widths[1]).toBeCloseTo(widths[0], 1);
});

test('keeps the visible passage continuous through a long math note on a phone', async ({ page, request, browserName }, info) => {
    test.setTimeout(60_000);
    expect((await request.post('/api/test/reset')).ok()).toBe(true);
    const child = await request.post('/api/blocks', { data: { title: 'Background lemma', label: 'release:reading-lemma', content: Array.from({ length: 18 }, (_, i) => section(i)).join('\n') } });
    expect(child.ok()).toBe(true);
    const root = await request.post('/api/blocks', { data: { title: 'Reading continuity', label,
        content: Array.from({ length: 75 }, (_, i) => i === 13 ? `${section(i)}\n[[@release:reading-lemma∨]]\n` : section(i)).join('\n') } });
    expect(root.ok()).toBe(true);
    const { id } = await root.json();
    await page.goto('/');
    await page.getByRole('button', { name: 'Search', exact: true }).click();
    const search = page.getByPlaceholder('Search blocks or create new...');
    await search.fill(label);
    await search.press('Enter');
    const panel = page.locator(`#block-tab-panel-${id}`);
    await expect(panel.locator('.cm-content').first()).toHaveAttribute('contenteditable', 'false');
    await page.getByRole('button', { name: 'Open content outline' }).click();
    await page.getByRole('tree').getByRole('button', { name: 'Section 18', exact: true }).first().click();
    await page.getByRole('button', { name: 'Close content outline' }).click();
    await expect(panel.getByText('Section 18', { exact: true }).first()).toBeInViewport();

    const samples = await panel.evaluate(async panel => {
        const content = panel.querySelector<HTMLElement>('.cm-content')!;
        const frames: Array<{ position: number | null; height: number; top: number }> = [];
        async function sample(step: number) {
            panel.scrollTop += step;
            await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
            const bounds = panel.getBoundingClientRect();
            const hit = document.elementFromPoint(bounds.left + bounds.width / 2, bounds.top + 100);
            const row = hit?.closest('.cm-line');
            const match = row && content.contains(row) && row.closest('.cm-content') === content
                ? /Reading row (\d+)-(\d+)/.exec(row.textContent || '') : null;
            frames.push({ position: match ? Number(match[1]) * 13 + Number(match[2]) : null,
                height: panel.scrollHeight, top: panel.scrollTop });
        }
        for (const [step, steps] of [[16, 210], [-16, 85], [16, 55]]) {
            for (let count = 0; count < steps; count++) await sample(step);
            for (let count = 0; count < 8; count++) await sample(0);
        }
        return frames;
    });
    await info.attach(`${browserName}-reading-positions`, { body: JSON.stringify(samples), contentType: 'application/json' });
    const positions = samples.flatMap(frame => frame.position === null ? [] : [frame.position]);
    expect(positions.length).toBeGreaterThan(100);
    expect(Math.max(...positions) - Math.min(...positions)).toBeGreaterThan(5);
    expect(Math.max(...positions.slice(1).map((position, index) => Math.abs(position - positions[index])))).toBeLessThanOrEqual(8);
    expect(Math.max(...samples.slice(1).map((frame, index) => Math.abs(frame.height - samples[index].height)))).toBeLessThan(1400);

    // Widening the panel really changes wrapping above this passage. Verify
    // the top source block survives the new estimates and DOM replacement.
    const readingPosition = (anchor?: number) => panel.locator('.cm-content').first().evaluate((element, anchor) => {
        const view = (element as HTMLElement & { cmTile: { view: {
            viewState: { getScrollOffset: () => number; scrollAnchorAt: (height: number) => { from: number }; lineBlockAt: (position: number) => { top: number } };
            state: { doc: { lineAt: (position: number) => { number: number } } };
        } } }).cmTile.view;
        const { viewState } = view;
        const offset = viewState.getScrollOffset();
        const source = anchor ?? viewState.scrollAnchorAt(offset).from;
        return { source, line: view.state.doc.lineAt(source).number, y: viewState.lineBlockAt(source).top - offset };
    }, anchor);
    if (browserName === 'chromium') {
        // Chromium's protocol sends real scroll input. WebKit's test driver
        // has no swipe API, so that project exercises repeatable scroll steps.
        const input = await page.context().newCDPSession(page);
        const bounds = (await panel.boundingBox())!;
        const x = Math.round(bounds.x + bounds.width / 2);
        const originY = Math.round(bounds.y + bounds.height * 0.73);
        // Measure the displayed passage independently of CodeMirror's estimated
        // height map. Ignore child editors, which repeat the same row labels.
        const passage = () => panel.evaluate(panel => {
            const root = panel.querySelector('.cm-content')!;
            const bounds = panel.getBoundingClientRect();
            for (const row of root.querySelectorAll(':scope > .cm-line')) {
                const rect = row.getBoundingClientRect();
                if (rect.bottom <= bounds.top + 100 || rect.top >= bounds.bottom) continue;
                const match = /^Reading row (\d+)-(\d+)/.exec(row.textContent || '');
                if (match) return { row: Number(match[1]) * 13 + Number(match[2]),
                    y: rect.top - bounds.top, scroll: panel.scrollTop, height: panel.scrollHeight };
            }
            return null;
        });
        const trace: unknown[] = [];
        try {
            // Let prior synthetic scrolls finish their correction window.
            const initial = await passage();
            await page.waitForTimeout(1000);
            const idle = await passage();
            trace.push({ initial, idle });
            expect(initial).not.toBeNull();
            expect(idle).not.toBeNull();
            expect(Math.abs(idle!.row - initial!.row)).toBeLessThanOrEqual(8);
            for (const direction of [1, -1]) {
                const start = await passage();
                expect(start).not.toBeNull();
                const estimate = await readingPosition();
                trace.push({ direction, start, estimate });
                let previous = start!;
                const sample = async () => {
                    const current = await passage();
                    trace.push(current);
                    if (!current) return;
                    expect(Math.abs(current.row - previous.row)).toBeLessThanOrEqual(8);
                    expect(Math.abs(current.row - start!.row)).toBeLessThan(20);
                    previous = current;
                };
                await input.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y: originY }] });
                for (let step = 1; step <= 14; step++) {
                    await input.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x, y: originY - direction * step * 12 }] });
                    await page.waitForTimeout(20);
                    await sample();
                }
                await page.waitForTimeout(150);
                await input.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
                // Include late anchor corrections before reversing the gesture.
                for (let frame = 0; frame < 20; frame++) {
                    await page.waitForTimeout(50);
                    await sample();
                }
                const end = await passage();
                const settled = await readingPosition();
                trace.push({ end, settled });
                expect(end).not.toBeNull();
                const moved = end!.row === start!.row ? start!.y - end!.y : end!.row - start!.row;
                expect(moved * direction).toBeGreaterThan(0);
                expect(Math.abs(settled.line - estimate.line)).toBeLessThan(20);
            }
        } finally {
            await input.detach();
            await info.attach('touch-positions', { body: JSON.stringify(trace), contentType: 'application/json' });
        }
    }
    // This test changes viewport width after the reading gesture has settled.
    // The scroll coordinator can still adjust its anchor for 880ms after the
    // last scroll event, so let that independent work finish first.
    await page.waitForTimeout(1000);
    const before = await readingPosition();
    const originalWidth = (await panel.boundingBox())!.width;
    // Check the same passage after wrapping AND the delayed layout pass.
    // An immediate poll can succeed before the first resize callback.
    const drifts: number[] = [];
    for (const extra of [156, 0, 104, 0]) {
        await page.setViewportSize({ width: phone.viewport.width + extra, height: phone.viewport.height });
        await expect.poll(async () => Math.abs((await panel.boundingBox())!.width - originalWidth - extra)).toBeLessThan(2);
        await page.waitForTimeout(1200);
        drifts.push((await readingPosition(before.source)).y - before.y);
    }
    console.log('Resize drift (px)', drifts);
    await info.attach('resize-drift', { body: JSON.stringify(drifts), contentType: 'application/json' });
    expect(Math.max(...drifts.map(Math.abs))).toBeLessThanOrEqual(80);
});
