# Changelog

## Unreleased

- Align the caret and underlined text with list content. Preserve heading colors across arrows and mixed formatting.
- Add a user guide, Markdown reference, AI authoring instructions and linked example notes.

## 1.2.3

- Improve nested reading performance and separate Markdown formatting from math.
- Add keyboard indentation, nested list alignment and heading fold controls.

## 1.2.2

- Improve undo safety and scrolling stability across nested notes.
- Support relative references to ancestors and siblings.

## 1.2.0

- Improve loading and navigation in large notes with nested embeds, bounded
  background loading, and an in-memory outline cache. Keep the existing editor
  rendering and direct editing interactions.
- Stabilize content search results and highlighting across current view, open
  tabs, and all notes.
- Restore the source caret or selection after workspace undo/redo, including
  embedded editors. Backspace after an embedded title first exposes its source.
- Add general TikZ drawings alongside commutative diagrams, with bundled
  libraries, saved macros, and useful in-place errors.
- Improve keyboard access to dialogs, outline navigation, graph selection, and
  explanations, while retaining double-click metadata editing.
- Strengthen draft recovery, server request boundaries, and desktop session
  authentication.
- Recover from optional-panel download failures without blanking the editor.
  Retry fetches the panel again; Reload app waits for pending saves.
- Make native desktop reloads wait for pending writes, retaining the editor on
  save failure without weakening authentication for detached frames.
- Build relabel and image-move previews from current disk contents and retain
  transaction-original versions for undo/redo when an editor cache is stale.
- Retry briefly locked atomic replacements without deleting the existing file;
  retain drafts and report the error if replacement continues to fail.
- Update compatible security dependencies and add production-chunk and packaged
  desktop validation. See the release checklist for remaining verification gaps.
