// Run with node scripts/reading-memory.mjs after npm run build:desktop.
// Independent processes keep the smaller tab counts free of earlier allocations.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { _electron as electron } from 'playwright';

async function measure(count) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'reading-tabs-'));
  const workspace = path.join(root, 'workspace'), profile = path.join(root, 'profile');
  let desktop;
  try {
    await fs.mkdir(path.join(workspace, 'setting'), { recursive: true });
    await fs.mkdir(profile);
    const create = async (label, content) => {
      const id = randomUUID();
      await fs.writeFile(path.join(workspace, id + '.md'),
        `---\nid: ${id}\ntitle: ${label}\nlabel: ${label}\n---\n${content}`);
      return id;
    };
    const openTabs = [];
    for (let t = 1; t <= count; t++) {
      let content = '# Chapter ' + t + '\n';
      for (let i = 0; i < 12; i++) {
        const label = 'chapter-' + t + '/proof-' + i;
        const rows = Array.from({length: 60}, (_, j) =>
          `Step ${t}.${i}.${j} gives $\\frac{x_{${j}}+y_{${i}}}{1+z_{${t}}^2}\\leq\\sum_{k=1}^{n} a_k$ by comparison.`);
        await create(label + '/lemma', rows.slice(30).join('\n'));
        await create(label, rows.slice(0, 30).join('\n') + '\n[[/lemma∨]]');
        content += `[[@${label}∨]]\n`;
      }
      openTabs.push(await create('chapter-' + t, content));
    }
    await fs.writeFile(path.join(workspace, 'setting/settings.json'), JSON.stringify({
      workspaceSession: { openTabs, activeTab: openTabs[0], lockedTabs: [] }
    }));
    const env = { ...process.env, MATH_NOTE_WORKSPACE: workspace, MATH_NOTE_STRESS_USER_DATA: profile };
    delete env.ELECTRON_RUN_AS_NODE;
    desktop = await electron.launch({ args: [process.cwd()], env });
    const page = await desktop.firstWindow();
    assert.equal(JSON.parse(await fs.readFile(path.join(profile, 'desktop-settings.json'), 'utf8')).workspace, workspace);
    const cdp = await page.context().newCDPSession(page);
    const select = async id => {
      const tab = page.locator('[aria-controls="block-tab-panel-' + id + '"]');
      await tab.click({position:{x:12,y:12}});
      await page.locator('#block-tab-panel-' + id + '[aria-hidden="false"] .katex').first().waitFor({timeout:10000});
    };
    for (const id of openTabs) {
      await select(id);
      await page.waitForTimeout(2900);
    }
    const switches = [];
    await page.evaluate(() => document.addEventListener('pointerdown', e => { window.switchStart = e.timeStamp; }, true));
    for (const id of [...openTabs].reverse().slice(1)) {
      await select(id);
      switches.push(await page.evaluate(async () => {
        const start = window.switchStart;
        await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
        return Math.round(performance.now() - start);
      }));
    }
    await page.waitForTimeout(3000);
    await cdp.send('HeapProfiler.collectGarbage');
    const heap = await cdp.send('Runtime.getHeapUsage');
    const stats = await page.evaluate(() => ({
      editors: document.querySelectorAll('.cm-editor').length,
      elements: document.querySelectorAll('*').length,
      cssKiB: Math.round([...document.querySelectorAll('style')].reduce((s,e)=>s+e.textContent.length,0)/1024)
    }));
    const renderer = await desktop.evaluate(({app, BrowserWindow}) => {
      const pid = BrowserWindow.getAllWindows()[0].webContents.getOSProcessId();
      return app.getAppMetrics().find(p=>p.pid===pid).memory.workingSetSize;
    });
    console.log(JSON.stringify({tabs:count,rendererMiB:Math.round(renderer/1024),heapMiB:Math.round(heap.usedSize/1048576),...stats, switches}));
  } finally {
    await desktop?.close();
    await fs.rm(root, { recursive:true, force:true });
  }
}
for (const count of [1,3,5,10]) await measure(count);
