import { StateEffect, StateField } from '@codemirror/state';
import { Decoration, EditorView, type DecorationSet } from '@codemirror/view';
import { useStore } from '../../store';
import type { EditorSettings } from '../../store/api';
import { parseEmbeddedLinks, resolveEmbeddedLabel, type EmbeddedLinkSyntax } from '../embedded-link-syntax';
import { scanImageReferences } from '../asset-reference';
import { knownImageGeometry } from './image-resources';
import { cachedParsedRanges, cacheDisplayMeasurement, livePreviewMacros, prepareMathElement, refreshMeasuredMath, resetDisplayMeasurements } from './katex-plugin';
import { getEmbeddedPanelUserIntentVersion, isEmbeddedPanelScrolling, setEmbeddedPanelScrollTop, subscribeToEmbeddedPanelScroll } from '../embedded-scroll-coordinator';
import { prepareExpandedTab } from '../embedded-prefetch';
import { splitMathTitle } from '../note-display-core.mjs';

// A hint can reserve space until the real editor mounts. Never treat a
// reservation as a measurement or use it for cursor geometry.
type BodyHint = { to: number; height: number };
const setBodyHints = StateEffect.define<ReadonlyMap<number, BodyHint>>();
export const bodyHints = StateField.define<ReadonlyMap<number, BodyHint>>({
    create: () => new Map(),
    update(previous, tr) {
        for (const effect of tr.effects) if (effect.is(setBodyHints)) return effect.value;
        if (!tr.docChanged || !previous.size) return previous;
        const mapped = new Map<number, BodyHint>();
        for (const [from, hint] of previous) {
            if (!tr.changes.touchesRange(from, hint.to)) {
                mapped.set(tr.changes.mapPos(from, 1), { to: tr.changes.mapPos(hint.to), height: hint.height });
            }
        }
        return mapped;
    }
});

// No placeholder DOM or CSS sizing on text. The pinned height map reads
// noteLineHeight only for an unmeasured line. Drop hints on edited lines.
const setLines = StateEffect.define<DecorationSet>();
export const lineHints = StateField.define<DecorationSet>({
    create: () => Decoration.none,
    update(previous, tr) {
        for (const effect of tr.effects) if (effect.is(setLines)) return effect.value;
        if (!tr.docChanged || !previous.size) return previous;
        let lines = previous;
        tr.changes.iterChangedRanges((from, to) => {
            const first = tr.startState.doc.lineAt(from).from;
            lines = lines.update({ filterFrom: first, filterTo: to, filter: pos => pos < first || pos > to });
        });
        return lines.map(tr.changes);
    },
    provide: field => EditorView.decorations.from(field)
});

function bodyBox(link: EmbeddedLinkSyntax, terminal: boolean, settings: EditorSettings) {
    if (!link.standout) return { inset: 2 + (settings.inlineBlockIndentWidth ?? 16), padding: terminal ? 16 : 24 };
    return {
        inset: 2 + (settings.standoutBlockIndentWidth ?? 0) +
            (settings.standoutBlockContentPaddingLeft ?? 10) + (settings.standoutBlockContentPaddingRight ?? 12),
        padding: 4 + (settings.standoutBlockContentPaddingTop ?? 8) +
            (terminal ? 4 : 12 + (settings.standoutBlockContentPaddingBottom ?? 12))
    };
}

type Note = { id: string; content?: string; label: string; title: string };
type Measurement = {
    width: number; depth: number; height: number; descendants: Set<string>;
    bodies: Map<number, BodyHint>; lines: DecorationSet; hasDisplays: boolean;
};
type LayoutCache = Map<string, Measurement>;
type Target = { view: EditorView; id: string; depth: number };
const targets = new Map<string, Set<Target>>();
const prepared = new Map<string, LayoutCache>();

