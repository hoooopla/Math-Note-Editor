import { expect, test } from 'playwright/test';
import { openEditor } from './helpers/editor';

test.beforeEach(async ({ page, request }) => {
    expect((await request.post('/api/test/reset')).ok()).toBeTruthy();
    await openEditor(page);
});

test('a pending background mount gets priority on approach, unless cancelled or already rendered', async ({ page }) => {
    const calls = await page.evaluate(async () => {
        const url = '/src/lib/editor/embedded-mount-queue.ts';
        const { scheduleEmbeddedMount, cancelEmbeddedMount } = await import(url) as
            typeof import('../src/lib/editor/embedded-mount-queue');
        const panel = document.createElement('div');
        panel.style.cssText = 'position:fixed;top:0;height:200px;width:100px;overflow:hidden';
        document.body.append(panel);
        const counts = [0, 0, 0];
        const mounts = counts.map((_, i) => {
            const body = document.createElement('div');
            body.style.cssText = 'position:absolute;top:1000px;height:40px';
            const host = body.appendChild(document.createElement('div'));
            panel.append(body);
            scheduleEmbeddedMount(body, panel, host, () => { counts[i]++; });
            return { body, host };
        });
        await Promise.resolve(); // Initial background submission.
        cancelEmbeddedMount(mounts[1].body);
        mounts[2].host.textContent = 'Already mounted';
        for (const { body } of mounts) body.style.top = '210px';
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        panel.remove();
        return counts;
    });
    expect(calls).toEqual([2, 1, 1]);
});

test('a diagram reserves space for TeX rows independently of source formatting', async ({ page }) => {
    const heights = await page.evaluate(async () => {
        const url = '/src/lib/editor/katex-plugin.ts';
        const { prepareMathElement } = await import(url) as typeof import('../src/lib/editor/katex-plugin');
        const height = (body: string) => parseFloat(prepareMathElement(
            '\\begin{tikzcd}' + body + '\\end{tikzcd}', true, {}).style.height);
        return [height('A & B'), height('A & B \\\\ C & D'), height('\n A &\n B \\\\\n C & D\n')];
    });
    expect(heights[0]).toBeGreaterThan(0);
    expect(heights[1]).toBeGreaterThan(heights[0]);
    expect(heights[2]).toBe(heights[1]);
});

test('initializes editability before attaching the editor and still accepts input', async ({ page }) => {
    await page.addInitScript(() => {
        const set = Element.prototype.setAttribute;
        Element.prototype.setAttribute = function(name, value) {
            if (name === 'contenteditable' && !this.hasAttribute(name)) {
                set.call(this, 'data-attached-at-init', String(this.isConnected));
            }
            set.call(this, name, value);
        };
    });
    const editor = await openEditor(page);
    await expect(editor).toHaveAttribute('data-attached-at-init', 'false');
    await editor.press('Home');
    await page.keyboard.type('Editable');
    await expect(editor).toContainText('Editable');
});

test('a leaf edit refreshes both open ancestors but skips a separate branch', async ({ page, request }) => {
    const create = async (label: string, content: string) =>
        (await request.post('/api/blocks', { data: { title: label, label, content } })).json();
    const leaf = await create('layout-leaf', 'Shared paragraph');
    const first = await create('layout-first', 'First\n[[layout-leaf∨]]');
    const second = await create('layout-second', 'Second\n[[layout-leaf∨]]');
    const other = await create('layout-other', 'Independent paragraph');
    const root = await create('layout-test-root', '[[layout-first∨]]\n[[layout-second∨]]\n[[layout-other∨]]');
    await openEditor(page);
    await page.getByRole('button', { name: 'Search', exact: true }).click();
    const search = page.getByPlaceholder('Search blocks or create new...');
    await search.fill(root.title);
    await search.press('Enter');
    const panel = page.locator('#block-tab-panel-' + root.id);
    const host = (id: string) => panel.getByTestId('embedded-editor-host-' + id);
    await expect(host(leaf.id)).toHaveCount(2);
    const key = (id: string) => host(id).evaluate(el =>
        el.closest<HTMLElement>('[data-embed-part="body"]')?.dataset.settledOccurrenceKey);
    for (const note of [first, second, other]) await expect.poll(() => key(note.id)).toBeTruthy();
    await host(leaf.id).first().getByText('Shared paragraph', { exact: true }).click();
    const before = await Promise.all([key(first.id), key(second.id), key(other.id)]);
    await host(other.id).evaluate(el => {
        const wrapper = el.closest('[data-embed-part="body"]') as HTMLElement & {
            __beginEmbeddedLayoutChange: () => void;
        };
        const refresh = wrapper.__beginEmbeddedLayoutChange;
        wrapper.__beginEmbeddedLayoutChange = () => {
            el.setAttribute('data-refreshed', 'true');
            refresh();
        };
    });
    await page.keyboard.insertText('Edited');
    await expect(host(leaf.id).last()).toContainText('Edited');
    await expect.poll(() => key(first.id)).not.toBe(before[0]);
    await expect.poll(() => key(second.id)).not.toBe(before[1]);
    expect(await key(other.id)).toBe(before[2]);
    await expect(host(other.id)).not.toHaveAttribute('data-refreshed', 'true');
});
