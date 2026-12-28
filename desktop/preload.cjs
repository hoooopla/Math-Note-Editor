const { contextBridge, ipcRenderer, webFrame } = require('electron');

let spellingTarget;
let spellingRequest = 0;

function wordAtPoint(x, y) {
  const range = document.caretRangeFromPoint(x, y);
  const node = range?.startContainer;
  if (node?.nodeType !== Node.TEXT_NODE || !node.parentElement?.isContentEditable) return null;
  if (!document.elementFromPoint(x, y)?.closest('.cm-content')?.contains(node)) return null;
  for (const match of node.data.matchAll(/[\p{L}\p{M}]+(?:['’-][\p{L}\p{M}]+)*/gu)) {
    const end = match.index + match[0].length;
    if (range.startOffset < match.index || range.startOffset > end) continue;
    range.setStart(node, match.index);
    range.setEnd(node, end);
    if (Array.from(range.getClientRects()).some(r => x >= r.left && x <= r.right && y >= r.top && y <= r.bottom))
      return range;
    return null;
  }
  return null;
}

contextBridge.exposeInMainWorld('mathNotesDesktop', {
  checkSelectedSpelling(selected, x, y, marked) {
    spellingTarget = null;
    const id = ++spellingRequest;
    const range = wordAtPoint(x, y);
    const word = range?.toString() || marked || selected;
    if (typeof word !== 'string' || word.length > 80 || !/^[\p{L}][\p{L}\p{M}'’-]*$/u.test(word)) return null;
    if (word !== marked && !webFrame.isWordMisspelled(word)) return null;
    const suggestions = webFrame.getWordSuggestions(word);
    if (range) spellingTarget = { range, word, id };
    return { word, suggestions, id: range ? id : null };
  },
  selectSpellingTarget(id) {
    const target = spellingTarget;
    spellingTarget = null;
    if (!target || target.id !== id || !target.range.startContainer.isConnected ||
        target.range.toString() !== target.word) return false;
    const selection = window.getSelection();
    selection.removeAllRanges();
    selection.addRange(target.range);
    return true;
  },
  updateShortcuts(shortcuts) {
    ipcRenderer.send('update-shortcuts', shortcuts);
  },
  chooseWorkspace() {
    return ipcRenderer.invoke('choose-workspace');
  },
  getWorkspacePath() {
    return ipcRenderer.invoke('get-workspace-path');
  },
  showWorkspaceInFolder() {
    return ipcRenderer.invoke('show-workspace-in-folder');
  },
  onCommand(callback) {
    const listener = (_event, command) => callback(command);
    ipcRenderer.on('note-command', listener);
    return () => ipcRenderer.removeListener('note-command', listener);
  },
  onPrepareWorkspaceChange(callback) {
    const listener = async (_event, requestId) => {
      try {
        await callback();
        ipcRenderer.send('workspace-flush-complete', requestId, null);
      } catch (error) {
        ipcRenderer.send('workspace-flush-complete', requestId, error instanceof Error ? error.message : String(error));
      }
    };
    ipcRenderer.on('prepare-workspace-change', listener);
    return () => ipcRenderer.removeListener('prepare-workspace-change', listener);
  }
});
