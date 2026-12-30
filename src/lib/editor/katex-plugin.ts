import { Decoration, DecorationSet, EditorView, ViewPlugin, ViewUpdate, WidgetType, showTooltip, Tooltip } from "@codemirror/view";
import { RangeSetBuilder, StateField, EditorState, Facet, StateEffect, Transaction } from "@codemirror/state";
import katex from "katex";
import { isTikzMath, parseTikzMath, renderTikzDiagram } from "./tikz-cd-renderer";
import { mathRenderDiagnostic, renderMathError } from "./math-render-error";
import { recoveryCandidates, RecoveryRange } from "./math-recovery";
import { parseMathExplanations, maskMathExplanations, prepareExplainedMath } from "./math-tooltip-syntax";
import "katex/dist/katex.min.css"; 
import { findHighlightField, findHighlightOverlaps, setFindHighlight } from "./find-highlight";

export const livePreviewMacros = Facet.define<Record<string, string>, Record<string, string>>({
    combine: values => values[0] || {}
});

export const setEditorFocus = StateEffect.define<boolean>();

interface AutoClosingDollarChange {
    add?: number;
    remove?: number;
}

export const updateAutoClosingDollar = StateEffect.define<AutoClosingDollarChange>();
const refreshBlockMathHeights = StateEffect.define<void>();

export const autoClosingDollarField = StateField.define<Set<number>>({
    create() {
        return new Set();
    },
    update(value, tr) {
        const next = new Set<number>();
        for (const pos of value) {
            const mapped = tr.changes.mapPos(pos, 1);
            if (tr.state.doc.sliceString(mapped, mapped + 1) === "$") next.add(mapped);
        }

        for (const effect of tr.effects) {
            if (!effect.is(updateAutoClosingDollar)) continue;
            if (effect.value.remove !== undefined) next.delete(effect.value.remove);
            if (effect.value.add !== undefined && tr.state.doc.sliceString(effect.value.add, effect.value.add + 1) === "$") {
                next.add(effect.value.add);
            }
        }
        return next;
    }
});

export const editorFocusField = StateField.define<boolean>({
    create(state) { 
        // Initial value could be true if the DOM is already focused or we are just typing
        // But let's just default to true if the editor is active or we don't want to prematurely widgetize
        return true; 
    },
    update(value, tr) {
        for (let e of tr.effects) {
            if (e.is(setEditorFocus)) return e.value;
        }
        return value;
    }
});

export interface ParsedRange {
    from: number;
    to: number;
    text: string;
    explanation?: string;
    type: "textTooltip" | "blockMath" | "inlineMath" | "bold" | "italic" | "underline" | "list" | "quote" | "link";
    url?: string;
    labelFrom?: number;
    labelTo?: number;
}

export function isDollarEscaped(doc: string, pos: number) {
    let backslashes = 0;
    for (let i = pos - 1; i >= 0 && doc[i] === "\\"; i--) backslashes++;
    return backslashes % 2 === 1;
}

export function parseRanges(doc: string, autoClosingDollars: ReadonlySet<number> = new Set()): ParsedRange[] {
    const ranges: ParsedRange[] = [];
    const delimitersDoc = maskMathExplanations(doc);

    // Display math may span lines, so identify it before scanning individual
    // lines for inline math.
    let i = 0;
    while (i < doc.length) {
        if (delimitersDoc.startsWith("\\[", i)) {
            let end = delimitersDoc.indexOf("\\]", i + 2);
            if (end !== -1) {
                const text = doc.slice(i + 2, end).trim();
                // Empty pairs still establish math context for subsequent typing.
                ranges.push({ from: i, to: end + 2, text, type: "blockMath" });
                i = end + 2;
                continue;
            }
        }
        i++;
    }

    const blockMathRanges = ranges.filter(r => r.type === "blockMath");
    const rangeAt = (candidates: ParsedRange[], pos: number) => {
        let low = 0;
        let high = candidates.length - 1;
        while (low <= high) {
            const middle = (low + high) >> 1;
            const candidate = candidates[middle];
            if (pos < candidate.from) high = middle - 1;
            else if (pos >= candidate.to) low = middle + 1;
            else return candidate;
        }
        return undefined;
    };
    let lineStart = 0;
    while (lineStart <= doc.length) {
        const newline = doc.indexOf("\n", lineStart);
        const lineEnd = newline === -1 ? doc.length : newline;
        const delimiters: number[] = [];

        for (let pos = lineStart; pos < lineEnd; pos++) {
            const blockRange = rangeAt(blockMathRanges, pos);
            if (blockRange) {
                pos = blockRange.to - 1;
                continue;
            }
            if (delimitersDoc[pos] === "$" && (autoClosingDollars.has(pos) || !isDollarEscaped(delimitersDoc, pos))) {
                delimiters.push(pos);
            }
        }

        // With an odd delimiter count, the line is malformed. Leaving all math
        // on that line visible is safer than guessing and stealing a delimiter
        // from a later formula. A tracked auto-closer makes transient `\` input
        // unambiguous while the user types a LaTeX command.
        if (delimiters.length % 2 === 0) {
            for (let delimiter = 0; delimiter < delimiters.length; delimiter += 2) {
                const from = delimiters[delimiter];
                const end = delimiters[delimiter + 1];
                ranges.push({
                    from,
                    to: end + 1,
                    text: doc.slice(from + 1, end).trim(),
                    type: "inlineMath"
                });
            }
        }

        if (newline === -1) break;
        lineStart = newline + 1;
    }

    const inlineMathRanges = ranges.filter(r => r.type === "inlineMath");
    const mathRangeAt = (pos: number) => rangeAt(inlineMathRanges, pos);
    const scanDelimitedFormatting = (marker: "*" | "**", type: "italic" | "bold") => {
        for (let start = 0; start <= doc.length - marker.length; start++) {
            if (!doc.startsWith(marker, start) || doc[start - 1] === "\\" || mathRangeAt(start)) continue;
            if (marker === "*" && (doc[start - 1] === "*" || doc[start + 1] === "*")) continue;
            if (marker === "**" && (doc[start - 1] === "*" || doc[start + 2] === "*")) continue;
            if (/\s/.test(doc[start + marker.length] || "")) continue;

            let closing = -1;
            for (let pos = start + marker.length; pos < doc.length && doc[pos] !== "\n"; pos++) {
                const mathRange = mathRangeAt(pos);
                if (mathRange) {
                    pos = mathRange.to - 1;
                    continue;
                }
                if (!doc.startsWith(marker, pos) || doc[pos - 1] === "\\" || /\s/.test(doc[pos - 1] || "")) continue;
                if (marker === "*" && (doc[pos - 1] === "*" || doc[pos + 1] === "*")) continue;
                if (marker === "**" && (doc[pos - 1] === "*" || doc[pos + 2] === "*")) continue;
                closing = pos;
                break;
            }
            if (closing === -1) continue;

            const end = closing + marker.length;
            const conflictingRange = ranges.some(r => {
                const overlaps = Math.max(start, r.from) < Math.min(end, r.to);
                if (!overlaps) return false;
                return !(r.type === "inlineMath" && start < r.from && end > r.to);
            });
            if (!conflictingRange) {
                ranges.push({ from: start, to: end, text: doc.slice(start + marker.length, closing), type });
                start = end - 1;
            }
        }
    };
    scanDelimitedFormatting("**", "bold");
    scanDelimitedFormatting("*", "italic");

    const markdownLinkRegex = /\[([^\]\n]+)\]\((https?:\/\/[^\s)\]">]+)\)/g;
    let match;
    while ((match = markdownLinkRegex.exec(doc)) !== null) {
        if (rangeAt(blockMathRanges, match.index) || mathRangeAt(match.index)) continue;
        const labelFrom = match.index + 1;
        const labelTo = labelFrom + match[1].length;
        ranges.push({
            from: match.index,
            to: match.index + match[0].length,
            text: match[1],
            type: "link",
            url: match[2],
            labelFrom,
            labelTo
        });
    }
    const isWordCharacter = (value: string | undefined) => value !== undefined && /[\p{L}\p{N}]/u.test(value);
    const isOpeningUnderline = (pos: number) =>
        doc[pos] === "_" &&
        doc[pos - 1] !== "\\" &&
        doc[pos - 1] !== "_" &&
        doc[pos + 1] !== "_" &&
        !isWordCharacter(doc[pos - 1]) &&
        !mathRangeAt(pos);
    const isClosingUnderline = (pos: number) =>
        doc[pos] === "_" &&
        doc[pos - 1] !== "\\" &&
        doc[pos - 1] !== "_" &&
        doc[pos + 1] !== "_" &&
        !/\s/.test(doc[pos - 1] || "") &&
        !isWordCharacter(doc[pos + 1]) &&
        !mathRangeAt(pos);

    for (let start = 0; start < doc.length; start++) {
        if (!isOpeningUnderline(start)) continue;

        let closing = -1;
        for (let pos = start + 1; pos < doc.length && doc[pos] !== "\n"; pos++) {
            const mathRange = mathRangeAt(pos);
            if (mathRange) {
                pos = mathRange.to - 1;
                continue;
            }
            if (isClosingUnderline(pos)) {
                closing = pos;
                break;
            }
        }
        if (closing === -1) continue;

        const end = closing + 1;
        const text = doc.slice(start + 1, closing);
        const conflictingRange = ranges.some(r => {
            const overlaps = Math.max(start, r.from) < Math.min(end, r.to);
            if (!overlaps) return false;

            // Inline math may be nested inside an underline run. Other overlaps,
            // including underline-like underscores inside math, remain excluded.
            const nestedInlineRange =
                (r.type === "inlineMath" || r.type === "italic" || r.type === "bold") &&
                start < r.from && end > r.to;
            return !nestedInlineRange;
        });
        if (!conflictingRange) {
            ranges.push({
                from: start,
                to: end,
                text: text,
                type: "underline"
            });
            start = closing;
        }
    }

    const listRegex = /^[ \t]*([*+-])(?=[ \t])/gm;
    while ((match = listRegex.exec(doc)) !== null) {
        const start = match.index + match[0].length - 1;
        const end = start + 1;
        const overlapping = ranges.some(r => Math.max(start, r.from) < Math.min(end, r.to));
        if (!overlapping) {
            ranges.push({
                from: start,
                to: end,
                text: match[1],
                type: "list"
            });
        }
    }

    const quoteRegex = /^[ \t]*(> )(.*)$/gm;
    while ((match = quoteRegex.exec(doc)) !== null) {
        const start = match.index + match[0].indexOf('> ');
        const end = match.index + match[0].length;
        // Only check if the "> " itself overlaps with something, not the whole line
        const overlapping = ranges.some(r => Math.max(start, r.from) < Math.min(start + 2, r.to));
        if (!overlapping) {
            ranges.push({
                from: start,
                to: end,
                text: match[0].substring(match[0].indexOf('> ')),
                type: "quote"
            });
        }
    }

    if (doc.includes("\\tooltip")) {
        for (const item of parseMathExplanations(doc, { includeEmptyTrigger: true })) {
            if (item.math.includes("\n") || ranges.some(r =>
                (r.type === "inlineMath" || r.type === "blockMath") && r.from <= item.from && item.from < r.to)) continue;
            // The popup owns the contents, including its display widgets.
            for (let i = ranges.length - 1; i >= 0; i--) {
                if (ranges[i].from >= item.from && ranges[i].to <= item.to) ranges.splice(i, 1);
            }
            ranges.push({ from: item.from, to: item.to, type: "textTooltip", text: item.math, explanation: item.content });
        }
    }
    ranges.sort((a, b) => a.from - b.from);
    return ranges;
}

