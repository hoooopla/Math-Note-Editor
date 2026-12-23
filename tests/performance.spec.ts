import { expect, test, type Page, type TestInfo } from 'playwright/test';
import { writeFile } from 'node:fs/promises';
import { performanceFixture } from './helpers/performance-fixture.mjs';

const scale = Math.min(4, Math.max(1, Number(process.env.STRESS_SCALE) || 1));

// Profiling is opt-in because sampling itself adds overhead. Keep normal
// timings comparable, and attach a DevTools-loadable profile for attribution.
async function startCpuProfile(page: Page, info: TestInfo, phase: string) {
    if (process.env.PROFILE_PERFORMANCE !== 'true') return async () => {};
    const session = await page.context().newCDPSession(page);
    await session.send('Profiler.enable');
    await session.send('Profiler.start');
    return async () => {
        const { profile } = await session.send('Profiler.stop');
        const profilePath = info.outputPath(`${phase}.cpuprofile`);
        await writeFile(profilePath, JSON.stringify(profile));
        await info.attach(`${phase}.cpuprofile`, { path: profilePath, contentType: 'application/json' });
        const samples = new Map<number, number>();
        for (const id of profile.samples || []) samples.set(id, (samples.get(id) || 0) + 1);
        const top = profile.nodes.map(node => ({
            function: node.callFrame.functionName || '(anonymous)',
            url: node.callFrame.url, line: node.callFrame.lineNumber + 1,
            samples: samples.get(node.id) || 0
        })).sort((a, b) => b.samples - a.samples).slice(0, 20);
        console.log(`CPU profile ${phase}: ${JSON.stringify(top)}`);
        await session.detach();
    };
}

async function seed(page: Page) {
    const runtime = await (await page.request.get('/api/runtime')).json();
    expect(runtime.testMode).toBe(true);
    expect((await page.request.post('/api/test/reset')).ok()).toBe(true);
    const ids = new Map<string, string>();
    for (const block of performanceFixture(scale)) {
        const response = await page.request.post('/api/blocks', { data: block });
        expect(response.ok(), `${block.title}: ${await response.text()}`).toBe(true);
        ids.set(block.label, (await response.json()).id);
    }
    return ids;
}

async function openBySearch(page: Page, label: string) {
    await page.getByRole('button', { name: 'Search', exact: true }).click();
    const search = page.getByPlaceholder('Search blocks or create new...');
    await search.fill(label);
    await search.press('Enter');
    return page.locator('[role="tabpanel"][aria-hidden="false"]');
}

async function afterPaint(page: Page) {
    return page.evaluate(() => new Promise<number>(resolve =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve(performance.now())))));
}

function percentile(values: number[], fraction: number) {
    if (!values.length) return 0;
    const ordered = [...values].sort((a, b) => a - b);
    return Math.round(ordered[Math.min(ordered.length - 1, Math.ceil(ordered.length * fraction) - 1)] * 10) / 10;
}

async function sampleScroll(panel: ReturnType<Page['locator']>, inspectLoading = false, distanceScreens?: number) {
    return panel.evaluate(async (element, { inspect, screens }) => {
        const frameMs: number[] = [];
        const workMs: number[] = [];
        const longTasks: number[] = [];
        const observer = new PerformanceObserver(list => {
            for (const entry of list.getEntries()) longTasks.push(entry.duration);
        });
        try { observer.observe({ entryTypes: ['longtask'] }); } catch { /* Unsupported browser. */ }
        let visibleLoadingFrames = 0;
        let paintedLoadingFrames = 0;
        const loadingInViewport = () => {
            const viewport = element.getBoundingClientRect();
            return [...element.querySelectorAll<HTMLElement>('[aria-label^="Loading embedded note"]')].some(node => {
                const rect = node.getBoundingClientRect();
                return rect.bottom > viewport.top && rect.top < viewport.bottom;
            });
        };
        let previous = performance.now();
        for (let step = 1; step <= 48; step++) {
            await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
            // This is the content from the frame that was actually painted
            // after the previous scroll assignment.
            if (inspect && step > 1 && loadingInViewport()) paintedLoadingFrames++;
            const now = performance.now();
            frameMs.push(now - previous);
            previous = now;
            // Nested bodies can grow during the sweep. Re-evaluate the end so
            // the whole-note scenario includes the newly measured content.
            const destination = screens === undefined
                ? element.scrollHeight - element.clientHeight
                : Math.min(element.scrollHeight - element.clientHeight, element.clientHeight * screens);
            element.scrollTop = destination * step / 48;
            element.dispatchEvent(new Event('scroll'));
            if (inspect && loadingInViewport()) visibleLoadingFrames++;
            workMs.push(performance.now() - now);
        }
        await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
        if (inspect && loadingInViewport()) paintedLoadingFrames++;
        observer.disconnect();
        return { frameMs, workMs, longTasks, visibleLoadingFrames, paintedLoadingFrames,
            distanceFromBottom: element.scrollHeight - element.clientHeight - element.scrollTop };
    }, { inspect: inspectLoading, screens: distanceScreens });
}

