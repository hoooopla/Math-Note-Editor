// Serve only the static Pages artifact, without the workspace API or SPA fallback.
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import express from 'express';
import { chromium } from 'playwright';

const base = process.env.VITE_BASE_PATH || '/Math-Note-Editor/';
const { version } = JSON.parse(await readFile('package.json', 'utf8'));
const server = express().use(base, express.static('dist')).listen(0, '127.0.0.1');
let browser;
try {
    await once(server, 'listening');
    const origin = 'http://127.0.0.1:' + server.address().port;
    browser = await chromium.launch();
    const page = await browser.newPage({ serviceWorkers: 'block' });
    page.setDefaultTimeout(10000);
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    page.on('response', response => {
        const url = new URL(response.url());
        if (url.origin === origin && ['script', 'stylesheet', 'font'].includes(response.request().resourceType())
            && (!url.pathname.startsWith(base) || !response.ok())) {
            errors.push(response.status() + ' ' + url.pathname);
        }
    });
    await page.goto(origin + base);
    assert.deepEqual(errors, [], 'Pages startup failed: ' + errors.join(', '));
    await page.getByRole('button', { name: 'Choose Google Drive Folder' }).waitFor();
    await page.getByTestId('app-toolbar').getByRole('button', { name: 'Open Local Folder' }).waitFor();
    // Opening settings also exercises a lazy-loaded chunk under the repository path.
    await page.getByLabel('Open settings', { exact: true }).click();
    const info = await page.getByTestId('build-info').innerText();
    assert.ok(info.includes('Version ' + version), info);
    assert.deepEqual(errors, []);
    console.log('Pages workspace chooser and settings loaded at ' + base + ' for ' + version);
} finally {
    await browser?.close();
    server.close();
}