type ChangedRegion = { from: number; to: number };

// Only \[ and \] delimit display math in this editor. Adjacent dollars are
// deliberately parsed as an empty inline-math pair, so typing $$ within a line
// never expands incremental reparsing to the full document.
function containsBlockMathDelimiter(text: string) {
    return /\\\[|\\\]/.test(text);
}

function mergeRegions(regions: ChangedRegion[]) {
    const sorted = regions.sort((a, b) => a.from - b.from);
    return sorted.reduce<ChangedRegion[]>((merged, region) => {
        const previous = merged[merged.length - 1];
        if (previous && region.from <= previous.to + 1) previous.to = Math.max(previous.to, region.to);
        else merged.push({ ...region });
        return merged;
    }, []);
}

function updateParsedRanges(value: ParsedRange[], tr: Transaction): ParsedRange[] {
    const oldRegions: ChangedRegion[] = [];
    const newRegions: ChangedRegion[] = [];
    let changedBraces = false;
    tr.changes.iterChangedRanges((fromA, toA, fromB, toB) => {
        changedBraces ||= /[{}]/.test(tr.state.doc.sliceString(fromB, toB)) ||
            /[{}]/.test(tr.startState.doc.sliceString(fromA, toA));
        const oldStart = tr.startState.doc.lineAt(fromA);
        const oldEnd = tr.startState.doc.lineAt(Math.min(tr.startState.doc.length, toA));
        const newStart = tr.state.doc.lineAt(fromB);
        const newEnd = tr.state.doc.lineAt(Math.min(tr.state.doc.length, toB));
        oldRegions.push({ from: oldStart.from, to: oldEnd.to });
        newRegions.push({ from: newStart.from, to: newEnd.to });
    });

    const overlaps = (range: ChangedRegion, region: ChangedRegion) => range.from <= region.to && range.to >= region.from;

    // Delimiter edits can change pairing across the document. Ordinary edits
    // inside an existing display formula only need its complete source range.
    const touchesBlockDelimiter = oldRegions.some(region => containsBlockMathDelimiter(tr.startState.doc.sliceString(region.from, region.to))) ||
        newRegions.some(region => containsBlockMathDelimiter(tr.state.doc.sliceString(region.from, region.to)));
    if (touchesBlockDelimiter || (tr.state.doc.lines > 1 &&
        changedBraces &&
        tr.state.doc.toString().includes("\\tooltip"))) {
        return parseRanges(tr.state.doc.toString(), tr.state.field(autoClosingDollarField));
    }
    // Expand transitively: another formula may share the boundary line.
    const included = new Set<ParsedRange>();
    let expanded = true;
    while (expanded) {
        expanded = false;
        for (const range of value) {
            if ((range.type !== "blockMath" && range.type !== "textTooltip") || included.has(range) || !oldRegions.some(region => overlaps(range, region))) continue;
            included.add(range);
            const from = tr.startState.doc.lineAt(range.from).from;
            const to = tr.startState.doc.lineAt(range.to).to;
            oldRegions.push({ from, to });
            newRegions.push({
                from: tr.state.doc.lineAt(tr.changes.mapPos(from, -1)).from,
                to: tr.state.doc.lineAt(tr.changes.mapPos(to, 1)).to
            });
            expanded = true;
        }
    }
    const mergedOld = mergeRegions(oldRegions);
    const mergedNew = mergeRegions(newRegions);

    const mapped = value
        .filter(range => !mergedOld.some(region => overlaps(range, region)))
        .map(range => ({
            ...range,
            from: tr.changes.mapPos(range.from, 1),
            to: tr.changes.mapPos(range.to, -1),
            ...(range.labelFrom !== undefined ? { labelFrom: tr.changes.mapPos(range.labelFrom, 1) } : {}),
            ...(range.labelTo !== undefined ? { labelTo: tr.changes.mapPos(range.labelTo, -1) } : {})
        }));

    const autoClosers = tr.state.field(autoClosingDollarField);
    for (const region of mergedNew) {
        const localAutoClosers = new Set<number>();
        for (const pos of autoClosers) {
            if (pos >= region.from && pos <= region.to) localAutoClosers.add(pos - region.from);
        }
        const parsed = parseRanges(tr.state.doc.sliceString(region.from, region.to), localAutoClosers);
        for (const range of parsed) {
            mapped.push({
                ...range,
                from: range.from + region.from,
                to: range.to + region.from,
                ...(range.labelFrom !== undefined ? { labelFrom: range.labelFrom + region.from } : {}),
                ...(range.labelTo !== undefined ? { labelTo: range.labelTo + region.from } : {})
            });
        }
    }
    mapped.sort((a, b) => a.from - b.from || a.to - b.to);
    return mapped;
}

