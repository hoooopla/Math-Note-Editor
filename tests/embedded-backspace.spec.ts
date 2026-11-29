import { expect, test, type Locator, type Page } from 'playwright/test';

async function sourceOf(editor: Locator) {
    return editor.evaluate(async el => {
        const url = '/node_modules/.vite/deps/@codemirror_view.js';
        const { EditorView } = await import(url);
        return EditorView.findFromDOM(el).state.doc.toString();
    });
}

async function placeAfterReference(editor: Locator, occurrence = 0) {
    await editor.evaluate(async (el, occurrence) => {
        const url = '/node_modules/.vite/deps/@codemirror_view.js';
        const { EditorView } = await import(url);
        const view = EditorView.findFromDOM(el);
        const endings = [...view.state.doc.toString().matchAll(/\]\]/g)];
        view.dispatch({ selection: { anchor: endings[occurrence].index! + 2 } });
        view.focus();
    }, occurrence);
}

async function openNote(page: Page, label: string) {
    await page.goto('/');
    await page.getByRole('button', { name: 'Search', exact: true }).click();
    const search = page.getByPlaceholder('Search blocks or create new...');
    await search.fill(label);
    await search.press('Enter');
    return page.locator('[role="tabpanel"][aria-hidden="false"] .cm-editor').first();
}

for (const standout of [false, true]) for (const variant of ['terminal', 'suffix', 'spaces', 'alias', 'closed']) {
    test(`${standout ? 'standout' : 'inline'} ${variant}: first Backspace selects, second removes only the reference, undo restores it`, async ({ page, request }) => {
        await request.post('/api/test/reset');
        const child = await (await request.post('/api/blocks', { data: {
            title: 'Child $x^2$', label: 'backspace:child', content: 'The child note must survive.'
        } })).json();
        const token = `[[${standout ? '@' : ''}${child.label}${variant === 'alias' ? '||A different name' : ''}${variant === 'closed' ? '' : '∨'}]]`;
        const suffix = variant === 'suffix' ? ' suffix' : variant === 'spaces' ? '  ' : '';
        const source = `Before ${token}${suffix}\nAfter`;
        const parent = await (await request.post('/api/blocks', { data: {
            title: 'Backspace parent', label: 'backspace:parent', content: source
        } })).json();
        const editor = await openNote(page, parent.label);
        if (variant !== 'closed') await expect(page.getByTestId(`embedded-editor-host-${child.id}`)).toBeVisible();
        await placeAfterReference(editor);
        const undo = page.getByRole('button', { name: 'Undo', exact: true });
        const previousUndo = await undo.getAttribute('title');
        await page.keyboard.press('Backspace');
        const selected = editor.locator('[data-embed-delete-selected="true"]');
        await expect(selected).toHaveCount(1);
        await expect(selected).toHaveCSS('outline-style', 'solid');
        await expect(selected.getByTestId('embedded-title-caret')).toBeVisible();
        expect(await sourceOf(editor)).toBe(source);
        await expect(undo).toHaveAttribute('title', previousUndo!);
        await page.keyboard.press('Backspace');
        await expect(selected).toHaveCount(0);
        expect(await sourceOf(editor)).toBe(`Before ${suffix}\nAfter`);
        expect((await (await request.get(`/api/blocks/${child.id}`)).json()).content).toBe('The child note must survive.');
        await page.keyboard.press('ControlOrMeta+z');
        await expect.poll(() => sourceOf(editor)).toBe(source);
        // Undo never restores an armed deletion selection.
        await expect(selected).toHaveCount(0);
        await page.keyboard.press('ControlOrMeta+Shift+z');
        await expect.poll(() => sourceOf(editor)).toBe(`Before ${suffix}\nAfter`);
    });
}

