import { devices, expect, test } from 'playwright/test';

const { defaultBrowserType: _browser, ...phone } = devices['iPhone 13'];
for (const mobile of [false, true]) {
    test.describe(mobile ? 'phone parity' : 'desktop parity', () => {
        test.use(mobile ? phone : { viewport: { width: 1280, height: 800 } });
        test('@stress preserves rendered content, explanations, embeds, and metadata editing', async ({ page, request }) => {
            test.skip(!process.env.PERFORMANCE_SNAPSHOT_DIR, 'Provide a shared snapshot directory for before/after comparison.');
            expect((await request.post('/api/test/reset')).ok()).toBe(true);
            const create = async (title: string, label: string, content: string) => {
                const response = await request.post('/api/blocks', { data: { title, label, content } });
                expect(response.ok()).toBe(true);
                return response.json();
            };
            await create('Nested result', 'parity:leaf', 'A nested bound $a^2+b^2=c^2$.');
            await create('A useful $\\leq$ lemma', 'parity:child', '# Lemma\nA finite sum $\\sum_{i=1}^n a_i$.\n[[parity:leaf∨]]');
            const root = await create('Visual and interaction parity', 'parity:root', String.raw`# Setup
Reading **bold**, /underlined/ and $x^2+y^2$ with [[parity:child || Aliased lemma]].
\[a \tooltip{\leq}{By the lemma, $x^2\leq y^2$.} b\]
[[@parity:child∨]]
## Recovery of invalid math
\[x+\unknownParityCommand\]
End of note.`);
            expect((await request.post('/api/workspace/session', { data: {
                openTabs: [root.id], activeTab: root.id, persistForTest: true
            } })).ok()).toBe(true);
            await page.goto('/');
            const panel = page.locator(`#block-tab-panel-${root.id}`);
            await expect(panel.getByText('A nested bound', { exact: false })).toBeVisible();
            await expect(panel.locator('.cm-math-explanation-trigger')).toBeVisible();
            await page.evaluate(() => document.fonts.ready);
            // Two adjacent screenshots can both precede a nested editor's
            // deferred height refinement. Require sustained settled geometry.
            let lastGeometry = '', stableSince = Date.now();
            await expect.poll(async () => {
                const geometry = await panel.locator('.cm-line, .cm-embedded-block-wrapper').evaluateAll(elements => JSON.stringify(elements.map(element => {
                    const rect = element.getBoundingClientRect();
                    return [rect.top, rect.height];
                })));
                if (geometry !== lastGeometry) { lastGeometry = geometry; stableSince = Date.now(); }
                return Date.now() - stableSince;
            }).toBeGreaterThanOrEqual(500);
            await expect(panel).toHaveScreenshot('reading.png', { animations: 'disabled', caret: 'hide', maxDiffPixels: 0 });
            await panel.locator('.cm-math-explanation-trigger').click();
            const popover = page.locator('.math-explanation-popover');
            await expect(popover.locator('.katex')).toBeVisible();
            await expect(popover).toHaveScreenshot('explanation.png', { animations: 'disabled', caret: 'hide', maxDiffPixels: 0 });
            await popover.getByRole('button', { name: 'Close explanation', exact: true }).click();
            if (mobile) await page.getByTestId('mobile-edit-toggle').tap();
            // Double-click remains an existing metadata entry point in both layouts.
            await panel.locator('[data-testid^="block-metadata-header-"]').dblclick();
            await expect(page.getByRole('textbox', { name: 'Block title' })).toBeFocused();
            await expect(panel).toHaveScreenshot('metadata-edit.png', { animations: 'disabled', caret: 'hide', maxDiffPixels: 0 });
            await page.getByRole('button', { name: 'Cancel block metadata editing' }).click();
            const editor = panel.locator('.cm-content').first();
            await editor.focus();
            await page.keyboard.press('ControlOrMeta+Home');
            await page.keyboard.insertText('!');
            await expect(editor).toContainText('!# Setup');
            await editor.blur();
            await expect.poll(async () => (await (await request.get(`/api/blocks/${root.id}`)).json()).content).toContain('!# Setup');
        });
    });
}