// Reopening an unchanged embed can reuse syntax positions. Cache only initial
// parses, so typing does not populate this with every historical source.
const initialRangeCache = new Map<string, ParsedRange[]>();
let initialRangeCacheChars = 0;
const MAX_INITIAL_RANGE_CACHE_CHARS = 1_000_000;

function initialParsedRanges(state: EditorState): ParsedRange[] {
    const text = state.doc.toString();
    const closers = state.field(autoClosingDollarField);
    return closers.size ? parseRanges(text, closers) : cachedParsedRanges(text);
}

export function cachedParsedRanges(text: string): ParsedRange[] {
    if (text.length > 500_000) return parseRanges(text);
    const cached = initialRangeCache.get(text);
    if (cached) {
        initialRangeCache.delete(text);
        initialRangeCache.set(text, cached);
        return cached.map(range => ({ ...range }));
    }
    const ranges = parseRanges(text);
    initialRangeCache.set(text, ranges);
    initialRangeCacheChars += text.length;
    while (initialRangeCache.size > 128 || initialRangeCacheChars > MAX_INITIAL_RANGE_CACHE_CHARS) {
        const oldest = initialRangeCache.keys().next().value!;
        initialRangeCacheChars -= oldest.length;
        initialRangeCache.delete(oldest);
    }
    return ranges.map(range => ({ ...range }));
}

export const parsedRangesField = StateField.define<ParsedRange[]>({
    create(state) {
        return initialParsedRanges(state);
    },
    update(value, tr) {
        if (tr.docChanged) {
            return updateParsedRanges(value, tr);
        }
        if (tr.effects.some(effect => effect.is(updateAutoClosingDollar))) {
            return parseRanges(tr.state.doc.toString(), tr.state.field(autoClosingDollarField));
        }
        return value;
    }
});

const blockMathHeights = new Map<string, number>();
const MAX_BLOCK_MATH_HEIGHTS = 2048;

function blockMathHeightKey(text: string, macros: Record<string, string>) {
    return `${text}\u0000${JSON.stringify(macros)}`;
}

function estimatedBlockMathHeight(text: string) {
    // Source line breaks in a commutative diagram usually separate
    // commands. Only TeX row separators imply another row of nodes.
    const diagram = parseTikzMath(text);
    if (diagram?.environment === 'tikzcd') {
        const breaks = diagram.body.match(/\\\\/g)?.length ?? 0;
        return Math.min(480, 48 + 72 * breaks);
    }
    // Most display formulas occupy one KaTeX row. Aligned/cases/matrix source
    // exposes its extra rows through LaTeX line breaks, which gives CodeMirror
    // a substantially better first-pass estimate than its normal text line.
    const latexRows = (text.match(/\\\\(?:\[[^\]]*\])?/g) || []).length + 1;
    const sourceRows = Math.max(1, text.split("\n").length);
    const rows = Math.max(latexRows, sourceRows);
    return Math.min(320, 64 + (rows - 1) * 32);
}

function rememberBlockMathHeight(key: string, height: number) {
    if (!Number.isFinite(height) || height < 8) return;
    blockMathHeights.delete(key);
    blockMathHeights.set(key, Math.ceil(height));
    while (blockMathHeights.size > MAX_BLOCK_MATH_HEIGHTS) {
        const oldest = blockMathHeights.keys().next().value;
        if (oldest === undefined) break;
        blockMathHeights.delete(oldest);
    }
}

function tikzImage(src: string, source: string, preview = false, onLoad?: () => void) {
    const image = document.createElement('img');
    const picture = parseTikzMath(source)?.environment === 'tikzpicture';
    image.alt = `${picture ? 'TikZ drawing' : 'Commutative diagram'}${preview ? ' preview' : ''}`;
    image.className = `cm-tikzcd-image${picture ? ' cm-tikz-picture-image' : ''}`;
    image.addEventListener('load', () => {
        // TikZJax emits an SVG at TeX's small default point size. Match the
        // surrounding 18px display math while preserving its aspect ratio.
        if (image.naturalWidth > 0) image.style.width = `${Math.ceil(image.naturalWidth * 1.5)}px`;
        onLoad?.();
    }, { once: true });
    image.src = src;
    return image;
}

const renderedKatexCache = new Map<string, string>();
let renderedKatexCacheChars = 0;

function renderExplainedKatex(text: string, dom: HTMLElement, displayMode: boolean, macros: Record<string, string>,
    throwOnError = true, recoveryId?: string) {
    // Explanation markers have per-render identities. Reuse only ordinary
    // successful KaTeX output, with macros and display style in its key.
    const cacheKey = throwOnError && !recoveryId
        ? JSON.stringify([text, displayMode, macros]) : null;
    const cached = cacheKey === null ? undefined : renderedKatexCache.get(cacheKey);
    if (cached !== undefined) {
        renderedKatexCache.delete(cacheKey!);
        renderedKatexCache.set(cacheKey!, cached);
        dom.innerHTML = cached;
        return { tex: text, explanations: [] };
    }
    const prepared = prepareExplainedMath(text);
    const allowed = new Set(prepared.explanations.map(item => item.id));
    katex.render(prepared.tex, dom, {
        displayMode,
        throwOnError,
        errorColor: '#f2a7ac',
        macros: { ...macros },
        trust: context => {
            if (context.command !== '\\htmlData') return false;
            const attributes = (context as { attributes?: Record<string, string> }).attributes || {};
            return Object.keys(attributes).length === 1 && (
                allowed.has(attributes['data-math-tooltip-id'] || '') ||
                (recoveryId !== undefined && attributes['data-math-recovery-id'] === recoveryId)
            );
        },
        strict: code => code === 'htmlExtension' ? 'ignore' : 'warn'
    });
    if (cacheKey !== null && !prepared.explanations.length) {
        const html = dom.innerHTML;
        if (html.length >= 128_000) return prepared;
        renderedKatexCache.set(cacheKey, html);
        renderedKatexCacheChars += cacheKey.length + html.length;
        while (renderedKatexCache.size > 256 || renderedKatexCacheChars > 2_000_000) {
            const oldest = renderedKatexCache.keys().next().value!;
            renderedKatexCacheChars -= oldest.length + renderedKatexCache.get(oldest)!.length;
            renderedKatexCache.delete(oldest);
        }
    }
    return prepared;
}

