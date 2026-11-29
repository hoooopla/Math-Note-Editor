import { expect, test, type Page } from 'playwright/test';

test.beforeEach(async ({ request }) => { expect((await request.post('/api/test/reset')).ok()).toBe(true); });
async function prepare(page: Page, source: string) {
    await page.goto('/');
    const editor = page.locator('[role="tabpanel"][aria-hidden="false"] .cm-content').first();
    await editor.fill(source);
    await page.getByRole('button', { name: 'Open settings', exact: true }).click();
    await page.keyboard.press('Escape');
    const trigger = page.locator('.cm-math-explanation-trigger').first();
    await expect(trigger).toBeVisible();
    return { editor, trigger };
}
for (const display of [false, true]) test(`keyboard opens ${display ? 'display' : 'inline'} explanation and Tab follows logical note order`, async ({ page }) => {
    const source = display ? String.raw`\[a\tooltip{=}{Because $x^2$ holds.}b\]
Next $c\tooltip{+}{Another reason.}d$.` : String.raw`Before $a\tooltip{=}{Because $x^2$ holds.}b$ then $c\tooltip{+}{Another reason.}d$ after.`;
    const { trigger } = await prepare(page, source);
    const next = page.locator('.cm-math-explanation-trigger').nth(1);
    await expect(trigger).toHaveAttribute('aria-haspopup', 'dialog');
    await expect(trigger).toHaveAttribute('aria-expanded', 'false');
    await trigger.focus(); await trigger.press('Enter');
    const card = page.getByRole('dialog', { name: 'Explanation for =' });
    await expect(card).toBeFocused();
    await expect(card).toHaveAttribute('aria-modal', 'false');
    expect(await trigger.getAttribute('aria-controls')).toBe(await card.getAttribute('id'));
    await expect(trigger).toHaveAttribute('aria-expanded', 'true');
    await expect(trigger).not.toHaveAttribute('aria-busy', 'true');
    await page.keyboard.press('Tab');
    await expect(card.getByRole('button', { name: 'Open explanation in tab' })).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(card.getByRole('button', { name: 'Close explanation' })).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(next).toBeFocused();
    await expect(card).toBeVisible();
    await page.keyboard.press('Shift+Tab');
    await expect(card.getByRole('button', { name: 'Close explanation' })).toBeFocused();
    await page.keyboard.press('Shift+Tab'); await page.keyboard.press('Shift+Tab');
    await expect(trigger).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(card).toHaveCount(0);
    await expect(trigger).toBeFocused();
    await expect(trigger).toHaveAttribute('aria-expanded', 'false');
    await expect(trigger).not.toHaveAttribute('aria-controls');
});

test('nested explanations and embedded lemmas support keyboard activation and innermost Escape', async ({ page, request }) => {
    await request.post('/api/blocks', { data: { title: 'Keyboard lemma', label: 'keyboard:lemma', content: 'Read-only lemma $x^2$.' } });
    const { trigger } = await prepare(page, String.raw`Before $a\tooltip{=}{Outer $b\tooltip{+}{Inner [[keyboard:lemma]].}c$ explanation.}d$ after.`);
    await trigger.focus(); await trigger.press('Space');
    const cards = page.locator('.math-explanation-popover');
    await expect(cards.first()).toBeFocused();
    await page.keyboard.press('Tab'); await page.keyboard.press('Tab'); await page.keyboard.press('Tab');
    const innerTrigger = cards.first().locator('.cm-math-explanation-trigger');
    await expect(innerTrigger).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(cards).toHaveCount(2);
    await expect(cards.last()).toBeFocused();
    await page.keyboard.press('Tab'); await page.keyboard.press('Tab'); await page.keyboard.press('Tab');
    const lemma = cards.last().getByRole('button', { name: 'Keyboard lemma', exact: true });
    await expect(lemma).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(cards.last()).toContainText('Read-only lemma');
    await expect(cards.last().locator('.cm-content').first()).toHaveAttribute('contenteditable', 'false');
    await page.keyboard.press('Escape');
    await expect(cards).toHaveCount(1); await expect(innerTrigger).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(cards).toHaveCount(0); await expect(trigger).toBeFocused();
});

