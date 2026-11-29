import { api } from '../store/api';

export interface TextMatch { from: number; to: number }

export function findTextMatches(content: string, query: string, caseSensitive = false, wholeWord = false, limit = 500): TextMatch[] {
    if (!query) return [];
    // RegExp indices refer to the original string. Lowercasing the whole note
    // can change its length (for example, İ), shifting every later result.
    const literal = query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const expression = new RegExp(literal, caseSensitive ? 'gu' : 'giu');
    const matches: TextMatch[] = [];
    for (const found of content.matchAll(expression)) {
        const from = found.index;
        const to = from + found[0].length;
        const before = content[from - 1] || '';
        const after = content[to] || '';
        if (!wholeWord || (!/[\p{L}\p{N}_]/u.test(before) && !/[\p{L}\p{N}_]/u.test(after))) matches.push({ from, to });
        if (matches.length >= limit) break;
    }
    return matches;
}

export function matchExcerpt(content: string, match: TextMatch): { before: string; matched: string; after: string } {
    const start = Math.max(0, content.lastIndexOf('\n', match.from - 1) + 1, match.from - 45);
    const lineEnd = content.indexOf('\n', match.to);
    const end = Math.min(lineEnd < 0 ? content.length : lineEnd, match.to + 75);
    return {
        before: `${start > 0 && content[start - 1] !== '\n' ? '…' : ''}${content.slice(start, match.from)}`,
        matched: content.slice(match.from, match.to),
        after: `${content.slice(match.to, end)}${end < content.length && content[end] !== '\n' ? '…' : ''}`
    };
}

let cacheRevision = -1;
const bodyCache = new Map<string, string>();
// Keep a small, separate working set for query refinement without making
// outline/open-tab source availability depend on this cache's eviction policy.
export const ALL_NOTES_BODY_CACHE_BYTES = 4 * 1024 * 1024;
export const ALL_NOTES_BODY_CACHE_ENTRIES = 256;
const transientBodyCache = new Map<string, string>();
let transientBodyBytes = 0;

function forgetTransientBody(id: string) {
    const previous = transientBodyCache.get(id);
    if (previous === undefined) return;
    transientBodyBytes -= previous.length * 2;
    transientBodyCache.delete(id);
}

function rememberTransientBody(id: string, body: string) {
    forgetTransientBody(id);
    const bytes = body.length * 2;
    if (bytes > ALL_NOTES_BODY_CACHE_BYTES) return;
    while (transientBodyCache.size >= ALL_NOTES_BODY_CACHE_ENTRIES || transientBodyBytes + bytes > ALL_NOTES_BODY_CACHE_BYTES) {
        forgetTransientBody(transientBodyCache.keys().next().value!);
    }
    transientBodyCache.set(id, body);
    transientBodyBytes += bytes;
}
type PendingBodyRead = { promise: Promise<string | null>; consumers: Set<() => boolean> };
const pending = new Map<string, PendingBodyRead>();
const bodyEpoch = new Map<string, number>();
const cacheListeners = new Set<() => void>();
let cacheVersion = 0;
let cacheNotificationScheduled = false;

function notifyCacheChange() {
    cacheVersion += 1;
    if (cacheNotificationScheduled) return;
    cacheNotificationScheduled = true;
    setTimeout(() => {
        cacheNotificationScheduled = false;
        cacheListeners.forEach(listener => listener());
    }, 50);
}

export function subscribeBodyCache(listener: () => void) {
    cacheListeners.add(listener);
    return () => { cacheListeners.delete(listener); };
}

export function getBodyCacheVersion() { return cacheVersion; }

export function resetContentFindCache(workspaceRevision: number) {
    if (cacheRevision === workspaceRevision) return;
    cacheRevision = workspaceRevision;
    bodyCache.clear();
    transientBodyCache.clear();
    transientBodyBytes = 0;
    pending.clear();
    bodyEpoch.clear();
    notifyCacheChange();
}

export function invalidateIndexedBodies(ids: Iterable<string>) {
    let changed = false;
    for (const id of ids) {
        bodyCache.delete(id);
        forgetTransientBody(id);
        pending.delete(id);
        bodyEpoch.set(id, (bodyEpoch.get(id) ?? 0) + 1);
        changed = true;
    }
    if (changed) notifyCacheChange();
}

const transientReads: { cancelled: () => boolean; run: () => Promise<void>; skip: () => void }[] = [];
let activeTransientReads = 0;

function drainTransientReads() {
    for (let index = transientReads.length - 1; index >= 0; index--) {
        if (!transientReads[index].cancelled()) continue;
        const [task] = transientReads.splice(index, 1);
        task.skip();
    }
    while (activeTransientReads < 4 && transientReads.length) {
        const task = transientReads.shift()!;
        if (task.cancelled()) { task.skip(); continue; }
        activeTransientReads++;
        void task.run().finally(() => { activeTransientReads--; drainTransientReads(); });
    }
}

function transientRead<T>(read: () => Promise<T>, cancelled: () => boolean, onSkip: () => void): Promise<T | null> {
    return new Promise((resolve, reject) => {
        transientReads.push({ cancelled, skip: () => { onSkip(); resolve(null); }, run: async () => {
            try { resolve(await read()); } catch (error) { reject(error); }
        } });
        drainTransientReads();
    });
}

