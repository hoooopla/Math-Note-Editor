import { _electron as electron } from 'playwright';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';

const root = await fs.mkdtemp(path.join(os.tmpdir(), 'spell-test-'));
const workspace = path.join(root, 'notes');
await fs.mkdir(workspace);
const env = { ...process.env, MATH_NOTE_WORKSPACE: workspace, MATH_NOTE_STRESS_USER_DATA: path.join(root, 'profile'), MATH_NOTE_SHOW_TEST_WINDOW: '0' };
delete env.ELECTRON_RUN_AS_NODE;
const app = await electron.launch({args: [process.cwd()], env});
try {
  const page = await app.firstWindow();
  page.setDefaultTimeout(7000);
  await app.evaluate(({BrowserWindow, Menu}) => {
    const wc = BrowserWindow.getAllWindows()[0].webContents;
    // Reproduce missing native metadata even on platforms that select on right-click.
    wc.prependListener('context-menu', (_, params) => {
      if (globalThis.omitWord) {
        params.selectionText = '';
        params.misspelledWord = '';
        params.dictionarySuggestions = [];
      }
    });
    Menu.prototype.popup = function () { globalThis.menu = this; };
  });
  await page.getByRole('button', {name:'Search', exact:true}).waitFor();
  const text = 'Check recieve, please.';
  const note = await page.evaluate(async content => (await fetch('/api/blocks', {method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify({title:'Demo',label:'spell-demo',content})})).json(), text);
  await page.reload();
  await page.getByRole('button',{name:'Search',exact:true}).click();
  const search = page.getByPlaceholder('Search blocks or create new...');
  await search.fill('spell-demo');
  await search.press('Enter');
  const editor = page.locator('#block-tab-panel-' + note.id + ' .cm-content').first();
  await editor.getByText(text).waitFor();
  for (const [length, omitWord] of [[0, false], [7, false], [8, false], [0, true]]) {
    await editor.fill(text);
    await page.keyboard.press('ControlOrMeta+Home');
    for(let i=0;i<6;i++) await page.keyboard.press('ArrowRight');
    for(let i=0;i<length;i++) await page.keyboard.press('Shift+ArrowRight');
    const point = await editor.evaluate(el=>{
      const r=document.createRange();
      const node=el.querySelector('.cm-line').firstChild;
      r.setStart(node,8);r.setEnd(node,9);
      const box=r.getBoundingClientRect();
      return {x:box.x+2,y:box.y+5};
    });
    await app.evaluate((_, omit) => {
      globalThis.menu = null;
      globalThis.omitWord = omit;
    }, omitWord);
    await page.mouse.click(point.x, point.y, { button: 'right' });
    for (let i = 0; i < 30 && !await app.evaluate(() => !!globalThis.menu); i++) {
      await page.waitForTimeout(50);
    }
    const offered = await app.evaluate(() => {
      const fix = globalThis.menu?.items.find(item => item.label === 'receive');
      fix?.click();
      return !!fix;
    });
    assert.ok(offered, 'Expected receive in the Electron menu. This test requires an English spelling dictionary.');
    await editor.getByText('Check receive, please.', { exact: true }).waitFor();
    console.log('Corrected only the word', { length, omitWord });
  }
  await page.waitForFunction(async id => {
    const response = await fetch('/api/blocks/' + id);
    return (await response.json()).content === 'Check receive, please.';
  }, note.id, { polling: 100 });
} finally {
  await app.close();
  await fs.rm(root,{recursive:true,force:true});
}
