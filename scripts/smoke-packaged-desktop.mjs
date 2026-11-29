import fs from 'node:fs/promises';
import path from 'node:path';
import { spawn } from 'node:child_process';

const project = path.resolve(import.meta.dirname, '..');
const release = path.resolve(process.env.MATH_NOTE_PACKAGED_DIR || path.join(project, 'release'));
const directories = (await fs.readdir(release, { withFileTypes: true })).filter(item => item.isDirectory());
const candidates = [];
for (const directory of directories) {
    const base = path.join(release, directory.name);
    if (process.platform === 'darwin') {
        for (const item of await fs.readdir(base, { withFileTypes: true })) {
            if (item.isDirectory() && item.name.endsWith('.app')) candidates.push(path.join(base, item.name, 'Contents/MacOS/Math Note Editor'));
        }
    } else if (directory.name.includes('unpacked')) {
        candidates.push(path.join(base, process.platform === 'win32' ? 'Math Note Editor.exe' : 'math-note-editor'));
    }
}
const executable = (await Promise.all(candidates.map(async candidate => {
    try { const info = await fs.stat(candidate); return info.isFile() ? { candidate, time: info.mtimeMs } : null; } catch { return null; }
}))).filter(Boolean).sort((a, b) => b.time - a.time)[0]?.candidate;
if (!executable) throw new Error(`No packaged desktop executable found in ${release}`);
console.log(`Testing packaged executable: ${executable}`);
const child = spawn(process.execPath, [path.join(project, 'scripts/smoke-desktop-security.mjs')], {
    cwd: project, env: { ...process.env, MATH_NOTE_PACKAGED_EXECUTABLE: executable }, stdio: 'inherit'
});
child.on('error', error => { console.error(error); process.exitCode = 1; });
child.on('exit', code => { process.exitCode = code ?? 1; });
