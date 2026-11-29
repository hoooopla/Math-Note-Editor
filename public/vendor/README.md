# Bundled TikZ renderer

`tikzjax.js` is the browser renderer distributed by the Obsidian TikZJax
project: https://github.com/artisticat1/obsidian-tikzjax/blob/main/tikzjax.js
(retrieved 2026-10-09). It embeds the TikZJax TeX/WebAssembly engine from
https://github.com/kisonecat/tikzjax and the `tikz-cd` package. The upstream
file is bundled unchanged. The relevant upstream license texts are included
here as `obsidian-tikzjax-LICENSE.md` and `tikzjax-LICENSE.md`.

This large file is loaded only for `tikzcd` or `tikzpicture` display math. The PWA caches it
after first use, rather than including it in the initial precache.

`bakoma/fonts/` contains the 140 BaKoMa Computer Modern TrueType fonts from
the CTAN BaKoMa archive. Their license is in `bakoma/LICENSE.md`. A diagram
embeds only the fonts it actually uses into its SVG image, so text retains
its TeX appearance without depending on fonts installed on the reader's device.
Font files are fetched lazily and cached by the PWA after first use.

Write one complete diagram inside `\[ ... \]` (or the editor's other display
math delimiters). Put optional `\usetikzlibrary{arrows.meta,positioning}`
declarations before `\begin{tikzpicture}`; the renderer moves these into its
generated preamble. Do not include `\begin{document}`, `\documentclass`, or
`\usepackage`: the application supplies the document and bundled math packages.
Saved string macros are shared with ordinary math. KaTeX-specific commands do
not automatically become TeX commands.

Supported library declarations: `arrows`, `arrows.meta`, `positioning`, `calc`,
`fit`, `backgrounds`, `shapes.geometric`, `shapes.misc`,
`decorations.pathreplacing`, `decorations.markings`, `patterns`, `matrix`,
`quotes`, `angles`, `intersections`, and `trees`. Additional packages or
external files are not loaded by the application. Unsupported declarations
produce an error beside the formula. Invalid drawings use the existing
click-to-edit diagram error rather than an untrustworthy partial drawing.
Loading a library does not guarantee every graphics feature is implemented by
the bundled TeX-to-SVG driver. In particular, some patterned fills emit missing
SVG definitions. The app detects unresolved shape references and reports that
limitation instead of silently omitting parts of a drawing.

General TikZ drawings preserve authored colors on white paper. Commutative
diagrams retain the existing dark math palette. Both use the same lazy engine,
bounded image cache, cancellation, and timeout handling.