test('pointer opening preserves focus and outside clicks keep their destination', async ({ page }) => {
    const { trigger } = await prepare(page, String.raw`Before $a\tooltip{=}{Pointer explanation.}b$ after.`);
    const settings = page.getByRole('button', { name: 'Open settings', exact: true });
    await settings.focus(); await trigger.click();
    await expect(page.locator('.math-explanation-popover')).toBeVisible();
    await expect(settings).toBeFocused();
    const search = page.getByRole('button', { name: 'Search', exact: true });
    await search.click();
    await expect(page.locator('.math-explanation-popover')).toHaveCount(0);
    await expect(page.getByPlaceholder('Search blocks or create new...')).toBeFocused();
});

test('Open in tab focuses the read-only explanation panel', async ({ page }) => {
    const { trigger } = await prepare(page, String.raw`Before $a\tooltip{=}{Tab explanation $x^2$.}b$ after.`);
    await trigger.focus(); await trigger.press('Enter');
    await expect(page.locator('.math-explanation-popover')).toBeFocused();
    await page.keyboard.press('Tab'); await page.keyboard.press('Enter');
    const panel = page.locator('[id^="explanation-tab-panel-"][aria-hidden="false"]');
    await expect(panel).toBeFocused();
    await expect(panel).toContainText('Tab explanation');
    await expect(panel.locator('.cm-content')).toHaveAttribute('contenteditable', 'false');
    await expect(page.locator('.math-explanation-popover')).toHaveCount(0);
});

test('removed symbols close their explanation and restore surviving editor focus', async ({ page }) => {
    const { editor, trigger } = await prepare(page, String.raw`Before $a\tooltip{=}{Temporary explanation.}b$ after.`);
    await trigger.focus(); await trigger.press('Enter');
    await expect(page.locator('.math-explanation-popover')).toBeFocused();
    // Change the source through the actual store, as an external refresh would.
    await page.evaluate(async () => {
        const modulePath = '/src/store/index.ts';
        const { useStore } = await import(/* @vite-ignore */ modulePath);
        useStore.getState().updateBlock(useStore.getState().activeTab!, { content: 'The symbol was removed.' });
    });
    await expect(page.locator('.math-explanation-popover')).toHaveCount(0);
    await expect(editor).toBeFocused();
    await expect(editor).toContainText('The symbol was removed.');
});

test('editor Enter, Tab and Escape retain editing behavior while an explanation is open', async ({ page }) => {
    const { editor, trigger } = await prepare(page, String.raw`Before $a\tooltip{=}{Reading explanation.}b$ after.
Edit here.`);
    await trigger.focus(); await trigger.press('Enter');
    await expect(page.locator('.math-explanation-popover')).toBeFocused();
    await editor.focus(); await page.keyboard.press('ControlOrMeta+End');
    await page.keyboard.press('Enter'); await page.keyboard.insertText('Typed text');
    await expect(editor).toContainText('Typed text');
    await expect(editor).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(page.locator('.math-explanation-popover')).toBeVisible();
    await expect(editor).toBeFocused();
    // Ordinary prose Tab leaves CodeMirror; indentation is specific to math.
    await page.keyboard.press('Tab');
    await expect(editor).not.toBeFocused();
    await editor.focus();
    await page.keyboard.press('ControlOrMeta+z');
    await expect(editor).not.toContainText('Typed text');
    await page.keyboard.press('ControlOrMeta+Shift+z');
    await expect(editor).toContainText('Typed text');
    await expect(editor).toBeFocused();
});