// Measurements use the same trust policy, macros and markup as live math.
// Do not start a TeX engine or show errors for speculative layout work.
export function prepareMathElement(text: string, display: boolean, macros: Record<string, string>) {
    const node = document.createElement(display ? "div" : "span");
    node.className = display ? "cm-math-block cm-math-rendered border border-transparent" : "cm-math-inline";
    const knownHeight = display ? blockMathHeights.get(blockMathHeightKey(text, macros)) : undefined;
    if (knownHeight !== undefined) {
        node.style.height = knownHeight + "px";
        return node;
    }
    try {
        if (!isTikzMath(text)) {
            renderExplainedKatex(text, node, display, macros);
            return node;
        }
    } catch { /* The live editor owns error recovery. */ }
    if (display) node.style.height = estimatedBlockMathHeight(text) + "px";
    else node.textContent = text;
    return node;
}

export function cacheDisplayMeasurement(text: string, macros: Record<string, string>, node: HTMLElement) {
    const key = blockMathHeightKey(text, macros);
    if (node.style.height || blockMathHeights.has(key)) return;
    rememberBlockMathHeight(key, node.getBoundingClientRect().height);
}

export function refreshMeasuredMath() { return refreshBlockMathHeights.of(undefined); }
export function resetDisplayMeasurements() { blockMathHeights.clear(); }

if (typeof window !== "undefined") {
    window.addEventListener("math-note-workspace-reset", () => {
        initialRangeCache.clear();
        initialRangeCacheChars = 0;
        blockMathHeights.clear();
        renderedKatexCache.clear();
        renderedKatexCacheChars = 0;
    });
}

function katexPositionMatchesSource(source: string) {
    try { return prepareExplainedMath(source).tex === source; }
    catch { return false; }
}

function renderPartialKatex(text: string, dom: HTMLElement, displayMode: boolean,
    macros: Record<string, string>, error: unknown) {
    if (!(error instanceof katex.ParseError) || !/^Undefined control sequence/.test(error.rawMessage)) return false;
    try {
        renderExplainedKatex(text, dom, displayMode, macros, false);
        if (!dom.querySelector('.katex')) return false;
        const sample = document.createElement('span');
        sample.style.color = '#f2a7ac';
        for (const token of dom.querySelectorAll<HTMLElement>('.katex-html .mord.text')) {
            if (token.style.color === sample.style.color && token.textContent?.startsWith('\\')) {
                token.classList.add('cm-math-unknown-command');
            }
        }
        const note = document.createElement('span');
        note.className = 'cm-math-partial-note';
        note.textContent = displayMode ? `Error: ${error.rawMessage}` : '(unknown command)';
        note.title = error.rawMessage;
        dom.classList.add('cm-math-partial');
        if (displayMode) {
            const formula = dom.firstElementChild;
            if (!formula) return false;
            const row = document.createElement('div');
            row.className = 'cm-math-partial-row';
            row.append(formula, note);
            dom.appendChild(row);
        } else dom.appendChild(note);
        return true;
    } catch { return false; }
}

const recoveryPlans = new Map<string, RecoveryRange | null>();
function renderRecoveredKatex(text: string, dom: HTMLElement, displayMode: boolean,
    macros: Record<string, string>, error: unknown, onEdit?: (event: Event) => void): RecoveryRange | null {
    if (!displayMode || !(error instanceof katex.ParseError) || text.length > 20_000) return null;
    const key = `${text}\u0000${JSON.stringify(macros)}`;
    const cached = recoveryPlans.get(key);
    const candidates = cached === undefined ? recoveryCandidates(text, error.position).slice(0, 28)
        : cached ? [cached] : [];
    if (!candidates.length) return null;
    const recoveryId = `recovery-${Math.random().toString(36).slice(2)}`;
    const placeholder = `\\htmlData{math-recovery-id=${recoveryId}}{\\text{?}}`;
    let best: RecoveryRange | null = null;
    let bestDom: HTMLElement | null = null;
    for (const candidate of candidates) {
        const repaired = text.slice(0, candidate.from) + placeholder + text.slice(candidate.to);
        const scratch = document.createElement('div');
        try {
            renderExplainedKatex(repaired, scratch, true, macros, true, recoveryId);
            if (!scratch.querySelector('[data-math-recovery-id]')) continue;
            if (!best || candidate.to - candidate.from < best.to - best.from) {
                best = candidate;
                bestDom = scratch;
            }
            if (candidate.to - candidate.from <= 2) break;
        } catch { /* Try the next structural boundary. */ }
    }
    if (cached === undefined) {
        recoveryPlans.set(key, best);
        while (recoveryPlans.size > 64) recoveryPlans.delete(recoveryPlans.keys().next().value!);
    }
    if (!best || !bestDom) return null;
    dom.replaceChildren(...bestDom.childNodes);
    const target = dom.querySelector<HTMLElement>('[data-math-recovery-id]')!;
    target.classList.add('cm-math-recovered-fragment');
    target.removeAttribute('data-math-recovery-id');
    target.setAttribute('aria-label', `Unrendered math source: ${text.slice(best.from, best.to)}`);
    const source = document.createElement('code');
    source.textContent = text.slice(best.from, best.to);
    target.replaceChildren(source);
    if (onEdit) {
        target.setAttribute('role', 'button');
        target.tabIndex = 0;
        target.addEventListener('keydown', event => {
            if (event.key === 'Enter' || event.key === ' ') onEdit(event);
        });
    }
    const note = document.createElement('span');
    note.className = 'cm-math-partial-note cm-math-recovered-note';
    note.textContent = `Error: ${error.rawMessage}`;
    const formula = dom.firstElementChild;
    if (formula) {
        const row = document.createElement('div');
        row.className = 'cm-math-partial-row';
        row.append(formula, note);
        dom.appendChild(row);
    }
    dom.classList.add('cm-math-partial');
    return best;
}

// Several displays can settle in the same frame. One refresh rebuilds
// every block decoration in the view, so coalesce their notifications.
const pendingMathRefresh = new WeakSet<EditorView>();
class MathWidget extends WidgetType {
    readonly heightEstimate: number;

    constructor(
        public text: string,
        public isBlock: boolean,
        public macros: Record<string, string>,
        public isLinked = false,
        public isQuoted = false,
        public isReadOnly = false
    ) {
        super();
        this.heightEstimate = isBlock
            ? blockMathHeights.get(blockMathHeightKey(text, macros)) ?? estimatedBlockMathHeight(text)
            : -1;
    }

    eq(other: MathWidget) {
        return this.text === other.text && 
               this.isBlock === other.isBlock && 
               this.isLinked === other.isLinked &&
               this.isQuoted === other.isQuoted &&
               this.isReadOnly === other.isReadOnly &&
               this.heightEstimate === other.heightEstimate &&
               (this.macros === other.macros || JSON.stringify(this.macros) === JSON.stringify(other.macros));
    }

    get estimatedHeight() {
        return this.heightEstimate;
    }

