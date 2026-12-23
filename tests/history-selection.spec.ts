import { test, expect, type Page, type Locator, type APIRequestContext } from 'playwright/test';

test.beforeEach(async ({ request }) => { await request.post('/api/test/reset'); });
async function note(request: APIRequestContext, label: string, content: string) {
    return (await request.post('/api/blocks', { data: { title: label, label, content } })).json();
}
async function open(page: Page, label: string) {
    if (!page.url().startsWith('http')) await page.goto('/');
    await page.getByRole('button', { name: 'Search', exact: true }).click();
    const search = page.getByPlaceholder('Search blocks or create new...');
    await search.fill(label); await search.press('Enter');
    const editor = page.locator('[role="tabpanel"][aria-hidden="false"] .cm-editor').first();
    await expect(editor).toBeVisible();
    return editor;
}
async function select(editor: Locator, anchor: number, head = anchor) {
    await editor.evaluate(async (el, range) => {
        const url = '/node_modules/.vite/deps/@codemirror_view.js';
        const { EditorView } = await import(url);
        const view = EditorView.findFromDOM(el);
        view.dispatch({ selection: range }); view.focus();
    }, { anchor, head });
}
async function read(editor: Locator) {
    return editor.evaluate(async el => {
        const url = '/node_modules/.vite/deps/@codemirror_view.js';
        const { EditorView } = await import(url);
        const v = EditorView.findFromDOM(el);
        return v && { text: v.state.doc.toString(), anchor: v.state.selection.main.anchor, head: v.state.selection.main.head, focused: v.hasFocus };
    });
}
async function check(editor: Locator, text: string, anchor: number, head = anchor) {
    await expect.poll(() => read(editor)).toMatchObject({ text, anchor, head, focused: true });
}

test('typing groups restore the original caret on undo and the ending caret on redo', async ({ page, request }) => {
    await note(request, 'selection:typing', 'abc');
    const editor = await open(page, 'selection:typing');
    await select(editor, 3);
    await page.keyboard.type('de');
    await page.keyboard.press('ControlOrMeta+z'); await check(editor, 'abc', 3);
    await page.keyboard.press('ControlOrMeta+Shift+z'); await check(editor, 'abcde', 5);
    await page.keyboard.insertText('!'); await check(editor, 'abcde!', 6);
});

test('backward deletion restores the original caret, while replacement restores selection direction', async ({ page, request }) => {
    await note(request, 'selection:replacement', 'abcdef');
    const editor = await open(page, 'selection:replacement');
    await select(editor, 4); await page.keyboard.press('Backspace');
    await page.keyboard.press('ControlOrMeta+z'); await check(editor, 'abcdef', 4);
    await page.keyboard.press('ControlOrMeta+Shift+z'); await check(editor, 'abcef', 3);
    await page.keyboard.press('ControlOrMeta+z'); await check(editor, 'abcdef', 4);
    await select(editor, 4, 2); await check(editor, 'abcdef', 4, 2);
    await page.keyboard.insertText('X'); await check(editor, 'abXef', 3);
    await page.keyboard.press('ControlOrMeta+z'); await check(editor, 'abcdef', 4, 2);
    await page.keyboard.press('ControlOrMeta+Shift+z'); await check(editor, 'abXef', 3);
});

test('moving away and back separates typing even within the grouping time window', async ({ page, request }) => {
    await note(request, 'selection:groups', 'abcdefghi');
    const editor = await open(page, 'selection:groups');
    await page.clock.setFixedTime(new Date('2026-11-29T00:00:00Z'));
    await select(editor, 2); await page.keyboard.insertText('X');
    await select(editor, 8); await select(editor, 3); await page.keyboard.insertText('Y');
    await page.keyboard.press('ControlOrMeta+z'); await check(editor, 'abXcdefghi', 3);
    await page.keyboard.press('ControlOrMeta+z'); await check(editor, 'abcdefghi', 2);
});

test('undo returns to the edit after the caret moved elsewhere, and toolbar undo also restores focus', async ({ page, request }) => {
    await note(request, 'selection:moved', 'abcdefghi');
    const editor = await open(page, 'selection:moved');
    await select(editor, 3); await page.keyboard.insertText('X'); await select(editor, 9);
    await page.getByRole('button', { name: 'Undo', exact: true }).click(); await check(editor, 'abcdefghi', 3);
    await page.getByRole('button', { name: 'Redo', exact: true }).click(); await check(editor, 'abcXdefghi', 4);
});