function scrollSummary(sample: Awaited<ReturnType<typeof sampleScroll>>) {
    return { frameMedianMs: percentile(sample.frameMs, .5), frameP95Ms: percentile(sample.frameMs, .95),
        frameMaxMs: percentile(sample.frameMs, 1), probeWorkP95Ms: percentile(sample.workMs, .95),
        longTaskCount: sample.longTasks.length, longTaskMaxMs: percentile(sample.longTasks, 1),
        visibleLoadingFrames: sample.visibleLoadingFrames,
        paintedLoadingFrames: sample.paintedLoadingFrames,
        distanceFromBottomPx: Math.round(sample.distanceFromBottom) };
}

test('@stress measures cold loading, visible rendering, scrolling, and nested navigation', async ({ page }, testInfo) => {
    test.setTimeout(240_000);
    const ids = await seed(page);
    const errors: string[] = [];
    page.on('pageerror', error => errors.push(error.message));
    page.on('crash', () => errors.push('Renderer crashed'));
    const loadStart = Date.now();
    await page.goto('/');
    await expect(page.getByLabel('In-memory test mode')).toBeVisible();
    const shellMs = Date.now() - loadStart;

    const openStart = await page.evaluate(() => performance.now());
    const panel = await openBySearch(page, 'test:performance/long-note');
    await expect(panel.locator('.cm-content').first()).toContainText('Long mixed note');
    const firstContentMs = Math.round((await afterPaint(page)) - openStart);
    await expect(panel.locator('.katex').first()).toBeVisible();
    const firstMathMs = Math.round((await afterPaint(page)) - openStart);

    const stopProfile = await startCpuProfile(page, testInfo, 'whole-note-scroll');
    const scroll = await sampleScroll(panel, true);
    await stopProfile();
    await panel.evaluate(element => { element.scrollTop = element.scrollHeight; element.dispatchEvent(new Event('scroll')); });
    await expect(panel.getByText('End of performance fixture.')).toBeVisible({ timeout: 30_000 });
    const proofHost = page.getByTestId(`embedded-editor-host-${ids.get('test:performance/proof')}`).last();
    await expect(proofHost).toBeVisible();
    await proofHost.evaluate(element => element.scrollIntoView({ block: 'end' }));
    const diagramStart = await page.evaluate(() => performance.now());
    await expect(proofHost.locator('.cm-tikzcd-image').first()).toBeVisible({ timeout: 45_000 });
    const diagramReadyMs = Math.round((await afterPaint(page)) - diagramStart);
    const enterStart = await page.evaluate(() => performance.now());
    await proofHost.locator('.cm-content').first().click();
    await expect(proofHost).toHaveAttribute('data-editor-activated', 'true');
    const enterNestedMs = Math.round((await afterPaint(page)) - enterStart);

    expect(errors).toEqual([]);
    const comparisons: Record<string, ReturnType<typeof scrollSummary>> = { mixed: scrollSummary(scroll) };
    for (const kind of ['closed', 'math', 'plain'] as const) {
        const other = await openBySearch(page, `test:performance/${kind}-note`);
        await expect(other.locator('.cm-content').first()).toBeVisible();
        comparisons[kind] = scrollSummary(await sampleScroll(other));
    }
    const metrics = { scale, kind: 'scroll-comparison', shellMs, firstContentMs, firstMathMs,
        scroll: comparisons, diagramReadyMs, enterNestedMs };
    await testInfo.attach('performance-metrics', { body: JSON.stringify(metrics, null, 2), contentType: 'application/json' });
    console.log(`Performance mixed: ${JSON.stringify(metrics)}`);
});