    toDOM(view: EditorView) {
        const span = document.createElement(this.isBlock ? "div" : "span");
        const baseClass = this.isBlock
            ? "cm-math-block cm-math-rendered text-center border border-transparent hover:border-accent/50 hover:bg-accent/5 rounded-lg transition-all"
            : `cm-math-inline${this.isQuoted ? " cm-quote-math" : ""}`;
        span.className = baseClass;
        span.style.cursor = this.isReadOnly ? "default" : "text";
        span.dataset.mathReadOnly = String(this.isReadOnly);
        let errorSourceRange: { from: number; to: number } | undefined;

        const focusSource = (e: Event, pos: number, head = pos) => {
            if (view.state.readOnly) return;
            e.preventDefault();
            e.stopPropagation();
            view.dispatch({
                selection: { anchor: pos, head },
                effects: setEditorFocus.of(true)
            });
            view.focus();
        };
        const focusErrorSource = (e: Event) => {
            const widgetPos = view.posAtDOM(span);
            const range = errorSourceRange && view.state.field(parsedRangesField).find(item =>
                item.from === widgetPos && item.text === this.text &&
                item.type === (this.isBlock ? 'blockMath' : 'inlineMath'));
            if (!range) return focusSource(e, widgetPos);
            const raw = view.state.doc.sliceString(range.from, range.to);
            const inner = raw.indexOf(this.text);
            if (inner < 0) return focusSource(e, widgetPos);
            focusSource(e, range.from + inner + errorSourceRange!.from, range.from + inner + errorSourceRange!.to);
        };
        const handleFocus = (e: Event) => {
            const target = e.target instanceof Element ? e.target.closest(
                '.cm-math-render-error, .cm-math-unknown-command, .cm-math-partial-note, .cm-math-recovered-fragment') : null;
            if (target || (errorSourceRange && span.classList.contains('cm-math-partial') &&
                !span.querySelector('.cm-math-recovered-fragment'))) focusErrorSource(e);
            else focusSource(e, view.posAtDOM(span));
        };
        const explanationTargetAt = (event: Event) => {
            const direct = event.target instanceof Element
                ? event.target.closest<HTMLElement>('[data-math-tooltip-id]') : null;
            if (direct) return direct;
            // KaTeX's vlist for display operators can overlap a marked lower
            // limit and receive its pointer events. Match the visible marker's
            // rectangle so clicking the limit still opens its explanation.
            const point = event instanceof TouchEvent ? event.touches[0]
                : event instanceof MouseEvent ? event : null;
            if (!point) return null;
            return [...span.querySelectorAll<HTMLElement>('.katex-html [data-math-tooltip-id]')]
                .filter(candidate => {
                    const rect = candidate.getBoundingClientRect();
                    return point.clientX >= rect.left && point.clientX <= rect.right &&
                        point.clientY >= rect.top && point.clientY <= rect.bottom;
                })
                .sort((a, b) => {
                    const first = a.getBoundingClientRect();
                    const second = b.getBoundingClientRect();
                    return first.width * first.height - second.width * second.height;
                })[0] || null;
        };

        if (!this.isLinked && !this.isReadOnly) {
            let lastPointerType = 'mouse';
            span.addEventListener("pointerdown", event => { lastPointerType = (event as PointerEvent).pointerType; });
            // Let the browser decide whether a touch is a scroll. Reveal the
            // source only after a stationary touch ends. Listen on window
            // because CodeMirror may replace this widget during the gesture.
            span.addEventListener("touchstart", event => {
                if (explanationTargetAt(event)) return;
                lastPointerType = 'touch';
                const touch = (event as TouchEvent).touches[0];
                if (!touch) return;
                const position = view.posAtDOM(span);
                const startX = touch.clientX;
                const startY = touch.clientY;
                let moved = false;
                const cleanup = () => {
                    window.removeEventListener('touchmove', onMove, true);
                    window.removeEventListener('touchend', onEnd, true);
                    window.removeEventListener('touchcancel', cleanup, true);
                };
                const onMove = (move: TouchEvent) => {
                    const current = move.touches[0];
                    if (current && Math.hypot(current.clientX - startX, current.clientY - startY) > 8) moved = true;
                };
                const onEnd = (end: TouchEvent) => {
                    cleanup();
                    if (!moved && view.dom.isConnected) focusSource(end, position);
                };
                window.addEventListener('touchmove', onMove, { capture: true, passive: true });
                window.addEventListener('touchend', onEnd, { capture: true, passive: false });
                window.addEventListener('touchcancel', cleanup, { capture: true, once: true });
            }, { passive: true });
            span.addEventListener("mousedown", event => {
                if (explanationTargetAt(event)) {
                    event.preventDefault();
                    event.stopPropagation();
                    return;
                }
                if (lastPointerType === 'touch') return;
                handleFocus(event);
            });
        }

        if (this.isBlock && isTikzMath(this.text)) {
            span.textContent = 'Rendering diagram…';
            span.classList.add('cm-tikzcd-loading');
            span.style.minHeight = this.heightEstimate + 'px';
            const finish = () => {
                span.style.removeProperty('min-height');
                span.classList.remove('cm-tikzcd-loading');
            };
            void renderTikzDiagram(this.text, this.macros).then(src => {
                if (!span.isConnected) return;
                const image = tikzImage(src, this.text, false, finish);
                image.addEventListener('error', finish, { once: true });
                span.replaceChildren(image);
            }).catch(error => {
                if (!span.isConnected) return;
                finish();
                renderMathError(span, mathRenderDiagnostic(error, this.text, 'tikz'), true,
                    !this.isReadOnly && !this.isLinked, focusErrorSource);
            });
        } else {
            try {
                const prepared = renderExplainedKatex(this.text, span, this.isBlock, this.macros);
                if (prepared.explanations.length) {
                    const byId = new Map(prepared.explanations.map(item => [item.id, item]));
                    for (const target of span.querySelectorAll<HTMLElement>('.katex-html [data-math-tooltip-id]')) {
                        const explanation = byId.get(target.dataset.mathTooltipId || '');
                        if (!explanation) continue;
                        target.classList.add('cm-math-explanation-trigger');
                        // KaTeX puts relation/binary spacing inside \htmlData's
                        // wrapper. Draw the outline on the visible atom instead
                        // of surrounding its trailing invisible mspace.
                        const children = [...target.children] as HTMLElement[];
                        const visibleChildren = children.filter(child => !child.classList.contains('mspace'));
                        const indicator = children.at(-1)?.classList.contains('mspace') && visibleChildren.length === 1
                            ? visibleChildren[0] : target;
                        indicator.classList.add('cm-math-explanation-indicator');
                        target.setAttribute('role', 'button');
                        target.tabIndex = 0;
                        target.setAttribute('aria-label', `Explain ${explanation.math}`);
                        target.setAttribute('aria-haspopup', 'dialog');
                        target.setAttribute('aria-expanded', 'false');
                    }
                    span.querySelector('.katex-html')?.setAttribute('aria-hidden', 'false');
                    span.querySelector('.katex-mathml')?.setAttribute('aria-hidden', 'true');
                    const openExplanation = (target: HTMLElement, keyboard = false) => {
                        const explanation = byId.get(target.dataset.mathTooltipId || '');
                        if (!explanation) return;
                        view.dom.dispatchEvent(new CustomEvent('math-explanation-open', {
                            detail: { target, content: explanation.content, math: explanation.math, keyboard,
                                start: view.posAtDOM(span), index: prepared.explanations.indexOf(explanation) }, bubbles: true
                        }));
                    };
                    let hoveredTarget: HTMLElement | null = null;
                    const setHoveredTarget = (target: HTMLElement | null) => {
                        if (hoveredTarget === target) return;
                        hoveredTarget?.classList.remove('cm-math-explanation-logical-hover');
                        hoveredTarget = target;
                        hoveredTarget?.classList.add('cm-math-explanation-logical-hover');
                    };
                    span.addEventListener('pointermove', event => {
                        setHoveredTarget(explanationTargetAt(event));
                    });
                    span.addEventListener('pointerleave', () => setHoveredTarget(null));
                    span.addEventListener('click', event => {
                        const target = explanationTargetAt(event);
                        if (!target) return;
                        event.preventDefault();
                        event.stopPropagation();
                        // Assistive technology can activate a role=button with
                        // a synthesized click rather than a keydown event.
                        const keyboard = event instanceof MouseEvent && event.detail === 0 && !(typeof PointerEvent !== 'undefined' && event instanceof PointerEvent && event.pointerType);
                        if (keyboard) target.focus({ preventScroll: true });
                        openExplanation(target, keyboard);
                    });
                    span.addEventListener('keydown', (event: KeyboardEvent) => {
                        if (event.key !== 'Enter' && event.key !== ' ') return;
                        const target = event.target instanceof Element
                            ? event.target.closest<HTMLElement>('[data-math-tooltip-id]') : null;
                        if (!target) return;
                        event.preventDefault();
                        event.stopPropagation();
                        openExplanation(target, true);
                    });
                }
            } catch (error) {
                const diagnostic = mathRenderDiagnostic(error, this.text, 'katex',
                    katexPositionMatchesSource(this.text));
                errorSourceRange = diagnostic.sourceRange;
                if (!renderPartialKatex(this.text, span, this.isBlock, this.macros, error)) {
                    const recovered = renderRecoveredKatex(this.text, span, this.isBlock, this.macros, error,
                        !this.isReadOnly && !this.isLinked ? focusErrorSource : undefined);
                    if (recovered) errorSourceRange = recovered;
                    else renderMathError(span, diagnostic, this.isBlock,
                        !this.isReadOnly && !this.isLinked, focusErrorSource);
                }
            }
        }
        if (this.isBlock) {
            const key = blockMathHeightKey(this.text, this.macros);
            span.dataset.mathRenderKey = key;
            requestAnimationFrame(() => {
                if (!span.isConnected) return;
                const measure = () => {
                    if (span.classList.contains('cm-tikzcd-loading')) return;
                    const height = span.getBoundingClientRect().height;
                    const previousHeight = blockMathHeights.get(key);
                    rememberBlockMathHeight(key, height);
                    const measuredHeight = Math.ceil(height);
                    if ((previousHeight ?? this.heightEstimate) === measuredHeight) return;
                    if (pendingMathRefresh.has(view)) return;
                    pendingMathRefresh.add(view);
                    requestAnimationFrame(() => {
                        pendingMathRefresh.delete(view);
                        if (view.dom.isConnected && !(view as any).destroyed) {
                            view.dispatch({ effects: refreshBlockMathHeights.of(undefined) });
                        }
                    });
                };
                measure();
                if (typeof ResizeObserver === "undefined") return;
                const observer = new ResizeObserver(measure);
                observer.observe(span);
                (span as any).__mathHeightObserver = observer;
            });
        }
        return span;
    }

