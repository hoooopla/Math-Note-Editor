import { useEffect, useRef, useState } from 'react';
import { driveConflictId, keepBothDriveVersions, refreshDriveNotes, useStore, type BlockData } from '../store';
import { googleDriveWorkspace, previewDriveConflict } from '../lib/google-drive-workspace';
import { DriveDiagnostics } from './DriveDiagnostics';

export function DriveSync() {
    const [warning, setWarning] = useState('');
    const [retry, setRetry] = useState(0);
    const [review, setReview] = useState(false);
    const id = useStore(() => driveConflictId());
    const draft = useStore(state => id ? state.blocksById[id] : undefined);
    useEffect(() => {
        let pending: AbortController | undefined;
        const poll = async () => {
            if (pending || document.hidden || !navigator.onLine) return;
            const controller = new AbortController();
            pending = controller;
            const timeout = window.setTimeout(() => controller.abort(), 30000);
            try {
                await refreshDriveNotes(controller.signal);
                if (pending === controller) setWarning('');
            } catch {
                if (pending === controller) setWarning('Drive updates delayed. Retrying automatically.');
            } finally {
                clearTimeout(timeout);
                if (pending === controller) pending = undefined;
            }
        };
        const stop = () => { pending?.abort(); pending = undefined; };
        const visibility = () => { if (document.hidden) stop(); else void poll(); };
        if (retry) void poll();
        const interval = window.setInterval(poll, 10000);
        document.addEventListener('visibilitychange', visibility);
        window.addEventListener('online', poll);
        window.addEventListener('pageshow', poll);
        return () => {
            stop();
            clearInterval(interval);
            document.removeEventListener('visibilitychange', visibility);
            window.removeEventListener('online', poll);
            window.removeEventListener('pageshow', poll);
        };
    }, [retry]);
    if (!draft && warning && googleDriveWorkspace.requiresSignIn) return (
        <div role="status" className="px-4 py-2 text-sm text-primary">
            Drive updates paused. <button className="underline" onClick={() => {
                void googleDriveWorkspace.renewSession().then(() => setRetry(n => n + 1))
                    .catch(() => setWarning('Drive updates paused.'));
            }}>Reconnect Drive</button>
        </div>
    );
    if (!draft) return warning ? <div role="status" className="px-4 py-2 text-sm text-amber-400">{warning}</div> : null;
    return <>
        <div role="alert" className="mx-3 mt-2 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-amber-500/40 bg-amber-500/10 p-3 text-sm text-primary">
            <span className="min-w-0 break-words">“{draft.title}” changed in Google Drive. Your edits are still local.</span>
            <DriveDiagnostics compact />
            <button className="rounded bg-blue-600 px-3 py-1 text-white" onClick={() => setReview(true)}>Review conflict</button>
        </div>
        {review && <Review key={id} draft={draft} close={() => setReview(false)} />}
    </>;
}

function Review({ draft, close }: { draft: BlockData; close: () => void }) {
    const dialog = useRef<HTMLDialogElement>(null);
    const [remote, setRemote] = useState<BlockData>();
    const [error, setError] = useState('');
    const [busy, setBusy] = useState(false);
    const [retry, setRetry] = useState(0);
    useEffect(() => {
        const node = dialog.current!;
        node.showModal();
        return () => node.close();
    }, []);
    useEffect(() => {
        let active = true;
        setRemote(undefined);
        setError('');
        previewDriveConflict(draft).then(({ block }) => {
            if (active) setRemote(block);
        }).catch(() => {
            if (active) setError('Could not verify the Drive note. Your draft has been kept.');
        });
        return () => { active = false; };
    }, [draft, retry]);
    const save = async () => {
        if (!remote || busy) return;
        setBusy(true);
        try { await keepBothDriveVersions(draft, remote); close(); }
        catch (e) { setError(e instanceof Error ? e.message : 'Could not save the copy.'); }
        finally { setBusy(false); }
    };
    return <dialog ref={dialog} aria-label="Review conflict"
        onCancel={event => { event.preventDefault(); if (!busy) close(); }}
        className="m-auto max-h-[90dvh] w-[94vw] max-w-3xl overflow-auto rounded-xl border border-outline bg-surface p-4 text-primary backdrop:bg-black/60">
        <h2 className="text-lg font-bold">Review conflict</h2>
        <p className="my-2 text-sm">Choose “Keep both” to save your draft as a separate note. The original note will show the Drive version.</p>
        <div className="grid gap-3 sm:grid-cols-2">
            {[draft, remote].map((note, i) => <section key={i} className="min-w-0 rounded-lg border border-outline bg-base p-3">
                <h3 className="text-sm font-semibold text-secondary">{i ? 'Google Drive' : 'Your draft'}</h3>
                {note ? <>
                    <div className="break-words font-bold">{note.title}</div>
                    <div className="break-all font-mono text-xs text-secondary">{note.label}</div>
                    <pre tabIndex={0} className="mt-2 max-h-[28dvh] overflow-auto whitespace-pre-wrap break-words font-sans sm:max-h-[45dvh]">{note.content}</pre>
                </> : !error && 'Loading…'}
            </section>)}
        </div>
        {error && <p role="alert" className="mt-2 text-red-400">{error}</p>}
        <div className="mt-4 flex justify-end gap-3">
            <button disabled={busy} onClick={close}>Cancel</button>
            {error ? <button onClick={() => setRetry(n => n + 1)}>Refresh versions</button> :
                <button disabled={!remote || busy} onClick={save} className="rounded bg-blue-600 px-4 py-2 text-white disabled:opacity-50">{busy ? 'Saving…' : 'Keep both'}</button>}
        </div>
    </dialog>;
}
