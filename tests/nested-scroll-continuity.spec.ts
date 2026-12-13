import { expect, test } from 'playwright/test';

type ReadingSample = { key: string; position: number; y: number; wheel: number; rank: number | null; lineHeight: number };

function readingDiscontinuities(samples: ReadingSample[]) {
    const failures: Array<{ index: number; kind: string; actual: number; allowed: number }> = [];
    const inputBetween = (from: number, to: number) => {
        let input = 0;
        for (let i = Math.max(1, from); i <= Math.min(samples.length - 1, to + 1); i++) {
            input += Math.abs(samples[i].wheel - samples[i - 1].wheel);
        }
        return input;
    };
    let rankedIndex: number | null = samples[0]?.rank != null ? 0 : null;
    for (let index = 1; index < samples.length; index++) {
        const previous = samples[index - 1], current = samples[index];
        // Wheel delivery and compositor frames can differ by one frame. Count
        // the adjacent input too, including reversals, rather than assuming
        // each wheel event has a corresponding synchronous scroll event.
        const input = inputBetween(index - 1, index);
        const sameRow = previous.rank !== null && previous.rank === current.rank;
        if (previous.key === current.key && (previous.position === current.position || sameRow)) {
            const actual = Math.abs(current.y - previous.y);
            const allowed = input + Math.max(previous.lineHeight, current.lineHeight) + 1;
            if (actual > allowed) failures.push({ index, kind: 'visible text displacement', actual, allowed });
        }
        if (current.rank !== null) {
            // Headings and formula-only rows have no reading rank; they must
            // not break the check for skipped passages across embedded notes.
            if (rankedIndex !== null) {
                const previousRow = samples[rankedIndex];
                const actual = Math.abs(current.rank - previousRow.rank!);
                const allowed = Math.ceil(inputBetween(rankedIndex, index) / Math.min(previousRow.lineHeight, current.lineHeight)) + 2;
                if (actual > allowed) failures.push({ index, kind: 'skipped reading passages', actual, allowed });
            }
            rankedIndex = index;
        }
    }
    return failures;
}

test('reading continuity accepts small reflow and coalesced input but detects real jumps', () => {
    const sample = (rank: number, y: number, wheel: number, position = 0): ReadingSample =>
        ({ key: 'same-note', rank, y, wheel, position, lineHeight: 26 });
    expect(readingDiscontinuities([sample(0, 100, 0), sample(0, 121.5, 0)])).toEqual([]);
    expect(readingDiscontinuities([sample(0, 100, 0), sample(8, 100, 240, 200)])).toEqual([]);
    expect(readingDiscontinuities([sample(0, 100, 0), sample(0, 307, 16)])).toEqual([
        expect.objectContaining({ kind: 'visible text displacement' })
    ]);
    expect(readingDiscontinuities([sample(0, 100, 0), sample(0, 307, 16, 1)])).toEqual([
        expect.objectContaining({ kind: 'visible text displacement' })
    ]);
    expect(readingDiscontinuities([sample(0, 100, 0), sample(8, 100, 16, 200)])).toEqual([
        expect.objectContaining({ kind: 'skipped reading passages' })
    ]);
    expect(readingDiscontinuities([sample(0, 100, 0), { ...sample(0, 100, 8, 100), rank: null }, sample(8, 100, 16, 200)])).toEqual([
        expect.objectContaining({ kind: 'skipped reading passages' })
    ]);
});

for (const font of ['default', 'Times New Roman', 'Arial']) {
test(`continuous nested reading preserves accumulated wheel input through stalls and reversals (${font})`, async ({ page, request }, info) => {
    test.setTimeout(120_000);
    expect((await request.post('/api/test/reset')).ok()).toBe(true);
    const rows = (name: string, count: number) => Array.from({ length: count }, (_, i) =>
        `Reading ${name}-${i}: A distinct mathematical argument with $x_{${i}}^2+\\frac{1}{1+x_{${i}}^2}$ and enough text to wrap naturally at the available width.\n${i % 8 === 4 ? '\\[\\sum_{k=0}^n k^2=\\frac{n(n+1)(2n+1)}{6}.\\]\n' : ''}`).join('\n');
    const sources = new Map<string, string>();
    const create = async (label: string, content: string) => {
        sources.set(label, content);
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
    const rowOrder: Record<string, number> = {};
    let rank = 0;
    const collectRows = (label: string) => {
        for (const match of sources.get(label)!.matchAll(/Reading ([^:\n]+):|\[\[@(scroll-tree\/[^\]∨]+)∨\]\]/g)) {
            if (match[1]) rowOrder[match[1]] = rank++;
            else collectRows(match[2]);
        }
    };
    collectRows(root.label);
    const errors: string[] = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.goto('/');
    if (font !== 'default') await page.addStyleTag({ content: `:root { --font-sans: '${font}', serif !important; }` });
    await page.getByRole('button', { name: 'Search', exact: true }).click();
    const search = page.getByPlaceholder('Search blocks or create new...');
    await search.fill(root.label); await search.press('Enter');
    const panel = page.locator(`#block-tab-panel-${root.id}`);
    await expect(panel.locator('.cm-content').first()).toBeVisible();
    await panel.evaluate((panel, rowOrder) => {
        type Sample = { key: string; position: number; y: number; depth: number; rank: number | null; lineHeight: number };
        const trace = { active: true, wheel: 0, phase: '', reading: [] as Array<Sample & { top: number; wheel: number }>, corrections: [] as Array<{ phase: string; before: number; after: number }> };
        (window as any).__nestedReadingTrace = trace;
        panel.addEventListener('wheel', event => { trace.wheel += (event as WheelEvent).deltaY; }, { passive: true });
        // Observe writes for diagnostics. Legitimate height compensation may
        // change scrollTop while keeping the visible text perfectly steady.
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
                    const row = line.textContent?.match(/Reading ([^:]+):/)?.[1];
                    trace.reading.push({ key, position, y: coords.top - bounds.top,
                        depth: key === 'root' ? 0 : JSON.parse(key).length, rank: row ? rowOrder[row] ?? null : null,
                        lineHeight: parseFloat(getComputedStyle(line).lineHeight), top: panel.scrollTop, wheel: trace.wheel });
                }
            }
            requestAnimationFrame(sample);
        };
        requestAnimationFrame(sample);
    }, rowOrder);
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
        expect(trace.reading.every((sample: ReadingSample) => Number.isFinite(sample.lineHeight) && sample.lineHeight > 0)).toBe(true);
        expect(trace.reading.filter((sample: ReadingSample) => sample.rank !== null).length).toBeGreaterThan(100);
        expect(readingDiscontinuities(trace.reading), 'visible text must not jump or skip passages beyond the received input').toEqual([]);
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

}