test('Left still enters before ]] and Backspace edits the raw source normally', async ({ page, request }) => {
    await request.post('/api/test/reset');
    await request.post('/api/blocks', { data: { title: 'Child', label: 'backspace:child', content: 'body' } });
    const source = 'Before [[backspace:child∨]] suffix';
    await request.post('/api/blocks', { data: { title: 'Parent', label: 'backspace:parent', content: source } });
    const editor = await openNote(page, 'backspace:parent');
    await placeAfterReference(editor);
    await page.keyboard.press('Backspace');
    await expect(editor.locator('[data-embed-delete-selected="true"]')).toHaveCount(1);
    await page.keyboard.press('ArrowLeft');
    await expect(editor.locator('[data-embed-delete-selected="true"]')).toHaveCount(0);
    const head = await editor.evaluate(async el => {
        const url = '/node_modules/.vite/deps/@codemirror_view.js';
        const { EditorView } = await import(url);
        return EditorView.findFromDOM(el).state.selection.main.head;
    });
    expect(head).toBe(source.indexOf(']]'));
    await expect(editor.locator('.cm-embedded-editing')).toHaveCount(1);
    await page.keyboard.press('Backspace');
    expect(await sourceOf(editor)).toBe(source.replace('∨', ''));
});

test('holding Backspace stops at the reference; typing and Escape cancel the selection', async ({ page, request }) => {
    await request.post('/api/test/reset');
    await request.post('/api/blocks', { data: { title: 'Child', label: 'backspace:child', content: 'body' } });
    const source = 'Before [[backspace:child∨]] suffix';
    await request.post('/api/blocks', { data: { title: 'Parent', label: 'backspace:parent', content: source } });
    const editor = await openNote(page, 'backspace:parent');
    const content = editor.locator(':scope > .cm-scroller > .cm-content');
    const selected = editor.locator('[data-embed-delete-selected="true"]');
    await placeAfterReference(editor);
    await page.keyboard.press('Backspace');
    await expect(selected).toHaveCount(1);
    await content.dispatchEvent('keydown', { key: 'Backspace', code: 'Backspace', repeat: true });
    expect(await sourceOf(editor)).toBe(source);
    await expect(selected).toHaveCount(1);
    await page.keyboard.press('Escape');
    await expect(selected).toHaveCount(0);
    await page.keyboard.press('Shift+Backspace');
    await expect(selected).toHaveCount(1);
    await page.keyboard.press('Shift+Backspace');
    expect(await sourceOf(editor)).toBe('Before  suffix');
    await page.keyboard.press('ControlOrMeta+z');
    await expect.poll(() => sourceOf(editor)).toBe(source);
    await placeAfterReference(editor);
    await page.keyboard.press('Backspace');
    await page.keyboard.insertText('X');
    await expect(selected).toHaveCount(0);
    expect(await sourceOf(editor)).toBe(source.replace(']]', ']]X'));
    await placeAfterReference(editor);
    await page.keyboard.press('Backspace');
    await expect(selected).toHaveCount(1);
    await page.getByRole('button', { name: 'Search', exact: true }).click();
    await page.keyboard.press('Escape');
    await placeAfterReference(editor);
    await expect(selected).toHaveCount(0);
    await page.keyboard.press('Backspace');
    await expect(selected).toHaveCount(1);
    expect(await sourceOf(editor)).toContain('[[backspace:child∨]]');
});

test('adjacent and repeated references delete only the preceding occurrence', async ({ page, request }) => {
    await request.post('/api/test/reset');
    const child = await (await request.post('/api/blocks', { data: { title: 'Child', label: 'backspace:child', content: 'body' } })).json();
    const token = '[[backspace:child∨]]';
    await request.post('/api/blocks', { data: { title: 'Parent', label: 'backspace:parent', content: `${token}${token}` } });
    const editor = await openNote(page, 'backspace:parent');
    await placeAfterReference(editor);
    await page.keyboard.press('Backspace');
    await expect(editor.locator('[data-embed-delete-selected="true"]')).toHaveCount(1);
    await page.keyboard.press('Backspace');
    expect(await sourceOf(editor)).toBe(token);
    await expect(page.getByTestId(`embedded-editor-host-${child.id}`)).toHaveCount(1);
    await page.keyboard.press('Backspace');
    expect(await sourceOf(editor)).toBe(token); // caret is now before the survivor
});

