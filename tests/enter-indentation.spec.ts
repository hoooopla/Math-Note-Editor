import { expect, test, type Locator } from 'playwright/test';
import { openEditor, replaceEditorText } from './helpers/editor';

async function select(editor: Locator, anchor: number) {
    await editor.evaluate(async (element, anchor) => {
        const url = '/node_modules/.vite/deps/@codemirror_view.js';
        const { EditorView } = await import(url);
        const view = EditorView.findFromDOM(element);
        view.dispatch({ selection: { anchor } });
        view.focus();
    }, anchor);
}

async function read(editor: Locator) {
    return editor.evaluate(async element => {
        const url = '/node_modules/.vite/deps/@codemirror_view.js';
        const { EditorView } = await import(url);
        const view = EditorView.findFromDOM(element);
        return { text: view.state.doc.toString(), cursor: view.state.selection.main.head };
    });
}

test.beforeEach(async ({ request }) => {
    expect((await request.post('/api/test/reset')).ok()).toBeTruthy();
});

for (const scenario of [
    { name: 'before one space', text: ' text', cursor: 0, expected: '\n text', after: 1 },
    { name: 'before several spaces', text: '  text', cursor: 0, expected: '\n  text', after: 1 },
    { name: 'within leading spaces', text: '  text', cursor: 1, expected: ' \n  text', after: 3 },
    { name: 'after indentation', text: '  text', cursor: 2, expected: '  \n  text', after: 5 },
    { name: 'at the end of indented text', text: '  text', cursor: 6, expected: '  text\n  ', after: 9 },
    { name: 'before mixed tabs and spaces', text: '\t  text', cursor: 0, expected: '\n\t  text', after: 1 },
    { name: 'within mixed tabs and spaces', text: '\t  text', cursor: 1, expected: '\t\n\t  text', after: 3 },
    { name: 'within a whitespace-only line', text: '   ', cursor: 1, expected: ' \n   ', after: 3 },
    { name: 'on a later line', text: 'above\n  text', cursor: 6, expected: 'above\n\n  text', after: 7 },
    { name: 'after a minus in display math', text: '\\[\n  - x\n\\]', cursor: 8, expected: '\\[\n  - x\n  \n\\]', after: 11 },
    { name: 'after an inequality in display math', text: '\\[\n> y\n\\]', cursor: 6, expected: '\\[\n> y\n\n\\]', after: 7 },
    { name: 'continuing a bullet', text: '  - item', cursor: 8, expected: '  - item\n  - ', after: 13 },
    { name: 'continuing a quote', text: '> item', cursor: 6, expected: '> item\n> ', after: 9 },
]) {
    test(`Enter preserves whitespace ${scenario.name}`, async ({ page }) => {
        const editor = await openEditor(page);
        await replaceEditorText(page, editor, scenario.text);
        await select(editor, scenario.cursor);
        await page.keyboard.press('Enter');
        await expect.poll(() => read(editor)).toEqual({ text: scenario.expected, cursor: scenario.after });
    });
}

test('repeated Enter before indentation does not accumulate spaces and remains undoable', async ({ page }) => {
    const editor = await openEditor(page);
    await replaceEditorText(page, editor, '  text');
    await select(editor, 0);
    await page.keyboard.press('Enter');
    await page.keyboard.press('Enter');
    await expect.poll(() => read(editor)).toEqual({ text: '\n\n  text', cursor: 2 });
    await page.keyboard.press('ControlOrMeta+z');
    await expect.poll(() => read(editor)).toEqual({ text: '  text', cursor: 0 });
    await page.keyboard.press('ControlOrMeta+Shift+z');
    await expect.poll(() => read(editor)).toEqual({ text: '\n\n  text', cursor: 2 });
});

test('Tab indents just the current list line and undo preserves the caret', async ({page}) => {
    const editor = await openEditor(page);
    const text = '* A\n* Parent\n  * Child\n# Next\nBody';
    await replaceEditorText(page, editor, text);
    await select(editor, 7);
    await page.keyboard.press('Tab');
    await expect(editor).toBeFocused();
    await expect.poll(() => read(editor)).toEqual({ text: '* A\n  * Parent\n  * Child\n# Next\nBody', cursor: 9 });
    await page.keyboard.press('ControlOrMeta+z');
    await expect.poll(() => read(editor)).toEqual({text, cursor: 7});
});

