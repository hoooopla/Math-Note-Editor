type StoredFolder = { id: string; handle: FileSystemDirectoryHandle };

function openFolderRegistry(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open('math-note-local-folders', 1);
    request.onupgradeneeded = () => request.result.createObjectStore('folders', { keyPath: 'id' });
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

function storedFolders(db: IDBDatabase): Promise<StoredFolder[]> {
  return new Promise((resolve, reject) => {
    const request = db.transaction('folders', 'readonly').objectStore('folders').getAll();
    request.onsuccess = () => resolve(request.result as StoredFolder[]);
    request.onerror = () => reject(request.error);
  });
}

function storeFolder(db: IDBDatabase, folder: StoredFolder): Promise<void> {
  return new Promise((resolve, reject) => {
    const transaction = db.transaction('folders', 'readwrite');
    transaction.objectStore('folders').put(folder);
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(transaction.error);
    transaction.onabort = () => reject(transaction.error);
  });
}

export async function localFolderRecoveryId(handle: FileSystemDirectoryHandle): Promise<string> {
  // Native directory handles can be stored in IndexedDB and compared by entry,
  // so two different folders with the same name never share recovery drafts.
  if (typeof handle.isSameEntry !== 'function' || typeof indexedDB === 'undefined') return `name:${handle.name}`;
  let db: IDBDatabase | null = null;
  try {
    db = await openFolderRegistry();
    for (const stored of await storedFolders(db)) {
      try { if (await handle.isSameEntry(stored.handle)) return stored.id; }
      catch { /* An obsolete handle must not stop matching later entries. */ }
    }
    const id = crypto.randomUUID();
    await storeFolder(db, { id, handle });
    return id;
  } catch (error) {
    console.warn('Could not identify the local folder for recovery', error);
    return `name:${handle.name}`;
  } finally { db?.close(); }
}
