export interface RecoveryDraft {
  id: string;
  title: string;
  label: string;
  content?: string;
  baseRevision?: string;
  updatedAt: number;
  legacyUnverified?: boolean;
}

export type RecoveryWorkspace = { mode: 'server' | 'local' | 'google'; name: string; legacyName?: string };

const timers = new Map<string, ReturnType<typeof setTimeout>>();
const pending = new Map<string, RecoveryDraft>();
const writes = new Map<string, Promise<void>>();

export function flushRecoveryWritesOnExit() {
  for (const [key, draft] of pending) {
    const timer = timers.get(key);
    if (timer) clearTimeout(timer);
    timers.delete(key);
    pending.delete(key);
    void fetch(`/api/recovery/${encodeURIComponent(draft.id)}`, {
      method: 'PUT', keepalive: true, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(draft)
    }).catch(() => undefined);
  }
}

function storageKey(workspace: RecoveryWorkspace) {
  return `math-note-recovery:v1:${workspace.mode}:${workspace.name}`;
}

function noteStoragePrefix(workspace: RecoveryWorkspace) {
  return `math-note-recovery:v2:${workspace.mode}:${encodeURIComponent(workspace.name)}:note:`;
}

function noteStorageKey(workspace: RecoveryWorkspace, id: string) {
  return `${noteStoragePrefix(workspace)}${encodeURIComponent(id)}`;
}

function legacyDismissalsKey(workspace: RecoveryWorkspace) {
  return `${storageKey(workspace)}:dismissed-legacy`;
}

function legacyWorkspace(workspace: RecoveryWorkspace): RecoveryWorkspace | null {
  return workspace.mode === 'local' && workspace.legacyName
    ? { mode: 'local', name: workspace.legacyName } : null;
}

function readLegacyMap(workspace: RecoveryWorkspace): Record<string, unknown> {
  const value = localStorage.getItem(storageKey(workspace));
  if (value === null) return {};
  const parsed: unknown = JSON.parse(value);
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('Invalid local recovery data');
  return parsed as Record<string, unknown>;
}

function validDraft(value: unknown): value is RecoveryDraft {
  if (!value || typeof value !== 'object') return false;
  const draft = value as Partial<RecoveryDraft>;
  return typeof draft.id === 'string' && typeof draft.title === 'string' &&
    typeof draft.label === 'string' && (draft.content === undefined || typeof draft.content === 'string') &&
    (draft.baseRevision === undefined || typeof draft.baseRevision === 'string') &&
    typeof draft.updatedAt === 'number' && Number.isFinite(draft.updatedAt);
}

function readNoteDraft(workspace: RecoveryWorkspace, id: string): RecoveryDraft | undefined {
  const value = localStorage.getItem(noteStorageKey(workspace, id));
  if (value === null) return undefined;
  const parsed: unknown = JSON.parse(value);
  if (!validDraft(parsed) || parsed.id !== id) throw new Error(`Invalid recovery draft for ${id}`);
  return parsed;
}