    updateDOM(dom: HTMLElement) {
        return this.isBlock && dom.dataset.mathRenderKey === blockMathHeightKey(this.text, this.macros)
            && dom.dataset.mathReadOnly === String(this.isReadOnly);
    }

    destroy(dom: HTMLElement) {
        ((dom as any).__mathHeightObserver as ResizeObserver | undefined)?.disconnect();
    }

    ignoreEvent() {
        return true;
    }
}

// Keep preview DOM stable during typing and render only the latest formula.
const previewControllers = new WeakMap<HTMLElement, ReturnType<typeof mathPreview>>();
function mathPreview(dom: HTMLElement, view: EditorView, displayMode: boolean, baseClass: string) {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let diagramAbort: AbortController | undefined;
    let text: string | undefined;
    let macrosKey = "";
    let destroyed = false;
    dom.className = baseClass;
    const setRenderStatus = (status: "ready" | "loading" | "error") => {
        // CodeMirror adds cm-tooltip after creating the inline preview. Keep
        // that host-owned class when a later render changes our status classes.
        dom.classList.remove("cm-tikzcd-loading");
        if (status === "loading") dom.classList.add("cm-tikzcd-loading");
    };
    return {
        update(nextText: string, macros: Record<string, string>, immediate = false) {
            const nextKey = JSON.stringify(macros);
            if (text === nextText && macrosKey === nextKey) return;
            text = nextText;
            macrosKey = nextKey;
            clearTimeout(timer);
            diagramAbort?.abort();
            diagramAbort = undefined;
            const render = () => {
                if (destroyed) return;
                dom.classList.remove('cm-math-partial');
                if (displayMode && isTikzMath(nextText)) {
                    diagramAbort = new AbortController();
                    const signal = diagramAbort.signal;
                    dom.textContent = 'Rendering diagram…';
                    setRenderStatus("loading");
                    void renderTikzDiagram(nextText, macros, signal).then(src => {
                        if (signal.aborted || destroyed || text !== nextText || macrosKey !== nextKey || !dom.isConnected) return;
                        const image = tikzImage(src, nextText, true, () => {
                            if (!destroyed && dom.isConnected) view.requestMeasure();
                        });
                        dom.replaceChildren(image);
                        setRenderStatus("ready");
                        view.requestMeasure();
                    }).catch(error => {
                        if (signal.aborted || destroyed || text !== nextText || macrosKey !== nextKey || !dom.isConnected) return;
                        renderMathError(dom, mathRenderDiagnostic(error, nextText, 'tikz'), true, false);
                        setRenderStatus("error");
                        view.requestMeasure();
                    });
                } else {
                    try {
                        renderExplainedKatex(nextText, dom, displayMode, macros);
                        setRenderStatus("ready");
                    } catch (error) {
                        if (!renderPartialKatex(nextText, dom, displayMode, macros, error)) {
                            if (!renderRecoveredKatex(nextText, dom, displayMode, macros, error)) {
                                renderMathError(dom, mathRenderDiagnostic(error, nextText, 'katex',
                                    katexPositionMatchesSource(nextText)), displayMode, false);
                            }
                        }
                        setRenderStatus("error");
                    }
                    view.requestMeasure();
                }
            };
            if (immediate) render();
            else timer = setTimeout(render, displayMode && isTikzMath(nextText) ? 550 : 70);
        },
        destroy() {
            destroyed = true;
            clearTimeout(timer);
            diagramAbort?.abort();
        }
    };
}

class BlockMathEditingPreviewWidget extends WidgetType {
    constructor(public text: string, public macros: Record<string, string>) { super(); }

    eq(other: BlockMathEditingPreviewWidget) {
        return this.text === other.text && JSON.stringify(this.macros) === JSON.stringify(other.macros);
    }

    toDOM(view: EditorView) {
        const dom = document.createElement("div");
        const controller = mathPreview(dom, view, true, "cm-math-block text-center pointer-events-none");
        previewControllers.set(dom, controller);
        controller.update(this.text, this.macros, true);
        return dom;
    }

    updateDOM(dom: HTMLElement) {
        const controller = previewControllers.get(dom);
        if (!controller) return false;
        controller.update(this.text, this.macros);
        return true;
    }

    destroy(dom: HTMLElement) {
        previewControllers.get(dom)?.destroy();
        previewControllers.delete(dom);
    }

