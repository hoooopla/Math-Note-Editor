import { defineConfig } from 'playwright/test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const port = process.env.PLAYWRIGHT_PORT || '3413';
const workspace = mkdtempSync(path.join(tmpdir(), 'math-note-release-tests-'));
process.once('exit', () => rmSync(workspace, { recursive: true, force: true }));
export default defineConfig({
    testDir: './tests', workers: 1, retries: 0,
    projects: [
        { name: 'chromium', testMatch: ['release-smoke.spec.ts', 'mobile-scroll.spec.ts'] },
        { name: 'webkit-mobile', testMatch: 'mobile-scroll.spec.ts', use: { browserName: 'webkit' } }
    ],
    outputDir: '.playwright-results/release',
    use: { baseURL: `http://127.0.0.1:${port}`, serviceWorkers: 'block', trace: 'retain-on-failure' },
    webServer: {
        command: `npm run dev:test -- --production --port ${port}`,
        env: { MATH_NOTE_WORKSPACE: workspace }, url: `http://127.0.0.1:${port}/api/runtime`,
        reuseExistingServer: false, timeout: 120_000
    }
});