test('Tab and Shift-Tab move selected lines and skip a trailing line boundary', async ({page}) => {
    const editor = await openEditor(page);
    const text = 'One\nTwo\nThree';
    await replaceEditorText(page, editor, text);
    await select(editor, 0);
    await page.keyboard.press('Shift+ArrowDown');
    await page.keyboard.press('Shift+ArrowDown');
    await page.keyboard.press('Tab');
    expect((await read(editor)).text).toBe('  One\n  Two\nThree');
    await page.keyboard.press('Shift+Tab');
    expect((await read(editor)).text).toBe(text);
});

test('empty nested markers outdent one level before leaving the list', async ({page}) => {
    const editor = await openEditor(page);
    for (const marker of ['* ', '- ', '+ ', '3. ', '3) ']) {
        const text = '  ' + marker + 'Item';
        await replaceEditorText(page, editor, text);
        await select(editor, text.length);
        await page.keyboard.press('Enter');
        const next = marker.replace('3','4');
        expect((await read(editor)).text).toBe(text + '\n  ' + next);
        await page.keyboard.press('Enter');
        expect((await read(editor)).text).toBe(text + '\n' + next);
        await page.keyboard.press('Enter');
        expect((await read(editor)).text).toBe(text + '\n');
    }
});

test('Tab at column zero keeps the caret after the inserted spaces and Escape Tab leaves editing', async ({page}) => {
    const editor = await openEditor(page);
    await replaceEditorText(page, editor, 'Start\n# Heading\nBody');
    await select(editor, 0);
    await page.keyboard.press('Tab');
    expect(await read(editor)).toEqual({text:'  Start\n# Heading\nBody', cursor:2});
    await page.keyboard.press('Escape');
    await page.keyboard.press('Tab');
    await expect(editor).not.toBeFocused();
});

for (const [where, at, expected] of [
    ['start', 2, '\n# Heading\nBody\n# Next'],
    ['middle', 5, '# Hea\nding\nBody\n# Next'],
    ['end', 9, '# Heading\n\nBody\n# Next']
] as const) {
    test('Mod-Enter toggles and Enter handles a folded heading at its ' + where, async ({page}) => {
        const editor = await openEditor(page);
        await replaceEditorText(page, editor, '# Heading\nBody\n# Next');
        await select(editor, at);
        const dots = editor.locator('.cm-heading-fold-placeholder');
        for (const count of [1,0,1]) {
            await page.keyboard.press('ControlOrMeta+Enter');
            await expect(dots).toHaveCount(count);
            expect((await read(editor)).cursor).toBe(at);
        }
        await page.keyboard.press('Enter');
        expect(await read(editor)).toEqual({text:expected, cursor:at+1});
        await expect(dots).toHaveCount(where === 'start' ? 1 : 0);
        await expect(editor.locator('.cm-heading-folded-line')).toHaveCount(where === 'start' ? 1 : 0);
    });
}

test('nested prose and lists use aligned stops including wrapped continuations', async ({page}) => {
    await page.setViewportSize({width: 720, height: 850});
    const editor = await openEditor(page);
    await replaceEditorText(page, editor, ['Plain','  Top','    Inner','* First','  - Second','    + Third',
        '  1. Numbered','  * ' + 'Wrapping '.repeat(15), '  12. ' + 'Wrapping '.repeat(15),
        '  * _' + 'Wrapping '.repeat(15).trimEnd() + '_', '    + _Underlined_'].join('\n'));
    await editor.evaluate(el => el.blur());
    await page.evaluate(() => document.fonts.ready);
    await expect(editor.locator('.cm-list-dot')).toHaveCount(6);
    const positions = await editor.evaluate(el => Array.from(el.querySelectorAll(':scope > .cm-line')).map(line => {
        const walker = document.createTreeWalker(line, NodeFilter.SHOW_TEXT);
        const range = document.createRange();
        while (walker.nextNode()) {
            const node = walker.currentNode;
            const index = node.textContent!.search(/[A-Z]/);
            if (index < 0) continue;
            range.setStart(node,index);
            range.setEnd(node,node.textContent!.length);
            return Array.from(range.getClientRects(), r => r.x);
        }
        return [];
    }));
    const x = positions.map(p => p[0]);
    expect(x[1]-x[0]).toBeGreaterThan(16);
    expect(Math.abs(x[2]-x[1]-(x[1]-x[0]))).toBeLessThan(1);
    expect(Math.abs(x[3]-x[1])).toBeLessThan(1);
    expect(Math.abs(x[4]-x[2])).toBeLessThan(1);
    expect(Math.abs(x[6]-x[4])).toBeLessThan(1);
    // Measure the glyphs, since the underline box can align while its text overlaps the bullet.
    expect(Math.abs(x[9]-x[4])).toBeLessThan(1);
    expect(Math.abs(x[10]-x[5])).toBeLessThan(1);
    for (const wrapped of positions.slice(7, 10)) {
        expect(wrapped.length).toBeGreaterThan(1);
        expect(Math.abs(wrapped[0]-wrapped[1])).toBeLessThan(1);
    }
});

