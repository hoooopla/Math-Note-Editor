# Writing Math Note Editor files

One UTF-8 `.md` file represents one editable block. Start with [the example workspace](examples/manifolds) or copy this complete file into an empty workspace as `Manifolds--demo-manifold.md`.

```markdown
---
id: 'demo-manifold'
title: 'Smooth manifolds'
label: 'geometry/manifold'
---
# Dimension

For a smooth $n$-manifold $M$ and $p \in M$,
\[
\dim T_p M \tooltip{=}{A chart gives a basis of $n$ coordinate vectors.} n.
\]
```

## File contract

Put the opening `---` on line one. Use a YAML mapping with three string fields, then a closing `---` on its own line. Write the body directly below it. Omit the surrounding Markdown code fence when saving.

| Field | Meaning | Editing rule |
|---|---|---|
| `id` | Stable workspace identity | Keep it unchanged. Generate a fresh UUID for each new note. Never duplicate an example ID in the same workspace. |
| `title` | Display name, optionally with `$M$` | Can change independently of the label. |
| `label` | Unique address used by links | Use a nonempty, slash-separated path. Use the editor's relabel preview for moves and renames. |

Use single quotes around YAML strings to preserve colons, leading numbers and TeX backslashes. Write an apostrophe twice inside them, e.g. `'Euler''s formula'`. Keep existing metadata when editing. The editor derives backlinks from the body.

Titles and labels are trimmed and Unicode NFC normalized. Each allows up to 512 Unicode code points. Avoid line breaks, controls and invisible direction markers. Labels cannot start with `@`, `/` or `../`. Prefer short, unambiguous segments without empty components or link delimiters. Spaces are allowed. Match case exactly.

The editor normally names new files from the initial title and ID. Keep existing filenames. A filename or folder change does not move a note in the label tree. Missing ancestors can group notes but cannot supply content for a link.

## References and embeds

From `geometry/manifold`, the following forms resolve as shown. Paths follow the label of the file **containing the reference**, even when that file is expanded inside another note.

| Source | Target or effect |
|---|---|
| `[[geometry/manifold/definition]]` | Exact workspace label |
| `[[/definition]]` | Child `geometry/manifold/definition` |
| `[[../curve]]` | Sibling `geometry/curve` |
| `[[../]]` | One segment up, `geometry`, if that note exists |
| `[[../../analysis/limit]]` | Remove two segments and append `analysis/limit` |
| `[[/definition || manifold]]` | Show “manifold” here only |
| `[[@/examples]]` | Standout section title, initially closed |
| `[[@/examples || Examples of $M$∨]]` | Standout, aliased, initially expanded |

Use one line per token. Order is optional `@`, address, optional `|| alias`, optional final `∨` (U+2228, not the letter v). Put standout references on their own line. Use `/child` for a child, not `./child`. Each `../` removes exactly one segment, even across virtual ancestors. Never climb past the root. A heading is not a link target. Create a child note for independently reusable content.

Editing an expanded block changes its source everywhere. Avoid cycles of automatically opened links. Escape a literal opener as `\[[example]]`. Within a reference, escape reserved characters outside math, e.g. `[[/definition || A \|\| B]]` or a literal trailing `\∨`. Avoid double brackets as decoration in code and display math because reference scanning is separate.

## Body formatting

This editor implements a Markdown dialect. Use these portable forms.

| Write | Result |
|---|---|
| `# Title` through `###### Title` | Six foldable levels. Start a line and include a space. |
| `**strong**`, `*emphasis*`, `_term_` | Bold, italic, underline. A single underscore means underline here. |
| `* item`, `- item`, `+ item` | Bullet. Indent two spaces per nested level. |
| `1. First`, `2. Next` | Numbered lines. Supply the numbers explicitly. |
| `> quotation` | Quoted line. Repeat the prefix for each line. |
| `[article](https://example.org)` | Web link. Use HTTP(S) and encode spaces and closing parentheses. |
| `~>`, `=>`, `<=`, `<=>` | Font ligatures in prose. Source characters stay unchanged. |
| `<img src="assets/chart.png" width="320" />` | Workspace image. Supply the file under `assets/` at the workspace root. |

Keep formatting delimiters tight against the text. Use blank lines between sections. Backticks may remain visible. Do not rely on full GitHub Markdown, arbitrary HTML, tables or fenced blocks to suppress editor syntax.

## Math and explanations

- Inline math uses paired `$...$` on one line. Escape a literal dollar as `\$`. An odd delimiter count can prevent all inline math on that line from rendering.
- Display math uses `\[...\]` and can span lines. Use these delimiters instead of `$$`. Keep TeX backslashes single in the file except for actual row breaks.
- Math protects subscripts and other TeX punctuation from prose formatting. For example, `_the point $x_i$_` underlines the phrase while preserving the subscript.
- Use KaTeX-supported commands and environments. Workspace macros depend on Settings. Prefer built-ins for shared notes or list required macros alongside the workspace. Do not assume a full LaTeX installation.
- In prose, use `\tooltip{compact $M$}{Every open cover has a finite subcover.}`. Keep the term on one line. Click the term and choose the pencil to edit its explanation. Valid edits autosave. Close with Escape or ×. Balance braces to resume paused saves. Move the cursor inside the term to edit the full command.
- `\tooltip{symbol}{explanation}` makes a clickable symbol. Balance both groups. The second group can contain prose, math with its own delimiters, nested explanations and block references. Check their targets in context. An error preview may render only part of a formula.

```tex
\[
\begin{aligned}
(a+b)^2 &= a^2 + 2ab + b^2 \\
        &\tooltip{\ge}{Since $2ab \ge 0$ when $a,b \ge 0$.} a^2+b^2
\end{aligned}
\]
```

Here assume `$a,b \ge 0$`. For diagrams, place exactly one standalone environment in its own display. The bundled TikZ engine supports a limited library set. Omit document wrappers and package imports.

```tex
\[
\begin{tikzcd}
A \arrow[r,"f"] & B
\end{tikzcd}
\]

\[
\begin{tikzpicture}
\draw[->] (0,0) -- (1,1);
\end{tikzpicture}
\]
```

## Before sharing

Check unique IDs and labels, resolve each link from its own file, include assets, then open a copy and inspect headings, equations, diagrams and expanded blocks. A generic Markdown preview cannot verify these behaviors. See [AI instructions](AI_AUTHORING.md) and [editor controls](USER_GUIDE.md).

## Source coordinates

Copied ranges count from the start of the actual file, including YAML and blank lines. Lines and columns start at 1. The end is exclusive. Count columns as UTF-16 code units (an emoji such as 😀 counts as two). Tabs count as one. Treat CRLF as one line break. Clipboard text uses LF. For example, `L8:C2 – L8:C5` selects `abc` on a line reading `XabcY`. Use the original bytes for revision checks. See [safe editing](AI_AUTHORING.md#before-writing).
