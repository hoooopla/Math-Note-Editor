import { defineConfig } from 'playwright/test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const port = process.env.PLAYWRIGHT_PORT || '3100';
const inheritedWorkspace = process.env.MATH_NOTE_REAL_TEST_WORKSPACE;
const workspace = inheritedWorkspace || mkdtempSync(path.join(tmpdir(), 'math-note-real-workspace-'));
process.env.MATH_NOTE_REAL_TEST_WORKSPACE = workspace;
if (!inheritedWorkspace) process.once('exit', () => rmSync(workspace, { recursive: true, force: true }));

export default defineConfig({
    testDir: './tests',
    testMatch: 'real-workspace.spec.ts',
    workers: 1,
    retries: 0,
    outputDir: '.playwright-results/real-workspace',
    use: { baseURL: `http://127.0.0.1:${port}`, serviceWorkers: 'block', trace: 'retain-on-failure' },
    webServer: {
        command: `npm run dev -- --production --port ${port}`,
        env: { MATH_NOTE_WORKSPACE: workspace, DISABLE_HMR: 'true' },
        url: `http://127.0.0.1:${port}/api/runtime`,
        reuseExistingServer: false,
        timeout: 120_000
    }
});
