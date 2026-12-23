// A live widget can move without changing its identity. Keep the mutable
// address on the mounted instance, never on a shared CodeMirror transaction.
export class EmbedPosition {
    private listeners = new Set<() => void>();
    constructor(readonly id: number, public pos: number, readonly length: number) {}

    move(pos: number) {
        if (pos === this.pos) return;
        this.pos = pos;
        this.listeners.forEach(listener => listener());
    }

    subscribe(listener: () => void) {
        this.listeners.add(listener);
        return () => this.listeners.delete(listener);
    }
}

export type EmbedPath = readonly { blockId: string; position: EmbedPosition }[];

// Activation stays on the same editor while the document moves. History,
// outline navigation and restored selections still use Markdown offsets.
export function activationKey(path: EmbedPath, child?: string) {
    const keys = path.map(({ blockId, position }) => `${blockId}#${position.id}`);
    if (child) keys.push(child);
    return JSON.stringify(keys);
}

export function sourcePath(path: EmbedPath) {
    return path.map(({ blockId, position }) => `${blockId}@${position.pos}`);
}

export function watchSourcePath(path: EmbedPath, update: () => void) {
    const remove = path.map(({ position }) => position.subscribe(update));
    update();
    return () => { for (const unsubscribe of remove) unsubscribe(); };
}

// Updating every descendant's DOM attribute on each ancestor edit wakes
// every intervening editor observer. Keep ancestor identities stable in the
// DOM and read the full source address only when a consumer needs it.
const hostPaths = new WeakMap<HTMLElement, EmbedPath>();

export function registerEmbedHost(host: HTMLElement, path: EmbedPath) {
    hostPaths.set(host, path);
    const parent = path.slice(0, -1);
    const { blockId, position } = path[path.length - 1];
    const update = () => {
        host.dataset.occurrenceKey = activationKey(parent, `${blockId}@${position.pos}`);
    };
    update();
    const remove = position.subscribe(update);
    return () => {
        remove();
        hostPaths.delete(host);
    };
}

export function hostSourceKey(host: HTMLElement | null) {
    const path = host && hostPaths.get(host);
    return path ? JSON.stringify(sourcePath(path)) : undefined;
}