test('Escape cancels an explanation before its lazy module loads', async ({ page }) => {
    let release!: () => void;
    const waiting = new Promise<void>(resolve => { release = resolve; });
    await page.route('**/src/components/MathExplanationPopover.tsx*', async route => { await waiting; await route.continue(); });
    try {
        const { trigger } = await prepare(page, String.raw`Before $a\tooltip{=}{Delayed explanation.}b$ after.`);
        await trigger.focus(); await trigger.press('Enter');
        await expect(trigger).toHaveAttribute('aria-busy', 'true');
        await page.keyboard.press('Escape');
        await expect(trigger).toHaveAttribute('aria-expanded', 'false');
        release();
        await page.getByRole('button', { name: 'Search', exact: true }).focus();
        await expect(page.locator('.math-explanation-popover')).toHaveCount(0);
    } finally { release(); }
});

test('a delayed explanation never steals focus after the user moves elsewhere', async ({ page }) => {
    let release!: () => void;
    const waiting = new Promise<void>(resolve => { release = resolve; });
    await page.route('**/src/components/MathExplanationPopover.tsx*', async route => { await waiting; await route.continue(); });
    try {
        const { trigger } = await prepare(page, String.raw`Before $a\tooltip{=}{Delayed explanation.}b$ after.`);
        await trigger.focus(); await trigger.press('Enter');
        await expect(trigger).toHaveAttribute('aria-busy', 'true');
        const search = page.getByRole('button', { name: 'Search', exact: true });
        await search.focus(); release();
        await expect(page.locator('.math-explanation-popover')).toBeVisible();
        await expect(search).toBeFocused();
    } finally { release(); }
});

test('keyboard reading scrolls a long explanation without scrolling the note', async ({ page }) => {
    const content = Array.from({ length: 90 }, (_, i) => `Explanation line ${i}.`).join('\n');
    const { trigger } = await prepare(page, 'Before\n\\[a\\tooltip{=}{' + content + '}b\\]\nAfter.');
    const panel = page.locator('[role="tabpanel"][aria-hidden="false"]');
    const before = await panel.evaluate(element => element.scrollTop);
    await trigger.focus(); await trigger.press('Enter');
    const card = page.locator('.math-explanation-popover');
    await expect(card).toBeFocused();
    const body = card.locator('.math-explanation-body');
    await page.keyboard.press('PageDown');
    await expect.poll(() => body.evaluate(element => element.scrollTop)).toBeGreaterThan(0);
    await page.keyboard.press('Home');
    await expect.poll(() => body.evaluate(element => element.scrollTop)).toBe(0);
    expect(await panel.evaluate(element => element.scrollTop)).toBe(before);
    await expect(card).toBeFocused();
});

test('removing an outer symbol closes nested explanations and restores the root editor', async ({ page }) => {
    const { editor, trigger } = await prepare(page, String.raw`Before $a\tooltip{=}{Outer $b\tooltip{+}{Inner reason.}c$.}d$ after.`);
    await trigger.focus(); await trigger.press('Enter');
    const cards = page.locator('.math-explanation-popover');
    await expect(cards.first()).toBeFocused();
    const inner = cards.first().locator('.cm-math-explanation-trigger');
    await inner.focus(); await inner.press('Enter');
    await expect(cards).toHaveCount(2); await expect(cards.last()).toBeFocused();
    await page.evaluate(async () => {
        const modulePath = '/src/store/index.ts';
        const { useStore } = await import(/* @vite-ignore */ modulePath);
        useStore.getState().updateBlock(useStore.getState().activeTab!, { content: 'Both explanations removed.' });
    });
    await expect(cards).toHaveCount(0); await expect(editor).toBeFocused();
});

test('assistive activation through a synthesized click enters explanation reading focus', async ({ page }) => {
    const { trigger } = await prepare(page, String.raw`Before $a\tooltip{=}{Accessible activation.}b$ after.`);
    await trigger.evaluate((element: HTMLElement) => element.click());
    await expect(page.getByRole('dialog', { name: 'Explanation for =' })).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(trigger).toBeFocused();
});
