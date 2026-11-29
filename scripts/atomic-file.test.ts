import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { atomicWriteFile, backupFile } from "../src/lib/atomic-file";

async function withTemporaryDirectory(run: (directory: string) => Promise<void>) {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), "math-note-atomic-save-"));
    try {
        await run(directory);
    } finally {
        await fs.rm(directory, { recursive: true, force: true });
    }
}

test("atomically replaces a file and keeps its previous contents as a backup", async () => {
    await withTemporaryDirectory(async directory => {
        const filePath = path.join(directory, "note.md");
        const backupPath = path.join(directory, ".math-note-backups", "note.md.bak");
        await atomicWriteFile(filePath, "first version", { backupPath });
        await assert.rejects(fs.access(backupPath));

        await atomicWriteFile(filePath, "second version", { backupPath });

        assert.equal(await fs.readFile(filePath, "utf-8"), "second version");
        assert.equal(await fs.readFile(backupPath, "utf-8"), "first version");
        assert.deepEqual((await fs.readdir(directory)).sort(), [".math-note-backups", "note.md"]);
    });
});

test("serializes overlapping saves so the backup is the immediately previous version", async () => {
    await withTemporaryDirectory(async directory => {
        const filePath = path.join(directory, "setting", "settings.json");
        const backupPath = path.join(directory, ".math-note-backups", "setting", "settings.json.bak");
        await atomicWriteFile(filePath, "one", { backupPath });
        await Promise.all([
            atomicWriteFile(filePath, "two", { backupPath }),
            atomicWriteFile(filePath, "three", { backupPath })
        ]);

        assert.equal(await fs.readFile(filePath, "utf-8"), "three");
        assert.equal(await fs.readFile(backupPath, "utf-8"), "two");
    });
});

test("can refresh a backup without changing the source", async () => {
    await withTemporaryDirectory(async directory => {
        const filePath = path.join(directory, "deleted-note.md");
        const backupPath = path.join(directory, ".math-note-backups", "deleted-note.md.bak");
        await atomicWriteFile(filePath, "recover me");
        await backupFile(filePath, backupPath);

        assert.equal(await fs.readFile(filePath, "utf-8"), "recover me");
        assert.equal(await fs.readFile(backupPath, "utf-8"), "recover me");
    });
});

test('retries a briefly locked replacement while retaining the original until rename succeeds', async t => {
    await withTemporaryDirectory(async directory => {
        const target = path.join(directory, 'locked.md');
        await atomicWriteFile(target, 'original');
        const rename = fs.rename.bind(fs);
        let attempts = 0;
        t.mock.method(fs, 'rename', async (source, destination) => {
            if (destination === target && ++attempts < 3) {
                assert.equal(await fs.readFile(target, 'utf8'), 'original');
                throw Object.assign(new Error('Temporary sharing violation'), { code: 'EPERM' });
            }
            return rename(source, destination);
        });
        await atomicWriteFile(target, 'replacement');
        assert.equal(attempts, 3);
        assert.equal(await fs.readFile(target, 'utf8'), 'replacement');
        assert.equal(await fs.readFile(target + '.bak', 'utf8'), 'original');
        assert.deepEqual((await fs.readdir(directory)).sort(), ['locked.md', 'locked.md.bak']);
    });
});

test('a persistent lock is bounded and leaves the note, backup, and write queue usable', async t => {
    await withTemporaryDirectory(async directory => {
        const target = path.join(directory, 'busy.md');
        await atomicWriteFile(target, 'original');
        const rename = fs.rename.bind(fs);
        let attempts = 0;
        const replacement = t.mock.method(fs, 'rename', async (source, destination) => {
            if (destination === target) {
                attempts++;
                throw Object.assign(new Error('Still locked'), { code: 'EBUSY' });
            }
            return rename(source, destination);
        });
        await assert.rejects(atomicWriteFile(target, 'unsaved'), { code: 'EBUSY' });
        assert.equal(attempts, 9);
        assert.equal(await fs.readFile(target, 'utf8'), 'original');
        assert.equal(await fs.readFile(target + '.bak', 'utf8'), 'original');
        assert.deepEqual((await fs.readdir(directory)).sort(), ['busy.md', 'busy.md.bak']);
        replacement.mock.restore();
        await atomicWriteFile(target, 'next save');
        assert.equal(await fs.readFile(target, 'utf8'), 'next save');
    });
});

test('does not retry unrelated replacement errors or remove the original', async t => {
    await withTemporaryDirectory(async directory => {
        const target = path.join(directory, 'full.md');
        await atomicWriteFile(target, 'original');
        const rename = fs.rename.bind(fs);
        let attempts = 0;
        t.mock.method(fs, 'rename', async (source, destination) => {
            if (destination === target) {
                attempts++;
                throw Object.assign(new Error('Disk full'), { code: 'ENOSPC' });
            }
            return rename(source, destination);
        });
        await assert.rejects(atomicWriteFile(target, 'unsaved'), { code: 'ENOSPC' });
        assert.equal(attempts, 1);
        assert.equal(await fs.readFile(target, 'utf8'), 'original');
        assert.deepEqual((await fs.readdir(directory)).sort(), ['full.md', 'full.md.bak']);
    });
});

test('does not overwrite an external replacement while waiting for a lock', async t => {
    await withTemporaryDirectory(async directory => {
        const target = path.join(directory, 'external.md');
        await atomicWriteFile(target, 'original');
        const rename = fs.rename.bind(fs);
        let attempts = 0;
        t.mock.method(fs, 'rename', async (source, destination) => {
            if (destination === target && ++attempts === 1) {
                const outside = path.join(directory, 'external-update.tmp');
                await fs.writeFile(outside, 'external version');
                await rename(outside, target);
                throw Object.assign(new Error('Sharing violation'), { code: 'EPERM' });
            }
            return rename(source, destination);
        });
        await assert.rejects(atomicWriteFile(target, 'stale replacement'), { code: 'ESTALE' });
        assert.equal(await fs.readFile(target, 'utf8'), 'external version');
        assert.deepEqual((await fs.readdir(directory)).sort(), ['external.md', 'external.md.bak']);
    });
});
