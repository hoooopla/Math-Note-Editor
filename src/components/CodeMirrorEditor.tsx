import { parseMathExplanations } from '../lib/editor/math-tooltip-syntax';
import { type EmbedPath, sourcePath, watchSourcePath } from "../lib/editor/embed-position";
import { registerExplanation, disposeExplanation, type ExplanationFocus } from '../lib/math-explanation-focus';
import { Suspense, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { recoverableLazy } from './RecoverableLazy';
import { EditorState, StateEffect, Compartment, Transaction, Prec, EditorSelection } from "@codemirror/state";
import { EditorView, keymap, drawSelection, dropCursor } from "@codemirror/view";
import { search } from "@codemirror/search";
import { markdown } from "@codemirror/lang-markdown";
import { mathMarkdownExtension } from "../lib/editor/math-markdown-extension";
import { headingPlugin, removeHeadingPrefix } from "../lib/editor/heading-plugin";
import { indentLines, proseIndentation } from "../lib/editor/line-indentation";
import { headingFolding, toggleCurrentHeading, enterFoldedHeading } from "../lib/editor/heading-fold";
import { foldState, foldedRanges, unfoldEffect } from "@codemirror/language";
import { oneDark } from "@codemirror/theme-one-dark";
import { history, historyKeymap, defaultKeymap, cursorLineStart, cursorLineEnd, selectLineStart, selectLineEnd } from "@codemirror/commands";
import { setEmbeddedObjectSelection } from "../lib/editor/embedded-object-selection";
import { mathPlugin, livePreviewMacros, editorFocusField, setEditorFocus, parsedRangesField, blockMathDecorationField, mathTooltipField, autoClosingDollarField, updateAutoClosingDollar, isDollarEscaped } from "../lib/editor/katex-plugin";
import { findHighlightField } from "../lib/editor/find-highlight";
import { autocompletion, closeBrackets, closeBracketsKeymap, acceptCompletion, completionStatus, closeCompletion, startCompletion } from "@codemirror/autocomplete";
import { latexCompletion } from "../lib/editor/latex-autocomplete";
import { linkCompletion } from "../lib/editor/link-autocomplete";
import { textCompletion } from "../lib/editor/text-autocomplete";
import { resumeEmbeddedLayout, clearEmbeddedVisualMove, clearTransientEmbeddedOpen, embeddedAtomicRanges, embeddedBlockPlugin, embeddedObjectInputHandler, embeddedObjectSelectionField, parentLabelFacet, visitedLabelsFacet, occurrencePathFacet, parsedLinksField, transientEmbeddedOpenField, embedTooltipField, enterOpenEmbeddedAtEnd, runEmbeddedKey, runEmbeddedGroupNavigation, openEmbeddedTargetInTab } from "../lib/editor/embedded-block-plugin";
import { runLogicalVerticalNavigation, scheduleFinalNavigationReveal } from "../lib/editor/logical-navigation";
import { ligaturePlugin } from "../lib/editor/ligature-plugin";
import { imagePlugin } from "../lib/editor/image-plugin";
import { urlPlugin } from "../lib/editor/url-plugin";
import { autoReplaceFilter } from "../lib/editor/auto-replace";
import { registerEditorBoundaryHandlers, unregisterEditorBoundaryHandlers } from "../lib/editor/editor-boundary-registry";
import { findActiveEmbeddedTarget, resolveEmbeddedLabel } from "../lib/embedded-link-syntax";
import { initialLayoutHints, registerLayoutTarget, watchTabLayout } from "../lib/editor/tab-layout";
import { scheduleEmbeddedDescendantPrefetch } from "../lib/embedded-prefetch";
import { useStore } from "../store";
import { driveActivity, recordingSince } from "../lib/drive-diagnostics";
import { historyEditorKey, registerHistorySelectionReader, type HistoryEditorEdit, type HistoryEditorOrigin, type HistorySelection } from '../lib/editor-history-selection';

function historySelection(state: EditorState): HistorySelection {
    const object = state.field(embeddedObjectSelectionField, false);
    return {
        ranges: state.selection.ranges.map(range => ({ anchor: range.anchor, head: range.head, assoc: range.assoc as -1 | 0 | 1 })),
        mainIndex: state.selection.mainIndex,
        // Restore the title edge, never its pending Backspace confirmation.
        object: object ? { from: object.from, to: object.to, edge: object.edge } : undefined
    };
}

let isGlobalMousePressed = false;
const MathExplanationPopover = recoverableLazy('MathExplanationPopover', () => import('./MathExplanationPopover'), module => module.MathExplanationPopover);
type OpenExplanation = import('./MathExplanationPopover').OpenMathExplanation;
// Style modules are registered by identity and retained for the document's
// lifetime. Sharing this extension prevents one stylesheet per nested mount.
const sharedEditorTheme = EditorView.theme({
    "&": {
        backgroundColor: "transparent !important",
        fontSize: "16px",
        fontFamily: "var(--font-sans)",
        outline: "none",
        overflow: "visible"
    },
    "&.cm-focused": { outline: "none" },
    ".cm-content": { caretColor: "var(--color-accent)", padding: "0", color: "var(--color-primary) !important", fontFamily: "var(--font-sans) !important" },
    ".cm-cursor, .cm-dropCursor": { borderLeftWidth: "2px !important", borderLeftColor: "var(--color-accent) !important" },
    "&.cm-embedded-object-selected .cm-cursor": { display: "none !important" },
    ".cm-line": { padding: "0", lineHeight: "1.6" },
    ".cm-gutters": { backgroundColor: "transparent !important", color: "var(--color-secondary)", border: "none" },
    ".cm-selectionBackground, .cm-content ::selection": {
        backgroundColor: "rgba(100, 150, 255, 0.4) !important"
    },
    "&.cm-focused .cm-selectionBackground": {
        backgroundColor: "rgba(100, 150, 255, 0.4) !important"
    },
    ".cm-tooltip": {
        border: "none",
        zIndex: "9999"
    },
    ".cm-scroller": {
        overflow: "visible !important"
    }
});

const editorStateCache = new Map<string, { doc: string; json: unknown; group?: string }>();
const MAX_CACHED_EDITOR_STATES = 256;

function trimEditorStateCache() {
    const protectedGroups = new Set(useStore.getState().openTabs);
    while (editorStateCache.size > MAX_CACHED_EDITOR_STATES) {
        const evictable = Array.from(editorStateCache.entries()).find(([, record]) =>
            !record.group || !protectedGroups.has(record.group)
        );
        if (!evictable) break;
        editorStateCache.delete(evictable[0]);
    }
}

function rememberEditorState(key: string, state: EditorState, group?: string) {
    editorStateCache.delete(key);
    editorStateCache.set(key, { doc: state.doc.toString(), json: state.toJSON({ fold: foldState }), group });
    trimEditorStateCache();
}

const mathPrimeInputHandler = Prec.highest(EditorView.inputHandler.of((view, _from, _to, text) => {
    if (text !== "'" || view.state.readOnly) return false;
    const mathRanges = view.state.field(parsedRangesField, false)?.filter(range =>
        range.type === "inlineMath" || range.type === "blockMath"
    ) || [];
    const insideMath = view.state.selection.ranges.every(selection => mathRanges.some(range => {
        const delimiterLength = range.type === "blockMath" ? 2 : 1;
        return selection.from >= range.from + delimiterLength &&
            selection.to <= range.to - delimiterLength;
    }));
    if (!insideMath) return false;

    const changes = view.state.changeByRange(range => ({
        changes: { from: range.from, to: range.to, insert: "'" },
        range: EditorSelection.cursor(range.from + 1)
    }));
    view.dispatch(view.state.update(changes, {
        scrollIntoView: true,
        userEvent: "input.type"
    }));
    return true;
}));

if (typeof window !== "undefined") {
    window.addEventListener("mousedown", () => { isGlobalMousePressed = true; }, true);
    window.addEventListener("mouseup", () => { isGlobalMousePressed = false; }, true);
    window.addEventListener("math-note-workspace-reset", () => editorStateCache.clear());
}
useStore.subscribe((state, previousState) => {
    if (state.openTabs !== previousState.openTabs) trimEditorStateCache();
});

export interface ExplanationSource {
    apply: (next: string) => void;
    finish: () => void;
}

export interface CodeMirrorEditorProps {
    explanationSource?: ExplanationSource;
    explanationDraft?: boolean;
    blockId?: string;
    isReadOnly?: boolean;
    content: string;
    onBlur: () => void;
    onChange?: (val: string, edit?: HistoryEditorEdit) => void;
    onUp?: (x?: number) => void;
    onDown?: (x?: number) => void;
    isFocused: boolean;
    macros: Record<string, string>;
    focusDirection: "start" | "end" | null;
    focusX?: number | null;
    focusRequestKey?: number;
    stateCacheKey?: string;
    stateCacheGroup?: string;
    isDormant?: boolean;
    onFocus?: () => void;
    parentLabel?: string;
    visitedLabels?: string[];
    occurrencePath?: EmbedPath;
    onEsc?: () => void;
    onImagePaste?: (file: File, insertContent: (text: string) => void, assertInsertable: () => void) => void;
    onReady?: (view: EditorView) => void;
    findRoot?: boolean;
}

export function CodeMirrorEditor({ explanationSource, explanationDraft, blockId, isReadOnly, content, onBlur, onChange, onUp, onDown, isFocused, macros, focusDirection, focusX, focusRequestKey, stateCacheKey, stateCacheGroup, isDormant = false, onFocus, parentLabel, visitedLabels, occurrencePath, onEsc, onImagePaste, onReady, findRoot = false }: CodeMirrorEditorProps) {
    const replayRevision = useStore(state => state.historyState.replayRevision);
    const historyBusy = useStore(state => state.historyState.busy);
    const selectionRestore = useStore(state => state.historyState.selectionRestore);
    const lastReplayRevisionRef = useRef(replayRevision);
    const containerRef = useRef<HTMLDivElement>(null);
    const sourceRef = useRef(explanationSource);
    sourceRef.current = explanationSource;
    const explanationFocusRef = useRef<ExplanationFocus | null>(null);
    const [openExplanation, setOpenExplanation] = useState<OpenExplanation | null>(null);
    const openExplanationRef = useRef<OpenExplanation | null>(null);
    const closeExplanation = useCallback((restoreFocus = false) => {
        if (explanationFocusRef.current) disposeExplanation(explanationFocusRef.current, restoreFocus);
        explanationFocusRef.current = null;
        openExplanationRef.current = null;
        setOpenExplanation(null);
    }, []);
    useEffect(() => {
        const host = containerRef.current;
        if (!host) return;
        const open = (event: Event) => {
            event.stopPropagation();
            const explanation = (event as CustomEvent<OpenExplanation>).detail;
            if (openExplanationRef.current?.target === explanation.target) {
                closeExplanation();
                return;
            }
            closeExplanation();
            const focus = registerExplanation(explanation.target, !!explanation.keyboard, closeExplanation,
                () => {
                    const parent = containerRef.current?.closest<HTMLElement>('.math-explanation-popover');
                    const editor = parent || containerRef.current?.querySelector<HTMLElement>('.cm-content');
                    if (editor && !editor.hasAttribute('tabindex')) editor.tabIndex = -1;
                    editor?.focus({ preventScroll: true });
                });
            explanationFocusRef.current = focus;
            openExplanationRef.current = explanation;
            const view = viewRef.current;
            const parent = sourceRef.current;
            let source: ExplanationSource | undefined;
            if (view && (parent || (blockId && !view.state.readOnly && !useStore.getState().viewOnlyBlocks[blockId] && !explanationDraft))) {
                const doc = view.state.doc;
                const range = view.state.field(parsedRangesField).find(r => r.from === explanation.start &&
                    (r.type === 'textTooltip' || r.type === 'inlineMath' || r.type === 'blockMath'));
                const item = range && parseMathExplanations(doc.sliceString(range.from, range.to))[explanation.index];
                if (item && item.content === explanation.content && item.math === explanation.math) {
                    const from = explanation.start + item.contentFrom;
                    const to = explanation.start + item.contentTo;
                    let expected = doc;
                    let end = to;
                    let started = false;
                    source = {
                        finish() {
                            if (parent) return parent.finish();
                            if (started && blockId) {
                                const store = useStore.getState();
                                store.separateNextEdit();
                                void store.flushBlock(blockId);
                            }
                        },
                        apply(next) {
                            const store = useStore.getState();
                            if (view.state.doc !== expected || !view.dom.isConnected || store.historyState.busy ||
                                (!parent && (!blockId || view.state.readOnly || store.viewOnlyBlocks[blockId] ||
                                    store.blocksById[blockId]?.content?.replace(/\r\n?/g, '\n') !== expected.toString()))) {
                                throw new Error('The note changed or is locked. Copy your draft before reopening.');
                            }
                            if (range?.type === 'inlineMath' && next.includes('\n')) {
                                throw new Error('Keep inline math on one line to resume saving.');
                            }
                            if (parent) {
                                parent.apply(doc.sliceString(0, from) + next + doc.sliceString(to));
                                return;
                            }
                            if (!started) store.separateNextEdit();
                            view.dispatch({ changes: { from, to: end, insert: next }, userEvent: 'input.explanation' });
                            started = true;
                            expected = view.state.doc;
                            end = from + next.length;
                        }
                    };
                }
            }
            setOpenExplanation({ ...explanation, focus, source });
        };
        const dismiss = () => closeExplanation();
        host.addEventListener('math-explanation-open', open);
        window.addEventListener('math-explanation-dismiss', dismiss);
        return () => {
            if (explanationFocusRef.current) disposeExplanation(explanationFocusRef.current, false);
            explanationFocusRef.current = null;
            host.removeEventListener('math-explanation-open', open);
            window.removeEventListener('math-explanation-dismiss', dismiss);
        };
    }, [closeExplanation, blockId, explanationDraft]);
    const viewRef = useRef<EditorView | null>(null);
    const isProgrammaticFocusRef = useRef(false);
    const onBlurRef = useRef(onBlur);
    const onChangeRef = useRef(onChange);
    const onFocusRef = useRef(onFocus);
    const onUpRef = useRef(onUp);
    const onDownRef = useRef(onDown);
    const parentLabelRef = useRef(parentLabel);
    const visitedLabelsRef = useRef(visitedLabels);
    const occurrencePathRef = useRef(occurrencePath);
    const onEscRef = useRef(onEsc);
    const onImagePasteRef = useRef(onImagePaste);
    const onReadyRef = useRef(onReady);
    const stateCacheGroupRef = useRef(stateCacheGroup);
    stateCacheGroupRef.current = stateCacheGroup;
    const editorOrigin = (): HistoryEditorOrigin | undefined => blockId && stateCacheGroupRef.current ? {
        tabId: stateCacheGroupRef.current, blockId,
        occurrenceKey: occurrencePathRef.current?.length ? JSON.stringify(sourcePath(occurrencePathRef.current)) : null
    } : undefined;

    useEffect(() => {
        const view = viewRef.current;
        if (!view || isReadOnly || !blockId || !stateCacheGroup) return;
        let unregister: (() => void) | undefined;
        const stop = watchSourcePath(occurrencePath ?? [], () => {
            unregister?.();
            const origin = editorOrigin();
            if (origin) unregister = registerHistorySelectionReader(origin, () => historySelection(view.state));
        });
        return () => { stop(); unregister?.(); };
    }, [blockId, stateCacheGroup, occurrencePath, isReadOnly]);

    useEffect(() => {
        onReadyRef.current = onReady;
    }, [onReady]);

    useEffect(() => {
        onImagePasteRef.current = onImagePaste;
    }, [onImagePaste]);

    useEffect(() => {
        onBlurRef.current = onBlur;
    }, [onBlur]);

    useEffect(() => {
        onChangeRef.current = onChange;
    }, [onChange]);

    useEffect(() => {
        onFocusRef.current = onFocus;
    }, [onFocus]);
    
    useEffect(() => {
        onUpRef.current = onUp;
    }, [onUp]);

    useEffect(() => {
        onDownRef.current = onDown;
    }, [onDown]);
    
    useEffect(() => {
        onEscRef.current = onEsc;
    }, [onEsc]);

    const parentLabelCompartmentRef = useRef(new Compartment());
    const visitedLabelsCompartmentRef = useRef(new Compartment());
    const occurrencePathCompartmentRef = useRef(new Compartment());
    const macrosCompartmentRef = useRef(new Compartment());
    const readOnlyCompartmentRef = useRef(new Compartment());

    useEffect(() => {
        if (!parentLabel) return;
        const visitedIds = (visitedLabels || [])
            .map(label => useStore.getState().blockIdByLabel[label])
            .filter((id): id is string => Boolean(id));
        scheduleEmbeddedDescendantPrefetch(content, parentLabel, visitedIds);
    }, [content, parentLabel, (visitedLabels || []).join("\u0000")]);

    useEffect(() => {
        if (viewRef.current && blockId && stateCacheGroup) {
            return registerLayoutTarget(viewRef.current, stateCacheGroup, blockId, (visitedLabels?.length ?? 1) - 1);
        }
    }, [blockId, stateCacheGroup, visitedLabels?.length]);

    useEffect(() => {
        const view = viewRef.current;
        if (!findRoot || !view || !blockId) return;
        return watchTabLayout(view, blockId, resumeEmbeddedLayout);
    }, [findRoot, blockId, macros, parentLabel]);

    useLayoutEffect(() => {
        if (!containerRef.current) return;
        
        const customKeymap = keymap.of([
            {
                key: "Mod-ArrowLeft",
                run: cursorLineStart
            },
            {
                key: "Mod-ArrowRight",
                run: cursorLineEnd
            },
            {
                key: "Shift-Mod-ArrowLeft",
                run: selectLineStart
            },
            {
                key: "Shift-Mod-ArrowRight",
                run: selectLineEnd
            }
        ]);

        const continueMarkup = (view: EditorView) => {
                    if (completionStatus(view.state) === "active") return false;

                    const selection = view.state.selection.main;
                    const head = selection.head;
                    const line = view.state.doc.lineAt(selection.from);
                    const lineText = line.text;

                    const quoteMatch = lineText.match(/^(\s*)(>)(\s?)/);
                    const bulletMatch = lineText.match(/^(\s*)([*+-])(\s+)/);
                    const orderedMatch = lineText.match(/^(\s*)(\d+)([.)])(\s+)/);
                    const markerMatch = quoteMatch || bulletMatch || orderedMatch;

                    // A leading sign or inequality in TeX is not a list or quote.
                    if (markerMatch && !view.state.field(parsedRangesField).some(range =>
                        range.type === "blockMath" && range.from < line.from && line.from < range.to)) {
                        const markerEnd = markerMatch[0].length;
                        const content = lineText.slice(markerEnd);

                        // Empty nested items move out one level before exiting the list.
                        if (content.trim() === "") {
                            if (!quoteMatch && markerMatch[1]) return indentLines(view, true);
                            view.dispatch({
                                changes: { from: line.from, to: line.to, insert: "" },
                                selection: { anchor: line.from },
                                scrollIntoView: true,
                                userEvent: "input.type"
                            });
                            return true;
                        }

                        // Enter before the marker inserts a plain line above it.
                        if (selection.empty && head === line.from) {
                            view.dispatch({
                                changes: { from: line.from, insert: "\n" },
                                selection: { anchor: line.from + 1 },
                                scrollIntoView: true,
                                userEvent: "input.type"
                            });
                            return true;
                        }

                        let prefix: string;
                        if (orderedMatch) {
                            const nextNumber = Number.parseInt(orderedMatch[2], 10) + 1;
                            prefix = `${orderedMatch[1]}${nextNumber}${orderedMatch[3]}${orderedMatch[4]}`;
                        } else if (bulletMatch) {
                            prefix = bulletMatch[0];
                        } else {
                            prefix = `${quoteMatch![1]}> `;
                        }

                        view.dispatch({
                            changes: { from: selection.from, to: selection.to, insert: "\n" + prefix },
                            selection: { anchor: selection.from + 1 + prefix.length },
                            scrollIntoView: true,
                            userEvent: "input.type"
                        });
                        return true;
                    } else {
                        // Preserve indentation without continuing a lazy quote.
                        // Whitespace after the split already moves to the new
                        // line. Copy only indentation before the selection so
                        // Enter within leading whitespace cannot duplicate it.
                        const indentMatch = lineText.slice(0, selection.from - line.from).match(/^(\s*)/);
                        const indent = indentMatch ? indentMatch[1] : "";

                        view.dispatch({
                            changes: { from: selection.from, to: selection.to, insert: "\n" + indent },
                            selection: { anchor: selection.from + 1 + indent.length },
                            scrollIntoView: true,
                            userEvent: "input.type"
                        });
                        return true;
                    }
                };

        const moveWithinLinkCompletion = (view: EditorView, forward: boolean) => {
            if (completionStatus(view.state) === null) return false;
            const selection = view.state.selection.main;
            if (!selection.empty) return false;

            const before = findActiveEmbeddedTarget(view.state.doc.toString(), selection.head);
            if (!before) return false;
            const moved = view.moveByChar(selection, forward);
            if (moved.head === selection.head) return false;

            const after = findActiveEmbeddedTarget(view.state.doc.toString(), moved.head);
            view.dispatch({
                selection: moved,
                scrollIntoView: true,
                // CodeMirror resets completion on every ordinary selection
                // transaction. Treat movement that remains in the same link
                // target as a continuing completion interaction so the
                // existing tooltip updates without closing and reopening.
                annotations: after && after.from === before.from && after.to === before.to
                    ? Transaction.userEvent.of("input.type")
                    : undefined
            });
            return true;
        };

        const navigationKeymap = Prec.highest(keymap.of([
            {
                key: "Alt-ArrowLeft",
                run: view => runEmbeddedGroupNavigation(view, false)
            },
            {
                key: "Alt-ArrowRight",
                run: view => runEmbeddedGroupNavigation(view, true)
            },
            {
                key: "Backspace",
                run: view => runEmbeddedKey(view, "Backspace") || removeHeadingPrefix(view),
                shift: view => runEmbeddedKey(view, "Backspace") || removeHeadingPrefix(view)
            },
            {
                key: "Delete",
                run: view => runEmbeddedKey(view, "Delete")
            },
            {
                key: "Mod-Enter",
                run: view => completionStatus(view.state) !== "active" &&
                    (openEmbeddedTargetInTab(view) || toggleCurrentHeading(view))
            },
            {
                key: "Escape",
                run: (view) => {
                    if (completionStatus(view.state) === "active") {
                        closeCompletion(view);
                        return true;
                    }
                    if (!onEscRef.current) {
                        // Pending suggestions can consume Escape before CodeMirror
                        // enables its usual two-second Tab escape window.
                        if (completionStatus(view.state) === "pending") view.setTabFocusMode(2000);
                        return false;
                    }
                    onEscRef.current();
                    return true;
                }
            },
            {
                key: "Enter",
                run: (view) => {
                    if (completionStatus(view.state) === "active") return false;
                    return runEmbeddedKey(view, "Enter") || enterFoldedHeading(view) || continueMarkup(view);
                }
            },
            {
                key: "ArrowLeft",
                run: (view) => moveWithinLinkCompletion(view, false) || runEmbeddedKey(view, "ArrowLeft")
            },
            {
                key: "ArrowRight",
                run: (view) => moveWithinLinkCompletion(view, true) || runEmbeddedKey(view, "ArrowRight")
            },
            {
                key: "ArrowUp",
                run: (view) => {
                    if (completionStatus(view.state) === "active") return false;
                    if (runLogicalVerticalNavigation(view, "up")) return true;
                    const selection = view.state.selection.main;
                    if (!onEscRef.current || !selection.empty) return false;
                    const moved = view.moveVertically(selection, false);
                    if (moved.head !== selection.head) {
                        const currentLine = view.state.doc.lineAt(selection.head).number;
                        const movedLine = view.state.doc.lineAt(moved.head).number;
                        // Preserve CodeMirror's same-line normalization (for
                        // example column one to column zero) and genuine moves
                        // to a visually higher wrapped/source row. Replacement
                        // widgets can otherwise return a different source
                        // position that is actually beside or below the caret.
                        if (currentLine === movedLine) return false;
                        const currentCoords = view.coordsAtPos(selection.head, -1);
                        const movedCoords = view.coordsAtPos(moved.head, -1);
                        if (movedCoords && currentCoords && movedCoords.top < currentCoords.top - 2) return false;
                    }
                    onUpRef.current?.(view.coordsAtPos(selection.head)?.left);
                    return true;
                }
            },
            {
                key: "ArrowDown",
                run: (view) => {
                    if (completionStatus(view.state) === "active") return false;
                    if (runLogicalVerticalNavigation(view, "down")) return true;
                    const selection = view.state.selection.main;
                    if (!onEscRef.current || !selection.empty) return false;
                    const moved = view.moveVertically(selection, true);
                    if (moved.head !== selection.head) {
                        const currentCoords = view.coordsAtPos(selection.head, 1);
                        const movedCoords = view.coordsAtPos(moved.head, 1);
                        // Only accept native movement when it is genuinely
                        // lower on screen. This mirrors the Up guard and keeps
                        // a replacement widget from redirecting Down into a
                        // different embedded occurrence.
                        if (movedCoords && currentCoords && movedCoords.top > currentCoords.top + 2) return false;
                    }
                    onDownRef.current?.(view.coordsAtPos(selection.head)?.left);
                    return true;
                }
            }
        ]));
        
        const recordActivity = (kind: 'before-input' | 'composition-start' | 'composition-end' | 'editor-change') => {
            if (!blockId || !recordingSince()) return;
            const state = useStore.getState();
            if (state.backendMode === 'google') driveActivity(kind, state.blocksById[blockId]?._fileMeta?.driveFileId);
        };
        const extensions = [
                EditorState.transactionFilter.of(transaction =>
                    transaction.docChanged && !transaction.annotation(Transaction.remote) && useStore.getState().historyState.busy ? [] : transaction
                ),
                oneDark,
                drawSelection(),
                dropCursor(),
                EditorView.lineWrapping,
                Prec.highest(EditorView.domEventHandlers({
                    compositionstart: () => { recordActivity('composition-start'); },
                    compositionend: () => { recordActivity('composition-end'); },
                    beforeinput: (event, view) => {
                        recordActivity('before-input');
                        // Mobile keyboards can delete through beforeinput
                        // without sending a Backspace keydown.
                        if (event.inputType !== "deleteContentBackward" || event.isComposing ||
                            !runEmbeddedKey(view, "Backspace")) return false;
                        event.preventDefault();
                        return true;
                    },
                    keydown: (event, view) => {
                        const selected = view.state.field(embeddedObjectSelectionField, false);
                        if (!selected?.deleteArmed) return false;
                        if (["Shift", "Control", "Alt", "Meta"].includes(event.key)) return false;
                        if (event.key === "Backspace") {
                            // Holding Backspace must stop at the reference, not
                            // turn a repeated keydown into deletion confirmation.
                            if (!event.repeat) return false;
                            event.preventDefault();
                            return true;
                        }
                        view.dispatch({ effects: setEmbeddedObjectSelection.of({ ...selected, deleteArmed: false }) });
                        if (event.key !== "Escape") return false;
                        event.preventDefault();
                        return true;
                    }
                })),
                navigationKeymap,
                customKeymap,
                keymap.of([{
                    key: "[",
                    run: (view) => {
                        const head = view.state.selection.main.head;
                        const doc = view.state.doc;
                        if (head > 0 && doc.sliceString(head - 1, head) === "\\") {
                            view.dispatch({
                                changes: { from: head, insert: "[\\]" },
                                selection: { anchor: head + 1 }
                            });
                            return true;
                        }
                        return false;
                    }
                }]),
                keymap.of([{
                    key: "$",
                    run: (view) => {
                        const state = view.state;
                        const replacedEscapedClosers: Array<{ remove: number; add: number }> = [];
                        const changes = state.changeByRange(range => {
                            if (!range.empty) {
                                return {
                                    changes: [
                                        { insert: "$", from: range.from },
                                        { insert: "$", from: range.to }
                                    ],
                                    range: EditorSelection.range(range.anchor + 1, range.head + 1)
                                };
                            }
                            
                            const pos = range.head;
                            const nextChar = state.doc.sliceString(pos, pos + 1);
                            const prevChar = state.doc.sliceString(pos - 1, pos);
                            
                            if (nextChar === "$") {
                                const trackedClosers = state.field(autoClosingDollarField);
                                if (trackedClosers.has(pos) && isDollarEscaped(state.doc.toString(), pos)) {
                                    replacedEscapedClosers.push({ remove: pos, add: pos + 1 });
                                    return {
                                        changes: { insert: "$", from: pos + 1 },
                                        range: EditorSelection.cursor(pos + 2)
                                    };
                                }
                                return { range: EditorSelection.cursor(pos + 1) };
                            }
                            
                            if (prevChar === "\\") {
                                return {
                                    changes: { insert: "$", from: pos },
                                    range: EditorSelection.cursor(pos + 1)
                                };
                            }
                            
                            return {
                                changes: { insert: "$$", from: pos },
                                range: EditorSelection.cursor(pos + 1)
                            };
                        });
                        
                        if (changes.changes.empty) {
                            view.dispatch(changes);
                            return true;
                        }

                        const autoCloserChanges: Array<{ add?: number; remove?: number }> = [];
                        changes.changes.iterChanges((_fromA, _toA, fromB, _toB, inserted) => {
                            if (inserted.toString() === "$$") {
                                autoCloserChanges.push({ add: fromB + 1 });
                            }
                        });
                        autoCloserChanges.push(...replacedEscapedClosers);

                        view.dispatch(state.update(changes, {
                            scrollIntoView: true,
                            userEvent: "input.type"
                        }));
                        if (autoCloserChanges.length > 0) {
                            view.dispatch({
                                effects: autoCloserChanges.map(change => updateAutoClosingDollar.of(change))
                            });
                        }
                        return true;
                    }
                }]),
                keymap.of([...closeBracketsKeymap, ...defaultKeymap]),
                markdown({ addKeymap: false, extensions: [mathMarkdownExtension] }),
                Prec.lowest(proseIndentation),
                headingPlugin,
                headingFolding,
                EditorState.languageData.of(() => [{ closeBrackets: { brackets: ["(", "[", "{", "'", '"', "$"] } }]),
                macrosCompartmentRef.current.of(livePreviewMacros.of(macros)),
                parentLabelCompartmentRef.current.of(parentLabelFacet.of(parentLabelRef.current || "")),
                visitedLabelsCompartmentRef.current.of(visitedLabelsFacet.of(visitedLabelsRef.current || [])),
                occurrencePathCompartmentRef.current.of(occurrencePathFacet.of(occurrencePathRef.current || [])),
                readOnlyCompartmentRef.current.of([
                    EditorState.readOnly.of(!!isReadOnly),
                    // A dormant editor is still a normal CodeMirror surface.
                    // Dormancy controls focus ownership, not browser editing
                    // semantics, so the first drag/Shift-click/IME gesture is
                    // handled natively instead of being replayed synthetically.
                    EditorView.editable.of(!isReadOnly)
                ]),
                // Warm nested views start with rendered math and links. A
                // temporary focused state would build a second set of widgets.
                editorFocusField.init(() => !isReadOnly && !historyBusy && isFocused),
                findHighlightField,
                autoClosingDollarField,
                parsedRangesField,
                blockMathDecorationField,
                ...(explanationDraft ? [history(), keymap.of(historyKeymap)] : []),
                mathTooltipField,
                mathPlugin,
                parsedLinksField,
                transientEmbeddedOpenField,
                embeddedObjectSelectionField,
                EditorView.editorAttributes.of(view => ({
                    class: view.state.field(embeddedObjectSelectionField, false)
                        ? "cm-embedded-object-selected"
                        : ""
                })),
                embeddedAtomicRanges,
                embeddedObjectInputHandler,
                initialLayoutHints(stateCacheGroup, blockId, (visitedLabels?.length ?? 1) - 1, content),
                embeddedBlockPlugin,
                embedTooltipField,
                ligaturePlugin,
                imagePlugin,
                urlPlugin,
                autoReplaceFilter,
                EditorView.contentAttributes.of({ spellcheck: "true" }),
                mathPrimeInputHandler,
                closeBrackets(),
                // A full-document deletion in a long note can leave CodeMirror's
                // viewport measured against the old document. Move the selected
                // range into the first viewport and let it settle for a frame.
                Prec.highest(keymap.of(["Backspace", "Delete"].map(key => ({
                    key,
                    run: (view: EditorView) => {
                        const selection = view.state.selection.main;
                        if (view.state.readOnly || view.state.doc.length < 10_000 ||
                            selection.from !== 0 || selection.to !== view.state.doc.length) return false;
                        const originalDoc = view.state.doc;
                        view.dispatch({ selection: { anchor: originalDoc.length, head: 0 }, scrollIntoView: true });
                        requestAnimationFrame(() => {
                            if (!view.dom.isConnected || view.state.doc !== originalDoc) return;
                            const currentSelection = view.state.selection.main;
                            if (currentSelection.from !== 0 || currentSelection.to !== originalDoc.length) return;
                            view.dispatch({
                                changes: { from: 0, to: originalDoc.length },
                                selection: { anchor: 0 },
                                userEvent: "delete.selection"
                            });
                        });
                        return true;
                    }
                })))),
                keymap.of([{ 
                    key: "Tab", 
                    run: (view) => {
                        const head = view.state.selection.main.head;
                        const line = view.state.doc.lineAt(head);
                        const textBefore = line.text.slice(0, head - line.from);
                        const textAfter = line.text.slice(head - line.from);
                        
                        if (view.state.readOnly) return false;
                        if (!view.state.selection.main.empty) return indentLines(view);
                        const matchBefore = textBefore.match(/\[\[([^\]\|]*)$/);
                        if (matchBefore) {
                            const matchAfter = textAfter.match(/^([^\]\|]*)/);
                            const replaceFrom = head - matchBefore[1].length;
                            const replaceTo = head + (matchAfter ? matchAfter[1].length : 0);
                            
                            const parentLabel = view.state.facet(parentLabelFacet);
                            if (parentLabel) {
                                view.dispatch({
                                    changes: { from: replaceFrom, to: replaceTo, insert: parentLabel },
                                    selection: { anchor: replaceFrom + parentLabel.length },
                                    userEvent: "input.complete"
                                });
                                // also close autocomplete if open
                                closeCompletion(view);
                                return true;
                            }
                        }
                        if (completionStatus(view.state) === "active") {
                            acceptCompletion(view);
                            return true;
                        }
                        return indentLines(view);
                    } 
                }, {
                    key: "Shift-Tab",
                    run: (view) => indentLines(view, true)
                }]),
                autocompletion({
                    override: [latexCompletion, linkCompletion, textCompletion],
                    // Link completions provide their exact target and insertion text
                    // as CM6 selection info. Keep that info under the scrolling list.
                    positionInfo: () => ({ class: "cm-link-completion-footer", style: "position: static" })
                }),
                EditorView.domEventHandlers({
                    keydown: (e, view) => {
                        if (["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Home", "End", "Backspace", "Delete"].includes(e.key)) {
                            scheduleFinalNavigationReveal(view);
                        }
                        if (e.key !== "ArrowUp" && e.key !== "ArrowDown") {
                            clearEmbeddedVisualMove(view);
                        }
                        return false;
                    },
                    paste: (e, view) => {
                        const textData = e.clipboardData?.getData("text/plain");
                        if (textData) {
                            const isUrl = /^https?:\/\/\S+$/.test(textData.trim());
                            if (isUrl) {
                                const selection = view.state.selection.main;
                                const selectedText = view.state.sliceDoc(selection.from, selection.to);
                                if (selectedText) {
                                    e.preventDefault();
                                    const replaceText = `[${selectedText}](${textData.trim()})`;
                                    view.dispatch({
                                        changes: { from: selection.from, to: selection.to, insert: replaceText },
                                        selection: { anchor: selection.from + replaceText.length }
                                    });
                                    return true;
                                }
                            }
                        }

                        if (e.clipboardData?.files && e.clipboardData.files.length > 0) {
                            for (let i = 0; i < e.clipboardData.files.length; i++) {
                                const file = e.clipboardData.files[i];
                                if (file.type.startsWith("image/")) {
                                    if (onImagePasteRef.current) {
                                        const selection = view.state.selection.main;
                                        const originalDoc = view.state.doc;
                                        const assertInsertable = () => {
                                            if (!view.dom.isConnected || view.state.readOnly) {
                                                throw new Error('The original note is no longer editable. Paste the image again in the intended note.');
                                            }
                                            if (view.state.doc !== originalDoc) {
                                                throw new Error('The note changed while the image picker was open. Paste the image again at the intended position.');
                                            }
                                        };
                                        e.preventDefault();
                                        onImagePasteRef.current(file, (text) => {
                                            assertInsertable();
                                            view.dispatch({
                                                changes: { from: selection.from, to: selection.to, insert: text },
                                                selection: { anchor: selection.from + text.length },
                                                userEvent: 'input'
                                            });
                                            // The picker restores focus on close. Focusing now
                                            // would fight its still-active modal focus guard.
                                        }, assertInsertable);
                                        return true;
                                    }
                                }
                            }
                        }
                        return false;
                    },
                    mousedown: (e, view) => {
                        const selected = view.state.field(embeddedObjectSelectionField, false);
                        if (selected?.deleteArmed) {
                            view.dispatch({ effects: setEmbeddedObjectSelection.of({ ...selected, deleteArmed: false }) });
                        }
                        if (e.button !== 0) return false;
                        clearEmbeddedVisualMove(view);
                        const a = (e.target as Element)?.closest('a');
                        if (a && a.href) {
                            window.open(a.href, '_blank', 'noopener,noreferrer');
                            e.preventDefault();
                            return true;
                        }
                        return false;
                    },
                    focus: (e, view) => {
                        const targetEl = e.target as HTMLElement;
                        const wrapper = targetEl && targetEl.closest ? targetEl.closest(".cm-embedded-block-wrapper") : null;
                        if (wrapper && !wrapper.contains(view.dom)) {
                            return false;
                        }

                        if (isProgrammaticFocusRef.current) {
                            isProgrammaticFocusRef.current = false;
                            view.dispatch({ effects: setEditorFocus.of(true) });
                            return false;
                        }

                        view.dispatch({ effects: setEditorFocus.of(true) });
                        if (onFocusRef.current) {
                            if (isGlobalMousePressed) {
                                const handleMouseUp = () => {
                                    setTimeout(() => {
                                        if (onFocusRef.current && view.dom?.isConnected) {
                                            const isStillFocused = view.hasFocus || (containerRef.current ? containerRef.current.contains(document.activeElement) : false);
                                            if (isStillFocused) {
                                                onFocusRef.current();
                                            }
                                        }
                                    }, 0);
                                };
                                window.addEventListener("mouseup", handleMouseUp, { once: true });
                            } else {
                                onFocusRef.current();
                            }
                        }
                        return false;
                    },
                    blur: (e, view) => {
                        view.dispatch({ effects: setEditorFocus.of(false) });
                        return false;
                    }
                }),
                EditorView.updateListener.of((update) => {
                    // Some input methods and editor commands omit userEvent. Only
                    // store-to-view transactions must be excluded from local edits.
                    if (update.docChanged && onChangeRef.current &&
                        update.transactions.some(tr => tr.docChanged && !tr.annotation(Transaction.remote))) {
                        recordActivity('editor-change');
                        const userEvent = update.transactions.find(tr => tr.docChanged)?.annotation(Transaction.userEvent) || "input";
                        const removed = update.startState.doc.length - update.state.doc.length;
                        if (userEvent.startsWith('delete') &&
                            (removed > 1 || !update.startState.selection.main.empty)) {
                            useStore.getState().separateNextEdit();
                        }
                        const origin = editorOrigin();
                        onChangeRef.current(update.state.doc.toString(), origin ? {
                            origin, before: historySelection(update.startState), after: historySelection(update.state), userEvent
                        } : undefined);
                        
                    }
                    if (update.selectionSet && !update.docChanged && !useStore.getState().historyState.busy) {
                        useStore.getState().separateNextEdit();
                    }
                    // Flush only. A blurred view may still show an older disk revision.
                    if (update.focusChanged && !update.view.hasFocus) {
                        onBlurRef.current();
                    }
                }),
                sharedEditorTheme,
                search({ top: false })
            ];
        const cachedState = stateCacheKey ? editorStateCache.get(stateCacheKey) : undefined;
        let state: EditorState;
        if (cachedState?.doc === content) {
            try {
                state = EditorState.fromJSON(cachedState.json, { extensions }, { fold: foldState });
                editorStateCache.delete(stateCacheKey!);
                editorStateCache.set(stateCacheKey!, { ...cachedState, group: stateCacheGroupRef.current });
            } catch {
                editorStateCache.delete(stateCacheKey!);
                state = EditorState.create({ doc: content, extensions });
            }
        } else {
            state = EditorState.create({ doc: content, extensions });
        }

        const view = new EditorView({
            state,
            parent: containerRef.current
        });

        viewRef.current = view;
        view.requestMeasure();
        requestAnimationFrame(() => {
            if (view.dom.isConnected) onReadyRef.current?.(view);
        });
        registerEditorBoundaryHandlers(view, {
            isEmbedded: Boolean(onEscRef.current),
            onUp: x => { onUpRef.current?.(x); },
            onDown: x => { onDownRef.current?.(x); }
        });

        return () => {
            unregisterEditorBoundaryHandlers(view);
            if (stateCacheKey) {
                const path = occurrencePathRef.current;
                const key = path?.length ? `embedded:${blockId}:${JSON.stringify(sourcePath(path))}` : stateCacheKey;
                rememberEditorState(key, view.state, stateCacheGroupRef.current);
            }
            view.destroy();
        };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []); 

    useLayoutEffect(() => {
        if (!viewRef.current) return;
        const temporarilyReadOnly = !!isReadOnly || historyBusy;
        const { state } = viewRef.current;
        if (state.readOnly === temporarilyReadOnly &&
            state.field(editorFocusField) === (!temporarilyReadOnly && isFocused) &&
            (temporarilyReadOnly || !state.field(transientEmbeddedOpenField).size)) return;
        viewRef.current.dispatch({
            effects: [readOnlyCompartmentRef.current.reconfigure([
                EditorState.readOnly.of(temporarilyReadOnly),
                EditorView.editable.of(!temporarilyReadOnly)
            ]), setEditorFocus.of(!temporarilyReadOnly && isFocused), ...(!temporarilyReadOnly ? [clearTransientEmbeddedOpen.of(null)] : [])]
        });
        if (isReadOnly && viewRef.current.hasFocus) viewRef.current.contentDOM.blur();
    }, [isReadOnly, historyBusy]);

    useEffect(() => {
        let focusRetryFrame: number | null = null;
        if (viewRef.current && viewRef.current.state.field(editorFocusField) !== (!isReadOnly && isFocused)) {
            viewRef.current.dispatch({ effects: setEditorFocus.of(!isReadOnly && isFocused) });
        }

        const isDOMFocused = viewRef.current ? (
            viewRef.current.hasFocus || 
            (containerRef.current ? containerRef.current.contains(document.activeElement) : false)
        ) : false;

        if (!isReadOnly && isFocused && !isDormant && viewRef.current) {
            const editorView = viewRef.current;
            let forwardedToFinalEmbed = false;
            if (!isDOMFocused && (focusDirection === "end" || focusDirection === "start")) {
                const edge = focusDirection === "end" ? editorView.state.doc.length : 0;
                let anchor = edge;
                if (typeof focusX === "number") {
                    const edgeCoords = editorView.coordsAtPos(edge, focusDirection === "end" ? -1 : 1);
                    if (edgeCoords) {
                        const mapped = editorView.posAtCoords({
                            x: focusX,
                            y: (edgeCoords.top + edgeCoords.bottom) / 2
                        }, false);
                        // Choose the requested edge row first, then preserve the
                        // horizontal goal inside that row. Without the clamp, a
                        // short first/last text row followed by a wide block-math
                        // widget can make posAtCoords jump into the formula.
                        const edgeLine = focusDirection === "start"
                            ? editorView.state.doc.line(1)
                            : editorView.state.doc.line(editorView.state.doc.lines);
                        anchor = Math.max(edgeLine.from, Math.min(edgeLine.to, mapped));
                    }
                }
                editorView.dispatch({ selection: { anchor } });
                if (focusDirection === "end") {
                    forwardedToFinalEmbed = enterOpenEmbeddedAtEnd(editorView, focusX ?? undefined);
                }
            }

            if (!isDOMFocused && !forwardedToFinalEmbed) {
                isProgrammaticFocusRef.current = true;
                // Preserve the panel position while the static surface hydrates.
                // CodeMirror receives the already-computed selection without
                // asking the browser to scroll the new contenteditable node.
                editorView.contentDOM.focus({ preventScroll: true });
                // Moving through several embedded boundaries can reconcile a
                // parent widget in the same frame after the deepest editor has
                // focused. Retry once after that DOM settles. The effect
                // cleanup cancels this when the requested destination changes,
                // so a stale editor cannot steal focus back.
                focusRetryFrame = requestAnimationFrame(() => {
                    focusRetryFrame = null;
                    if (viewRef.current === editorView && editorView.dom.isConnected && !editorView.hasFocus) {
                        editorView.contentDOM.focus({ preventScroll: true });
                        if (!editorView.hasFocus) {
                            focusRetryFrame = requestAnimationFrame(() => {
                                focusRetryFrame = null;
                                if (viewRef.current === editorView && editorView.dom.isConnected && !editorView.hasFocus) {
                                    editorView.contentDOM.focus({ preventScroll: true });
                                }
                            });
                        }
                    }
                });
            }
        }
        return () => {
            if (focusRetryFrame !== null) cancelAnimationFrame(focusRetryFrame);
        };
    }, [isReadOnly, isFocused, isDormant, focusDirection, focusX, focusRequestKey]);

    // Sync external content changes
    useLayoutEffect(() => {
        const isHistoryReplay = !!blockId && lastReplayRevisionRef.current !== replayRevision;
        lastReplayRevisionRef.current = replayRevision;
        if (viewRef.current) {
            const currentDoc = viewRef.current.state.doc.toString();
            // CodeMirror uses LF offsets even for CRLF source files.
            const incoming = content.includes('\r') ? content.replace(/\r\n?/g, '\n') : content;
            // The store protects dirty drafts. Ignore lagging React props, but
            // let clean focused views follow disk changes using a mapped edit.
            if (incoming !== currentDoc && (!blockId || useStore.getState().blocksById[blockId]?.content === content)) {
                let start = 0;
                while (start < currentDoc.length && start < incoming.length && currentDoc[start] === incoming[start]) {
                    start++;
                }
                
                // With identical adjacent references the longest prefix can
                // delete the original instead of the pasted copy. Prefer the
                // recorded edit boundary only when it gives the exact same text.
                if (isHistoryReplay && selectionRestore?.origin.blockId === blockId &&
                    currentDoc.length !== incoming.length && currentDoc.includes('[[')) {
                    const saved = selectionRestore.selection;
                    const head = saved.ranges[saved.mainIndex].head;
                    const delta = incoming.length - currentDoc.length;
                    const boundary = head - Math.max(0, delta);
                    if (boundary >= 0 && boundary < start &&
                        currentDoc.slice(boundary + Math.max(0, -delta)) === incoming.slice(head)) {
                        start = boundary;
                    }
                }

                let endCurrent = currentDoc.length - 1;
                let endContent = incoming.length - 1;
                while (endCurrent >= start && endContent >= start && currentDoc[endCurrent] === incoming[endContent]) {
                    endCurrent--;
                    endContent--;
                }
                
                viewRef.current.dispatch({
                    annotations: [Transaction.remote.of(true), Transaction.addToHistory.of(false)],
                    changes: {
                        from: start, 
                        to: endCurrent + 1, 
                        insert: incoming.slice(start, endContent + 1)
                    }
                });
            }
        }
    }, [blockId, content, replayRevision]);

    useEffect(() => {
        const origin = editorOrigin();
        const view = viewRef.current;
        if (!selectionRestore || historyBusy || isReadOnly || !view || !origin ||
            useStore.getState().historyState.selectionRestore !== selectionRestore) return;
        const active = document.activeElement;
        const obstructed = active instanceof Element && !view.dom.contains(active) &&
            !!active.closest('input, textarea, select, [role="dialog"]');
        const unfoldAt = (from: number, to: number) => {
            const effects: StateEffect<unknown>[] = [];
            foldedRanges(view.state).between(from, to, (start, end) => {
                if (start <= from && end >= from) effects.push(unfoldEffect.of({ from: start, to: end }));
            });
            return effects;
        };
        if (historyEditorKey(origin) !== historyEditorKey(selectionRestore.origin)) {
            // Mount only the recorded ancestry. Do not resolve an arbitrary
            // copy of a block when the original occurrence no longer exists.
            if (origin.tabId !== selectionRestore.origin.tabId || obstructed) return;
            const own: string[] = origin.occurrenceKey ? JSON.parse(origin.occurrenceKey) : [];
            const target: string[] = selectionRestore.origin.occurrenceKey ? JSON.parse(selectionRestore.origin.occurrenceKey) : [];
            if (own.length >= target.length || !own.every((part, index) => target[index] === part)) return;
            const segment = target[own.length];
            const split = segment.lastIndexOf('@');
            const from = Number(segment.slice(split + 1));
            const targetId = segment.slice(0, split);
            const link = view.state.field(parsedLinksField).find(item => item.from === from);
            if (!link || !link.open || useStore.getState().blockIdByLabel[
                resolveEmbeddedLabel(link, parentLabelRef.current || '')] !== targetId) return;
            view.dispatch({ effects: [...unfoldAt(link.from, link.to),
                EditorView.scrollIntoView(link.from, { y: 'nearest' })] });
            return;
        }
        const length = view.state.doc.length;
        const clamp = (position: number) => Math.max(0, Math.min(position, length));
        const saved = selectionRestore.selection;
        const ranges = saved.ranges.map(range => range.anchor === range.head
            ? EditorSelection.cursor(clamp(range.head), range.assoc)
            : EditorSelection.range(clamp(range.anchor), clamp(range.head)));
        view.dispatch({
            selection: EditorSelection.create(ranges, saved.mainIndex), scrollIntoView: !obstructed,
            effects: [...(!obstructed ? unfoldAt(ranges[saved.mainIndex].head, ranges[saved.mainIndex].head) : []),
                setEmbeddedObjectSelection.of(saved.object && saved.object.to <= length ? saved.object : null)]
        });
        useStore.setState(state => ({ historyState: { ...state.historyState, selectionRestore: undefined } }));
        if (obstructed) return;
        onFocusRef.current?.();
        // Let dialog focus-return and embedded activation settle first.
        requestAnimationFrame(() => {
            const state = useStore.getState();
            const active = document.activeElement;
            if (active instanceof Element && !view.dom.contains(active) && active.closest('input, textarea, select, [role="dialog"]')) return;
            if (view.dom.isConnected && state.activeTab === origin.tabId && state.activeBlockId === origin.blockId &&
                state.activeOccurrenceKey === origin.occurrenceKey && state.historyState.replayRevision === replayRevision) {
                view.contentDOM.focus({ preventScroll: true });
                scheduleFinalNavigationReveal(view);
            }
        });
    }, [selectionRestore, historyBusy, isReadOnly, content, replayRevision]);

    const macrosRef = useRef(macros);

    // Parent label, visited labels, and macros dynamic update
    useEffect(() => {
        let effects = [];
        if (viewRef.current) {
            if (parentLabel !== parentLabelRef.current) {
                parentLabelRef.current = parentLabel;
                effects.push(parentLabelCompartmentRef.current.reconfigure(parentLabelFacet.of(parentLabel || "")));
            }
            if (JSON.stringify(visitedLabels) !== JSON.stringify(visitedLabelsRef.current)) {
                visitedLabelsRef.current = visitedLabels;
                effects.push(visitedLabelsCompartmentRef.current.reconfigure(visitedLabelsFacet.of(visitedLabels || [])));
            }
            if (occurrencePath !== occurrencePathRef.current) {
                occurrencePathRef.current = occurrencePath;
                effects.push(occurrencePathCompartmentRef.current.reconfigure(occurrencePathFacet.of(occurrencePath || [])));
            }
            if (JSON.stringify(macros) !== JSON.stringify(macrosRef.current)) {
                macrosRef.current = macros;
                effects.push(macrosCompartmentRef.current.reconfigure(livePreviewMacros.of(macros)));
            }
            if (effects.length > 0) {
                viewRef.current.dispatch({ effects });
            }
        }
    }, [parentLabel, visitedLabels, occurrencePath, macros]);

    return <><div
        ref={containerRef}
        className="w-full"
        data-source-id={blockId}
        data-editor-dormant={isDormant ? "true" : "false"}
        data-editor-read-only={isReadOnly ? "true" : "false"}
        data-editor-wants-focus={isFocused ? "true" : "false"}
        data-find-label={parentLabel || ''}
        data-find-root={findRoot ? 'true' : undefined}
    />{openExplanation && <Suspense fallback={null}><MathExplanationPopover
        recoveryLabel="explanation" onRecoveryClose={() => closeExplanation(true)}
        onRecoveryRetry={() => { if (explanationFocusRef.current?.keyboard) explanationFocusRef.current.pendingFocus = true; }}
        {...openExplanation} macros={macros} parentLabel={parentLabel} visitedLabels={visitedLabels}
        onClose={closeExplanation}
        onOpenTab={() => {
            window.dispatchEvent(new CustomEvent('math-explanation-open-tab', {
                detail: { content: openExplanation.content, math: openExplanation.math, parentLabel, macros }
            }));
            closeExplanation();
        }}
    /></Suspense>}</>;
}