function readLocal(workspace: RecoveryWorkspace, onWarning?: (message: string) => void): Record<string, RecoveryDraft> {
  const records: Record<string, RecoveryDraft> = Object.create(null);
  // A failed migration leaves the original map intact. Reads still expose its
  // valid drafts; a later review can retry when browser storage has room.
  try {
    const legacy = readLegacyMap(workspace);
    let migrated = true;
    for (const [id, value] of Object.entries(legacy)) {
      if (!validDraft(value) || value.id !== id) {
        migrated = false;
        onWarning?.(`An older recovery entry for ${id} could not be read. Its original storage was kept.`);
        continue;
      }
      records[id] = value;
      try {
        const existing = readNoteDraft(workspace, id);
        if (!existing || existing.updatedAt < value.updatedAt) {
          localStorage.setItem(noteStorageKey(workspace, id), JSON.stringify(value));
        }
      } catch (error) {
        migrated = false;
        onWarning?.(`An older recovery draft could not be migrated: ${String(error)}. Its original storage was kept.`);
      }
    }
    if (migrated && localStorage.getItem(storageKey(workspace)) !== null) localStorage.removeItem(storageKey(workspace));
  } catch (error) { onWarning?.(`Older recovery storage could not be read: ${String(error)}`); }

  const prefix = noteStoragePrefix(workspace);
  const keys = Array.from({ length: localStorage.length }, (_, index) => localStorage.key(index))
    .filter((key): key is string => key !== null && key.startsWith(prefix));
  for (const key of keys) {
    try {
      const id = decodeURIComponent(key.slice(prefix.length));
      const draft = readNoteDraft(workspace, id);
      if (draft && (!records[id] || draft.updatedAt >= records[id].updatedAt)) records[id] = draft;
    } catch (error) { onWarning?.(`A recovery draft could not be read: ${String(error)}. Its storage was kept.`); }
  }
  return records;
}

async function request(url: string, method: string, data?: RecoveryDraft | { expectedUpdatedAt: number }) {
  const response = await fetch(url, { method, headers: data ? { 'Content-Type': 'application/json' } : undefined,
    body: data ? JSON.stringify(data) : undefined });
  if (!response.ok) {
    const detail = response.status === 409 ? await response.json().catch(() => null) as { error?: string } | null : null;
    throw new Error(detail?.error || `Could not ${method === 'DELETE' ? 'discard' : 'save'} recovery draft (${response.status})`);
  }
  return response;
}

function scheduleServerWrite(workspace: RecoveryWorkspace, draft: RecoveryDraft, onError: (error: Error) => void) {
  if (workspace.mode !== 'server') return;
  const key = `${storageKey(workspace)}:${draft.id}`;
  pending.set(key, draft);
  const old = timers.get(key);
  if (old) clearTimeout(old);
  timers.set(key, setTimeout(() => {
    timers.delete(key);
    const latest = pending.get(key);
    pending.delete(key);
    if (!latest) return;
    const previous = writes.get(key) || Promise.resolve();
    const write = previous.catch(() => undefined).then(() => request(`/api/recovery/${encodeURIComponent(latest.id)}`, 'PUT', latest)).then(() => undefined);
    writes.set(key, write);
    void write.catch(error => onError(error instanceof Error ? error : new Error(String(error)))).finally(() => {
      if (writes.get(key) === write) writes.delete(key);
    });
  }, 100));
}

export function saveRecoveryDraft(workspace: RecoveryWorkspace, draft: RecoveryDraft, onError: (error: Error) => void) {
  let localError: unknown;
  try {
    // One synchronous write preserves the latest keystroke without reading or
    // serializing every other note's draft. setItem is atomic on quota failure.
    localStorage.setItem(noteStorageKey(workspace, draft.id), JSON.stringify(draft));
  } catch (error) { localError = error; }
  scheduleServerWrite(workspace, draft, onError);
  if (localError) onError(new Error(`Browser draft storage is unavailable: ${String(localError)}`));
}

export function getLocalRecoveryDraft(workspace: RecoveryWorkspace, id: string) {
  let draft: RecoveryDraft | undefined;
  let readError: unknown;
  try { draft = readNoteDraft(workspace, id); } catch (error) { readError = error; }
  let legacy: unknown;
  try { legacy = readLegacyMap(workspace)[id]; } catch (error) { readError = error; }
  if (!draft && !validDraft(legacy) && readError) throw readError;
  return validDraft(legacy) && legacy.id === id && (!draft || legacy.updatedAt > draft.updatedAt) ? legacy : draft;
}

