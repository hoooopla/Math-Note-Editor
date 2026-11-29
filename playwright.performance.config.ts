import { defineConfig } from 'playwright/test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const port = process.env.PLAYWRIGHT_PORT || '3100';
const testWorkspace = mkdtempSync(path.join(tmpdir(), 'math-note-performance-tests-'));
process.once('exit', () => rmSync(testWorkspace, { recursive: true, force: true }));

export default defineConfig({
    testDir: './tests',
    testMatch: ['performance.spec.ts', 'performance-equivalence.spec.ts'],
    snapshotPathTemplate: process.env.PERFORMANCE_SNAPSHOT_DIR
        ? `${process.env.PERFORMANCE_SNAPSHOT_DIR}/{testName}/{arg}{ext}` : undefined,
    workers: 1,
    fullyParallel: false,
    retries: 0,
    outputDir: '.playwright-results/performance',
    use: { baseURL: `http://127.0.0.1:${port}`, serviceWorkers: 'block', trace: 'retain-on-failure' },
    webServer: {
        command: `npm run dev:test -- --production --port ${port}`,
        env: { MATH_NOTE_WORKSPACE: testWorkspace },
        url: `http://127.0.0.1:${port}/api/runtime`,
        reuseExistingServer: false,
        timeout: 120_000
    }
});