test('@stress compares repeated and distinct expanded proof bodies', async ({ page, browser }, testInfo) => {
    test.setTimeout(300_000);
    await seed(page);
    const fixture = performanceFixture(scale);
    const repeatedRoot = fixture.find(block => block.label === 'test:performance/long-note')!;
    const distinctRoot = fixture.find(block => block.label === 'test:performance/unique-note')!;
    const referenceCount = (repeatedRoot.content.match(/\/proof∨\]\]/g) || []).length;
    const proofLengths = fixture.filter(block => block.label.startsWith('test:performance/proof-'))
        .map(block => block.content.length);
    expect(proofLengths).toHaveLength(referenceCount);
    expect(new Set(proofLengths).size).toBe(1);
    const repeatedProof = fixture.find(block => block.label === 'test:performance/proof')!;
    expect(proofLengths[0]).toBe(repeatedProof.content.length);
    const mathDelimiterCount = (repeatedProof.content.match(/\$/g) || []).length;
    for (const proof of fixture.filter(block => block.label.startsWith('test:performance/proof-')))
        expect((proof.content.match(/\$/g) || []).length).toBe(mathDelimiterCount);

    const runs: Record<'repeated' | 'distinct', (ReturnType<typeof scrollSummary> & { openMathMs: number })[]> = {
        repeated: [], distinct: []
    };
    const baseURL = testInfo.project.use.baseURL as string;
    for (let round = 0; round < 3; round++) {
        const order = round % 2 ? ['distinct', 'repeated'] as const : ['repeated', 'distinct'] as const;
        for (const kind of order) {
            const context = await browser.newContext({ baseURL, serviceWorkers: 'block' });
            try {
                const runPage = await context.newPage();
                await runPage.goto('/');
                const openStart = await runPage.evaluate(() => performance.now());
                const panel = await openBySearch(runPage,
                    kind === 'repeated' ? repeatedRoot.label : distinctRoot.label);
                await expect(panel.locator('.cm-content').first()).toBeVisible();
                await expect(panel.locator('.katex').first()).toBeVisible();
                const openMathMs = Math.round((await afterPaint(runPage)) - openStart);
                runs[kind].push({ openMathMs, ...scrollSummary(await sampleScroll(panel, true)) });
            } finally {
                await context.close();
            }
        }
    }
    const median = (kind: 'repeated' | 'distinct', metric: keyof (ReturnType<typeof scrollSummary> & { openMathMs: number })) =>
        percentile(runs[kind].map(run => run[metric]), .5);
    const metrics = { scale, kind: 'repeated-vs-distinct', referenceCount,
        rootChars: { repeated: repeatedRoot.content.length, distinct: distinctRoot.content.length },
        proofChars: proofLengths[0], runs,
        medianOpenMathMs: { repeated: median('repeated', 'openMathMs'), distinct: median('distinct', 'openMathMs') },
        medianP95Ms: { repeated: median('repeated', 'frameP95Ms'), distinct: median('distinct', 'frameP95Ms') },
        medianLongTaskCount: { repeated: median('repeated', 'longTaskCount'), distinct: median('distinct', 'longTaskCount') },
        medianDistanceFromBottomPx: { repeated: median('repeated', 'distanceFromBottomPx'), distinct: median('distinct', 'distanceFromBottomPx') } };
    await testInfo.attach('performance-metrics', { body: JSON.stringify(metrics, null, 2), contentType: 'application/json' });
    console.log(`Performance repeated vs distinct: ${JSON.stringify(metrics)}`);
});

