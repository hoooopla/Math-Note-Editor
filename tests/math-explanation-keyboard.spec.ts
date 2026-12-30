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
    await expect(card.getByRole('button', { name: 'Edit explanation' })).toBeFocused();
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
    await page.keyboard.press('Shift+Tab');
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
    for (let i = 0; i < 4; i++) await page.keyboard.press('Tab');
    const innerTrigger = cards.first().locator('.cm-math-explanation-trigger');
    await expect(innerTrigger).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(cards).toHaveCount(2);
    await expect(cards.last()).toBeFocused();
    for (let i = 0; i < 4; i++) await page.keyboard.press('Tab');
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
    await page.keyboard.press('Tab'); await page.keyboard.press('Tab'); await page.keyboard.press('Enter');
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
    // Escape then Tab must still leave the editor immediately after typing.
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

for (const formula of ['Before \\tooltip{term}{Old} after', '$a \\tooltip{=}{Old} b$', '\\[a \\tooltip{=}{Old} b\\]']) {
    test('pencil edits and undoes ' + formula, async ({ page }) => {
        const { editor, trigger } = await prepare(page, formula);
        await trigger.click();
        const card = page.locator('.math-explanation-popover');
        await card.getByLabel('Edit explanation').click();
        const draft = card.locator('.cm-content');
        await draft.fill('New $x$');

        const read = () => editor.evaluate(el => (el as any).cmTile.view.state.doc.toString());
        await expect.poll(read).toBe(formula.replace('Old', 'New $x$'));
        await expect(card).toContainText('New');
        await card.getByLabel('Close explanation').click();
        await page.keyboard.press('ControlOrMeta+z');
        await expect.poll(read).toBe(formula);
    });
}
test('nested pencil targets the chosen occurrence, validates and cancels', async ({ page }) => {
    const source = String.raw`A \tooltip{outer}{One \tooltip{x}{same} two \tooltip{x}{same}}.`;
    const { editor, trigger } = await prepare(page, source);
    await trigger.click();
    const cards = page.locator('.math-explanation-popover');
    await cards.first().locator('.cm-text-explanation').last().click();
    const card = cards.nth(1);
    await card.getByLabel('Edit explanation').click();
    await card.locator('.cm-content').fill('broken}');
    await expect(card.getByRole('alert')).toBeVisible();
    expect(await editor.evaluate(el => (el as any).cmTile.view.state.doc.toString())).toBe(source);
    page.once('dialog', dialog => dialog.dismiss());
    await page.keyboard.press('Escape');
    await expect(card).toContainText('broken}');
    await card.locator('.cm-content').fill('changed');
    await expect.poll(() => editor.evaluate(el => (el as any).cmTile.view.state.doc.toString())).toBe(source.replace('same}}', 'changed}}'));
});

test('locked notes keep explanations read-only', async ({ page }) => {
    const { trigger } = await prepare(page, String.raw`Before \tooltip{term}{Original} after`);
    await page.getByTitle('Lock for view-only').click();
    await trigger.click();
    await expect(page.locator('.math-explanation-popover')).toContainText('Original');
    await expect(page.getByLabel('Edit explanation')).toHaveCount(0);
});

test('discard confirmation and conflicting external edits preserve the draft', async ({ page }) => {
    const { trigger } = await prepare(page, String.raw`Before \tooltip{term}{Original} after`);
    await trigger.click();
    await page.getByLabel('Edit explanation').click();
    const draft = page.locator('[data-explanation-draft] .cm-content');
    await draft.fill('unsaved}');
    page.once('dialog', dialog => dialog.dismiss());
    await page.getByRole('button', { name: 'Open settings' }).click();
    await expect(draft).toContainText('unsaved');
    await page.evaluate(async () => {
        const path = '/src/store/index.ts';
        const { useStore } = await import(/* @vite-ignore */ path);
        const store = useStore.getState();
        store.updateBlock(store.activeTab, { content: 'New external text' });
    });
    await draft.fill('unsaved');
    await expect(page.getByRole('alert')).toContainText('note changed');
    page.once('dialog', dialog => dialog.accept());
    await expect(draft).toContainText('unsaved');
    await page.keyboard.press('Escape');
    await expect(page.locator('.math-explanation-popover')).toHaveCount(0);
});

test('prose command and braces use math syntax colors inside the source', async ({ page }) => {
    const { editor } = await prepare(page, String.raw`A \tooltip{term}{reason}`);
    await editor.focus();
    await page.keyboard.press('ControlOrMeta+End');
    await page.keyboard.press('ArrowLeft');
    await expect(editor.locator('.cm-math-command')).toHaveText('\\tooltip');
    await expect(editor.locator('.cm-math-brace')).toHaveCount(4);
});

