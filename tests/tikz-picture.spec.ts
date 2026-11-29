import { expect, test } from 'playwright/test';
import { isTikzMath, parseTikzMath, renderTikzDiagram, TIKZ_LIBRARIES } from '../src/lib/editor/tikz-cd-renderer';

test('recognizes display drawings with comments, scopes, and library declarations', () => {
    const parsed = parseTikzMath(String.raw`% Preamble comment
\usetikzlibrary{arrows.meta, positioning}
\usetikzlibrary{calc, positioning}
\begin{tikzpicture}[scale=1.2]
  \begin{scope}\draw (0,0) -- (1,1);\end{scope}
  \node at (0,0) {50\%}; % literal percent stays intact
\end{tikzpicture} % end comment`);
    expect(parsed?.environment).toBe('tikzpicture');
    expect(parsed?.libraries).toEqual(['arrows.meta', 'positioning', 'calc']);
    expect(parsed?.body).toContain('50\\%');
    for (const source of [String.raw`x + \begin{tikzpicture}\end{tikzpicture}`,
        String.raw`\begin{tikzpicture}\draw (0,0) -- (1,1);`,
        String.raw`\begin{tikzpicture}\end{tikzcd}`,
        String.raw`\begin{tikzpicture}\end{tikzpicture} + x`,
        String.raw`\begin{matrix}a&b\end{matrix}`]) expect(isTikzMath(source)).toBe(false);
});

test('rejects unsupported library declarations before starting a renderer', async () => {
    await expect(renderTikzDiagram(String.raw`\usetikzlibrary{../unknown}
\begin{tikzpicture}\end{tikzpicture}`)).rejects.toThrow('Unsupported TikZ library: ../unknown');
    await expect(renderTikzDiagram('x'.repeat(50_001))).rejects.toThrow('Diagram source is too large');
});

