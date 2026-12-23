import { expect, test } from 'playwright/test';
import { markdown } from '@codemirror/lang-markdown';
import { TreeFragment } from '@lezer/common';
import { mathMarkdownExtension, noteMarkdownParser } from '../src/lib/editor/math-markdown-extension';
import { openEditor, replaceEditorText } from './helpers/editor';

const parser = markdown({ extensions: [mathMarkdownExtension] }).language.parser;

test('display math interrupts prose and takes precedence over Markdown blocks', () => {
    for (const token of ['=', '---', '-', '***', '___', '* x', '- x', '+ x', '1. x', '> x', '# h', '<div>', '~~~', '', '    y']) {
        const text = 'Before\n\\[\nx\n' + token + '\ny\n\\]\n# After';
        for (const p of [parser, noteMarkdownParser]) {
            expect(p.parse(text).toString(), token).toBe('Document(Paragraph,DisplayMath,ATXHeading1(HeaderMark))');
        }
    }
    expect(parser.parse('Normal\n=\n\nNormal\n---').toString()).toContain('SetextHeading2');
    expect(parser.parse('Normal\n=').toString()).toContain('SetextHeading1');
    expect(parser.parse('```\n\\[\n=\n\\]\n```').toString()).not.toContain('DisplayMath');
});

test('finishing a display invalidates earlier heading styles and nested explanation delimiters are protected', () => {
    const text = 'Before\n\\[\nx\n=\n' + 'y'.repeat(180) + '\n# Draft\n';
    const tree = parser.parse(text);
    expect(tree.toString()).toContain('ATXHeading1');
    const n = text.length;
    const fragments = TreeFragment.applyChanges(TreeFragment.addTree(tree), [{fromA:n,toA:n,fromB:n,toB:n+2}]);
    expect(parser.parse(text + '\\]', fragments).toString()).toBe('Document(Paragraph,DisplayMath)');
    const nested = String.raw`\[
a \\[4pt]
\tooltip{=}{Inside \[x=y\]}
=
b
\] **After**`;
    expect(parser.parse(nested).toString()).toContain('DisplayMath,Paragraph(StrongEmphasis');
});

test('standalone equals preserves normal prose and editable matrix source', async ({ page, request }) => {
    await request.post('/api/test/reset');
    const editor = await openEditor(page);
    const text = String.raw`# Example
Ordinary prose

The matrix satisfies
\[
\begin{pmatrix}
\operatorname{id}_J & \\
 & \operatorname{id}_I
\end{pmatrix}
=
\begin{pmatrix}
a & b \\
c & d
\end{pmatrix}
\]
## Result
**Done**`;
    await replaceEditorText(page, editor, text);
    await editor.evaluate(el => el.blur());
    const formula = editor.locator('.cm-math-block.cm-math-rendered');
    await expect(formula).toBeVisible();
    await formula.click();
    await expect(editor.locator('.cm-math-editing').first()).toBeVisible();
    const style = (s: string) => editor.getByText(s, {exact:true}).evaluate(el => {
        const css = getComputedStyle(el);
        return [css.color, css.fontWeight, css.fontSize];
    });
    expect(await style('The matrix satisfies')).toEqual(await style('Ordinary prose'));
    await expect(editor.locator('.cm-heading-line')).toHaveCount(2);
    await editor.evaluate(el => el.blur());
    await expect(formula).toBeVisible();
});
