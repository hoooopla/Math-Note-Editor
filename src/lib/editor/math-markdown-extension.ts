import { markdownLanguage } from "@codemirror/lang-markdown";
import type { MarkdownConfig, MarkdownParser, Line } from "@lezer/markdown";

function startsDisplay(line: Line) {
  return line.text.startsWith("\\[", line.pos);
}

// An unfinished display must remain a single incremental parsing unit so
// typing the closing delimiter invalidates the opener. Preserve Markdown
// inside that unit until it closes, including any later real headings.
const fallbackParsers = new WeakMap<MarkdownParser, MarkdownParser>();
function unfinishedDisplay(parser: MarkdownParser, text: string) {
  let fallback = fallbackParsers.get(parser);
  if (!fallback) {
    fallback = parser.configure({ remove: ["DisplayMath"] });
    fallbackParsers.set(parser, fallback);
  }
  return fallback.parse(text);
}

export const mathMarkdownExtension: MarkdownConfig = {
  defineNodes: [{ name: "InlineMath" }, { name: "BlockMath" }, { name: "DisplayMath", block: true }],
  parseBlock: [{
    name: "DisplayMath",
    before: "FencedCode",
    endLeaf: (_, line) => startsDisplay(line),
    parse(cx, line) {
      if (!startsDisplay(line)) return false;
      const from = cx.lineStart + line.pos;
      const lines: string[] = [];
      let depth = 0;
      let explanation = false;
      do {
        // A fresh display after an unfinished one must still parse normally.
        if (lines.length && startsDisplay(line) && !explanation) break;
        const start = lines.length ? 0 : line.pos;
        const text = line.text.slice(start);
        lines.push(text);
        for (let i = 0; i < text.length; i++) {
          if (text[i] !== "\\") continue;
          if (text.startsWith("\\tooltip", i)) explanation = true;
          // Consume escapes in pairs so a TeX row break with spacing
          // (double backslash followed by [4pt]) isn't a nested display.
          const token = text[++i];
          if (token === "[") depth++;
          if (token !== "]") continue;
          depth--;
          if (depth > 0) continue;
          const to = cx.lineStart + start + i + 1;
          const end = cx.lineStart + line.text.length;
          const trailing = text.slice(i + 1);
          cx.nextLine();
          cx.addElement(cx.elt("DisplayMath", from, to));
          if (trailing.trim()) cx.addElement(cx.elt("Paragraph", to, end, cx.parser.parseInline(trailing, to)));
          return true;
        }
      } while (cx.nextLine());
      cx.addElement(cx.elt(unfinishedDisplay(cx.parser, lines.join("\n")), from));
      return true;
    }
  }],
  parseInline: [{
    name: "InlineMath",
    before: "Escape", // Take precedence over markdown escape
    parse(cx, next, pos) {
      if (next === 36) { // $
        if (pos > 0 && cx.char(pos - 1) === 92) return -1;
        let end = -1;
        for (let i = pos + 1; i < cx.end; i++) {
          if (cx.char(i) === 36 && cx.char(i - 1) !== 92) {
            end = i;
            break;
          }
        }
        if (end !== -1) {
          return cx.addElement(cx.elt("InlineMath", pos, end + 1));
        }
      } else if (next === 92 && cx.char(pos + 1) === 91) { // \[
        let end = -1;
        for (let i = pos + 2; i < cx.end; i++) {
          if (cx.char(i) === 92 && cx.char(i + 1) === 93) {
            end = i + 1;
            break;
          }
        }
        if (end !== -1) {
          return cx.addElement(cx.elt("BlockMath", pos, end + 1));
        }
      }
      return -1;
    }
  }]
};

export const noteMarkdownParser = (markdownLanguage.parser as MarkdownParser).configure(mathMarkdownExtension);
