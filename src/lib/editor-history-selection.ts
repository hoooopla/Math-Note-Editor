/** In-memory editor coordinates. Never written to workspace files. */
export interface HistorySelection {
    ranges: Array<{ anchor: number; head: number; assoc: -1 | 0 | 1 }>;
    mainIndex: number;
    object?: { from: number; to: number; edge: 'before' | 'after' };
}

export interface HistoryEditorOrigin {
    tabId: string;
    blockId: string;
    occurrenceKey: string | null;
}

export interface HistoryEditorEdit {
    origin: HistoryEditorOrigin;
    before: HistorySelection;
    after: HistorySelection;
    userEvent: string;
}

export interface HistorySelectionRestore {
    origin: HistoryEditorOrigin;
    selection: HistorySelection;
}

export function historyEditorKey(origin: Pick<HistoryEditorOrigin, 'tabId' | 'blockId' | 'occurrenceKey'>) {
    return JSON.stringify([origin.tabId, origin.blockId, origin.occurrenceKey]);
}

function sameSelection(a: HistorySelection, b: HistorySelection) {
    return a.mainIndex === b.mainIndex && a.ranges.length === b.ranges.length &&
        a.ranges.every((range, index) => range.anchor === b.ranges[index].anchor && range.head === b.ranges[index].head);
}

export function continuousEditorEdits(previous?: HistoryEditorEdit, next?: HistoryEditorEdit) {
    if (!previous || !next) return !previous && !next;
    const groupable = (event: string) => event.startsWith('input.type') || event === 'delete.backward' || event === 'delete.forward';
    return groupable(previous.userEvent) && previous.userEvent === next.userEvent &&
        historyEditorKey(previous.origin) === historyEditorKey(next.origin) &&
        previous.after.ranges.length === 1 && next.before.ranges.length === 1 &&
        next.before.ranges[0].anchor === next.before.ranges[0].head &&
        sameSelection(previous.after, next.before);
}

const readers = new Map<string, () => HistorySelection>();
export function registerHistorySelectionReader(origin: HistoryEditorOrigin, read: () => HistorySelection) {
    const key = historyEditorKey(origin);
    readers.set(key, read);
    return () => { if (readers.get(key) === read) readers.delete(key); };
}

export function readHistorySelection(origin: HistoryEditorOrigin) {
    return readers.get(historyEditorKey(origin))?.();
}