for (const kind of ['text', 'math']) test('pencil keeps mouse caret and typing in ' + kind, async ({ page }) => {
    const { trigger, editor } = await prepare(page, kind === 'math' ? String.raw`$a \tooltip{=}{Every open cover has a finite subcover.} b$` : String.raw`Click \tooltip{compact}{Every open cover has a finite subcover.} here.`);
    await trigger.click();
    await page.getByLabel('Edit explanation').click();
    const draft = page.locator('[data-explanation-draft] .cm-content');
    await draft.click({ position: { x: 36, y: 10 } });
    await expect(draft).toBeFocused();
    const pos = await draft.evaluate(el => (el as any).cmTile.view.state.selection.main.head);
    expect(pos).toBeGreaterThan(0);
    expect(pos).toBeLessThan(10);
    await page.keyboard.type('XYZ');
    await expect(draft).toContainText('XYZ');
    await page.getByLabel('Close explanation').click();
    await expect.poll(() => editor.evaluate(el => (el as any).cmTile.view.state.doc.toString())).toContain('XYZ');
});

test('popup saves parent and embedded note independently before close', async ({ page, request }) => {
    const child = await (await request.post('/api/blocks', { data: { title: 'Child', label: 'test:child', content: 'Child original' } })).json();
    const { trigger, editor } = await prepare(page, String.raw`A \tooltip{term}{Before [[test:child∨]] after}.`);
    const parent = await editor.evaluate(el => el.closest('[data-source-id]')!.getAttribute('data-source-id'));
    const read = async (id: string) => (await (await request.get('/api/blocks/' + id)).json()).content;
    await trigger.click();
    await page.getByLabel('Edit explanation').click();
    const body = page.locator('[data-explanation-draft]');
    const draft = body.locator('.cm-content').first();
    await draft.press('ControlOrMeta+Home');
    await page.keyboard.type('Added ');
    await expect.poll(() => read(parent!)).toContain('Added Before');
    const embedded = body.locator('.embedded-editor-live .cm-content').first();
    await embedded.click();
    await embedded.press('ControlOrMeta+End');
    await page.keyboard.type(' updated');
    await page.getByLabel('Close explanation').click();
    await expect.poll(() => read(child.id)).toBe('Child original updated');
    await expect.poll(() => read(parent!)).toContain('Added Before');
    await page.keyboard.press('ControlOrMeta+z');
    await expect.poll(() => read(child.id)).toBe('Child original');
});

test('invalid braces pause math autosave until repaired', async ({ page, request }) => {
    const { trigger, editor } = await prepare(page, String.raw`$a \tooltip{=}{Original} b$`);
    const id = await editor.evaluate(el => el.closest('[data-source-id]')!.getAttribute('data-source-id'));
    const read = async () => (await (await request.get('/api/blocks/' + id)).json()).content;
    await trigger.click();
    await page.getByLabel('Edit explanation').click();
    const draft = page.locator('[data-explanation-draft] .cm-content');
    await draft.fill('Valid');
    await expect.poll(read).toContain('{Valid}');
    await draft.fill('Valid {');
    await expect(page.getByRole('alert')).toContainText('Saving paused');
    await expect(editor).not.toContainText('Valid {');
    expect(await read()).toContain('{Valid}');
    await draft.fill('Valid {again}');
    await expect.poll(read).toContain('{Valid {again}}');
    await expect(page.getByRole('alert')).toHaveCount(0);
    await page.keyboard.press('Escape');
    await expect(draft).toHaveCount(0);
});

test('empty prose tooltip stays highlighted on blur and becomes clickable when filled', async ({ page }) => {
    const { editor } = await prepare(page, 'A \\tooltip{term}{reason} and \\tooltip{}{}');
    await expect(editor.locator('.cm-math-command')).toHaveText('\\tooltip');
    await expect(editor.locator('.cm-math-brace')).toHaveCount(4);
    await expect(editor.locator('.cm-math-explanation-trigger')).toHaveCount(1);
    await editor.fill('A \\tooltip{term}{reason} and \\tooltip{new}{detail}');
    await page.getByRole('button', { name: 'Open settings', exact: true }).click();
    await page.keyboard.press('Escape');
    await expect(editor.locator('.cm-math-explanation-trigger')).toHaveCount(2);
});