test('@stress measures a five-screen reading scroll in a distinct-embed note', async ({ page }, testInfo) => {
    test.setTimeout(120_000);
    await seed(page);
    await page.goto('/');
    const panel = await openBySearch(page, 'test:performance/unique-note');
    await expect(panel.locator('.katex').first()).toBeVisible();
    const stopProfile = await startCpuProfile(page, testInfo, 'reading-scroll');
    const metrics = { scale, kind: 'reading-scroll', screens: 5, ...scrollSummary(await sampleScroll(panel, true, 5)) };
    await stopProfile();
    await testInfo.attach('performance-metrics', { body: JSON.stringify(metrics, null, 2), contentType: 'application/json' });
    console.log(`Performance reading scroll: ${JSON.stringify(metrics)}`);
});

test('@stress bounds eager loads in a branching embedded note', async ({ page }) => {
    test.setTimeout(120_000);
    expect((await page.request.post('/api/test/reset')).ok()).toBe(true);
    const childIds = new Set<string>();
    const spacer = Array.from({ length: 200 }, (_, index) => `Spacer line ${index} keeps nested children beyond the reading viewport.`).join('\n');
    const create = async (title: string, label: string, content: string, child = true) => {
        const response = await page.request.post('/api/blocks', { data: { title, label, content } });
        expect(response.ok()).toBe(true);
        const block = await response.json();
        if (child) childIds.add(block.id);
        return block.id as string;
    };
    for (let branch = 0; branch < 3; branch++) {
        for (let middle = 0; middle < 3; middle++) {
            for (let leaf = 0; leaf < 3; leaf++) {
                await create(`Branch leaf ${branch}-${middle}-${leaf}`, `test:branch/leaf-${branch}-${middle}-${leaf}`, `# Leaf ${branch}-${middle}-${leaf}\nA final statement.`);
            }
            await create(`Branch middle ${branch}-${middle}`, `test:branch/middle-${branch}-${middle}`,
                `# Middle ${branch}-${middle}\n${spacer}\n${Array.from({ length: 3 }, (_, leaf) => `[[test:branch/leaf-${branch}-${middle}-${leaf}∨]]`).join('\n')}`);
        }
        await create(`Branch section ${branch}`, `test:branch/section-${branch}`,
            `# Branch ${branch}\n${spacer}\n${Array.from({ length: 3 }, (_, middle) => `[[test:branch/middle-${branch}-${middle}∨]]`).join('\n')}`);
    }
    await create('Branch root', 'test:branch/root',
        `# Branch root\nOpening math $x^2+y^2=z^2$.\n${Array.from({ length: 3 }, (_, branch) => `[[test:branch/section-${branch}∨]]`).join('\n')}`, false);
    const loadedChildren = new Set<string>();
    page.on('request', request => {
        if (request.method() !== 'GET') return;
        const id = request.url().match(/\/api\/blocks\/([^/?]+)$/)?.[1];
        if (id && childIds.has(id)) loadedChildren.add(id);
    });
    await page.goto('/');
    const panel = await openBySearch(page, 'test:branch/root');
    await expect(panel.locator('.katex').first()).toBeVisible();
    await page.waitForTimeout(1500);
    expect(loadedChildren.size).toBeGreaterThan(3);
    expect(loadedChildren.size).toBeLessThanOrEqual(15);
    await expect.poll(() => loadedChildren.size, { timeout: 15_000 }).toBe(childIds.size);
    expect(await panel.locator(".cm-content").count()).toBeLessThan(childIds.size);
});

