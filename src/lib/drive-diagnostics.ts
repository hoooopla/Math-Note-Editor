import { buildInfo } from './build-info';

const preference = 'math-notes-drive-log-start';
const limit = 1000;
let started = 0;
try { started = Number(localStorage.getItem(preference)) || 0; } catch { /* Storage disabled */ }
let database: Promise<IDBDatabase> | undefined;
let failed = false;
const aliases = new Map<string, number>();
const firstEdits = new Map<string, number>();
const attempts = new Map<string, number>();
const session = Math.random().toString(36).slice(2, 10);
const listeners = new Set<() => void>();
function notify() { listeners.forEach(listener => listener()); }
export function subscribeLog(listener: () => void) {
    listeners.add(listener);
    return () => { listeners.delete(listener); };
}
export const recordingSince = () => started;
export const storageFailed = () => failed;

function openLog() {
    return database ??= new Promise<IDBDatabase>((resolve, reject) => {
        const request = indexedDB.open('math-notes-drive-diagnostics', 1);
        request.onupgradeneeded = () => request.result.createObjectStore('events', { autoIncrement: true });
        request.onerror = () => reject(request.error);
        request.onsuccess = () => resolve(request.result);
    });
}

async function access<T>(operation: (store: IDBObjectStore) => IDBRequest<T>, write = false) {
    const db = await openLog();
    return new Promise<T>((resolve, reject) => {
        const tx = db.transaction('events', write ? 'readwrite' : 'readonly');
        tx.onabort = () => reject(tx.error);
        const request = operation(tx.objectStore('events'));
        tx.oncomplete = () => resolve(request.result);
    });
}

export const eventCount = () => access(store => store.count());
export async function clearLog() {
    pending = [];
    clearTimeout(timer);
    await access(store => store.clear(), true);
    aliases.clear();
    attempts.clear();
    firstEdits.clear();
    failed = false;
    if (started) setRecording(true);
    notify();
}
export function setRecording(enabled: boolean) {
    const time = enabled ? Date.now() : 0;
    localStorage.setItem(preference, String(time));
    if (!enabled) {
        attempts.clear();
        firstEdits.clear();
    }
    lastSample.clear();
    started = time;
    notify();
}

type Metadata = { id: string; version?: string; modifiedTime?: string; sha256Checksum?: string };
type EventKind = 'refresh' | 'connect' | 'disconnect' | 'load' | 'save-start' | 'version-check' | 'version-accepted' | 'conflict' | 'save-complete' | 'failure' | 'stale-revision' | 'create';
function alias(id?: string) {
    if (!id) return undefined;
    if (!aliases.has(id)) aliases.set(id, aliases.size + 1);
    return aliases.get(id);
}
function version(value?: string) {
    return value && /^\d{1,24}$/.test(value) ? value : undefined;
}

type Activity = 'before-input' | 'editor-change' | 'composition-start' | 'composition-end'
    | 'autosave-scheduled' | 'autosave-fired' | 'page-hidden' | 'page-visible';
const lastSample = new Map<string, number>();

// Sample frequent signals independently so a stalled stage remains visible.
// Never pass DOM events, input data, document text or selection coordinates.
export function driveActivity(kind: Activity, fileId?: string) {
    if (!started || failed) return;
    const time = Date.now();
    const file = alias(fileId);
    if (kind === 'before-input' || kind === 'editor-change' || kind === 'autosave-scheduled') {
        const key = kind + file;
        if (time - (lastSample.get(key) ?? 0) < 1000) return;
        lastSample.set(key, time);
    }
    enqueue({ time, session, kind, file });
    if (kind === 'page-hidden') flush();
}

// Keep the first edit timestamp until autosave. No storage or text processing while typing.
export function noteDriveEdit(id?: string) {
    if (started && !failed && id && !firstEdits.has(id)) firstEdits.set(id, Date.now());
}

// Never serialize Drive objects, exception messages, user agents or note text.
export function driveEvent(kind: EventKind, folderId?: string, file?: Metadata, latest?: Metadata, status?: number) {
    if (!started || failed) return;
    const id = file?.id;
    if (id && kind === 'save-start') attempts.set(id, (attempts.get(id) ?? 0) + 1);
    const event = {
        time: Date.now(), session, kind, workspace: alias(folderId), file: alias(id),
        editedAt: id && kind === 'save-start' ? firstEdits.get(id) : undefined,
        attempt: id ? attempts.get(id) : undefined,
        cachedVersion: version(file?.version), driveVersion: version(latest?.version),
        modifiedAt: latest?.modifiedTime ? Date.parse(latest.modifiedTime) : undefined,
        comparison: latest && file ? file.sha256Checksum && latest.sha256Checksum
            ? file.sha256Checksum === latest.sha256Checksum ? 'same' : 'different' : 'unknown' : undefined,
        status, app: buildInfo.version,
        browser: /Firefox|FxiOS/.test(navigator.userAgent) ? 'Firefox' : /Chrome|CriOS/.test(navigator.userAgent)
            ? 'Chromium' : /Safari/.test(navigator.userAgent) ? 'Safari' : 'Other'
    };
    if (id && kind === 'save-start') firstEdits.delete(id);
    if (id && kind === 'save-complete') attempts.delete(id);
    enqueue(event);
    if (kind === 'conflict' || kind === 'failure' || kind === 'save-complete') queueMicrotask(flush);
}

// Batch the metadata check and upload into one transaction, outside the save path.
let timer: ReturnType<typeof setTimeout> | undefined;
if (typeof window !== 'undefined') window.addEventListener('pagehide', flush);
let pending: object[] = [];
function enqueue(event: object) {
    pending.push(event);
    if (pending.length === 1) timer = setTimeout(flush, 150);
}
function flush() {
    if (!pending.length) return;
    clearTimeout(timer);
    const batch = pending;
    pending = [];
    void access(store => {
        for (let i = 0; i < batch.length - 1; i++) store.add(batch[i]);
        const request = store.add(batch[batch.length - 1]);
        request.onsuccess = () => {
            const oldest = Number(request.result) - limit;
            if (oldest > 0) store.delete(IDBKeyRange.upperBound(oldest));
        };
        return request;
    }, true).then(notify, () => { failed = true; notify(); });
}

export async function downloadLog() {
    flush();
    const events = await access(store => store.getAll());
    const link = document.createElement('a');
    link.href = URL.createObjectURL(new Blob([JSON.stringify({ format: 1, events }, null, 2)], { type: 'application/json' }));
    link.download = 'drive-diagnostics-' + new Date().toISOString().replace(/:/g, '-') + '.json';
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 60000);
}