test('undo targets the exact repeated embedded occurrence and leaves other copies unfocused', async ({ page, request }) => {
    const child = await note(request, 'selection:child', 'abcdef');
    const root = await note(request, 'selection:root', '[[selection:child∨]]\n\n[[selection:child∨]]');
    const parent = await open(page, root.label);
    const occurrences = page.getByTestId(`embedded-editor-host-${child.id}`).locator('.cm-editor');
    await expect(occurrences).toHaveCount(2);
    const second = occurrences.nth(1), first = occurrences.first();
    await select(second, 3); await page.keyboard.insertText('X');
    await select(parent, 0);
    await page.keyboard.press('ControlOrMeta+z'); await check(second, 'abcdef', 3);
    await expect.poll(() => read(first)).toMatchObject({ text: 'abcdef', focused: false });
    await page.keyboard.press('ControlOrMeta+Shift+z'); await check(second, 'abcXdef', 4);
});

test('cross-tab undo confirms first and restores the originating tab and caret only after approval', async ({ page, request }) => {
    await note(request, 'selection:first', 'abcdef'); await note(request, 'selection:second', 'other');
    const first = await open(page, 'selection:first');
    await select(first, 2); await page.keyboard.insertText('X');
    const second = await open(page, 'selection:second');
    await select(second, 3);
    await page.keyboard.press('ControlOrMeta+z');
    let dialog = page.getByRole('dialog', { name: /^Undo / });
    await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
    await check(second, 'other', 3);
    await page.keyboard.press('ControlOrMeta+z');
    dialog = page.getByRole('dialog', { name: /^Undo / });
    await dialog.getByRole('button', { name: 'Undo', exact: true }).click();
    await check(page.locator('[role="tabpanel"][aria-hidden="false"] .cm-editor').first(), 'abcdef', 2);
});

test('failed undo preserves the current selection and retry restores the historical selection', async ({ page, request }) => {
    const block = await note(request, 'selection:failed', 'abcdefghi');
    const editor = await open(page, block.label);
    await select(editor, 2); await page.keyboard.insertText('X'); await select(editor, 8, 6);
    await page.route(`**/api/blocks/${block.id}`, route => route.request().method() === 'PUT' && route.request().postDataJSON()?.content === 'abcdefghi'
        ? route.fulfill({ status: 500, json: { error: 'Selection undo test failure' } }) : route.continue());
    await page.keyboard.press('ControlOrMeta+z');
    await expect(page.getByRole('alert')).toContainText('Selection undo test failure');
    await check(editor, 'abXcdefghi', 8, 6);
    await page.unroute(`**/api/blocks/${block.id}`);
    await page.keyboard.press('ControlOrMeta+z'); await check(editor, 'abcdefghi', 2);
});

test('changing tabs during a slow replay does not steal focus when saving completes', async ({ page, request }) => {
    const block = await note(request, 'selection:slow', 'abcdef'); await note(request, 'selection:destination', 'other');
    await open(page, 'selection:destination'); const editor = await open(page, block.label);
    await select(editor, 2); await page.keyboard.insertText('X');
    let release!: () => void;
    const held = new Promise<void>(resolve => { release = resolve; });
    let started!: () => void;
    const pending = new Promise<void>(resolve => { started = resolve; });
    await page.route(`**/api/blocks/${block.id}`, async route => {
        if (route.request().method() === 'PUT' && route.request().postDataJSON()?.content === 'abcdef') { started(); await held; }
        await route.continue();
    });
    await page.keyboard.press('ControlOrMeta+z'); await pending;
    await page.getByRole('tab', { name: /selection:destination/ }).click();
    release();
    await expect.poll(async () => (await (await request.get(`/api/blocks/${block.id}`)).json()).content).toBe('abcdef');
    await expect(page.getByRole('tab', { name: /selection:destination/ })).toHaveAttribute('aria-selected', 'true');
});

test('undo reveals the original embedded editor when its ancestor heading was folded', async ({ page, request }) => {
    const child = await note(request, 'selection:fold-child', 'abcdef');
    await note(request, 'selection:fold-parent', '# Section\n[[selection:fold-child∨]]\n# Later\nend');
    const parent = await open(page, 'selection:fold-parent');
    const nested = page.getByTestId(`embedded-editor-host-${child.id}`).locator('.cm-editor');
    await select(nested, 3); await page.keyboard.insertText('X');
    await parent.evaluate(async el => {
        const viewUrl = '/node_modules/.vite/deps/@codemirror_view.js';
        const languageUrl = '/node_modules/.vite/deps/@codemirror_language.js';
        const { EditorView } = await import(viewUrl);
        const { foldEffect } = await import(languageUrl);
        const view = EditorView.findFromDOM(el);
        view.dispatch({ effects: foldEffect.of({ from: view.state.doc.line(1).to, to: view.state.doc.line(3).from - 1 }) });
        view.focus();
    });
    await expect(nested).toHaveCount(0);
    await page.keyboard.press('ControlOrMeta+z');
    await check(nested, 'abcdef', 3);
});

