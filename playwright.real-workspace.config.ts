import { defineConfig } from 'playwright/test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const port = process.env.PLAYWRIGHT_PORT || '3100';
const inheritedWorkspace = process.env.MATH_NOTE_REAL_TEST_WORKSPACE;
const workspace = inheritedWorkspace || mkdtempSync(path.join(tmpdir(), 'math-note-real-workspace-'));
process.env.MATH_NOTE_REAL_TEST_WORKSPACE = workspace;
if (!inheritedWorkspace) {
    // Exercise startup identity fallback, not just notes created through the
    // API (which always writes an explicit ID). These files stay read-only.
    mkdirSync(path.join(workspace, 'legacy'), { recursive: true });
    for (const filename of ['legacy-startup.md', 'legacy/legacy-nested.md']) {
        const id = path.basename(filename, '.md');
        writeFileSync(path.join(workspace, filename), `---\ntitle: ${id}\nlabel: real:${id}\n---\nLegacy note without an explicit ID.\n`);
    }
    process.once('exit', () => rmSync(workspace, { recursive: true, force: true }));
}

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
