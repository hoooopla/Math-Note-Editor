import { useState } from 'react';
import { findBacklinkOccurrences } from '../lib/backlinks';
import { useStore } from '../store';

function Preview({ id, target }: { id: string; target?: string }) {
    const note = useStore(state => state.blocksById[id]);
    const [open, setOpen] = useState(false);
    const [failed, setFailed] = useState(false);
    if (!note) return null;
    const body = note.content;
    const hits = open && target && body !== undefined ? findBacklinkOccurrences(body, note.label, target) : [];
    return <li className="min-w-0 rounded-lg border border-outline bg-base/60 hover:border-accent/60">
        <button type="button" aria-expanded={open} aria-label={note.title || note.label}
            className="block w-full rounded-lg px-3 py-2.5 text-left focus-visible:outline-accent"
            onClick={() => {
                setOpen(!open);
                if (!open && body === undefined) {
                    setFailed(false);
                    void useStore.getState().loadBlockContent(id).then(() => {
                        setFailed(useStore.getState().blocksById[id]?.content === undefined);
                    }).catch(() => setFailed(true));
                }
            }}>
            <span className="block break-words font-semibold text-primary">{note.title || 'Untitled note'}</span>
            <span className="mt-0.5 block break-all text-xs text-secondary"><span className="mr-1 font-sans">Label:</span><span className="font-mono">{note.label}</span></span>
        </button>
        {open && <div className="mx-3 break-words border-t border-outline py-2 text-xs">
            {body === undefined ? (failed ? 'Preview unavailable' : 'Loading…') :
                !target ? <p>{body.slice(0, 160)}{body.length > 160 && '…'}</p> :
                hits.length ? hits.map(({ from, to }) => <p className="my-1" key={from}>
                    {body.slice(Math.max(0, from - 45), from)}
                    <mark className="rounded bg-red-500/20 text-primary">{body.slice(from, to)}</mark>
                    {body.slice(to, to + 45)}
                </p>) : 'Reference no longer found.'}
            <button type="button" className="py-1 text-accent" onClick={() => {
                const store = useStore.getState();
                store.cancelWorkspaceAction();
                store.openBlockInTab(id, true);
            }}>Cancel deletion and open note ↗</button>
        </div>}
    </li>;
}

export function DeletionDetails({ sources, children, label }: { sources: string[]; children: string[]; label: string }) {
    return <div className="max-h-48 overflow-y-auto">
        {[sources, children].map((ids, index) => ids.length > 0 && <details key={index}>
            <summary className="cursor-pointer py-1 text-primary">
                {index ? 'Child notes kept' : 'Notes with broken references'} ({ids.length})
            </summary>
            <ul className="my-1 space-y-1.5">{ids.map(id => <Preview key={id} id={id} target={index ? undefined : label} />)}</ul>
        </details>)}
    </div>;
}