// Seed the height map before EditorView chooses its first viewport. Replacing
// these fields just after mounting would build the nested widgets twice.
export function initialLayoutHints(root: string | undefined, id: string | undefined, depth: number, source: string) {
    const entry = root && id ? prepared.get(root)?.get(id) : undefined;
    if (!id || !entry || depth !== entry.depth || source !== useStore.getState().blocksById[id]?.content)
        return [bodyHints, lineHints];
    const { bodies, lines } = entry;
    return [bodyHints.init(() => bodies), lineHints.init(() => lines)];
}

// Release registration with each view. Multiple occurrences share source
// measurements but retain independent selections, folds and live geometry.
export function registerLayoutTarget(view: EditorView, root: string, id: string, depth: number) {
    const group = targets.get(root) ?? new Set<Target>();
    const target = { view, id, depth };
    group.add(target);
    targets.set(root, group);
    const entry = prepared.get(root)?.get(id);
    if (entry && (view.state.field(bodyHints) !== entry.bodies || view.state.field(lineHints) !== entry.lines))
        applyMeasurement(target, entry);
    return () => {
        group.delete(target);
        if (!group.size) targets.delete(root);
    };
}

function applyMeasurement({ view, id, depth }: Target, entry: Measurement) {
    if (!view.dom.isConnected || view.composing || depth !== entry.depth ||
        view.state.doc.toString() !== useStore.getState().blocksById[id]?.content) return;
    const hints = entry.bodies, previous = view.state.field(bodyHints);
    const changed = hints.size !== previous.size || Array.from(hints).some(([from, hint]) =>
        previous.get(from)?.height !== hint.height || previous.get(from)?.to !== hint.to);
    const effects: StateEffect<unknown>[] = [];
    if (changed) effects.push(setBodyHints.of(hints));
    const previousLines = view.state.field(lineHints);
    if (previousLines !== entry.lines) {
        // CodeMirror already measures mounted lines. Changing a decoration
        // at the same position as an inline widget can replace the DOM node
        // that owns an open explanation, selection or pointer gesture.
        const { from, to } = view.viewport;
        const keep: ReturnType<Decoration["range"]>[] = [];
        previousLines.between(from, to, (pos, _, hint) => { keep.push(hint.range(pos)); });
        const lines = entry.lines.update({
            filterFrom: from, filterTo: to, filter: pos => pos < from || pos > to,
            add: keep, sort: true
        });
        if (lines.size || previousLines.size) effects.push(setLines.of(lines));
    }
    if (entry.hasDisplays) effects.push(refreshMeasuredMath());
    if (!effects.length) return;

    // Idle hints can add thousands of pixels above an unfocused reader.
    // CodeMirror only compensates external scrollers during focus or recent
    // input. Preserve the same source block across this synchronous update.
    const panel = depth === 0 ? view.dom.closest<HTMLElement>('[role="tabpanel"]') : null;
    const offset = panel && panel.scrollTop > 0 ? panel.getBoundingClientRect().top - view.documentTop : -1;
    const anchor = offset >= 0 && offset < view.contentHeight
        ? view.lineBlockAt(view.lineBlockAtHeight(offset).from) : null;
    view.dispatch({ effects });
    if (panel && anchor) {
        const delta = view.lineBlockAt(anchor.from).top - anchor.top;
        if (Math.abs(delta) > 0.5) setEmbeddedPanelScrollTop(panel, panel.scrollTop + delta);
    }
}
type LayoutContext = {
    settings: EditorSettings;
    macros: Record<string, string>;
    resolve: (link: EmbeddedLinkSyntax, parent: string) => Note | undefined;
    probe: HTMLDivElement;
    heights: LayoutCache;
};

