import { parseEmbeddedLinks, resolveEmbeddedLabel } from "./embedded-link-syntax";

export const EMBEDDED_PREFETCH_MAX_CONCURRENCY = 4;
export const EMBEDDED_PREFETCH_MAX_DEPTH = 3;
export const EMBEDDED_PREFETCH_MAX_BLOCKS = 40;
export const EMBEDDED_PREFETCH_AHEAD_SCREENS = 4;
// A small repeated graph is cheap to keep ready. Large graphs load nearby
// editors first, then walk the rest of the active tree after startup.
export const EMBEDDED_PREFETCH_EAGER_UNIQUE_LIMIT = 5;
export const EMBEDDED_PREFETCH_EAGER_ROOT_LIMIT = 12;

type PrefetchPriority = "viewport" | "descendant";
type QueuedPrefetch = {
    run: () => Promise<void>;
    priority: number;
    order: number;
};

interface EmbeddedPrefetchState {
    blocksById: Record<string, { content?: string; label?: string }>;
    activeTab?: string | null;
    backendMode?: string;
    blockIdByLabel: Record<string, string>;
    blockLoadErrors: Record<string, string>;
    openTabs: string[];
    loadBlockContent: (id: string) => Promise<void>;
}

let getState: (() => EmbeddedPrefetchState) | undefined;

/** The workspace owns note state; prefetch only owns scheduling and budgets. */
export function configureEmbeddedPrefetch(readState: () => EmbeddedPrefetchState) {
    getState = readState;
}

function currentState() {
    if (!getState) throw new Error("Embedded prefetch must be configured by the workspace store.");
    return getState();
}

const queue = new Map<string, QueuedPrefetch>();
const inFlight = new Set<string>();
const pendingPromises = new Map<string, Promise<void>>();
const eagerIdsByRoot = new Map<string, Set<string>>();
let workspaceGeneration = 0;
let enqueueOrder = 0;

function drainQueue() {
    const constrained = currentState().backendMode === "google" ||
        (typeof matchMedia === "function" && matchMedia("(pointer: coarse)").matches);
    while (inFlight.size < (constrained ? 2 : EMBEDDED_PREFETCH_MAX_CONCURRENCY)) {
        const next = Array.from(queue.entries()).sort((a, b) =>
            a[1].priority - b[1].priority || a[1].order - b[1].order
        )[0];
        if (!next) return;
        const [id, task] = next;
        queue.delete(id);
        inFlight.add(id);
        void task.run().catch(error => console.warn("Embedded note prefetch failed", error)).finally(() => {
            inFlight.delete(id);
            drainQueue();
        });
    }
}

export function scheduleEmbeddedBlockPrefetch(
    id: string,
    load: () => Promise<void>,
    priority: PrefetchPriority = "viewport"
): Promise<void> {
    // A failed automatic load remains an explicit, retryable UI state. Do not
    // let another viewport/prefetch effect immediately hide the error by
    // issuing an unrequested second attempt.
    if (currentState().blockLoadErrors[id]) return Promise.resolve();
    const generation = workspaceGeneration;
    const taskKey = `${generation}:${id}`;
    const existing = pendingPromises.get(taskKey);
    if (existing) {
        const queued = queue.get(taskKey);
        if (queued && priority === "viewport") queued.priority = 0;
        return existing;
    }
    let resolveTask!: () => void;
    let rejectTask!: (error: unknown) => void;
    const promise = new Promise<void>((resolve, reject) => {
        resolveTask = resolve;
        rejectTask = reject;
    });
    pendingPromises.set(taskKey, promise);
    queue.set(taskKey, {
        priority: priority === "viewport" ? 0 : 1,
        order: enqueueOrder++,
        run: async () => {
            try {
                if (generation === workspaceGeneration) await load();
                resolveTask();
            } catch (error) {
                rejectTask(error);
                throw error;
            } finally {
                pendingPromises.delete(taskKey);
            }
        }
    });
    drainQueue();
    return promise;
}

interface PrefetchContext {
    remaining: number;
    seenIds: Set<string>;
    eagerIds: Set<string>;
}

