import { hostSourceKey } from "../lib/editor/embed-position";
import { resolveEmbeddedLabel } from "../lib/embedded-link-syntax";
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type KeyboardEvent, type ReactNode } from 'react';
import { EditorView } from '@codemirror/view';
import { foldedRanges } from '@codemirror/language';
import { ChevronDown, ChevronRight, Loader2, RotateCcw, SlidersHorizontal, X } from 'lucide-react';
import { useStore } from '../store';
import { buildContentOutline, OutlineNode } from '../lib/content-outline';
import { cachedBody, getBodyCacheVersion, readIndexedBody, subscribeBodyCache } from '../lib/content-find';
import { parseEmbeddedLinks } from '../lib/embedded-link-syntax';
import { MathTitle } from './MathTitle';
import { unfoldHeadingAncestors } from '../lib/editor/heading-fold';

const nextFrame = () => new Promise<void>(resolve => requestAnimationFrame(() => resolve()));

async function findUntil<T>(find: () => T | null | undefined, frames = 90): Promise<T | null> {
    for (let i = 0; i < frames; i++) {
        const result = find();
        if (result) return result;
        await nextFrame();
    }
    return null;
}

function editorIn(element: Element): EditorView | null {
    const dom = element.querySelector<HTMLElement>('.cm-editor');
    return dom ? EditorView.findFromDOM(dom) : null;
}

function foldedHeadingKeys(rootId: string, nodes: OutlineNode[]): Set<string> {
    const folded = new Set<string>();
    const panel = document.getElementById(`block-tab-panel-${rootId}`);
    if (!panel) return folded;
    const hosts = new Map(Array.from(panel.querySelectorAll<HTMLElement>('[data-occurrence-key]'),
        host => [hostSourceKey(host), host] as const));
    const visit = (items: OutlineNode[]) => items.forEach(node => {
        if (node.kind === 'heading') {
            const key = JSON.stringify(node.path.map(segment => `${segment.blockId}@${segment.from}`));
            const host = node.path.length
                ? hosts.get(key)
                : panel.querySelector<HTMLElement>('[data-block-root]');
            const view = host && editorIn(host);
            if (view && node.from < view.state.doc.length) {
                const line = view.state.doc.lineAt(node.from);
                if (line.from === node.from) foldedRanges(view.state).between(line.to, line.to + 1, from => {
                    if (from === line.to) folded.add(node.key);
                });
            }
        }
        visit(node.children);
    });
    visit(nodes);
    return folded;
}

async function navigate(rootId: string, node: OutlineNode): Promise<boolean> {
    const panel = document.getElementById(`block-tab-panel-${rootId}`);
    if (!panel) return false;
    let view = await findUntil(() => {
        const root = panel.querySelector<HTMLElement>('[data-block-root]');
        return root && editorIn(root);
    });
    if (!view) return false;
    const occurrencePath: string[] = [];
    for (const segment of node.path) {
        const target = useStore.getState().blocksById[segment.blockId];
        if (!target) return false;
        if (target.content === undefined) await useStore.getState().loadBlockContent(target.id);
        const link = parseEmbeddedLinks(view.state.doc.toString()).find(item => item.from === segment.from)
            || parseEmbeddedLinks(view.state.doc.toString()).find(item => item.from >= segment.from - 2 && item.from <= segment.from + 2);
        if (!link) return false;
        unfoldHeadingAncestors(view, link.from);
        view.dispatch({ effects: EditorView.scrollIntoView(link.from, { y: 'center' }) });
        const title = await findUntil(() => view!.dom.querySelector<HTMLElement>(`.cm-embedded-block-wrapper[data-embed-from="${link.from}"][data-embed-part="title"] [data-embed-nav-title], .cm-embedded-block-wrapper[data-embed-from="${link.from}"][data-embed-part="full"] [data-embed-nav-title]`));
        if (!title) return false;
        occurrencePath.push(`${target.id}@${link.from}`);
        const key = JSON.stringify(occurrencePath);
        const findHost = () => Array.from(panel.querySelectorAll<HTMLElement>('[data-occurrence-key]'))
            .find(element => hostSourceKey(element) === key);
        let host = findHost();
        if (!host) title.click();
        host = await findUntil(findHost) || undefined;
        if (!host) return false;
        view = await findUntil(() => editorIn(host!));
        if (!view) return false;
    }
    const position = Math.min(node.from, view.state.doc.length);
    unfoldHeadingAncestors(view, position);
    view.dispatch({ effects: EditorView.scrollIntoView(position, { y: 'start', yMargin: 80 }) });
    if (node.kind !== 'heading') {
        const title = await findUntil(() => view!.dom.querySelector<HTMLElement>(`.cm-embedded-block-wrapper[data-embed-from="${position}"] [data-embed-nav-title]`));
        title?.scrollIntoView({ block: 'center' });
    }
    return true;
}

