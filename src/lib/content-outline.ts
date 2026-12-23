import { resolveEmbeddedLabel } from "./embedded-link-syntax";
import { noteMarkdownParser } from "./editor/math-markdown-extension";
import { BlockData } from '../store';
import { parseEmbeddedLinks } from './embedded-link-syntax';

type OutlineEvent = { kind: 'heading'; from: number; level: number; title: string }
    | { kind: 'standout' | 'inline'; from: number; label: string; alias?: string; open: boolean; relative: boolean };
const parsedOutlines = new Map<string, { content: string; events: OutlineEvent[] }>();
const MAX_CACHED_OUTLINES = 80;
const MAX_CACHED_SOURCE_CHARS = 4_000_000;
let cachedSourceChars = 0;

export function clearContentOutlineCache() { parsedOutlines.clear(); cachedSourceChars = 0; }

function sourceEvents(id: string, content: string): OutlineEvent[] {
    const cached = parsedOutlines.get(id);
    if (cached?.content === content) {
        parsedOutlines.delete(id);
        parsedOutlines.set(id, cached);
        return cached.events;
    }
    const events: OutlineEvent[] = [];
    noteMarkdownParser.parse(content).iterate({ enter(node) {
        const match = /^ATXHeading([1-6])$/.exec(node.name);
        if (!match) return;
        const title = content.slice(node.from, node.to).replace(/^\s{0,3}#{1,6}[ \t]*/, '').replace(/[ \t]+#+[ \t]*$/, '').trim();
        if (title) events.push({ kind: 'heading', from: node.from, level: Number(match[1]), title });
    } });
    for (const link of parseEmbeddedLinks(content)) events.push({
        kind: link.standout ? 'standout' : 'inline', from: link.from,
        label: link.label, alias: link.alias, open: link.open, relative: link.relative
    });
    events.sort((a, b) => a.from - b.from);
    if (cached) cachedSourceChars -= cached.content.length;
    parsedOutlines.delete(id);
    if (content.length <= MAX_CACHED_SOURCE_CHARS) {
        parsedOutlines.set(id, { content, events });
        cachedSourceChars += content.length;
        while (parsedOutlines.size > MAX_CACHED_OUTLINES || cachedSourceChars > MAX_CACHED_SOURCE_CHARS) {
            const oldest = parsedOutlines.keys().next().value!;
            cachedSourceChars -= parsedOutlines.get(oldest)!.content.length;
            parsedOutlines.delete(oldest);
        }
    }
    return events;
}

export interface OutlineNode {
    key: string;
    kind: 'heading' | 'standout' | 'inline';
    title: string;
    blockId: string;
    from: number;
    level?: number;
    // Each segment identifies a particular occurrence, even if a note is embedded twice.
    path: { blockId: string; from: number }[];
    children: OutlineNode[];
    unloaded?: boolean;
    // A collapsed branch still has potential children even when this layer
    // deliberately omits them. Loaded empty branches become ordinary leaves.
    expandable?: boolean;
}

export function buildContentOutline(rootId: string, blocksById: Record<string, BlockData>, idsByLabel: Record<string, string>, cachedContent: (id: string) => string | undefined = () => undefined, visitEmbedded: (key: string, open: boolean) => boolean = () => true): OutlineNode[] {
    const visit = (blockId: string, path: OutlineNode['path'], visited: Set<string>): OutlineNode[] => {
        const block = blocksById[blockId];
        const content = block?.content ?? cachedContent(blockId);
        if (!block || !content) return [];
        const events = sourceEvents(blockId, content);
        const roots: OutlineNode[] = [];
        const headings: OutlineNode[] = [];
        for (const event of events) {
            if (event.kind === 'heading') {
                while (headings.length && (headings.at(-1)?.level || 0) >= event.level) headings.pop();
                const node: OutlineNode = { key: `${rootId}:${path.map(p => `${p.blockId}@${p.from}`).join('/')}:${blockId}:h${event.from}`, kind: 'heading', title: event.title, blockId, from: event.from, level: event.level, path, children: [] };
                (headings.at(-1)?.children || roots).push(node);
                headings.push(node);
            } else {
                const label = resolveEmbeddedLabel(event, block.label);
                const targetId = idsByLabel[label];
                const target = blocksById[targetId];
                const title = event.alias || target?.title || label;
                const nextPath = [...path, { blockId: targetId, from: event.from }];
                const key = `${rootId}:${path.map(p => `${p.blockId}@${p.from}`).join('/')}:${blockId}:e${event.from}`;
                const canVisit = !!target && !visited.has(targetId);
                const includeChildren = canVisit && visitEmbedded(key, event.open);
                const unloaded = canVisit && target.content === undefined && cachedContent(targetId) === undefined;
                const children = includeChildren ? visit(targetId, nextPath, new Set([...visited, targetId])) : [];
                const node: OutlineNode = {
                    key, kind: event.kind, title, blockId, from: event.from, path,
                    children, unloaded,
                    expandable: canVisit && (!includeChildren || unloaded || children.length > 0)
                };
                (headings.at(-1)?.children || roots).push(node);
            }
        }
        return roots;
    };
    return visit(rootId, [], new Set([rootId]));
}