test('a relative reference inside an embedded editor edits only that parent note', async ({ page, request }) => {
    await request.post('/api/test/reset');
    const child = await (await request.post('/api/blocks', { data: { title: 'Child', label: 'backspace:parent/child', content: 'Keep child content' } })).json();
    const parent = await (await request.post('/api/blocks', { data: { title: 'Parent', label: 'backspace:parent', content: 'Nested [[/child∨]]' } })).json();
    const root = await (await request.post('/api/blocks', { data: { title: 'Root', label: 'backspace:root', content: '[[@backspace:parent∨]]' } })).json();
    await openNote(page, root.label);
    const nested = page.getByTestId(`embedded-editor-host-${parent.id}`).locator('.cm-editor').first();
    await expect(page.getByTestId(`embedded-editor-host-${child.id}`)).toBeVisible();
    await placeAfterReference(nested);
    await page.keyboard.press('Backspace');
    await expect(nested.locator('[data-embed-delete-selected="true"]')).toHaveCount(1);
    await page.keyboard.press('Backspace');
    expect(await sourceOf(nested)).toBe('Nested ');
    await expect.poll(async () => (await (await request.get(`/api/blocks/${parent.id}`)).json()).content).toBe('Nested ');
    expect((await (await request.get(`/api/blocks/${root.id}`)).json()).content).toBe('[[@backspace:parent∨]]');
    expect((await (await request.get(`/api/blocks/${child.id}`)).json()).content).toBe('Keep child content');
});

test('explicit range deletion stays immediate and locked notes cannot be armed', async ({ page, request }) => {
    await request.post('/api/test/reset');
    await request.post('/api/blocks', { data: { title: 'Child', label: 'backspace:child', content: 'body' } });
    const source = 'Before [[backspace:child∨]] after';
    const parent = await (await request.post('/api/blocks', { data: { title: 'Parent', label: 'backspace:parent', content: source } })).json();
    const editor = await openNote(page, parent.label);
    await editor.evaluate(async el => {
        const url = '/node_modules/.vite/deps/@codemirror_view.js';
        const { EditorView } = await import(url);
        const view = EditorView.findFromDOM(el);
        const text = view.state.doc.toString();
        view.dispatch({ selection: { anchor: text.indexOf('[['), head: text.indexOf(']]') + 2 } });
        view.focus();
    });
    await page.keyboard.press('Backspace');
    expect(await sourceOf(editor)).toBe('Before  after');
    await page.keyboard.press('ControlOrMeta+z');
    await expect.poll(() => sourceOf(editor)).toBe(source);
    await page.locator(`[data-testid="block-metadata-header-${parent.id}"]`).click();
    await page.getByTitle('Lock for view-only').click();
    await placeAfterReference(editor);
    await page.keyboard.press('Backspace');
    await expect(editor.locator('[data-embed-delete-selected="true"]')).toHaveCount(0);
    expect(await sourceOf(editor)).toBe(source);
});

test('mobile backward-deletion input uses the same two-step reference removal', async ({ page, request }) => {
    await request.post('/api/test/reset');
    await request.post('/api/blocks', { data: { title: 'Child', label: 'backspace:child', content: 'body' } });
    const source = 'Before [[backspace:child∨]] after';
    await request.post('/api/blocks', { data: { title: 'Parent', label: 'backspace:parent', content: source } });
    const editor = await openNote(page, 'backspace:parent');
    await placeAfterReference(editor);
    const content = editor.locator(':scope > .cm-scroller > .cm-content');
    await content.evaluate(el => el.dispatchEvent(new InputEvent('beforeinput', {
        inputType: 'deleteContentBackward', bubbles: true, cancelable: true
    })));
    await expect(editor.locator('[data-embed-delete-selected="true"]')).toHaveCount(1);
    expect(await sourceOf(editor)).toBe(source);
    await content.evaluate(el => el.dispatchEvent(new InputEvent('beforeinput', {
        inputType: 'deleteContentBackward', bubbles: true, cancelable: true
    })));
    await expect(editor.locator('[data-embed-delete-selected="true"]')).toHaveCount(0);
    expect(await sourceOf(editor)).toBe('Before  after');
});