export async function loadRecoveryDrafts(workspace: RecoveryWorkspace, onWarning?: (message: string) => void): Promise<RecoveryDraft[]> {
  let local: Record<string, RecoveryDraft> = {};
  try { local = readLocal(workspace, onWarning); }
  catch (error) {
    onWarning?.(`Browser recovery data could not be read: ${String(error)}`);
    if (workspace.mode !== 'server') return [];
  }
  const merged: Record<string, RecoveryDraft> = Object.create(null);
  if (workspace.mode === 'server') {
    const response = await request('/api/recovery', 'GET');
    const body = await response.json() as { drafts?: unknown[]; errors?: string[] };
    if (body.errors?.length) onWarning?.(`Some recovery drafts could not be read: ${body.errors.join('; ')}`);
    for (const draft of body.drafts || []) if (validDraft(draft)) merged[draft.id] = draft;
  }
  for (const draft of Object.values(local)) if (validDraft(draft) && (!merged[draft.id] || draft.updatedAt > merged[draft.id].updatedAt)) merged[draft.id] = draft;
  const legacy = legacyWorkspace(workspace);
  if (legacy) {
    try {
      const dismissed = JSON.parse(localStorage.getItem(legacyDismissalsKey(workspace)) || '[]') as string[];
      for (const draft of Object.values(readLocal(legacy, onWarning))) {
        if (validDraft(draft) && !merged[draft.id] && !dismissed.includes(draft.id)) {
          merged[draft.id] = { ...draft, legacyUnverified: true };
        }
      }
    } catch (error) { onWarning?.(`Older folder drafts could not be read: ${String(error)}`); }
  }
  return Object.values(merged).sort((a, b) => b.updatedAt - a.updatedAt);
}

export async function discardRecoveryDraft(workspace: RecoveryWorkspace, id: string, expectedUpdatedAt?: number) {
  const key = `${storageKey(workspace)}:${id}`;
  const isCurrent = () => {
    if (expectedUpdatedAt === undefined) return true;
    try {
      const legacy = legacyWorkspace(workspace);
      const current = getLocalRecoveryDraft(workspace, id) ?? (legacy ? getLocalRecoveryDraft(legacy, id) : undefined);
      // Server-only drafts have no browser copy. The server checks their stamp
      // under the same per-note lock used by recovery writes.
      return !current || current.updatedAt === expectedUpdatedAt;
    } catch (error) {
      if (workspace.mode !== 'server') throw error;
      return true;
    }
  };
  if (!isCurrent()) return false;
  const timer = timers.get(key);
  if (timer) { clearTimeout(timer); timers.delete(key); }
  pending.delete(key);
  const previous = writes.get(key) || Promise.resolve();
  const deletion = previous.catch(() => undefined).then(async () => {
    if (!isCurrent()) return;
    if (workspace.mode === 'server') await request(`/api/recovery/${encodeURIComponent(id)}`, 'DELETE',
      expectedUpdatedAt === undefined ? undefined : { expectedUpdatedAt });
  });
  writes.set(key, deletion);
  try { await deletion; }
  finally { if (writes.get(key) === deletion) writes.delete(key); }
  if (!isCurrent()) return false;
  try {
    // Remove a retained pre-migration copy first so a failed removal cannot
    // resurrect an older draft after deleting the per-note entry.
    const records = readLegacyMap(workspace);
    if (Object.prototype.hasOwnProperty.call(records, id)) {
      delete records[id];
      if (Object.keys(records).length) localStorage.setItem(storageKey(workspace), JSON.stringify(records));
      else localStorage.removeItem(storageKey(workspace));
    }
    localStorage.removeItem(noteStorageKey(workspace, id));
  }
  catch (error) { if (workspace.mode !== 'server') throw error; }
  const legacy = legacyWorkspace(workspace);
  if (legacy && getLocalRecoveryDraft(legacy, id)) {
    const dismissed = JSON.parse(localStorage.getItem(legacyDismissalsKey(workspace)) || '[]') as string[];
    if (!dismissed.includes(id)) localStorage.setItem(legacyDismissalsKey(workspace), JSON.stringify([...dismissed, id]));
  }
  return true;
}
