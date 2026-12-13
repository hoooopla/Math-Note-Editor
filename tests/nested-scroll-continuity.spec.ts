import { expect, test } from 'playwright/test';

test('continuous nested reading preserves accumulated wheel input through stalls and reversals', async ({ page, request }, info) => {
    test.setTimeout(120_000);
    expect((await request.post('/api/test/reset')).ok()).toBe(true);
    const rows = (name: string, count: number) => Array.from({ length: count }, (_, i) =>
        `Reading ${name}-${i}: A distinct mathematical argument with $x_{${i}}^2+\\frac{1}{1+x_{${i}}^2}$ and enough text to wrap naturally at the available width.\n${i % 8 === 4 ? '\\[\\sum_{k=0}^n k^2=\\frac{n(n+1)(2n+1)}{6}.\\]\n' : ''}`).join('\n');
    const create = async (label: string, content: string) => {
        const response = await request.post('/api/blocks', { data: { title: label.split('/').at(-1), label, content } });
        expect(response.ok()).toBe(true);
        return response.json();
    };
    const branch = async (name: string, depth: number): Promise<string> => {
        const children: string[] = [];
        if (depth) for (let index = 0; index < 2; index++) children.push(await branch(`${name}-${index}`, depth - 1));
        const label = `scroll-tree/${name}`;
        await create(label, `# Section ${name}\n${rows(`${name}-before`, depth ? 7 : 17)}\n${children.map((child, i) => `[[@${child}∨]]\n${rows(`${name}-between-${i}`, 5)}`).join('\n')}\n${rows(`${name}-tail`, 5)}`);
        return label;
    };
    const children: string[] = [];
    for (let index = 0; index < 4; index++) children.push(await branch(`tree-${index}`, 3));
    const root = await create('scroll-tree/root', `${rows('intro', 20)}\n${children.map((child, i) => `[[@${child}∨]]\n${rows(`gap-${i}`, 20)}`).join('\n')}`);
    const errors: string[] = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.goto('/');
    await page.getByRole('button', { name: 'Search', exact: true }).click();
    const search = page.getByPlaceholder('Search blocks or create new...');
    await search.fill(root.label); await search.press('Enter');
    const panel = page.locator(`#block-tab-panel-${root.id}`);
    await expect(panel.locator('.cm-content').first()).toBeVisible();
    await panel.evaluate(panel => {
        type Sample = { key: string; position: number; y: number; depth: number };
        const trace = { active: true, wheel: 0, phase: '', reading: [] as Array<Sample & { top: number; wheel: number }>, corrections: [] as Array<{ phase: string; before: number; after: number }> };
        (window as any).__nestedReadingTrace = trace;
        panel.addEventListener('wheel', event => { trace.wheel += (event as WheelEvent).deltaY; }, { passive: true });
        // Observe correction writes without changing their values. A scroll
        // guard should not push back against this ordinary reading gesture.
        const descriptor = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollTop')!;
        Object.defineProperty(Element.prototype, 'scrollTop', { ...descriptor, set(value: number) {
            const before = descriptor.get!.call(this);
            descriptor.set!.call(this, value);
            if (this === panel && Math.abs(value - before) > 1 && new Error().stack?.includes('.handleScroll')) {
                trace.corrections.push({ phase: trace.phase, before, after: descriptor.get!.call(this) });
            }
        } });
        const sample = () => {
            if (!trace.active) return;
            const bounds = panel.getBoundingClientRect();
            const line = document.elementFromPoint(bounds.left + bounds.width * .62, bounds.top + 160)?.closest('.cm-line');
            const content = line?.closest<HTMLElement>('.cm-content');
            const view = (content as any)?.cmTile?.view;
            if (view && line && !line.querySelector('.cm-embedded-block-wrapper')) {
                const position = view.posAtDOM(line, 0);
                const coords = view.coordsAtPos(position);
                if (coords) {
                    const key = content!.closest<HTMLElement>('[data-occurrence-key]')?.dataset.occurrenceKey || 'root';
                    trace.reading.push({ key, position, y: coords.top - bounds.top,
                        depth: key === 'root' ? 0 : JSON.parse(key).length, top: panel.scrollTop, wheel: trace.wheel });
                }
            }
            requestAnimationFrame(sample);
        };
        requestAnimationFrame(sample);
    });
    const input = await page.context().newCDPSession(page);
    const box = (await panel.boundingBox())!;
    const phases: Array<{ name: string; distance: number; speed: number; stall?: boolean }> = [
        { name: 'cold-down', distance: 6000, speed: 1000 },
        { name: 'reverse-up', distance: -5000, speed: 1000 },
        { name: 'warm-down-with-stall', distance: 4500, speed: 1000, stall: true },
        { name: 'warm-up-with-stall', distance: -4500, speed: 1000, stall: true },
        { name: 'slow-down', distance: 800, speed: 240 },
        { name: 'slow-up', distance: -800, speed: 240 }
    ];
    const movements: Array<{ phase: string; actual: number; input: number }> = [];
    try {
        for (const phase of phases) {
            const before = await panel.evaluate(element => ({ top: element.scrollTop, wheel: (window as any).__nestedReadingTrace.wheel }));
            await page.evaluate(name => { (window as any).__nestedReadingTrace.phase = name; }, phase.name);
            const gesture = input.send('Input.synthesizeScrollGesture', { x: box.x + box.width * .7, y: box.y + box.height * .6,
                yDistance: -phase.distance, speed: phase.speed, gestureSourceType: 'mouse', preventFling: true });
            if (phase.stall) {
                await page.waitForTimeout(200);
                // Let compositor input accumulate while the renderer is busy.
                await page.evaluate(() => { const until = performance.now() + 220; while (performance.now() < until) { /* deliberate stall */ } });
            }
            await gesture;
            const after = await panel.evaluate(element => ({ top: element.scrollTop, wheel: (window as any).__nestedReadingTrace.wheel }));
            movements.push({ phase: phase.name, actual: after.top - before.top, input: after.wheel - before.wheel });
            expect((after.top - before.top) * Math.sign(phase.distance)).toBeGreaterThan(Math.abs(phase.distance) * .8);
        }
        await page.waitForTimeout(900);
        const trace = await page.evaluate(() => {
            const trace = (window as any).__nestedReadingTrace; trace.active = false; return trace;
        });
        expect(trace.reading.length).toBeGreaterThan(100);
        expect(trace.reading.some((sample: { depth: number }) => sample.depth >= 3)).toBe(true);
        expect(trace.corrections, 'ordinary continuous input must not trigger guard rollbacks').toEqual([]);
        expect(errors).toEqual([]);
    } finally {
        const trace = await page.evaluate(() => {
            const trace = (window as any).__nestedReadingTrace;
            if (trace) trace.active = false;
            return trace;
        }).catch(() => null);
        if (trace) await info.attach('nested-continuous-reading', {
            body: JSON.stringify({ movements, ...trace }), contentType: 'application/json'
        });
        await input.detach().catch(() => undefined);
    }
});
