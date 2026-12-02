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
