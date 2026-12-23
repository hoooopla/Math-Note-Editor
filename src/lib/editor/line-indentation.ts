import { EditorSelection, type EditorState, type Range } from "@codemirror/state";
import { Decoration, EditorView, ViewPlugin, type ViewUpdate } from "@codemirror/view";
import { parsedRangesField } from "./katex-plugin";

function displayLines(state: EditorState) {
    const ranges = state.field(parsedRangesField);
    let index = 0;
    return (from: number) => {
        while (index < ranges.length && (ranges[index].type !== "blockMath" || ranges[index].to <= from)) index++;
        return index < ranges.length && ranges[index].from < from;
    };
}

// Change only the selected logical lines. An endpoint at column zero
// belongs to the preceding line for a nonempty selection.
export function indentLines(view: EditorView, outdent = false) {
    const { state } = view;
    if (state.readOnly) return false;
    const sel = state.selection.main;
    const first = state.doc.lineAt(sel.from).number;
    const last = state.doc.lineAt(sel.empty ? sel.to : sel.to - 1).number;
    const inDisplay = displayLines(state);
    const edits = [];
    for (let n = first; n <= last; n++) {
        const line = state.doc.line(n);
        const step = inDisplay(line.from) && !line.text.trimStart().startsWith("\\]") ? 4 : 2;
        const spaces = /^ */.exec(line.text)![0].length;
        if (outdent) {
            const count = spaces ? spaces % step || step : Number(line.text.startsWith("\t"));
            if (count) edits.push({from: line.from, to: line.from + count});
        } else {
            edits.push({from: line.from, insert: " ".repeat(step - spaces % step)});
        }
    }
    if (edits.length) {
        const changes = state.changes(edits);
        view.dispatch({changes, selection: sel.empty
            ? EditorSelection.cursor(changes.mapPos(sel.head, 1))
            : state.selection.map(changes),
            scrollIntoView: true, userEvent: "input.indent"});
    }
    return true;
}

// Style actual spaces, leaving each character selectable. The negative
// first-line indent lets wrapped text start at the same indentation stop.
function indentation(view: EditorView) {
    const result: Range<Decoration>[] = [];
    const inDisplay = displayLines(view.state);
    let last = -1;
    for (const region of view.visibleRanges) {
        let line = view.state.doc.lineAt(region.from);
        for (;;) {
            const prefix = /^( *)(?:([*+-]|\d+[.)]) )?/.exec(line.text)!;
            const spaces = prefix[1].length;
            const marker = prefix[2];
            if (line.from > last && (spaces >= 2 || marker) && !inDisplay(line.from)) {
                // Bound the extra width for long manually aligned source lines.
                const expanded = Math.min(spaces, 16);
                const markerWidth = marker ? Math.max(1.5, marker.length * 0.625 + 0.25) : 0;
                const width = expanded * 0.75 + markerWidth;
                result.push(Decoration.line({class: "cm-prose-indent", attributes: {
                    style: `--prose-indent:${width}em`
                }}).range(line.from));
                if (expanded) result.push(Decoration.mark({class: "cm-indent-spaces"})
                    .range(line.from, line.from + expanded));
                if (marker) {
                    // The actual space fills the remainder of the marker column.
                    // A fixed-width box puts the caret at the text edge inside it.
                    const end = line.from + spaces + marker.length;
                    result.push(Decoration.mark({class: "cm-list-prefix"}).range(line.from + spaces, end));
                    result.push(Decoration.mark({class: "cm-list-prefix", attributes: {
                        style: `letter-spacing:calc(${markerWidth}em - ${marker.length + 1}ch)`
                    }}).range(end, end + 1));
                }
            }
            last = line.from;
            if (line.to >= region.to) break;
            line = view.state.doc.line(line.number + 1);
        }
    }
    return Decoration.set(result, true);
}

export const proseIndentation = ViewPlugin.fromClass(class {
    decorations: ReturnType<typeof indentation>;
    constructor(view: EditorView) { this.decorations = indentation(view); }
    update(update: ViewUpdate) {
        if (update.docChanged || update.viewportChanged) this.decorations = indentation(update.view);
    }
}, {decorations: plugin => plugin.decorations});