function* measureBody(note: Note, width: number, path: Set<string>, context: LayoutContext): Generator<void, number> {
    if (path.has(note.id) || path.size >= 24 || note.content === undefined) return 0;
    const cached = context.heights.get(note.id);
    if (cached && cached.width === width && cached.depth === path.size &&
        !Array.from(path).some(id => cached.descendants.has(id))) return cached.height;
    const descendants = new Set<string>();
    const bodies = new Map<number, BodyHint>();
    const measuredLines = new Map<HTMLElement, number>();
    const hints: ReturnType<Decoration["range"]>[] = [];
    const { settings, macros, probe } = context;
    const source = note.content;
    const ranges = cachedParsedRanges(source).filter(r => r.type === 'inlineMath' || r.type === 'blockMath');
    const links = parseEmbeddedLinks(source);
    const images = source.includes('![') || source.includes('<img') ? scanImageReferences(source) : [];
    const items = [...ranges.map(math => ({ ...math, math })), ...links.map(link => ({ ...link, link })),
        ...images.map(image => ({ ...image, image }))].sort((a,b) => a.from - b.from || b.to - a.to);
    const nested = new Set(path).add(note.id);
    let height = 0, position = 0, index = 0;
    const rows = document.createElement('div');
    rows.style.width = Math.max(20, width) + 'px';
    const displays = new Map<HTMLElement, string>();
    const flush = () => {
        if (!rows.childElementCount) return;
        probe.append(rows);
        try {
            height += rows.getBoundingClientRect().height;
            measuredLines.forEach((from, line) => {
                const pixels = line.getBoundingClientRect().height;
                if (pixels > 0) hints.push(Decoration.line({ noteLineHeight: pixels }).range(from));
            });
            measuredLines.clear();
            displays.forEach((text, node) => cacheDisplayMeasurement(text, macros, node));
        } finally {
            rows.remove();
            rows.replaceChildren();
            displays.clear();
        }
    };
    do {
        const start = position;
        let end = source.indexOf('\n', position);
        if (end < 0) end = source.length;
        const line = document.createElement('div');
        const heading = /^(#{1,6})[ \t]+/.exec(source.slice(position, end));
        line.className = heading ? 'cm-line cm-heading-line cm-heading-level-' + heading[1].length : 'cm-line';
        if (heading) position += heading[0].length;
        let fragment = line;
        while (index < items.length && items[index].from < end) {
            const item = items[index++];
            if (item.from < position) continue;
            if (item.from > position) fragment.append(source.slice(position, item.from));
            position = item.to;
            if ('math' in item) {
                const display = item.math.type === 'blockMath';
                const node = prepareMathElement(item.math.text, display, macros);
                if (display) {
                    if (fragment.hasChildNodes()) rows.append(fragment);
                    rows.append(node);
                    displays.set(node, item.math.text);
                    fragment = document.createElement('div');
                    fragment.className = 'cm-line';
                    end = source.indexOf('\n', position);
                    if (end < 0) end = source.length;
                } else fragment.append(node);
            } else if ('image' in item) {
                const { src, width: requested, geometry } = item.image;
                const size = knownImageGeometry(src) || geometry;
                if (size) {
                    const pixels = requested ? parseFloat(requested) * (requested.endsWith('%') ? width / 100 : 1) : size.width;
                    const image = document.createElement('span');
                    image.style.display = 'inline-block';
                    image.style.height = 16 + Math.min(600, Math.min(width, pixels) * size.height / size.width) + 'px';
                    fragment.append(image);
                }
            } else {
                const child = context.resolve(item.link, note.label);
                const title = document.createElement('span');
                title.className = 'font-semibold';
                for (const segment of splitMathTitle(item.link.alias || child?.title || item.link.label)) {
                    if (segment.type === 'text') title.append(segment.content);
                    else {
                        const math = prepareMathElement(segment.content, false, macros);
                        math.classList.add('inline-flex', 'items-center');
                        title.append(math);
                    }
                }
                if (item.link.standout) {
                    title.style.display = 'block';
                    title.style.marginLeft = (settings.standoutBlockIndentWidth ?? 0) + 'px';
                    title.style.paddingLeft = (settings.standoutBlockTitlePaddingLeft ?? 10) + 'px';
                    title.style.paddingRight = (settings.standoutBlockTitlePaddingRight ?? 6) + 'px';
                    title.style.marginTop = (source.slice(start, item.from).trim() ? 4 : 2) + 'px';
                    title.style.fontSize = Math.max(settings.standoutBlockTitleFontSizeMin ?? 18,
                        (settings.standoutBlockTitleFontSizeBase ?? 24) - nested.size * (settings.standoutBlockTitleFontSizeStep ?? 2)) + 'px';
                    title.style.paddingBlock = (settings.standoutBlockTitlePaddingTop ?? 5) + 'px ' +
                        (settings.standoutBlockTitlePaddingBottom ?? 5) + 'px';
                }
                fragment.append(title);
                if (child) descendants.add(child.id);
                if (child && item.link.open && !nested.has(child.id)) {
                    const box = bodyBox(item.link, !source.slice(position, end).trim(), settings);
                    const body = box.padding + (yield* measureBody(child, width - box.inset, nested, context));
                    height += body;
                    bodies.set(item.link.from, { to: item.link.to, height: Math.ceil(body) });
                    context.heights.get(child.id)?.descendants.forEach(id => descendants.add(id));
                    rows.append(fragment);
                    fragment = document.createElement('div');
                    fragment.className = 'cm-line';
                }
            }
        }
        // Split lines containing block widgets already have independent
        // estimates. Never count their full text height a second time.
        if (fragment === line && (heading || line.childElementCount || end - start > width / 12)) {
            measuredLines.set(line, start);
        }
        if (position < end) fragment.append(source.slice(position, end));
        if (fragment === line && !fragment.hasChildNodes()) fragment.append(document.createElement('br'));
        if (fragment.hasChildNodes()) rows.append(fragment);
        position = end + 1;
        if (rows.childElementCount >= 16) { flush(); yield; }
    } while (position <= source.length);
    flush();
    context.heights.set(note.id, { width, depth: path.size, height, descendants, bodies,
        lines: Decoration.set(hints), hasDisplays: ranges.some(r => r.type === 'blockMath') });
    yield;
    return height;
}

function* prepare(note: Note, width: number, context: LayoutContext) {
    yield* measureBody(note, width, new Set(), context);
    prepared.set(note.id, context.heights);
    for (const target of Array.from(targets.get(note.id) ?? [])) {
        const entry = context.heights.get(target.id);
        if (entry) applyMeasurement(target, entry);
        yield;
    }
}

/** Measure small batches using the current editor's typography. No CodeMirror
 * instances, asset fetches or interactive DOM survive a measurement turn. */
function prepareTabLayout(view: EditorView, id: string, heights: LayoutCache, signal: AbortSignal, done: () => void) {
    const panel = view.dom.closest<HTMLElement>('[role="tabpanel"]');
    const store = useStore.getState();
    const root = store.blocksById[id];
    const width = view.contentDOM.clientWidth;
    if (!panel || !width || signal.aborted || root?.content === undefined ||
        root.content !== view.state.doc.toString()) return;
    const doc = view.state.doc;
    const probe = document.createElement('div');
    probe.className = view.dom.className + ' cm-content';
    probe.inert = true;
    probe.setAttribute('aria-hidden', 'true');
    Object.assign(probe.style, {
        position: 'fixed', visibility: 'hidden', contain: 'strict', pointerEvents: 'none',
        display: 'block', top: '0', left: '0', height: '0', width: width + 'px',
        whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', fontFamily: 'var(--font-sans)'
    });
    const job = prepare(root, width, {
        probe, settings: store.settings, macros: view.state.facet(livePreviewMacros), heights,
        resolve(link, parent) {
            return store.blocksById[store.blockIdByLabel[resolveEmbeddedLabel(link, parent)]];
        }
    });
    const run = () => {
        if (signal.aborted || !view.dom.isConnected || view.state.doc !== doc ||
            useStore.getState().activeTab !== id || width !== view.contentDOM.clientWidth) return;
        if (isEmbeddedPanelScrolling(panel) || view.composing) {
            setTimeout(run, 160);
            return;
        }
        const until = performance.now() + 4;
        panel.parentElement!.append(probe);
        try {
            do { if (job.next().done) return done(); } while (performance.now() < until);
        } finally { probe.remove(); }
        if (typeof requestIdleCallback === 'function') requestIdleCallback(run, { timeout: 200 });
        else setTimeout(run, 16);
    };
    void document.fonts.ready.then(() => {
        if (typeof requestIdleCallback === 'function') requestIdleCallback(run, { timeout: 200 });
        else setTimeout(run, 16);
    });
}

function expandedSourceLinks(source: string) {
    const links = parseEmbeddedLinks(source).filter(link => link.open);
    if (!links.length) return links;
    const math = cachedParsedRanges(source).filter(r => r.type === 'blockMath' || r.type === 'inlineMath');
    return links.filter(link => !math.some(r => r.from <= link.from && link.to <= r.to));
}

// Keep measurements for the last two hidden panels. The editors themselves
// remain mounted for selections, history and search in all open tabs.
type WarmLayout = {
    heights: LayoutCache; width: number; revision: number; settings: EditorSettings;
    sources: Map<string, string | undefined>;
};
const warm = new Map<EditorView, WarmLayout>();
if (typeof window !== 'undefined') {
    window.addEventListener('math-note-workspace-reset', () => warm.clear());
}

export function watchTabLayout(view: EditorView, id: string, onResume: (panel: HTMLElement) => void) {
    const panel = view.dom.closest<HTMLElement>('[role="tabpanel"]');
    if (!panel) return;
    let stop: (() => void) | undefined;
    const sync = () => {
        if (panel.getAttribute('aria-hidden') === 'true') {
            stop?.();
            stop = undefined;
        } else if (!stop) {
            stop = watchVisibleLayout(view, id, panel);
            onResume(panel);
        }
    };
    const visibility = new MutationObserver(sync);
    visibility.observe(panel, { attributes: true, attributeFilter: ['aria-hidden'] });
    sync();
    return () => {
        visibility.disconnect();
        stop?.();
        warm.delete(view);
    };
}

// A ResizeObserver sees the new wrapping already. Remember the passage when
// scrolling settles, using the innermost editor at the panel's reading edge.
function readingAnchor(root: EditorView, panel: HTMLElement) {
    if (panel.scrollTop <= 0) return;
    const rect = panel.getBoundingClientRect();
    const hit = document.elementFromPoint(rect.left + rect.width / 2, rect.top + 8)?.closest<HTMLElement>(".cm-editor");
    const view = hit && root.dom.contains(hit) ? EditorView.findFromDOM(hit) ?? root : root;
    const offset = rect.top - view.documentTop;
    if (offset < 0 || offset >= view.contentHeight) return;
    const from = view.lineBlockAtHeight(offset + 8).from;
    const y = view.lineBlockAt(from).top - offset;
    return { view, doc: view.state.doc, from, y };
}

function watchVisibleLayout(view: EditorView, id: string, panel: HTMLElement) {
    let width = view.contentDOM.clientWidth;
    const saved = warm.get(view);
    warm.delete(view);
    const state = useStore.getState();
    const reusable = saved && width === saved.width && saved.revision === state.blocksRevision &&
        !layoutSettingsChanged(saved.settings, state.settings) &&
        Array.from(saved.sources).every(([key, source]) => source === state.blocksById[key]?.content);
    const heights: LayoutCache = reusable ? saved.heights : new Map();
    let watched = reusable ? new Set(saved.sources.keys()) : new Set([id]);
    let complete = !!reusable;
    let pending: AbortController | undefined;
    let timer: ReturnType<typeof setTimeout>;
    const schedule = (delay: number) => {
        complete = false;
        pending?.abort();
        clearTimeout(timer);
        const controller = pending = new AbortController();
        timer = setTimeout(async () => {
            const { signal } = controller;
            const ids = await prepareExpandedTab(id, signal, undefined, expandedSourceLinks);
            if (signal.aborted || useStore.getState().activeTab !== id) return;
            watched = ids;
            for (const key of heights.keys()) if (!watched.has(key)) heights.delete(key);
            prepareTabLayout(view, id, heights, signal, () => { complete = true; });
        }, delay);
    };
    if (reusable) prepared.set(id, heights);
    else schedule(1700);
    let anchor: ReturnType<typeof readingAnchor>;
    let resizeIntent: number | undefined;
    let frame = 0;
    let finish: ReturnType<typeof setTimeout>;
    const remember = () => {
        if (view.contentDOM.clientWidth === width) anchor = readingAnchor(view, panel);
    };
    const stopScroll = subscribeToEmbeddedPanelScroll(panel, scrolling => {
        if (scrolling && resizeIntent === undefined) anchor = undefined;
        if (!scrolling && resizeIntent === undefined) remember();
    });
    const restore = () => {
        if (!anchor || resizeIntent === undefined) return;
        const { view: owner, doc, from, y } = anchor;
        if (resizeIntent !== getEmbeddedPanelUserIntentVersion(panel) ||
            !owner.dom.isConnected || owner.state.doc !== doc || owner.composing) {
            resizeIntent = undefined;
            anchor = undefined;
            return;
        }
        const delta = owner.lineBlockAt(from).top + owner.documentTop - panel.getBoundingClientRect().top - y;
        if (Math.abs(delta) > 0.5) setEmbeddedPanelScrollTop(panel, panel.scrollTop + delta);
    };
    const observer = new ResizeObserver(() => {
        const nextWidth = view.contentDOM.clientWidth;
        if (nextWidth && nextWidth !== width) {
            width = nextWidth;
            heights.clear();
            schedule(350);
            if (anchor) {
                resizeIntent ??= getEmbeddedPanelUserIntentVersion(panel);
                clearTimeout(finish);
                finish = setTimeout(() => {
                    restore();
                    resizeIntent = undefined;
                    // Keep the original block across repeated resizes. A
                    // shorter wrapped line can expose a different top block.
                    if (!anchor) remember();
                }, 1000);
            }
        }
        // Both native wrapping and deferred measurements can change height.
        if (resizeIntent !== undefined) {
            cancelAnimationFrame(frame);
            frame = requestAnimationFrame(restore);
        }
    });
    observer.observe(view.contentDOM);
    const unsubscribe = useStore.subscribe((state, previous) => {
        if (state.blocksRevision !== previous.blocksRevision ||
            (state.settings !== previous.settings && layoutSettingsChanged(state.settings, previous.settings))) {
            if (state.settings.mathBlockPaddingY !== previous.settings.mathBlockPaddingY) resetDisplayMeasurements();
            heights.clear();
            schedule(600);
            return;
        }
        if (state.blocksById === previous.blocksById) return;
        let changed = false;
        for (const key of watched) {
            const old = previous.blocksById[key], next = state.blocksById[key];
            if (old === next || old?.content === next?.content) continue;
            changed = true;
            heights.delete(key);
            for (const [other, entry] of heights) if (entry.descendants.has(key)) heights.delete(other);
        }
        if (changed) schedule(900);
    });
    return () => {
        if (complete) {
            const latest = useStore.getState();
            warm.set(view, {
                heights, width, revision: latest.blocksRevision, settings: latest.settings,
                sources: new Map(Array.from(watched, key => [key, latest.blocksById[key]?.content]))
            });
            if (warm.size > 2) warm.delete(warm.keys().next().value!);
        }
        prepared.delete(id);
        observer.disconnect();
        stopScroll();
        cancelAnimationFrame(frame);
        clearTimeout(finish);
        unsubscribe();
        clearTimeout(timer);
        pending?.abort();
    };
}

function layoutSettingsChanged(a: EditorSettings, b: EditorSettings) {
    return (Object.keys({ ...a, ...b }) as (keyof EditorSettings)[]).some(key =>
        (key === 'macros' || key === 'emptySetStyle' || key === 'mathBlockPaddingY' || key.startsWith('standoutBlock') || key === 'inlineBlockIndentWidth') &&
        a[key] !== b[key]);
}