test('@stress closing an outline cancels stale source traversal after reopening', async ({ page }) => {
    test.setTimeout(120_000);
    expect((await page.request.post('/api/test/reset')).ok()).toBe(true);
    const create = async (title: string, label: string, content: string) => {
        const response = await page.request.post('/api/blocks', { data: { title, label, content } });
        expect(response.ok()).toBe(true);
        return response.json();
    };
    const leaf = await create('Queue leaf', 'test:queue/leaf', '# Leaf only in stale source');
    for (let index = 0; index < 5; index++) {
        await create(`Queue eager ${index}`, `test:queue/eager-${index}`, `# Eager ${index}`);
    }
    const target = await create('Queue target', 'test:queue/target', `# Target source\n[[${leaf.label}∨]]`);
    const firstFive = Array.from({ length: 5 }, (_, index) => `[[test:queue/eager-${index}∨]]`).join('\n');
    const spacer = Array.from({ length: 240 }, (_, index) => `Spacer line ${index}`).join('\n');
    const currentRoot = `# Queue root\n${firstFive}\n${spacer}\n[[${target.label}∨]]`;
    await create('Queue root', 'test:queue/root', currentRoot);

    let signalStarted!: () => void;
    let releaseOld!: () => void;
    const oldRequestStarted = new Promise<void>(resolve => { signalStarted = resolve; });
    const holdOldResponse = new Promise<void>(resolve => { releaseOld = resolve; });
    let holdFirst = true;
    await page.route(`**/api/blocks/${target.id}`, async route => {
        if (route.request().method() !== 'GET' || !holdFirst) return route.continue();
        holdFirst = false;
        const response = await route.fetch();
        signalStarted();
        await holdOldResponse;
        await route.fulfill({ response });
    });
    let staleLeafRequests = 0;
    page.on('request', request => {
        if (request.method() === 'GET' && request.url().endsWith(`/api/blocks/${leaf.id}`)) staleLeafRequests++;
    });

    await page.goto('/');
    const panel = await openBySearch(page, 'test:queue/root');
    const rootEditor = panel.locator('.cm-content').first();
    await expect(rootEditor).toBeVisible();
    await page.getByRole('button', { name: 'Open content outline' }).click();
    await oldRequestStarted;
    await page.getByRole('button', { name: 'Close content outline' }).click();
    await rootEditor.fill(`# Root revised\n${firstFive}\n${spacer}`);
    await page.getByRole('button', { name: 'Open content outline' }).click();
    const outline = page.getByRole('tree', { name: 'Sections in reading order' });
    await expect(outline.getByRole('button', { name: 'Queue target' })).toHaveCount(0);
    releaseOld();
    await page.waitForTimeout(500);
    expect(staleLeafRequests).toBe(0);
});

test('@stress hydrates the final distinct proof and its children after a direct jump', async ({ page }) => {
    test.setTimeout(120_000);
    const ids = await seed(page);
    const finalProof = performanceFixture(scale).filter(block => block.label.startsWith('test:performance/proof-')).at(-1)!;
    await page.goto('/');
    const panel = await openBySearch(page, 'test:performance/unique-note');
    await expect(panel.locator('.cm-content').first()).toContainText('Long mixed note');
    const host = page.getByTestId(`embedded-editor-host-${ids.get(finalProof.label)}`);
    // Heights are refined after the first jump; keep the destination anchored
    // while the final occurrence and its open descendants hydrate.
    await expect.poll(async () => {
        await panel.evaluate(element => {
            element.scrollTop = element.scrollHeight;
            element.dispatchEvent(new Event('scroll'));
        });
        return {
            proofEnd: (await host.getByText('End of nested proof.').count()) > 0,
            leaf: (await host.getByText('A useful bound is', { exact: false }).count()) > 0,
            diagram: (await host.locator('.cm-tikzcd-image').count()) > 0,
            rootEnd: (await panel.getByText('End of performance fixture.').count()) > 0
        };
    }, { timeout: 30_000 }).toEqual({ proofEnd: true, leaf: true, diagram: true, rootEnd: true });
    await expect(host).toBeVisible();
    await expect(host.locator('.cm-tikzcd-image')).toBeVisible({ timeout: 45_000 });
    await expect(panel.getByText('End of performance fixture.')).toBeVisible();
});