    ignoreEvent() { return true; }
}


class ListWidget extends WidgetType {
    constructor(readonly level: number) { super(); }
    eq(other: ListWidget) { return this.level === other.level; }
    toDOM() {
        const span = document.createElement("span");
        span.className = "cm-list-dot";
        span.dataset.level = String(this.level);
        return span;
    }
    ignoreEvent() { return true; }
}

type DecorationEntry = { from: number; to: number; deco: Decoration };

function appendMathSyntaxDecorations(doc: string, range: ParsedRange, decos: DecorationEntry[]) {
    const mathText = doc.slice(range.from, range.to);
    const tokens: { from: number; to: number; class: string }[] = [];

    let match;
    const commentRegex = /%.*/g;
    while ((match = commentRegex.exec(mathText)) !== null) {
        tokens.push({ from: match.index, to: match.index + match[0].length, class: "cm-math-comment italic" });
    }

    const inComment = (index: number) => tokens.some(token =>
        token.class.includes("comment") && index >= token.from && index < token.to
    );

    const tokenPatterns: Array<[RegExp, string]> = [
        [/\\[a-zA-Z]+/g, "cm-math-command"],
        [/\\([{}%$_\\])/g, "cm-math-escaped"],
        [/[{}]/g, "cm-math-brace"],
        [/[_^]/g, "cm-math-script"],
        [/&/g, "cm-math-align"]
    ];
    for (const [pattern, className] of tokenPatterns) {
        while ((match = pattern.exec(mathText)) !== null) {
            if (!inComment(match.index)) {
                tokens.push({ from: match.index, to: match.index + match[0].length, class: className });
            }
        }
    }

    for (const token of tokens) {
        decos.push({
            from: range.from + token.from,
            to: range.from + token.to,
            deco: Decoration.mark({ class: token.class })
        });
    }

    const delimiterLength = range.type === "blockMath" ? 2 : 1;
    decos.push({
        from: range.from,
        to: range.from + delimiterLength,
        deco: Decoration.mark({ class: "cm-math-delimiter" })
    });
    decos.push({
        from: range.to - delimiterLength,
        to: range.to,
        deco: Decoration.mark({ class: "cm-math-delimiter" })
    });
}

function decorationSet(entries: DecorationEntry[]) {
    entries.sort((a, b) => {
        if (a.from !== b.from) return a.from - b.from;
        if (a.to !== b.to) return b.to - a.to;
        const aClass = (a.deco.spec as any)?.class || "";
        const bClass = (b.deco.spec as any)?.class || "";
        if (aClass.includes("cm-math-editing")) return -1;
        if (bClass.includes("cm-math-editing")) return 1;
        return 0;
    });
    return Decoration.set(entries.map(entry => entry.deco.range(entry.from, entry.to)), true);
}

class TextExplanationWidget extends WidgetType {
    constructor(readonly term: string, readonly content: string, readonly macros: Record<string, string>) { super(); }
    eq(other: TextExplanationWidget) {
        return this.term === other.term && this.content === other.content && this.macros === other.macros;
    }
    toDOM(view: EditorView) {
        const target = document.createElement("button");
        target.type = "button";
        target.className = "cm-text-explanation cm-math-explanation-trigger cm-math-explanation-indicator";
        target.setAttribute("aria-label", "Explain " + this.term);
        target.setAttribute("aria-haspopup", "dialog");
        target.setAttribute("aria-expanded", "false");
        let pos = 0;
        for (const r of parseRanges(this.term)) {
            if (r.type !== "inlineMath" || !r.text) continue;
            target.append(this.term.slice(pos, r.from), prepareMathElement(r.text, false, this.macros));
            pos = r.to;
        }
        target.append(this.term.slice(pos));
        target.onmousedown = event => { event.preventDefault(); target.focus({ preventScroll: true }); };
        target.onclick = event => {
            event.stopPropagation();
            view.dom.dispatchEvent(new CustomEvent("math-explanation-open", {
                detail: { target, start: view.posAtDOM(target), index: 0, content: this.content, math: this.term, keyboard: event.detail === 0 }, bubbles: true
            }));
        };
        return target;
    }
}