export function ContentOutline({ rootId, isOpen, onClose }: { rootId: string; isOpen: boolean; onClose: () => void }) {
    const blocksById = useStore(state => state.blocksById);
    const idsByLabel = useStore(state => state.blockIdByLabel);
    const workspaceRevision = useStore(state => state.workspaceRevision);
    // Embedded keys enter this set when their outline branch is expanded.
    // Open links are added one layer at a time by the effect below.
    const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
    const cacheVersion = useSyncExternalStore(subscribeBodyCache, getBodyCacheVersion, getBodyCacheVersion);
    const nodes = useMemo(() => isOpen ? buildContentOutline(rootId, blocksById, idsByLabel, cachedBody,
        key => collapsed.has(key)) : [], [isOpen, rootId, blocksById, idsByLabel, cacheVersion, collapsed]);
    const visibleNodes = () => {
        const visible = new Set<string>();
        const collect = (items: OutlineNode[]) => items.forEach(node => {
            if (node.kind !== 'heading' && parseEmbeddedLinks(blocksById[node.blockId]?.content ?? cachedBody(node.blockId) ?? '')
                .some(link => link.from === node.from && link.open)) visible.add(node.key);
            collect(node.children);
        });
        collect(nodes);
        return visible;
    };
    const knownNodeKeys = useRef<Set<string>>(new Set());
    useEffect(() => {
        if (!isOpen) return;
        const currentKeys = new Set<string>();
        const newlyOpen = new Set<string>();
        const openKeys = visibleNodes();
        const collect = (items: OutlineNode[]) => items.forEach(node => {
            currentKeys.add(node.key);
            if (openKeys.has(node.key) && !knownNodeKeys.current.has(node.key)) newlyOpen.add(node.key);
            collect(node.children);
        });
        collect(nodes);
        knownNodeKeys.current = currentKeys;
        if (newlyOpen.size) setCollapsed(previous => new Set([...previous, ...newlyOpen]));
    }, [isOpen, nodes]);
    const [filterOpen, setFilterOpen] = useState(false);
    const [filters, setFilters] = useState({ heading: true, standout: true, inlineOpen: false, inlineClosed: false });
    const hiddenFilters = Object.values(filters).filter(enabled => !enabled).length;
    const [selected, setSelected] = useState<string | null>(null);
    const [error, setError] = useState('');
    const [loadingKeys, setLoadingKeys] = useState<Set<string>>(new Set());
    const [failedKeys, setFailedKeys] = useState<Set<string>>(new Set());
    const [announcement, setAnnouncement] = useState('');
    const [focusedKey, setFocusedKey] = useState<string | null>(null);
    const treeRef = useRef<HTMLElement>(null);
    const rowRefs = useRef(new Map<string, HTMLDivElement>());
    const treeHadFocus = useRef(false);
    const instructionsId = useId();

    const collapseAll = () => {
        const allCollapsed = new Set<string>();
        const collect = (items: OutlineNode[]) => items.forEach(node => {
            if (node.kind === 'heading') allCollapsed.add(node.key);
            collect(node.children);
        });
        collect(nodes);
        setCollapsed(allCollapsed);
    };

    const restoreView = () => {
        setCollapsed(new Set([...visibleNodes(), ...foldedHeadingKeys(rootId, nodes)]));
    };

    const loadNode = (node: OutlineNode) => {
        if (loadingKeys.has(node.key)) return;
        const target = parseEmbeddedLinks(blocksById[node.blockId]?.content ?? cachedBody(node.blockId) ?? '').find(link => link.from === node.from);
        const label = target && (resolveEmbeddedLabel(target, blocksById[node.blockId].label));
        const id = label && idsByLabel[label];
        if (!id) return;
        setFailedKeys(current => { const next = new Set(current); next.delete(node.key); return next; });
        setLoadingKeys(current => new Set(current).add(node.key));
        setAnnouncement(`Loading sections for ${node.title}.`);
        void readIndexedBody(id, workspaceRevision).then(content => {
            if (content === null) throw new Error('The note source could not be loaded.');
            setAnnouncement(`Sections loaded for ${node.title}.`);
            setLoadingKeys(current => { const next = new Set(current); next.delete(node.key); return next; });
        }).catch(() => {
            setLoadingKeys(current => { const next = new Set(current); next.delete(node.key); return next; });
            setFailedKeys(current => new Set(current).add(node.key));
            setAnnouncement(`Could not load sections for ${node.title}. Press Right arrow to retry.`);
        });
    };
    useEffect(() => {
        if (!isOpen) return;
        const visit = (items: OutlineNode[]) => items.forEach(node => {
            if (node.kind !== 'heading' && collapsed.has(node.key) && node.unloaded && !loadingKeys.has(node.key) && !failedKeys.has(node.key)) loadNode(node);
            visit(node.children);
        });
        visit(nodes);
    // Loading state and cache updates trigger their own renders. The tree and
    // expansion keys determine which sources are eligible for this layer.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [isOpen, nodes, collapsed]);
    const toggle = (node: OutlineNode) => {
        const willExpand = node.kind === 'heading' ? collapsed.has(node.key) : !collapsed.has(node.key);
        setCollapsed(current => {
            const next = new Set(current);
            if (next.has(node.key)) next.delete(node.key); else next.add(node.key);
            return next;
        });
        if (willExpand && node.unloaded) loadNode(node);
    };
    // Project the same filtered, expanded hierarchy for rendering and keyboard
    // movement. Hidden title types promote their children just as before.
    type Row = { node: OutlineNode; parent: string | null; depth: number; expanded: boolean; hasChildren: boolean; children: Row[] };
    const navigation = useMemo(() => {
        const rows: Row[] = [];
        const byKey = new Map<string, Row>();
        const project = (items: OutlineNode[], parent: string | null, depth: number): Row[] => items.flatMap(node => {
            const embeddedOpen = node.kind !== 'heading' && parseEmbeddedLinks(blocksById[node.blockId]?.content ?? cachedBody(node.blockId) ?? '')
                .some(link => link.from === node.from && link.open);
            const shown = node.kind === 'heading' ? filters.heading : node.kind === 'standout' ? filters.standout
                : embeddedOpen ? filters.inlineOpen : filters.inlineClosed;
            if (!shown) return node.kind === 'heading' || embeddedOpen ? project(node.children, parent, depth) : [];
            const expanded = collapsed.has(node.key) === (node.kind !== 'heading');
            const row: Row = { node, parent, depth, expanded, hasChildren: !!node.children.length || !!node.unloaded || !!node.expandable, children: [] };
            rows.push(row);
            byKey.set(node.key, row);
            if (expanded) row.children = project(node.children, node.key, depth + 1);
            return [row];
        });
        const roots = project(nodes, null, 0);
        return { rows, byKey, roots };
    }, [nodes, blocksById, collapsed, filters]);
    const previousNavigation = useRef(navigation);
    // Retain a surviving ancestor before falling back to the nearest row. Merely
    // loading more children must never advance focus into those children.
    let tabStop = focusedKey && navigation.byKey.has(focusedKey) ? focusedKey : null;
    let previousRow = focusedKey ? previousNavigation.current.byKey.get(focusedKey) : undefined;
    while (!tabStop && previousRow?.parent) {
        if (navigation.byKey.has(previousRow.parent)) tabStop = previousRow.parent;
        previousRow = previousNavigation.current.byKey.get(previousRow.parent);
    }
    if (!tabStop && navigation.rows.length) {
        const oldIndex = previousNavigation.current.rows.findIndex(row => row.node.key === focusedKey);
        tabStop = navigation.rows[Math.max(0, Math.min(oldIndex, navigation.rows.length - 1))].node.key;
    }
    const focusRow = (key: string) => {
        setFocusedKey(key);
        const row = rowRefs.current.get(key);
        if (row === document.activeElement) row.querySelector('[data-outline-row]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
        else row?.focus({ preventScroll: true });
    };
    useLayoutEffect(() => {
        if (!isOpen) return;
        previousNavigation.current = navigation;
        // Filtering can remount the same key under a different parent. In that
        // case the key survives but the focused DOM element does not.
        const needsRepair = focusedKey !== tabStop || document.activeElement === treeRef.current || document.activeElement === document.body;
        if (focusedKey !== tabStop) setFocusedKey(tabStop);
        if (!treeHadFocus.current || !needsRepair) return;
        // A toolbar/filter control may have deliberately taken focus. Only
        // repair actual tree focus, or focus lost when its row was removed.
        if (document.activeElement !== document.body && !treeRef.current?.contains(document.activeElement)) return;
        if (tabStop) rowRefs.current.get(tabStop)?.focus({ preventScroll: true });
        else treeRef.current?.focus({ preventScroll: true });
    }, [isOpen, navigation, focusedKey, tabStop]);

    const reveal = (node: OutlineNode) => {
        setSelected(node.key);
        setError('');
        void navigate(rootId, node).then(ok => { if (!ok) setError('Could not reveal this section.'); })
            .catch(() => setError('Could not reveal this section.'));
    };
    const onTreeKeyDown = (event: KeyboardEvent<HTMLElement>) => {
        if (event.altKey || event.ctrlKey || event.metaKey || event.nativeEvent.isComposing) return;
        const element = event.target instanceof HTMLElement ? event.target.closest<HTMLElement>('[data-outline-key]') : null;
        const row = element && navigation.byKey.get(element.dataset.outlineKey!);
        if (!row) return;
        // Nested buttons remain available to pointer and assistive-technology
        // activation, but are not additional stops in the tree's Tab sequence.
        if (event.target instanceof HTMLButtonElement && (event.key === 'Enter' || event.key === ' ')) return;
        const index = navigation.rows.indexOf(row);
        let destination: Row | undefined;
        switch (event.key) {
            case 'ArrowDown': destination = navigation.rows[index + 1]; break;
            case 'ArrowUp': destination = navigation.rows[index - 1]; break;
            case 'Home': destination = navigation.rows[0]; break;
            case 'End': destination = navigation.rows.at(-1); break;
            case 'ArrowRight':
                if (row.hasChildren && !row.expanded) toggle(row.node);
                else if (row.node.unloaded && failedKeys.has(row.node.key)) loadNode(row.node);
                else destination = row.children[0];
                break;
            case 'ArrowLeft':
                if (row.hasChildren && row.expanded) toggle(row.node);
                else if (row.parent) destination = navigation.byKey.get(row.parent);
                break;
            case 'Enter': case ' ': reveal(row.node); break;
            default: return;
        }
        event.preventDefault();
        event.stopPropagation();
        focusRow(destination?.node.key ?? row.node.key);
    };
    const render = (items: Row[]): ReactNode => items.map((row, index) => {
        const { node, hasChildren, expanded, depth } = row;
        return <div key={node.key} role="treeitem" aria-label={node.title}
            ref={element => { if (element) rowRefs.current.set(node.key, element); else rowRefs.current.delete(node.key); }}
            data-outline-key={node.key} tabIndex={tabStop === node.key ? 0 : -1} className="outline-treeitem"
            aria-selected={selected === node.key} aria-level={depth + 1} aria-posinset={index + 1} aria-setsize={items.length}
            aria-expanded={hasChildren ? expanded : undefined} aria-busy={loadingKeys.has(node.key) || undefined}>
            <div data-outline-row="true" className={`flex items-center min-w-0 rounded-md text-sm hover:bg-accent/10 ${selected === node.key ? 'bg-accent/15 text-accent' : 'text-primary'}`} style={{ paddingLeft: `${Math.min(depth, 12) * 12 + 6}px` }}>
                {hasChildren ? <button type="button" tabIndex={-1} aria-label={`${expanded ? 'Collapse' : 'Expand'} ${node.title}`} onClick={() => { focusRow(node.key); toggle(node); }} className="p-1 rounded hover:bg-accent/20 shrink-0">{expanded ? <ChevronDown size={14}/> : <ChevronRight size={14}/>}</button>
                    : <span className="w-[22px] shrink-0"/>}
                <button type="button" tabIndex={-1} className={`min-w-0 flex-1 py-1.5 pr-2 text-left truncate ${node.kind === 'heading' ? 'font-medium' : 'text-secondary'}`}
                    title={node.title} onClick={() => { focusRow(node.key); reveal(node); }}>
                    <MathTitle text={node.title}/>
                </button>
                {loadingKeys.has(node.key) && <Loader2 size={14} className="mr-2 shrink-0 animate-spin text-secondary" aria-label={`Loading ${node.title}`}/>}
                {failedKeys.has(node.key) && <button type="button" tabIndex={-1} onClick={() => { focusRow(node.key); loadNode(node); }} aria-label={`Retry loading ${node.title}`} title="Could not load sections. Retry" className="mr-1 rounded p-1 text-red-400 hover:bg-surface"><RotateCcw size={14}/></button>}
            </div>
            {hasChildren && expanded && <div role="group">{node.unloaded && <span className="block min-h-6 pl-9 text-xs text-secondary">{loadingKeys.has(node.key) ? '' : failedKeys.has(node.key) ? 'Could not load sections' : 'Expand to load sections'}</span>}{render(row.children)}</div>}
        </div>;
    });

    return <aside className="w-64 shrink-0 h-full border-r border-outline bg-sidebar flex flex-col" aria-label="Content outline" data-testid="content-outline">
        <div className="relative mx-2 mt-2 flex items-center justify-end gap-1 border-b border-outline pb-2">
            <button type="button" onClick={collapseAll} title="Collapse all sections" className="rounded-md px-2 py-2 text-xs text-secondary hover:bg-surface hover:text-accent">Collapse all</button>
            <button type="button" onClick={restoreView} title="Show the sections open in the note" className="rounded-md px-2 py-2 text-xs text-secondary hover:bg-surface hover:text-accent">Match note</button>
            <button type="button" aria-label="Filter outline" title={`${hiddenFilters} title types hidden`} aria-expanded={filterOpen} onClick={() => setFilterOpen(open => !open)} className="flex items-center rounded-md px-2 py-2 text-secondary hover:bg-surface hover:text-accent"><SlidersHorizontal size={16}/></button>
            <button type="button" onClick={onClose} aria-label="Close content outline" title="Close content outline" className="absolute -right-12 top-0 z-10 rounded-md border border-outline bg-surface p-2 text-secondary shadow-md hover:bg-[#263247] hover:text-accent"><X size={16}/></button>
        {filterOpen && <div className="absolute right-0 top-full z-50 mt-1 w-52 rounded-md border border-outline bg-surface p-2 text-xs text-primary shadow-xl" aria-label="Outline filters">
            <div className="mb-1 border-b border-outline px-1 pb-2 font-semibold">Filter</div>
            <label className="flex items-center gap-2 rounded px-1 py-1 hover:bg-accent/10"><input type="checkbox" checked={filters.heading} onChange={event => setFilters(current => ({ ...current, heading: event.target.checked }))}/>Headings</label>
            <label className="flex items-center gap-2 rounded px-1 py-1 hover:bg-accent/10"><input type="checkbox" checked={filters.standout} onChange={event => setFilters(current => ({ ...current, standout: event.target.checked }))}/>Standout titles</label>
            <div className="mt-1 border-t border-outline px-1 pt-2 font-medium text-secondary">Inline titles</div>
            <label className="flex items-center gap-2 rounded px-1 py-1 pl-4 hover:bg-accent/10"><input type="checkbox" checked={filters.inlineOpen} onChange={event => setFilters(current => ({ ...current, inlineOpen: event.target.checked }))}/>Open</label>
            <label className="flex items-center gap-2 rounded px-1 py-1 pl-4 hover:bg-accent/10"><input type="checkbox" checked={filters.inlineClosed} onChange={event => setFilters(current => ({ ...current, inlineClosed: event.target.checked }))}/>Closed</label>
        </div>}
        </div>
        <p id={instructionsId} className="sr-only">Use Up and Down to move between sections, Right and Left to expand or collapse, Home and End to reach the first or last section, and Enter to reveal it in the note. Tab leaves the outline tree. Press Right to retry a failed branch.</p>
        <p role="status" aria-atomic="true" className="sr-only">{announcement}</p>
        <nav ref={treeRef} className="overflow-y-auto flex-1 px-2 py-2" role="tree" aria-label="Sections in reading order"
            aria-describedby={instructionsId} tabIndex={navigation.rows.length ? -1 : 0} onKeyDown={onTreeKeyDown}
            onFocusCapture={event => {
                treeHadFocus.current = true;
                const item = (event.target as HTMLElement).closest<HTMLElement>('[data-outline-key]');
                if (item) {
                    setFocusedKey(item.dataset.outlineKey!);
                    item.querySelector('[data-outline-row]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
                }
            }} onBlurCapture={event => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) treeHadFocus.current = false; }}>
            {navigation.roots.length ? render(navigation.roots) : <p className="px-2 py-3 text-xs text-secondary">No headings or standout titles yet.</p>}
            {error && <p role="alert" className="px-2 py-2 text-xs text-red-400">{error}</p>}
        </nav>
    </aside>;
}
