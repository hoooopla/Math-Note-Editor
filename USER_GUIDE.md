# Using Math Note Editor

## Try a connected note

1. Copy just [examples/manifolds](examples/manifolds) into a new, empty folder. Keep the three files together. Open that folder as a desktop workspace or select it with the browser's read-only viewer.
2. Search for `geometry/manifold` and open **Smooth manifolds**. Click “smooth manifold” to expand its definition. Click the marked equals sign for an explanation.
3. Expand **Examples and charts** if closed. Its definition link points to the same note. In an editable workspace, changing either copy changes the shared source. The viewer is read-only.

## Write and navigate

Use **+** to create a note. Give it a readable title and a unique label. Double-click the root heading or press F2 to edit metadata. Review affected links before applying a label change. Use Blocks View to inspect hierarchy and backlinks.

| Action | Default controls |
|---|---|
| Find a note by title or label | Cmd/Ctrl+K. Check the creation prompt if there is no match. |
| Find text | Cmd/Ctrl+F. Choose Current view, Open tabs or All notes. Enter advances and Shift+Enter goes back. |
| Insert an embed | Type `[[` and choose a label. Click its title to toggle. Hover the left border of an expanded block to identify it. |
| Navigate an embed | With the caret on its title, Enter toggles and Cmd/Ctrl+Enter opens a tab. Esc inside an embed returns to its parent. |
| Fold a heading | Use the chevron or Cmd/Ctrl+Enter on the heading line. Use the outline to jump between sections. |
| Indent selected lines | Tab indents and Shift+Tab outdents. Include descendants in the selection to move them together. |
| Edit math | Click the expression to reveal source. Move outside to render. Click a reported error to inspect the source. |
| Insert an image | Cmd/Ctrl+I opens the image picker. Keep the assets folder with the notes. |

Current view searches displayed content, including expanded notes. Open tabs extends that scope. All notes also searches labels and raw source, so it can find hidden syntax.

## Recover and share

Use Cmd/Ctrl+Z for undo. Review affected note names before confirming structural or cross-tab changes. For older versions, see **Settings → General Setting → Backup Recovery**. Keep independent backups. When sharing, include linked files and assets and document custom macros. See [file syntax](AUTHORING.md) and [Drive setup](GOOGLE_DRIVE_SETUP.md).
