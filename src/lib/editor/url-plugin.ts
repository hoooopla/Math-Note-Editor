import { parsedRangesField } from "./katex-plugin";
import { ViewPlugin, DecorationSet, EditorView, ViewUpdate, Decoration } from "@codemirror/view";
import { RangeSetBuilder } from "@codemirror/state";

function buildUrlDecorations(view: EditorView) {
    const decos: {from: number, to: number, deco: Decoration}[] = [];
    const doc = view.state.doc.toString();
    const markdownLinkRanges: Array<{ from: number; to: number }> = [];
    const mdRegex = /\[([^\]\n]+)\]\((https?:\/\/[^\s)\]">]+)\)/g;
    let mdMatch;
    while ((mdMatch = mdRegex.exec(doc)) !== null) {
        markdownLinkRanges.push({ from: mdMatch.index, to: mdMatch.index + mdMatch[0].length });
    }
    
    // Match raw urls
    const urlRegex = /https?:\/\/[^\s)\]">]+/g;
    let match;
    const ranges = view.state.field(parsedRangesField, false) ?? [];
    let index = 0;
    while ((match = urlRegex.exec(doc)) !== null) {
        while (index < ranges.length && (ranges[index].to <= match.index ||
            (ranges[index].type !== "blockMath" && ranges[index].type !== "inlineMath"))) index++;
        if (index < ranges.length && ranges[index].from <= match.index) continue;
        if (markdownLinkRanges.some(range => match!.index >= range.from && match!.index < range.to)) continue;
        decos.push({
            from: match.index,
            to: match.index + match[0].length,
            deco: Decoration.mark({
                tagName: "a",
                attributes: {
                    href: match[0],
                    target: "_blank",
                    rel: "noopener noreferrer",
                    style: "text-decoration: underline; cursor: pointer; color: #3b82f6;"
                }
            })
        });
    }

    decos.sort((a,b) => a.from - b.from);
    
    const builder = new RangeSetBuilder<Decoration>();
    let lastEnd = 0;
    for (const d of decos) {
        if (d.from >= lastEnd) {
            builder.add(d.from, d.to, d.deco);
            lastEnd = d.to;
        }
    } // ignore overlapping matches
    
    return builder.finish();
}

export const urlPlugin = ViewPlugin.fromClass(class {
    decorations: DecorationSet;
    constructor(view: EditorView) {
        this.decorations = buildUrlDecorations(view);
    }
    update(update: ViewUpdate) {
        if (update.docChanged || update.viewportChanged) {
            this.decorations = buildUrlDecorations(update.view);
        }
    }
}, {
    decorations: v => v.decorations
});