// All-notes results retain only excerpts, with a separately bounded source
// working set for query refinement. Other consumers continue sharing sources
// for open-tab traversal and outline parsing.
export async function readIndexedBody(id: string, workspaceRevision: number, retain = true, cancelled: () => boolean = () => false): Promise<string | null> {
    resetContentFindCache(workspaceRevision);
    if (bodyCache.has(id)) return bodyCache.get(id)!;
    if (!retain && transientBodyCache.has(id)) {
        const body = transientBodyCache.get(id)!;
        rememberTransientBody(id, body);
        return body;
    }
    const epoch = bodyEpoch.get(id) ?? 0;
    let task = pending.get(id);
    if (!task) {
        const consumers = new Set([cancelled]);
        let skipped = false;
        const promise = (retain ? api.loadBlockContent(id) : transientRead(() => api.loadBlockContent(id),
            () => [...consumers].every(isCancelled => isCancelled()), () => {
                skipped = true;
                if (pending.get(id) === task) pending.delete(id);
            })).then(block => {
            if (cacheRevision !== workspaceRevision || (bodyEpoch.get(id) ?? 0) !== epoch) return null;
            return block?.content ?? null;
        }).finally(() => { if (pending.get(id) === task) pending.delete(id); });
        task = { promise, consumers };
        if (!skipped) pending.set(id, task);
    } else task.consumers.add(cancelled);
    try {
        const body = await task.promise;
        if (body !== null && cacheRevision === workspaceRevision && (bodyEpoch.get(id) ?? 0) === epoch) {
            if (retain) {
                bodyCache.set(id, body);
                notifyCacheChange();
            } else rememberTransientBody(id, body);
        }
        return body;
    } finally { task.consumers.delete(cancelled); }
}

export function cachedBody(id: string) { return bodyCache.get(id); }

export interface SourceSearchNote { id: string; title: string; label: string }
export interface CompactSourceMatch {
    key: string;
    blockId: string;
    title: string;
    label: string;
    kind: 'title' | 'label' | 'content';
    match: TextMatch;
    excerpt: ReturnType<typeof matchExcerpt>;
    // A body is never retained in a search result. Metadata is already small
    // and may still be used by callers to identify a title/label target.
    content: string;
}
export const ALL_NOTES_MATCH_LIMIT = 1000;
export const ALL_NOTES_PER_NOTE_LIMIT = 200;
export const ALL_NOTES_READ_CONCURRENCY = 4;

/** Scan in bounded batches and publish note-ordered, compact results. Metadata
 * appears immediately; completed body matches are inserted within their note.
 * Each body's lifetime ends after its offsets and excerpts have been extracted.
 */
export async function scanAllNoteSources(options: {
    notes: SourceSearchNote[];
    query: string;
    caseSensitive: boolean;
    wholeWord: boolean;
    loadBody: (id: string) => Promise<string | null>;
    cancelled: () => boolean;
    publish: (results: CompactSourceMatch[], done: number, unreadable: number, finished: boolean) => void;
}) {
    const { notes, query, caseSensitive, wholeWord, loadBody, cancelled, publish } = options;
    if (!query || cancelled()) return;
    const metadata = new Map<number, CompactSourceMatch[]>();
    let metadataCount = 0;
    const compact = (note: SourceSearchNote, kind: CompactSourceMatch['kind'], content: string, match: TextMatch): CompactSourceMatch => ({
        key: `${note.id}:${kind}${kind === 'content' ? `:${match.from}` : ''}`,
        blockId: note.id, title: note.title || note.label, label: note.label,
        // Copy the small excerpt through JSON so sliced strings cannot keep an
        // entire large source body's backing allocation alive in the JS engine.
        kind, match, excerpt: JSON.parse(JSON.stringify(matchExcerpt(content, match))) as ReturnType<typeof matchExcerpt>,
        content: kind === 'content' ? '' : content
    });
    for (let index = 0; index < notes.length && metadataCount < ALL_NOTES_MATCH_LIMIT; index++) {
        const note = notes[index];
        const matches: CompactSourceMatch[] = [];
        for (const kind of ['title', 'label'] as const) {
            const match = findTextMatches(note[kind], query, caseSensitive, wholeWord, 1)[0];
            if (match && metadataCount++ < ALL_NOTES_MATCH_LIMIT) matches.push(compact(note, kind, note[kind], match));
        }
        if (matches.length) metadata.set(index, matches);
    }
    const completed: CompactSourceMatch[] = [];
    const publishThrough = (done: number, unreadable: number) => {
        const shown = completed.slice();
        for (const [index, matches] of metadata) {
            if (index < done) continue;
            shown.push(...matches);
            if (shown.length >= ALL_NOTES_MATCH_LIMIT) break;
        }
        publish(shown.slice(0, ALL_NOTES_MATCH_LIMIT), done, unreadable, done >= notes.length || completed.length >= ALL_NOTES_MATCH_LIMIT);
    };
    let unreadable = 0;
    publishThrough(0, unreadable);
    for (let start = 0; start < notes.length && completed.length < ALL_NOTES_MATCH_LIMIT; start += ALL_NOTES_READ_CONCURRENCY) {
        if (cancelled()) return;
        const batch = notes.slice(start, start + ALL_NOTES_READ_CONCURRENCY);
        const matches = await Promise.all(batch.map(async note => {
            let content: string | null;
            try { content = await loadBody(note.id); } catch { content = null; }
            if (cancelled()) return [];
            if (content === null) { unreadable++; return []; }
            return findTextMatches(content, query, caseSensitive, wholeWord, ALL_NOTES_PER_NOTE_LIMIT)
                .map(match => compact(note, 'content', content, match));
        }));
        if (cancelled()) return;
        for (let offset = 0; offset < batch.length && completed.length < ALL_NOTES_MATCH_LIMIT; offset++) {
            completed.push(...(metadata.get(start + offset) || []), ...matches[offset]);
            if (completed.length > ALL_NOTES_MATCH_LIMIT) completed.length = ALL_NOTES_MATCH_LIMIT;
        }
        publishThrough(start + batch.length, unreadable);
        // Let input, navigation, and paint proceed between source batches.
        await new Promise<void>(resolve => setTimeout(resolve, 0));
    }
}
