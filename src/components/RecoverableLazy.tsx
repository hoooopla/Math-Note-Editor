import React, { Component, lazy, useLayoutEffect, useRef, useState, type ComponentType, type ReactNode } from 'react';
import { useDialogFocus } from '../lib/use-dialog-focus';
import { useStore } from '../store';

interface RecoveryProps {
    recoveryLabel: string;
    onRecoveryClose: () => void;
    onRecoveryRetry?: () => void;
}

function PanelFailure({ label, onClose, onRetry }: { label: string; onClose: () => void; onRetry: () => void }) {
    const ref = useRef<HTMLDivElement>(null);
    const [reloading, setReloading] = useState(false);
    const [message, setMessage] = useState('');
    useDialogFocus(ref, true, () => { if (!reloading) onClose(); }, '[data-panel-retry]');
    useLayoutEffect(() => {
        // Disabling the focused Reload button can move focus to the page body.
        // Keep Escape/Tab in this dialog while the save is draining.
        if (reloading) ref.current?.focus({ preventScroll: true });
    }, [reloading]);
    const reload = async () => {
        setReloading(true);
        try {
            const store = useStore.getState();
            if (store.historyState.busy) throw new Error('An undo or redo is still running. Try again when it finishes.');
            await store.flushPendingSaves();
            if (useStore.getState().persistenceError) throw new Error('Some changes could not be saved. Close this message and resolve the save error before reloading.');
            window.location.reload();
        } catch {
            setMessage(useStore.getState().historyState.busy
                ? 'An undo or redo is still running. Try again when it finishes.'
                : 'Some changes could not be saved. Close this message and resolve the save error before reloading.');
            setReloading(false);
        }
    };
    return <div className="fixed inset-0 z-[11000] flex items-center justify-center bg-black/50 p-4" onMouseDown={event => {
        if (event.target === event.currentTarget && !reloading) onClose();
    }}>
        <div ref={ref} role="dialog" aria-modal="true" aria-busy={reloading} aria-label={`Could not open ${label}`}
             className="w-full max-w-md rounded-xl border border-outline bg-surface p-6 text-primary shadow-xl">
            <h2 className="text-lg font-semibold">Could not open {label}</h2>
            <p className="mt-3 text-secondary">Check your connection, then try again. Your notes are still open.</p>
            <p className="mt-2 text-sm text-secondary">If the app was updated, reload it to get the latest version. Changes will be saved before reloading.</p>
            {message && <p role="alert" className="mt-3 text-sm text-red-300">{message}</p>}
            <div className="mt-5 flex flex-wrap items-center justify-end gap-3">
                <button type="button" disabled={reloading} onClick={reload} className="mr-auto rounded px-2 py-1 text-sm text-secondary hover:text-primary disabled:opacity-50">{reloading ? 'Saving…' : 'Reload app'}</button>
                <button type="button" disabled={reloading} onClick={onClose} className="rounded px-3 py-2 hover:bg-outline disabled:opacity-50">Close</button>
                <button type="button" disabled={reloading} data-panel-retry onClick={onRetry} className="rounded bg-accent px-4 py-2 font-semibold text-white disabled:opacity-50">Retry</button>
            </div>
        </div>
    </div>;
}

class PanelBoundary extends Component<{ children: ReactNode; label: string; close: (error: unknown) => void; retry: (error: unknown) => void }, { failed: boolean; error?: unknown }> {
    state = { failed: false, error: undefined as unknown };
    static getDerivedStateFromError(error: unknown) { return { failed: true, error }; }
    render() {
        return this.state.failed ? <PanelFailure label={this.props.label} onClose={() => this.props.close(this.state.error)}
            onRetry={() => this.props.retry(this.state.error)} /> : this.props.children;
    }
}

async function retryModule<M>(load: () => Promise<M>, moduleName: string, error: unknown, attempt: number): Promise<M> {
    const message = error instanceof Error ? error.message : '';
    const address = message.match(/https?:\/\/[^\s)]+/)?.[0] || message.match(/Unable to preload CSS for (.+)$/)?.[1];
    if (address) {
        const url = new URL(address, window.location.href);
        const filename = url.pathname.split('/').at(-1) || '';
        if (url.origin === window.location.origin && filename.startsWith(`${moduleName}-`) && filename.endsWith('.css')) {
            const original = url.href;
            url.searchParams.set('panel_retry', String(attempt));
            await new Promise<void>((resolve, reject) => {
                const link = document.createElement('link');
                link.rel = 'stylesheet'; link.href = url.href;
                const timer = setTimeout(() => { link.remove(); reject(new Error(`Unable to preload CSS for ${url.href}`)); }, 15000);
                link.onload = () => { clearTimeout(timer); resolve(); };
                link.onerror = () => { clearTimeout(timer); link.remove(); reject(new Error(`Unable to preload CSS for ${url.href}`)); };
                document.head.append(link);
            });
            for (const link of document.querySelectorAll<HTMLLinkElement>('link[rel="stylesheet"]')) {
                if (link.href === original) link.remove();
            }
            return load();
        }
        // A failed module can remain in the browser's module map. Retrying the
        // identical import or resetting only the error boundary is insufficient.
        // Only retry this panel's own same-origin JS, never an arbitrary URL
        // mentioned in an exception. Shared-dependency failures can use Reload.
        if (url.origin === window.location.origin &&
            (filename === `${moduleName}.tsx` || filename === `${moduleName}.ts` ||
                (filename.startsWith(`${moduleName}-`) && filename.endsWith('.js')))) {
            url.searchParams.set('panel_retry', String(attempt));
            return import(/* @vite-ignore */ url.href) as Promise<M>;
        }
    }
    return load();
}

/** Isolate a lazy feature's errors without unmounting the workspace. Existing
 * Suspense fallbacks and loaded-panel interactions stay owned by the caller. */
export function recoverableLazy<M, P>(moduleName: string, load: () => Promise<M>, select: (module: M) => ComponentType<P>) {
    let sequence = 0;
    let preferred: ReturnType<typeof makeLazy>;
    function makeLazy(error?: unknown) {
        const attempt = ++sequence;
        const Loaded = lazy(async () => {
            const module = error ? await retryModule(load, moduleName, error, attempt) : await load();
            preferred = Loaded;
            return { default: select(module) };
        });
        return Loaded;
    }
    preferred = makeLazy();
    return function RecoverablePanel({ recoveryLabel, onRecoveryClose, onRecoveryRetry, ...props }: P & RecoveryProps) {
        const [attempt, setAttempt] = useState(() => ({ Loaded: preferred, key: 0 }));
        const Loaded = attempt.Loaded;
        return <PanelBoundary key={attempt.key} label={recoveryLabel} close={error => {
            preferred = makeLazy(error);
            onRecoveryClose();
        }} retry={error => {
            onRecoveryRetry?.();
            preferred = makeLazy(error);
            setAttempt({ Loaded: preferred, key: attempt.key + 1 });
        }}><Loaded {...props as P} /></PanelBoundary>;
    };
}