function buildBlockMathDecorations(state: EditorState) {
    let doc: string | undefined;
    const macros = state.facet(livePreviewMacros);
    const isFocused = state.field(editorFocusField, false);
    const selection = state.selection.main;
    const decos: DecorationEntry[] = [];

    for (const range of state.field(parsedRangesField)) {
        if (range.type === "textTooltip") {
            if (range.text.trim() && !findHighlightOverlaps(state, range.from, range.to) &&
                (state.readOnly || !isFocused || selection.from >= range.to || selection.to <= range.from)) {
                decos.push({ from: range.from, to: range.to, deco: Decoration.replace({
                    widget: new TextExplanationWidget(range.text, range.explanation!, macros)
                }) });
            } else {
                const raw = state.sliceDoc(range.from, range.to);
                for (const match of raw.matchAll(/\\tooltip(?=[ \t]*\{)|[{}]/g)) {
                    const from = range.from + match.index;
                    decos.push({ from, to: from + match[0].length,
                        deco: Decoration.mark({ class: match[0].length > 1 ? "cm-math-command" : "cm-math-brace" }) });
                }
            }
            continue;
        }
        if (range.type !== "blockMath") continue;
        const findHit = findHighlightOverlaps(state, range.from, range.to);
        const overlapping = findHit || (!state.readOnly && isFocused !== false && selection.from <= range.to && selection.to >= range.from);
        if (overlapping || !range.text) {
            decos.push({
                from: range.from,
                to: range.to,
                deco: Decoration.mark({ class: "cm-math-editing", inclusive: true })
            });
            appendMathSyntaxDecorations(doc ??= state.doc.toString(), range, decos);
            if (range.text && !findHit) decos.push({
                from: range.to,
                to: range.to,
                deco: Decoration.widget({
                    widget: new BlockMathEditingPreviewWidget(range.text, macros),
                    block: true,
                    side: 1
                })
            });
        } else {
            decos.push({
                from: range.from,
                to: range.to,
                deco: Decoration.replace({
                    widget: new MathWidget(range.text, true, macros, false, false, state.readOnly),
                    block: true
                })
            });
        }
    }

    return decorationSet(decos);
}

// Moving the caret through prose (or within one formula) leaves display
// widgets intact. Inclusive endpoints match buildBlockMathDecorations.
function displaySelectionChanged(before: EditorState, after: EditorState) {
    if (after.readOnly || after.field(editorFocusField) === false || before.selection.eq(after.selection)) return false;
    const a = before.selection.main, b = after.selection.main;
    return after.field(parsedRangesField).some(r => r.type === "textTooltip"
        ? (a.from < r.to && a.to > r.from) !== (b.from < r.to && b.to > r.from)
        : r.type === "blockMath" &&
        (a.from <= r.to && a.to >= r.from) !== (b.from <= r.to && b.to >= r.from));
}

export const blockMathDecorationField = StateField.define<DecorationSet>({
    create: buildBlockMathDecorations,
    update(value, transaction) {
        const before = transaction.startState;
        const after = transaction.state;
        if (!transaction.effects.some(effect => effect.is(refreshBlockMathHeights)) &&
            before.field(parsedRangesField) === after.field(parsedRangesField) &&
            !displaySelectionChanged(before, after) &&
            before.field(editorFocusField) === after.field(editorFocusField) &&
            before.field(findHighlightField, false) === after.field(findHighlightField, false) &&
            before.readOnly === after.readOnly &&
            before.facet(livePreviewMacros) === after.facet(livePreviewMacros)) return value;
        return buildBlockMathDecorations(after);
    },
    provide: field => EditorView.decorations.from(field)
});

function buildLiveDecorations(view: EditorView) {
    const state = view.state;
    let doc: string | undefined;
    const macros = state.facet(livePreviewMacros);
    const isFocused = state.field(editorFocusField, false);
    const ranges = state.field(parsedRangesField);
    const contexts = ranges.filter(range => range.type === "link" || range.type === "quote");
    
    const selection = state.selection.main;
    const decos: DecorationEntry[] = [];

    for (const r of ranges) {
        // CodeMirror only permits block decorations from a StateField. Display
        // math is handled by blockMathDecorationField below; this ViewPlugin
        // remains viewport-aware for inline decorations.
        if (r.type === "blockMath" || r.type === "textTooltip") continue;
        const isVisible = view.visibleRanges.some(visible => r.from <= visible.to && r.to >= visible.from);
        const containsSelection = selection.from <= r.to && selection.to >= r.from;
        if (!isVisible && !containsSelection) continue;

        let overlapping = false;
        if (findHighlightOverlaps(state, r.from, r.to)) {
            overlapping = true;
        } else if (!state.readOnly && isFocused !== false) {
            if (r.type === "quote") {
                overlapping = selection.from <= r.from + 2 && selection.to >= r.from;
            } else {
                overlapping = selection.from <= r.to && selection.to >= r.from;
            }
        }
        
        if (overlapping) {
            let editClass = "cm-math-editing";
            if (r.type === "bold" || r.type === "italic" || r.type === "underline") {
                editClass = "bg-neutral-800/80 text-blue-300 rounded px-1 cm-inclusive";
            } else if (r.type === "list") {
                editClass = "text-blue-400 font-bold";
            } else if (r.type === "quote") {
                editClass = "text-[#CBF0FF] font-bold";
            }
            
            // 1. The outer background wrapping
            decos.push({from: r.from, to: r.to, deco: Decoration.mark({ class: editClass, inclusive: true })});

            // 2. Syntax highlighting specifically for math zones
            if (r.type === "inlineMath") appendMathSyntaxDecorations(doc ??= state.doc.toString(), r, decos);

        } else {
            if (r.type === "bold") {
                decos.push({from: r.from, to: r.from + 2, deco: Decoration.replace({})});
                decos.push({from: r.from, to: r.to, deco: Decoration.mark({ class: "cm-format-bold text-primary" })});
                decos.push({from: r.to - 2, to: r.to, deco: Decoration.replace({})});
            } else if (r.type === "italic") {
                decos.push({from: r.from, to: r.from + 1, deco: Decoration.replace({})});
                decos.push({from: r.from, to: r.to, deco: Decoration.mark({ class: "cm-format-italic text-primary" })});
                decos.push({from: r.to - 1, to: r.to, deco: Decoration.replace({})});
            } else if (r.type === "underline") {
                decos.push({from: r.from, to: r.from + 1, deco: Decoration.replace({})});
                // Include the hidden delimiters so a math widget at either edge
                // stays inside the single shared underline container.
                decos.push({from: r.from, to: r.to, deco: Decoration.mark({ class: "cm-underline-run text-primary" })});
                decos.push({from: r.to - 1, to: r.to, deco: Decoration.replace({})});
            } else if (r.type === "list") {
                decos.push({from: r.from, to: r.to, deco: Decoration.replace({
                    widget: new ListWidget(Math.floor((r.from - state.doc.lineAt(r.from).from) / 2) % 3)
                })});
            } else if (r.type === "quote") {
                decos.push({from: r.from, to: r.from + 2, deco: Decoration.replace({})});
                decos.push({from: r.from, to: r.to, deco: Decoration.mark({ class: "cm-quote-run" })});
            } else if (r.type === "link") {
                decos.push({from: r.from, to: r.labelFrom!, deco: Decoration.replace({})});
                decos.push({
                    from: r.from,
                    to: r.to,
                    deco: Decoration.mark({
                        tagName: "a",
                        class: "cm-markdown-link",
                        attributes: { href: r.url!, target: "_blank", rel: "noopener noreferrer" }
                    })
                });
                decos.push({from: r.labelTo!, to: r.to, deco: Decoration.replace({})});
            } else if (r.type === "inlineMath" && r.text.trim().length === 0) {
                decos.push({from: r.from, to: r.to, deco: Decoration.mark({ class: "cm-math-editing", inclusive: true })});
                decos.push({ from: r.from, to: r.from + 1, deco: Decoration.mark({ class: "cm-math-delimiter" }) });
                decos.push({ from: r.to - 1, to: r.to, deco: Decoration.mark({ class: "cm-math-delimiter" }) });
            } else {
                const isLinked = r.type === "inlineMath" && contexts.some(candidate =>
                    candidate.type === "link" && candidate.labelFrom! <= r.from && candidate.labelTo! >= r.to
                );
                const isQuoted = r.type === "inlineMath" && contexts.some(candidate =>
                    candidate.type === "quote" && candidate.from <= r.from && candidate.to >= r.to
                );
                decos.push({from: r.from, to: r.to, deco: Decoration.replace({
                    widget: new MathWidget(r.text, false, macros, isLinked, isQuoted, state.readOnly)
                })});
            }
        }
    }

    return decorationSet(decos);
}

export const mathPlugin = ViewPlugin.fromClass(class {
    decorations: DecorationSet;

    constructor(view: EditorView) {
        this.decorations = buildLiveDecorations(view);
    }

    update(update: ViewUpdate) {
        const macrosChanged = update.state.facet(livePreviewMacros) !== update.startState.facet(livePreviewMacros);
        const focusChanged = update.transactions.some(transaction => transaction.effects.some(effect => effect.is(setEditorFocus) || effect.is(setFindHighlight)));
        if (update.docChanged || update.selectionSet || update.viewportChanged || macrosChanged || focusChanged ||
            update.startState.readOnly !== update.state.readOnly) {
            this.decorations = buildLiveDecorations(update.view);
        }
    }
}, {
    decorations: plugin => plugin.decorations
});

function activeInlineMath(state: EditorState) {
    if (!state.field(editorFocusField, false)) return undefined;
    const selection = state.selection.main;
    return state.field(parsedRangesField).find(range =>
        range.type === "inlineMath" && range.text.length > 0 &&
        selection.from <= range.to && selection.to >= range.from);
}

// CodeMirror uses the factory identity to retain a tooltip across transactions.
const createMathTooltip: Tooltip["create"] = view => {
    const dom = document.createElement("div");
    const controller = mathPreview(dom, view, false,
        "cm-math-preview p-3 bg-surface border border-outline shadow-lg rounded-xl text-primary z-50 pointer-events-none mb-3 max-w-[90vw]");
    const range = activeInlineMath(view.state);
    if (range) controller.update(range.text, view.state.facet(livePreviewMacros), true);
    return {
        dom,
        update(update) {
            const range = activeInlineMath(update.state);
            if (range) controller.update(range.text, update.state.facet(livePreviewMacros));
        },
        destroy() { controller.destroy(); }
    };
};

export const mathTooltipField = showTooltip.compute(
    ["doc", "selection", editorFocusField, parsedRangesField, livePreviewMacros],
    (state): Tooltip | null => {
        const range = activeInlineMath(state);
        return range ? { pos: range.from, above: true, create: createMathTooltip } : null;
    }
);
