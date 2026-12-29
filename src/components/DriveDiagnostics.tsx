import React, { useEffect, useState, useSyncExternalStore } from 'react';
import { clearLog, downloadLog, eventCount, recordingSince, setRecording, storageFailed, subscribeLog } from '../lib/drive-diagnostics';

export function DriveDiagnostics({ compact = false }: { compact?: boolean }) {
    const since = useSyncExternalStore(subscribeLog, recordingSince);
    const failed = useSyncExternalStore(subscribeLog, storageFailed);
    const [count, setCount] = useState(0);
    const [now, setNow] = useState(Date.now);
    const [error, setError] = useState(false);
    useEffect(() => {
        if (compact) return;
        const refresh = () => { void eventCount().then(setCount, () => setError(true)); };
        refresh();
        const unsubscribe = subscribeLog(refresh);
        const timer = setInterval(() => setNow(Date.now()), 10000);
        return () => { unsubscribe(); clearInterval(timer); };
    }, [compact]);
    if (compact && !since) return null;
    const download = <button type="button" className="rounded border border-outline px-2 py-1 text-sm text-primary hover:bg-outline"
        onClick={() => downloadLog().catch(() => setError(true))}>Download diagnostics</button>;
    const warning = (failed || error) && <p role="alert">Diagnostics storage unavailable. Check browser storage.</p>;
    if (compact) return <div>{download}{warning}</div>;
    return <section className="space-y-4 text-sm text-primary">
        <h3 className="text-base font-semibold">Google Drive diagnostics</h3>
        <label className="flex items-center gap-2">
            <input type="checkbox" checked={!!since} onChange={e => {
                try { setRecording(e.target.checked); setNow(Date.now()); }
                catch { setError(true); }
            }} />
            Enable Drive diagnostics
        </label>
        <p className="text-secondary">This browser keeps the last 1,000 events across reloads. Changes apply immediately.
            The log includes timestamps, anonymous file numbers, versions, sampled editing activity, page visibility and save outcomes. Note text, names and credentials are excluded.</p>
        <p>{count} events{since ? ' · Recording for ' + Math.max(0, Math.floor((now - since) / 60000)) + ' min' : ''}</p>
        <div className="flex flex-wrap gap-3">{download}
            <button type="button" className="rounded px-2 py-1 hover:bg-outline" onClick={() => clearLog().catch(() => setError(true))}>Clear log</button>
        </div>
        {warning}
    </section>;
}
