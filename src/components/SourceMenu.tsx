import { useStore } from '../store';
import { resolveEmbeddedLabel } from '../lib/embedded-link-syntax';
import { parsedLinksField } from '../lib/editor/embedded-block-plugin';
import { useEffect, useState } from 'react';
import { EditorView } from '@codemirror/view';
import { copySource, type SourceTarget } from '../lib/source-reference';

const labels = ['Copy source reference', 'Copy source with text', 'Copy block reference'];

function capture(view: EditorView, id: string): SourceTarget[] {
    const ranges = view.state.selection.ranges.filter(r => !r.empty).map(({ from, to }) => ({ from, to }));
    const targets: SourceTarget[] = [{ id, body: view.state.doc.toString(), ranges }];
    // Selecting an entire link can unmount the widget. Use source ranges,
    // not the current DOM, to identify the expanded documents it covers.
    const { blocksById, blockIdByLabel } = useStore.getState();
    const parent = blocksById[id];
    if (parent && ranges.length) {
        const seen = new Set([id]);
        for (const link of view.state.field(parsedLinksField)) {
            if (!link.open || !ranges.some(r => r.from <= link.from && link.to <= r.to)) continue;
            const child = blocksById[blockIdByLabel[resolveEmbeddedLabel(link, parent.label)]];
            if (!child || seen.has(child.id) || child.content === undefined) continue;
            seen.add(child.id);
            targets.push({ id: child.id, body: child.content });
        }
    }
    return targets;
}

export function SourceMenu() {
    const [menu, setMenu] = useState<{ x: number; y: number; view: EditorView; state: EditorView["state"]; targets: SourceTarget[] }>();
    const [message, setMessage] = useState('');
    const run = (targets: SourceTarget[], index: number) => {
        setMenu(undefined);
        if (index !== 2 && !targets[0]?.ranges?.length) {
            setMessage('Select text to copy its source.');
            return;
        }
        setMessage('Checking saved source…');
        void copySource(index === 2 ? [{ id: targets[0].id }] : targets, index === 1)
            .then(() => setMessage('Source reference copied'), e => setMessage(String(e.message || e)));
    };
    useEffect(() => {
        if (!message) return;
        const timeout = setTimeout(() => setMessage(''), 4500);
        return () => clearTimeout(timeout);
    }, [message]);
    useEffect(() => {
        let desktop: SourceTarget[] = [];
        const context = (event: MouseEvent) => {
            desktop = [];
            if (event.defaultPrevented || !(event.target instanceof HTMLElement)) return;
            const view = EditorView.findFromDOM(event.target);
            const id = view?.dom.parentElement?.dataset.sourceId;
            if (!view || !id) return;
            if (window.mathNotesDesktop) { desktop = capture(view, id); return; }
            if (event.shiftKey || view.state.selection.main.empty) return;
            event.preventDefault();
            setMenu({ view, state: view.state, x: event.clientX, y: event.clientY, targets: capture(view, id) });
        };
        const native = (e: Event) => { if (desktop.length) run(desktop, (e as CustomEvent).detail); };
        const block = (e: Event) => run([{ id: (e as CustomEvent).detail }], 2);
        const close = () => setMenu(undefined);
        const key = (e: KeyboardEvent) => { if (e.key === 'Escape') close(); };
        document.addEventListener('contextmenu', context);
        document.addEventListener('pointerdown', close);
        document.addEventListener('keydown', key);
        window.addEventListener('desktop-copy-source', native);
        window.addEventListener('copy-block-reference', block);
        return () => {
            document.removeEventListener('contextmenu', context);
            document.removeEventListener('pointerdown', close);
            document.removeEventListener('keydown', key);
            window.removeEventListener('desktop-copy-source', native);
            window.removeEventListener('copy-block-reference', block);
        };
    }, []);
    return <>
        {message && <div role="status" className="fixed bottom-5 left-1/2 z-[500] -translate-x-1/2 rounded-lg border border-outline bg-surface px-3 py-2 text-sm shadow-lg">{message}</div>}
        {menu && <div role="menu" className="fixed z-[400] max-h-[95vh] overflow-y-auto w-56 rounded-lg border border-outline bg-surface p-1 text-sm shadow-lg"
            style={{ left: Math.max(0, Math.min(menu.x, innerWidth - 230)), top: Math.max(0, Math.min(menu.y, innerHeight - 245)) }}
            onPointerDown={e => e.stopPropagation()} onMouseDown={e => e.preventDefault()}>
            {['Cut', 'Copy', 'Paste', ...labels].map((label, i) => <button key={label} role="menuitem"
                disabled={(i === 0 || i === 2) && (menu.state.readOnly || !menu.view.contentDOM.isContentEditable)}
                className="disabled:opacity-40 block w-full rounded px-3 py-2 text-left hover:bg-outline"
                onClick={async () => {
                    if (i >= 3) return run(menu.targets, i - 3);
                    setMenu(undefined);
                    const { view, state } = menu;
                    const valid = () => view.dom.isConnected && state.doc === view.state.doc &&
                        state.selection.eq(view.state.selection) &&
                        (i === 1 || (!view.state.readOnly && view.contentDOM.isContentEditable));
                    if (!valid()) return setMessage('Selection changed. Select the text again.');
                    view.focus();
                    try {
                        if (i !== 2) {
                            if (!document.execCommand(i ? 'copy' : 'cut')) setMessage('Use the keyboard shortcut or Shift + right-click.');
                            return;
                        }
                        const text = await navigator.clipboard.readText();
                        if (!text) return setMessage('No text to paste. Use the keyboard shortcut for images.');
                        if (!valid() || !view.hasFocus) return setMessage('Selection changed. Paste again.');
                        const data = new DataTransfer();
                        data.setData('text/plain', text);
                        view.contentDOM.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
                    } catch {
                        setMessage('Clipboard unavailable. Use the keyboard shortcut or Shift + right-click.');
                    }
                }}>{label}</button>)}
        </div>}
    </>;
}