test('undo scrolls a distant caret into view without resetting to the note start', async ({ page, request }) => {
    const source = Array.from({ length: 300 }, (_, i) => `Paragraph ${i}: ordinary text for scrolling.`).join('\n\n');
    await note(request, 'selection:scroll', source);
    const editor = await open(page, 'selection:scroll');
    const position = source.indexOf('Paragraph 200') + 12;
    await select(editor, position); await page.keyboard.insertText('X'); await select(editor, 0);
    await page.keyboard.press('ControlOrMeta+z');
    await check(editor, source, position);
    await expect.poll(() => editor.evaluate(async el => {
        const url = '/node_modules/.vite/deps/@codemirror_view.js';
        const { EditorView } = await import(url);
        const view = EditorView.findFromDOM(el), coords = view.coordsAtPos(view.state.selection.main.head);
        const panel = el.closest('[role="tabpanel"]')!.getBoundingClientRect();
        return !!coords && coords.top >= panel.top && coords.bottom <= panel.bottom;
    })).toBe(true);
});

test('queued undo ends at the earliest restored caret after a slow replay', async ({ page, request }) => {
    const block = await note(request, 'selection:queued', 'abcdef');
    const editor = await open(page, block.label);
    await select(editor, 2); await page.keyboard.insertText('X');
    await select(editor, 6); await page.keyboard.insertText('Y');
    await page.route(`**/api/blocks/${block.id}`, async route => {
        if (route.request().method() === 'PUT' && route.request().postDataJSON()?.content === 'abXcdef') {
            await new Promise(resolve => setTimeout(resolve, 350));
        }
        await route.continue();
    });
    await page.keyboard.press('ControlOrMeta+z'); await page.keyboard.press('ControlOrMeta+z');
    await check(editor, 'abcdef', 2);
});

test('a dialog opened while undo is saving keeps keyboard focus', async ({ page, request }) => {
    const block = await note(request, 'selection:dialog', 'abcdef');
    const editor = await open(page, block.label);
    await select(editor, 2); await page.keyboard.insertText('X');
    let release!: () => void;
    const held = new Promise<void>(resolve => { release = resolve; });
    let started!: () => void;
    const pending = new Promise<void>(resolve => { started = resolve; });
    await page.route(`**/api/blocks/${block.id}`, async route => {
        if (route.request().method() === 'PUT' && route.request().postDataJSON()?.content === 'abcdef') { started(); await held; }
        await route.continue();
    });
    await page.keyboard.press('ControlOrMeta+z'); await pending;
    await page.getByLabel('Open settings').click();
    const dialog = page.getByRole('dialog');
    await dialog.getByRole('button').first().focus();
    release();
    await expect.poll(async () => (await (await request.get(`/api/blocks/${block.id}`)).json()).content).toBe('abcdef');
    await expect.poll(() => dialog.evaluate(el => el.contains(document.activeElement))).toBe(true);
    await expect.poll(() => read(editor)).toMatchObject({ focused: false });
});

test('a removed occurrence reports its missing location rather than focusing another copy', async ({ page, request }) => {
    const child = await note(request, 'selection:missing-child', 'abcdef');
    const root = await note(request, 'selection:missing-root', '[[selection:missing-child∨]]\n\n[[selection:missing-child∨]]');
    await open(page, root.label);
    const occurrences = page.getByTestId(`embedded-editor-host-${child.id}`).locator('.cm-editor');
    await expect(occurrences).toHaveCount(2);
    await select(occurrences.nth(1), 2); await page.keyboard.insertText('X');
    // External change: keep the first occurrence, remove the edited second.
    await request.put(`/api/blocks/${root.id}`, { data: { content: '[[selection:missing-child∨]]' } });
    await expect(occurrences).toHaveCount(1);
    await page.getByRole('button', { name: 'Undo', exact: true }).click();
    await expect.poll(async () => (await (await request.get(`/api/blocks/${child.id}`)).json()).content).toBe('abcdef');
    await expect(page.getByRole('alert')).toContainText('previous editing location is no longer visible');
    expect((await read(occurrences.first())).focused).toBe(false);
});

