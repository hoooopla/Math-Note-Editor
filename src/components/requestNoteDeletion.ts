import { buildBacklinkIndex, findBacklinkOccurrences } from '../lib/backlinks';
import { useStore } from '../store';

export function requestNoteDeletion(id: string) {
    const store = useStore.getState();
    const note = store.blocksById[id];
    if (!note || store.viewOnlyBlocks[id]) return;

    const blocks = Object.values(store.blocksById);
    const sources = (buildBacklinkIndex(blocks)[note.label] ?? []).filter(source => source !== id);
    let count = 0;
    let exact = true;
    for (const source of sources) {
        const parent = store.blocksById[source];
        // Unloaded notes store each target once, even for repeated links.
        if (parent.content === undefined) {
            exact = false;
            count++;
        } else {
            count += findBacklinkOccurrences(parent.content, parent.label, note.label).length;
        }
    }
    const links = count
        ? `${exact ? '' : 'At least '}${count} reference${count === 1 ? '' : 's'} in ${sources.length} other note${sources.length === 1 ? '' : 's'} will show a missing block.`
        : 'No other notes reference this note.';
    const descendants = blocks.filter(other => other.label.startsWith(note.label + '/')).map(other => other.id);
    const children = descendants.length
        ? 'Child notes will be kept.' : 'This note has no child notes.';
    void store.requestWorkspaceAction('Delete note', `${links} ${children} You can undo this deletion.`, async () => {
        const current = useStore.getState();
        const target = current.blocksById[id];
        if (!target || current.viewOnlyBlocks[id] || target.title !== note.title || target.label !== note.label) {
            throw new Error('The note changed. Review it before deleting.');
        }
        await current.deleteBlock(id);
    }, { deletion: { sources, children: descendants }, notes: [{ title: note.title, label: note.label }], destructive: true });
}