test('Tab at a display line start uses four spaces and preserves the cursor on outdent', async ({page}) => {
    const editor = await openEditor(page);
    const text = '\\[\nx+y\n\\]';
    await replaceEditorText(page, editor, text);
    await select(editor, 3);
    await page.keyboard.press('Tab');
    expect(await read(editor)).toEqual({text:'\\[\n    x+y\n\\]', cursor:7});
    await page.keyboard.press('Shift+Tab');
    expect(await read(editor)).toEqual({text, cursor:3});
});

test('editing the folded title keeps its section folded and indented headings reopen', async ({page}) => {
    const editor = await openEditor(page);
    await replaceEditorText(page, editor, '# Head\nBody\n# Next');
    await select(editor, 6);
    await page.keyboard.press('ControlOrMeta+Enter');
    await page.keyboard.insertText('ing');
    await expect(editor.locator('.cm-heading-folded-line')).toHaveCount(1);
    await page.keyboard.press('Tab');
    await expect(editor.locator('.cm-heading-folded-line')).toHaveCount(1);
    await page.keyboard.press('ControlOrMeta+Enter');
    await expect(editor.locator('.cm-heading-fold-placeholder')).toHaveCount(0);
    expect((await read(editor)).text).toBe('  # Heading\nBody\n# Next');
});

async function listStart(line: Locator) {
    return line.evaluate(element => {
        const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
        while (walker.nextNode()) {
            const i = walker.currentNode.textContent!.indexOf('Alphabet');
            if (i < 0) continue;
            const range = document.createRange();
            range.setStart(walker.currentNode, i);
            range.setEnd(walker.currentNode, i + 1);
            const rect = range.getBoundingClientRect();
            return { x: rect.left, y: rect.top + rect.height / 2 };
        }
        throw new Error('Missing list content');
    });
}

for (const prefix of ['* ', '  - ', '    + ', '1. ', '  12) ']) {
    test(`drawn list caret tracks arrow keys and clicks for ${JSON.stringify(prefix)}`, async ({page}) => {
        const editor = await openEditor(page);
        const text = prefix + 'Alphabet $M$\n' + prefix;
        await replaceEditorText(page, editor, text);
        await select(editor, prefix.length + 1);
        await page.evaluate(() => document.fonts.ready);
        const line = editor.locator(':scope > .cm-line').first();
        const start = await listStart(line);
        const caret = page.locator('[role="tabpanel"][aria-hidden="false"] .cm-cursor-primary').first();
        const check = async (cursor: number, x: number) => {
            expect(await read(editor)).toEqual({ text, cursor });
            await expect.poll(async () => Math.abs((await caret.boundingBox())!.x - x)).toBeLessThan(1.5);
        };
        await page.keyboard.press('ArrowLeft');
        await check(prefix.length, start.x);
        await page.keyboard.press('ArrowLeft');
        expect((await read(editor)).cursor).toBe(prefix.length - 1);
        await expect.poll(async () => (await caret.boundingBox())!.x).toBeLessThan(start.x - 2);
        const beforeSpace = (await caret.boundingBox())!.x;
        await page.keyboard.press('ArrowLeft');
        await page.keyboard.press('ArrowRight');
        await check(prefix.length - 1, beforeSpace);
        // WebKit rounds inline widget widths and text ranges to different pixels.
        expect(Math.abs((await listStart(line)).x - start.x)).toBeLessThanOrEqual(1);
        await page.keyboard.press('ArrowRight');
        await check(prefix.length, start.x);
        await select(editor, text.length - 1);
        await page.keyboard.press('ArrowRight');
        await check(text.length, start.x);
        await page.mouse.click(start.x + 1, start.y);
        await check(prefix.length, start.x);
        await page.keyboard.insertText('X');
        expect((await read(editor)).text).toBe(prefix + 'XAlphabet $M$\n' + prefix);
    });
}