function enqueueOpenDescendants(content: string, parentLabel: string, depth: number, context: PrefetchContext) {
    if (depth > EMBEDDED_PREFETCH_MAX_DEPTH || context.remaining <= 0) return;
    const state = currentState();
    const generation = workspaceGeneration;
    const openLinks = parseEmbeddedLinks(content).filter(link => link.open);
    const uniqueIds = new Set(openLinks.map(link => state.blockIdByLabel[resolveEmbeddedLabel(link, parentLabel)]).filter(Boolean));
    const eager = uniqueIds.size <= EMBEDDED_PREFETCH_EAGER_UNIQUE_LIMIT;
    let eagerCount = 0;
    for (const link of openLinks) {
        if (context.remaining <= 0) break;
        const label = resolveEmbeddedLabel(link, parentLabel);
        const id = state.blockIdByLabel[label];
        if (!id || context.seenIds.has(id)) continue;
        context.seenIds.add(id);
        context.remaining -= 1;
        if ((!eager && eagerCount >= EMBEDDED_PREFETCH_EAGER_UNIQUE_LIMIT) ||
            (!context.eagerIds.has(id) && context.eagerIds.size >= EMBEDDED_PREFETCH_EAGER_ROOT_LIMIT)) {
            continue;
        }
        eagerCount += 1;
        context.eagerIds.add(id);
        void scheduleEmbeddedBlockPrefetch(id, async () => {
            const before = currentState().blocksById[id];
            if (before?.content === undefined) await currentState().loadBlockContent(id);
        }, "descendant").then(() => {
            if (generation !== workspaceGeneration) return;
            const loaded = currentState().blocksById[id];
            if (loaded?.content !== undefined && depth < EMBEDDED_PREFETCH_MAX_DEPTH) {
                enqueueOpenDescendants(loaded.content, label, depth + 1, context);
            }
        }).catch(() => undefined);
    }
}

export function scheduleEmbeddedDescendantPrefetch(content: string, parentLabel: string, alreadyVisitedIds: string[] = []) {
    const state = currentState();
    const rootId = alreadyVisitedIds[0] || state.blockIdByLabel[parentLabel] || parentLabel;
    for (const id of eagerIdsByRoot.keys()) {
        if (!state.openTabs.includes(id) && id !== rootId) eagerIdsByRoot.delete(id);
    }
    let eagerIds = eagerIdsByRoot.get(rootId);
    if (!eagerIds) {
        eagerIds = new Set<string>();
        eagerIdsByRoot.set(rootId, eagerIds);
    }
    const context: PrefetchContext = {
        remaining: EMBEDDED_PREFETCH_MAX_BLOCKS,
        seenIds: new Set(alreadyVisitedIds),
        eagerIds
    };
    enqueueOpenDescendants(content, parentLabel, 1, context);
}

export function getEmbeddedPrefetchStateForTests() {
    return { queued: queue.size, inFlight: inFlight.size };
}

export function resetEmbeddedPrefetchWorkspace() {
    workspaceGeneration += 1;
    eagerIdsByRoot.clear();
}

// The short eager pass above handles first paint. The second pass walks unique
// notes breadth first, without creating an editor or expanding a closed link.
// Yield even for cached sources so a large graph cannot monopolize a frame.
export async function prepareExpandedTab(
    rootId: string, signal: AbortSignal,
    yieldTurn: () => Promise<void> = () => new Promise(resolve => setTimeout(resolve, 0)),
    linksIn: typeof parseEmbeddedLinks = parseEmbeddedLinks
) {
    const generation = workspaceGeneration;
    const active = () => !signal.aborted && generation === workspaceGeneration &&
        currentState().activeTab === rootId;
    const pending = [rootId];
    const seen = new Set(pending);
    const batch = currentState().backendMode === "google" ? 1 : 3;
    for (let start = 0; start < pending.length && active(); ) {
        const ids = pending.slice(start, start + batch);
        await Promise.all(ids.map(async id => {
            if (currentState().blocksById[id]?.content === undefined) {
                await scheduleEmbeddedBlockPrefetch(id, () => currentState().loadBlockContent(id), "descendant")
                    .catch(() => undefined);
            }
            if (!active()) return;
            const state = currentState();
            const block = state.blocksById[id];
            if (block?.content === undefined || !block.label) return;
            for (const link of linksIn(block.content)) {
                if (!link.open) continue;
                const child = state.blockIdByLabel[resolveEmbeddedLabel(link, block.label)];
                if (!child || seen.has(child)) continue;
                seen.add(child);
                pending.push(child);
            }
        }));
        if (start + ids.length < pending.length && active()) await yieldTurn();
        start += ids.length;
    }
    return seen;
}