test('an edit above repeated embeds preserves the live descendants and addresses undo to the shifted copy', async ({ page, request }) => {
    const leaf = await note(request, 'shift:leaf', 'abcdef');
    const branch = await note(request, 'shift:branch', 'Branch\n[[shift:leaf∨]]');
    const token = '[[shift:branch∨]]';
    const root = await note(request, 'shift:root', `Intro\n${token}\n${token}\nEnd`);
    const parent = await open(page, root.label);
    const leaves = page.getByTestId('embedded-editor-host-' + leaf.id);
    await expect(leaves).toHaveCount(2);
    const second = leaves.nth(1).locator('.cm-editor');
    await expect(second).toBeVisible();
    const original = await second.elementHandle();
    await select(parent, 2);
    await page.keyboard.type('abc');
    const newStart = root.content.lastIndexOf(token) + 3;
    await expect.poll(() => leaves.nth(1).evaluate(async el => {
        const url = '/src/lib/editor/embed-position.ts';
        const { hostSourceKey } = await import(url);
        return hostSourceKey(el);
    })).toBe(JSON.stringify([`${branch.id}@${newStart}`, `${leaf.id}@7`]));
    expect(await second.evaluate((el, previous) => el === previous, original)).toBe(true);
    await select(second, 3);
    await page.keyboard.insertText('X');
    await check(second, 'abcXdef', 4);
    await select(parent, 1);
    await page.keyboard.press('ControlOrMeta+z');
    await check(second, 'abcdef', 3);
    await page.keyboard.press('ControlOrMeta+Shift+z');
    await check(second, 'abcXdef', 4);
    await expect.poll(() => read(leaves.first().locator('.cm-editor'))).toMatchObject({ focused: false });
    await parent.locator(`[data-embed-from="${newStart}"][data-embed-part="title"] [data-embed-nav-title]`).first().click();
    await expect(leaves).toHaveCount(1);
    await expect.poll(() => read(parent)).toMatchObject({
        text: `Inabctro\n${token}\n[[shift:branch]]\nEnd`
    });
});

test('pasting an identical link at the original start preserves the original instance', async ({ page, request }) => {
    const child = await note(request, 'shift:copy', 'Original text');
    const token = '[[@shift:copy∨]]';
    const root = await note(request, 'shift:copy-root', 'Intro\n' + token + '\nEnd');
    const parent = await open(page, root.label);
    const hosts = page.getByTestId('embedded-editor-host-' + child.id);
    await expect(hosts).toHaveCount(1);
    const original = await hosts.first().elementHandle();
    await select(parent, 6);
    await page.keyboard.insertText(token + '\n');
    await expect(hosts).toHaveCount(2);
    expect(await hosts.nth(1).evaluate((el, previous) => el === previous, original)).toBe(true);
    await page.keyboard.press('ControlOrMeta+z');
    await expect(hosts).toHaveCount(1);
    expect(await hosts.first().evaluate((el, previous) => el === previous, original)).toBe(true);
    await expect(hosts.first()).toHaveAttribute('data-occurrence-key', JSON.stringify([`${child.id}@6`]));
});

test('a shifted embed returns to the following line by keyboard and keeps its height across scrolling', async ({ page, request }) => {
    const child = await note(request, 'shift:body', 'One line with $x^2$.\nFinal line');
    const token = '[[@shift:body∨]]';
    const root = await note(request, 'shift:scroll', 'Intro\n' + token + '\nFollowing line\n' + 'Spacer\n'.repeat(500));
    const parent = await open(page, root.label);
    const panel = page.locator('#block-tab-panel-' + root.id);
    const host = panel.getByTestId('embedded-editor-host-' + child.id);
    await expect(host.getByText('Final line', { exact: true })).toBeVisible();
    const body = panel.locator('[data-embed-part="body"]').first();
    const height = await body.evaluate(el => el.getBoundingClientRect().height);
    await select(parent, 2);
    await page.keyboard.insertText(' shifted ');
    await expect(body).toHaveAttribute('data-embed-from', '15');
    await host.getByText('Final line', { exact: true }).click();
    await page.keyboard.press('ControlOrMeta+End');
    await page.keyboard.press('ArrowDown');
    await expect.poll(async () => {
        const state = await read(parent);
        return state?.focused && state.text.slice(0, state.head).split('\n').length;
    }).toBe(3);
    await panel.evaluate(el => { el.scrollTop = el.scrollHeight; });
    await expect(host).toHaveCount(0);
    await panel.evaluate(el => { el.scrollTop = 0; });
    await expect(host.getByText('Final line', { exact: true })).toBeInViewport();
    await expect(host).toHaveAttribute('data-occurrence-key', JSON.stringify([child.id + '@15']));
    await expect.poll(() => body.evaluate(el => el.getBoundingClientRect().height)).toBeCloseTo(height, 0);
});