test('renders drawings with bundled libraries and macros without changing authored colors', async ({ page, request }) => {
    test.setTimeout(120_000);
    await request.post('/api/test/reset');
    await request.post('/api/settings', { data: { macros: { '\\Q': '\\mathbb{Q}' } } });
    await page.goto('/');
    const editor = page.locator('[role="tabpanel"][aria-hidden="false"] .cm-content').first();
    await editor.fill(String.raw`Before $x^2$.
\[
\usetikzlibrary{arrows.meta,positioning,calc}
\begin{tikzpicture}
  \node[draw=black,fill=white,text=black] (A) {$\Q$};
  \node[draw=red,right=of A] (B) {$B$};
  \begin{scope}\draw[red,-{Stealth}] (A) -- (B);\end{scope}
\end{tikzpicture}
\]
After.`);
    // Activate the rendered drawing: its source stays editable and receives
    // a live preview. Merely filling text leaves the caret in "After".
    await page.locator('.cm-math-rendered .cm-tikz-picture-image').click({ timeout: 45_000 });
    const preview = page.locator('.cm-math-block:not(.cm-math-rendered) .cm-tikz-picture-image');
    await expect(preview).toBeVisible({ timeout: 45_000 });
    await page.getByLabel('Open settings').click();
    const image = page.locator('.cm-math-rendered .cm-tikz-picture-image');
    await expect(image).toBeVisible({ timeout: 30_000 });
    await expect(image).toHaveAttribute('alt', 'TikZ drawing');
    await expect(image).toHaveCSS('background-color', 'rgb(255, 255, 255)');
    await expect.poll(() => image.evaluate(el => (el as HTMLImageElement).naturalWidth)).toBeGreaterThan(0);
    const svg = await image.evaluate(el => decodeURIComponent((el as HTMLImageElement).src.split(',')[1]));
    expect(svg).toContain('msbm10');
    expect(svg).toMatch(/(?:#000\b|#000000\b|["']black["'])/);
    expect(svg).toMatch(/(?:#fff\b|#ffffff\b|["']white["'])/i);
    expect(svg).toMatch(/(?:#f00\b|#ff0000\b|["']red["'])/i);
    expect(svg).not.toContain('#1a1d23');
    await expect(page.locator('.cm-math-inline .katex')).toBeVisible();
    await page.keyboard.press('Escape');
    await image.click();
    await expect(editor).toContainText('\\begin{tikzpicture}');
    await expect(page.locator('.cm-math-block:not(.cm-math-rendered) .cm-tikz-picture-image')).toBeVisible();
    // Verify the declared library set against this bundled engine, rather
    // than advertising libraries based only on current upstream docs.
    const loaded = await page.evaluate(async libraries => {
        const modulePath = '/src/lib/editor/tikz-cd-renderer.ts';
        const renderer = await import(/* @vite-ignore */ modulePath);
        const source = `\\usetikzlibrary{${libraries.join(',')}}\n\\begin{tikzpicture}\\draw (0,0) -- (1,1);\\end{tikzpicture}`;
        return (await renderer.renderTikzDiagram(source)).startsWith('data:image/svg+xml');
    }, [...TIKZ_LIBRARIES]);
    expect(loaded).toBe(true);
});

test('reports unsupported libraries, recovers after a TeX error, and updates cached macros', async ({ page, request }) => {
    test.setTimeout(120_000);
    await request.post('/api/test/reset');
    await page.goto('/');
    const editor = page.locator('[role="tabpanel"][aria-hidden="false"] .cm-content').first();
    await editor.fill(String.raw`\[\usetikzlibrary{unknown.library}\begin{tikzpicture}\end{tikzpicture}\]`);
    await expect(page.locator('.cm-math-render-error-message').first()).toContainText('Unsupported TikZ library: unknown.library');
    const results = await page.evaluate(async () => {
        const modulePath = '/src/lib/editor/tikz-cd-renderer.ts';
        const { renderTikzDiagram } = await import(/* @vite-ignore */ modulePath);
        let error = '';
        try { await renderTikzDiagram(String.raw`\begin{tikzpicture}\notACommand\end{tikzpicture}`); }
        catch (reason) { error = String(reason); }
        const source = String.raw`\begin{tikzpicture}\node {$\reviewmacro$};\end{tikzpicture}`;
        const first = await renderTikzDiagram(source, { '\\reviewmacro': 'A' });
        const second = await renderTikzDiagram(source, { '\\reviewmacro': 'B' });
        const repeated = await renderTikzDiagram(source, { '\\reviewmacro': 'A' });
        return { error, changed: first !== second, cached: repeated === first };
    });
    expect(results.error).toContain('Could not compile');
    expect(results.changed).toBe(true);
    expect(results.cached).toBe(true);
});

test('renders general TikZ in locked embedded notes and explanation viewers', async ({ page, request }) => {
    test.setTimeout(120_000);
    await request.post('/api/test/reset');
    const drawing = String.raw`\[\begin{tikzpicture}\draw[blue] (0,0) circle (0.5);\end{tikzpicture}\]`;
    const child = await (await request.post('/api/blocks', { data: {
        title: 'TikZ child', label: 'test:tikz-picture-child', content: drawing
    } })).json();
    const root = await (await request.post('/api/blocks', { data: {
        title: 'TikZ parent', label: 'test:tikz-picture-parent',
        content: `[[test:tikz-picture-child∨]]\n\n\\[\\tooltip{=}{A drawing:\n\n${drawing}}\\]`
    } })).json();
    await page.goto('/');
    await page.getByRole('button', { name: 'Search', exact: true }).click();
    const search = page.getByPlaceholder('Search blocks or create new...');
    await search.fill(root.label);
    await search.press('Enter');
    const childEditor = page.getByTestId(`embedded-editor-host-${child.id}`).locator('.cm-editor').first();
    await expect(childEditor.locator('.cm-tikz-picture-image')).toBeVisible({ timeout: 45_000 });
    await page.locator(`[data-testid="block-metadata-header-${root.id}"]`).click();
    await page.getByTitle('Lock for view-only').click();
    await childEditor.locator('.cm-tikz-picture-image').click();
    await expect(childEditor.locator('.cm-math-editing')).toHaveCount(0);
    await page.locator('.cm-math-explanation-trigger').first().click();
    await expect(page.getByRole('dialog', { name: /Explanation for/ }).locator('.cm-tikz-picture-image')).toBeVisible({ timeout: 30_000 });
});

test('rejects incomplete SVG features instead of silently dropping a patterned region', async ({ page }) => {
    test.setTimeout(60_000);
    await page.goto('/');
    const message = await page.evaluate(async () => {
        const modulePath = '/src/lib/editor/tikz-cd-renderer.ts';
        const renderer = await import(/* @vite-ignore */ modulePath);
        try {
            await renderer.renderTikzDiagram(String.raw`\usetikzlibrary{patterns}
\begin{tikzpicture}\fill[pattern=north east lines] (0,0) rectangle (1,1);\end{tikzpicture}`);
            return 'An incomplete image was accepted';
        } catch (error) { return String(error); }
    });
    expect(message).toContain('The bundled renderer cannot preserve this SVG feature');
});