test('@stress measures outline and open-tabs find readiness for distinct embeds', async ({ page }, testInfo) => {
    test.setTimeout(120_000);
    const uniqueSource = performanceFixture(scale).find(block => block.label === 'test:performance/unique-note')?.content || '';
    const proofCount = (uniqueSource.match(/\/proof-\d+∨/g) || []).length;
    await seed(page);
    await page.goto('/');
    const panel = await openBySearch(page, 'test:performance/unique-note');
    await expect(panel.locator('.katex').first()).toBeVisible();
    const outlineStart = await page.evaluate(() => performance.now());
    await page.getByRole('button', { name: 'Open content outline' }).click();
    const outline = page.getByRole('tree', { name: 'Sections in reading order' });
    await expect.poll(() => outline.getByRole('treeitem').count(), { timeout: 30_000 }).toBeGreaterThanOrEqual(6);
    const outlineFirstLayerMs = Math.round((await afterPaint(page)) - outlineStart);
    // Inline titles are hidden by the default filter; their proof headings
    // remain visible beneath the root and section headings.
    await expect.poll(() => outline.getByRole('treeitem').count(), { timeout: 30_000 }).toBeGreaterThanOrEqual(1 + 5 * scale + proofCount);
    const outlineReadyMs = Math.round((await afterPaint(page)) - outlineStart);
    const outlineItems = await outline.getByRole('treeitem').count();
    await page.keyboard.press('ControlOrMeta+f');
    const find = page.getByTestId('content-find-panel');
    await find.getByLabel('Search scope').selectOption('tabs');
    const findStart = await page.evaluate(() => performance.now());
    await find.getByLabel('Find in content').fill('End of nested proof.');
    await expect(find).toContainText(`0/${proofCount}`, { timeout: 30_000 });
    const findReadyMs = Math.round((await afterPaint(page)) - findStart);
    const metrics = { scale, kind: 'outline-find', outlineFirstLayerMs, outlineReadyMs, outlineItems, findReadyMs };
    await testInfo.attach('performance-metrics', { body: JSON.stringify(metrics, null, 2), contentType: 'application/json' });
    console.log(`Performance outline/find: ${JSON.stringify(metrics)}`);
});

test('@stress separates math edit paint from durable save and tab navigation', async ({ page }, testInfo) => {
    test.setTimeout(180_000);
    const ids = await seed(page);
    await page.goto('/');
    const panel = await openBySearch(page, 'test:performance/math-note');
    const editor = panel.locator('.cm-content').first();
    await expect(editor).toBeVisible();
    await editor.focus();
    await page.keyboard.press('ControlOrMeta+End');
    const stopProfile = await startCpuProfile(page, testInfo, 'math-edit-save');
    const addition = '\nBenchmark edit: $q^2+r^2=s^2$.';
    const editStart = await page.evaluate(() => performance.now());
    await page.keyboard.type(addition);
    await expect(editor).toContainText('Benchmark edit:');
    const bulkTypePaintMs = Math.round((await afterPaint(page)) - editStart);
    await page.evaluate(() => window.addEventListener('keydown', () => {
        (window as any).__performanceKeyAt = performance.now();
    }, { once: true, capture: true }));
    await page.keyboard.type('!');
    const singleKeyPaintMs = Math.round((await afterPaint(page)) -
        await page.evaluate(() => (window as any).__performanceKeyAt as number));
    const saveStart = Date.now();
    await editor.blur();
    await expect.poll(async () => {
        const response = await page.request.get(`/api/blocks/${ids.get('test:performance/math-note')}`);
        return response.ok() && ((await response.json()).content as string).endsWith(`${addition}!`);
    }, { timeout: 45_000 }).toBe(true);
    const saveMs = Date.now() - saveStart;
    await stopProfile();
    const switchStart = await page.evaluate(() => performance.now());
    const plainPanel = await openBySearch(page, 'test:performance/plain-note');
    await expect(plainPanel.locator('.cm-content').first()).toContainText('Line 0:');
    const switchTabMs = Math.round((await afterPaint(page)) - switchStart);
    const metrics = { scale, kind: 'math-edit', bytes: performanceFixture(scale).find(block => block.label === 'test:performance/math-note')!.content.length,
        bulkTypePaintMs, singleKeyPaintMs, saveMs, switchTabMs };
    await testInfo.attach('performance-metrics', { body: JSON.stringify(metrics, null, 2), contentType: 'application/json' });
    console.log(`Performance math edit: ${JSON.stringify(metrics)}`);
});
