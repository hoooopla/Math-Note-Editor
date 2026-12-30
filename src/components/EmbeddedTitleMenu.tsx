import { copyBlockReference } from '../lib/source-reference';
import { requestNoteDeletion } from './requestNoteDeletion';
import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { EditorView } from '@codemirror/view';
import { BacklinksPopover } from './BacklinksPopover';
import { buildBacklinkIndex } from '../lib/backlinks';
import { getOrderedBlocks, useStore } from '../store';
import { normalizeBlockTitle, validateBlockTitle } from '../lib/label-policy';
import { encodeEmbeddedLabel, targetBounds, parseEmbeddedLinks } from '../lib/embedded-link-syntax';
import type { EmbedPosition } from '../lib/editor/embed-position';

export type TitleMenuAnchor = { x: number; y: number; title: HTMLElement; labelOnly: boolean };

export function EmbeddedTitleMenu({ anchor, block, alias, readOnly, view, position, editReference, close }: {
    anchor: TitleMenuAnchor;
    block: { id: string; title: string; label: string };
    alias: string | null;
    readOnly: boolean;
    view?: EditorView;
    position: EmbedPosition;
    editReference: () => void;
    close: () => void;
}) {
    const [original] = useState(block);
    const [token] = useState(() => view?.state.sliceDoc(position.pos, position.pos + position.length));
    const standout = token?.slice(2).trimStart().startsWith("@");
    const [mode, setMode] = useState<'title' | 'alias' | null>(null);
    const [value, setValue] = useState('');
    const [error, setError] = useState('');
    const [sources, setSources] = useState<string[] | null>(null);
    const [copied, setCopied] = useState(false);
    const menu = useRef<HTMLDivElement>(null);
    const action = 'block w-full rounded px-2 py-1.5 text-left text-sm hover:bg-outline focus:bg-outline disabled:opacity-50';
    const rect = anchor.title.getBoundingClientRect();
    const field = mode === 'title' ? 'Block title' : 'Alias';
    const hint = mode === 'title'
        ? alias !== null ? 'Changes the original title. This alias will stay the same.' : 'Changes the title everywhere this note is used.'
        : 'Only this reference changes. Clear to show the original title.';

    useEffect(() => {
        if (sources) return;
        const dismiss = (e: Event) => {
            if (!menu.current?.contains(e.target as Node)) close();
        };
        const escape = (e: KeyboardEvent) => {
            if (e.key === 'Escape' && !e.isComposing) {
                e.preventDefault();
                e.stopPropagation();
                close();
            }
        };
        if (!mode) document.addEventListener('pointerdown', dismiss, true);
        document.addEventListener('keydown', escape, true);
        return () => {
            document.removeEventListener('pointerdown', dismiss, true);
            document.removeEventListener('keydown', escape, true);
        };
    }, [mode, close, sources]);

    const targetLocked = useStore(state => state.viewOnlyBlocks[block.id]);
    const replaceReference = (insert: string) => {
        const from = position.pos;
        if (!view || !token || readOnly || !view.dom.isConnected || view.state.readOnly ||
            view.state.sliceDoc(from, from + token.length) !== token) {
            throw new Error('The reference changed. Reopen the menu and try again.');
        }
        view.dispatch({ changes: { from, to: from + token.length, insert }, userEvent: insert ? 'input' : 'delete' });
    };

    const submit = async (outside = false) => {
        if (!mode || readOnly) return close();
        const next = normalizeBlockTitle(value);
        if (next === (mode === 'title' ? original.title : alias ?? '')) return close();
        const invalid = validateBlockTitle(next);
        if (invalid) return setError(invalid);
        if (block.id !== original.id || block.label !== original.label) return setError('This reference changed. Reopen the menu.');
        const store = useStore.getState();
        const details = { notes: [{ title: original.title, label: original.label }] };
        if (mode === 'title') {
            if (targetLocked) return setError('Unlock this note before changing its title.');
            close();
            await store.requestWorkspaceAction('Change title', `Change its title to “${next}”. ${hint}`, async () => {
                await store.loadBlockContent(original.id);
                const state = useStore.getState();
                if (state.viewOnlyBlocks[original.id]) throw new Error('Unlock this note before changing its title.');
                const current = state.blocksById[original.id];
                if (current?.content === undefined || current.title !== original.title || current.label !== original.label)
                    throw new Error('Could not verify the current note. Reopen the menu and try again.');
                store.updateBlock(original.id, { title: next });
            }, details);
            return;
        }
        if (!view || !token) return;
        const raw = token.slice(2, -2).trim();
        const target = raw.slice(0, targetBounds(raw).end).trimEnd();
        const link = parseEmbeddedLinks(token)[0];
        if (!link) return setError('Reopen this reference and try again.');
        const insert = `[[${target}${next ? ' || ' + encodeEmbeddedLabel(next) : ''}${link.open ? '∨' : ''}]]`;
        const parsed = parseEmbeddedLinks(insert)[0];
        if (!parsed || parsed.to !== insert.length || parsed.alias !== (next || null) || parsed.label !== link.label)
            return setError('Check the alias delimiters.');
        const apply = () => replaceReference(insert);
        if (outside) {
            close();
            await store.requestWorkspaceAction('Change alias', next ? `Show “${next}” here only?` : 'Remove this alias?', apply, details);
        } else {
            try { apply(); close(); } catch (e) { setError(String(e)); }
        }
    };

    if (sources) return createPortal(
        <BacklinksPopover targetLabel={block.label} sourceIds={sources} anchor={anchor} onClose={close} />,
        document.body
    );

    return createPortal(
        <div onClick={e => e.stopPropagation()} onMouseDown={e => e.stopPropagation()} onKeyDown={e => e.stopPropagation()}>
            {mode && <div className="fixed inset-0 z-[299]" onClick={() => void submit(true)} />}
            <div ref={menu} role={mode ? 'dialog' : 'menu'}
                aria-label={mode ? 'Edit ' + field : anchor.labelOnly ? 'Standout label actions' : 'Embedded note actions'}
                className="fixed z-[300] max-h-[calc(100vh-16px)] max-w-[calc(100vw-16px)] overflow-auto rounded-lg border border-outline bg-surface p-2 text-primary shadow-2xl"
                style={{
                    width: mode ? 400 : 320,
                    left: Math.max(8, Math.min(mode ? rect.left - 8 : anchor.x, window.innerWidth - (mode ? 408 : 328))),
                    top: Math.max(8, Math.min(mode ? rect.top - 12 : anchor.y, window.innerHeight - (anchor.labelOnly ? 110 : 420)))
                }}>
                {mode ? <form onSubmit={e => { e.preventDefault(); void submit(); }}>
                    <input autoFocus aria-label={field} value={value} placeholder={original.title}
                        className="w-full rounded border border-accent bg-base px-2 py-1 text-base text-primary placeholder:text-secondary"
                        onFocus={e => e.target.select()} onChange={e => { setValue(e.target.value); setError(''); }} />
                    <p className="p-2 text-xs text-secondary">{hint}</p>
                    {error && <p role="alert" className="px-2 text-sm text-red-400">{error}</p>}
                    <div className="flex justify-end gap-3 text-sm">
                        <button type="button" onClick={close}>Cancel</button>
                        <button className="rounded bg-accent px-3 py-1 text-white">{mode === 'title' ? 'Review' : 'Save'}</button>
                    </div>
                </form> : <>
                    <div className="mb-1 line-clamp-2 break-all px-2 font-mono text-xs text-secondary" title={block.label}>{block.label}</div>
                    {!anchor.labelOnly && <>
                        <button role="menuitem" disabled={readOnly || targetLocked} className={action} onClick={() => { setValue(original.title); setMode('title'); }}>Edit block title</button>
                        <button role="menuitem" disabled={readOnly || !view} className={action} onClick={() => { setValue(alias ?? ''); setMode('alias'); }}>Edit alias</button>
                        <button role="menuitem" disabled={readOnly || !view} className={action} onClick={editReference}>Edit reference</button>
                        <button role="menuitem" disabled={readOnly || !token} className={action} onClick={() => {
                            if (!token) return;
                            const next = standout
                                ? token.replace(/^(\[\[\s*)@(\s*)/, (_, prefix, spaces) =>
                                    prefix + spaces + (token.slice(2).trimStart().slice(1).trimStart().startsWith('@') ? '\\' : ''))
                                : token.replace(/^(\[\[\s*)/, '$1@');
                            try {
                                replaceReference(next);
                                close();
                            } catch (e) {
                                setError(String(e));
                            }
                        }}>{standout ? 'Switch to inline' : 'Switch to standout'}</button>
                    </>}
                    <button role="menuitem" className={action} onClick={async () => {
                        try { await navigator.clipboard.writeText(block.label); setCopied(true); }
                        catch { setError('Clipboard unavailable. Copy the label above.'); }
                    }}>{copied ? 'Copied' : 'Copy full label'}</button>
                    <button role="menuitem" className={action} onClick={() => { close(); copyBlockReference(block.id); }}>Copy block reference</button>
                    {!anchor.labelOnly && <button role="menuitem" className={action} onClick={() => {
                        const index = buildBacklinkIndex(getOrderedBlocks(useStore.getState()));
                        setSources(index[block.label] ?? []);
                    }}>Show backlinks</button>}
                    {error && <p role="alert">{error}</p>}
                    {!anchor.labelOnly && <button role="menuitem" className={action} onClick={() => {
                        close(); useStore.getState().openBlockInTab(block.id, true);
                    }}>Open in new tab</button>}
                    {!anchor.labelOnly && <div className="mt-1 border-t border-outline pt-1">
                        <button role="menuitem" className={action} disabled={readOnly || !view} onClick={() => {
                            try {
                                replaceReference('');
                                close();
                            } catch (e) {
                                setError(String(e));
                            }
                        }}>Remove reference</button>
                        <button role="menuitem" className={action + ' text-red-400'} disabled={readOnly || targetLocked}
                            onClick={() => {
                                close();
                                requestNoteDeletion(original.id);
                            }}>Delete note…</button>
                    </div>}
                </>}
            </div>
        </div>, document.body
    );
}
