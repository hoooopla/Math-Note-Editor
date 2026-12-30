import { driveEvent } from './drive-diagnostics';
import { v4 as uuidv4 } from 'uuid';
import type { BlockData } from '../store';
import { computeReferences, metadataText, parseFrontmatter, stringifyFrontmatter } from './block-metadata';
import { makeInitialBlockFilename, normalizeBlockLabel, normalizeBlockTitle } from './label-policy';

const DRIVE_SCOPE = 'https://www.googleapis.com/auth/drive';
const FOLDER_MIME = 'application/vnd.google-apps.folder';
const SETTINGS_NAME = '.math-note-settings.json';
const MAX_MULTIPART_UPLOAD_BYTES = 5 * 1024 * 1024;

type DriveFile = { id: string; name: string; mimeType?: string; modifiedTime?: string; version?: string; sha256Checksum?: string };
type TokenResponse = { access_token?: string; error?: string; error_description?: string; expires_in?: number };

let accessToken = '';
let folder: { id: string; name: string } | null = null;
let signInScriptPromise: Promise<void> | null = null;
let pickerScriptPromise: Promise<void> | null = null;
const fileByBlockId = new Map<string, DriveFile>();
let settingsFile: DriveFile | null | undefined;
let settingsSaveChain: Promise<void> = Promise.resolve();

const config = () => ({
    clientId: import.meta.env.VITE_GOOGLE_CLIENT_ID || '',
    apiKey: import.meta.env.VITE_GOOGLE_API_KEY || '',
    appId: import.meta.env.VITE_GOOGLE_APP_ID || ''
});

function loadScript(src: string) {
    return new Promise<void>((resolve, reject) => {
        const existing = document.querySelector(`script[src="${src}"]`) as HTMLScriptElement | null;
        if (existing?.dataset.loaded === 'true') return resolve();
        const script = existing || document.createElement('script');
        script.src = src;
        script.async = true;
        script.defer = true;
        script.onload = () => { script.dataset.loaded = 'true'; resolve(); };
        script.onerror = () => { script.remove(); reject(new Error(`Could not load ${src}`)); };
        if (!existing) document.head.appendChild(script);
    });
}

export function preloadGoogleSignIn() {
    signInScriptPromise ||= loadScript('https://accounts.google.com/gsi/client').catch(error => {
        signInScriptPromise = null;
        throw error;
    });
    return signInScriptPromise;
}

function loadGooglePicker() {
    pickerScriptPromise ||= loadScript('https://apis.google.com/js/api.js').then(() => new Promise<void>((resolve, reject) => {
        window.gapi.load('picker', { callback: resolve, onerror: () => reject(new Error('Google Picker could not load')) });
    })).catch(error => {
        pickerScriptPromise = null;
        throw error;
    });
    return pickerScriptPromise;
}

function authorize(): Promise<string> {
    const { clientId } = config();
    if (!clientId) return Promise.reject(new Error('Google Drive is not configured. Set VITE_GOOGLE_CLIENT_ID, VITE_GOOGLE_API_KEY, and VITE_GOOGLE_APP_ID.'));
    if (!window.google?.accounts?.oauth2) return Promise.reject(new Error('Google sign-in is still loading. Please tap Google Drive again in a moment.'));
    // Keep this request in the original click handler so mobile browsers allow its popup.
    return new Promise<string>((resolve, reject) => {
        const tokenClient = window.google.accounts.oauth2.initTokenClient({
            client_id: clientId,
            scope: DRIVE_SCOPE,
            callback: (response: TokenResponse) => {
                if (response.error || !response.access_token) return reject(new Error(response.error_description || response.error || 'Google authorization was cancelled'));
                accessToken = response.access_token;
                resolve(accessToken);
            },
            error_callback: (error: { type?: string }) => {
                reject(new Error(error.type === 'popup_failed_to_open'
                    ? 'Google sign-in popup was blocked. Allow popups for this site and try again.'
                    : error.type === 'popup_closed'
                        ? 'Google sign-in was closed before authorization finished.'
                        : 'Google sign-in could not open. Try again in Safari or your default browser.'));
            }
        });
        try {
            tokenClient.requestAccessToken({ prompt: accessToken ? '' : 'consent' });
        } catch (error) {
            reject(error);
        }
    });
}

export class DriveContentConflict extends Error {}

class DriveRequestError extends Error {
    constructor(message: string, readonly status: number) { super(message); }
}

async function driveFetch(path: string, init: RequestInit = {}, background = false) {
    if (background && !accessToken) throw new Error('Reconnect Google Drive to resume updates.');
    if (!accessToken) await authorize();
    const response = await fetch(`https://www.googleapis.com${path}`, {
        ...init,
        headers: { Authorization: `Bearer ${accessToken}`, ...(init.headers || {}) }
    });
    if (response.status === 401) {
        accessToken = '';
        throw new DriveRequestError('Google Drive authorization expired. Reconnect Google Drive and try again.', 401);
    }
    if (!response.ok) {
        const detail = await response.text();
        throw new DriveRequestError(`Google Drive request failed (${response.status})${detail ? `: ${detail}` : ''}`, response.status);
    }
    return response;
}

async function pickFolder(): Promise<{ id: string; name: string }> {
    const { apiKey, appId } = config();
    if (!apiKey || !appId) throw new Error('Google Picker is not configured. Set VITE_GOOGLE_API_KEY and VITE_GOOGLE_APP_ID.');
    await loadGooglePicker();
    return await new Promise((resolve, reject) => {
        const view = new window.google.picker.DocsView(window.google.picker.ViewId.FOLDERS)
            .setIncludeFolders(true)
            .setSelectFolderEnabled(true)
            .setMode(window.google.picker.DocsViewMode.LIST);
        const picker = new window.google.picker.PickerBuilder()
            .setAppId(appId)
            .setDeveloperKey(apiKey)
            .setOAuthToken(accessToken)
            .addView(view)
            .setCallback((data: any) => {
                if (data.action === window.google.picker.Action.PICKED) {
                    const selected = data.docs?.[0];
                    if (selected?.id) resolve({ id: selected.id, name: selected.name || 'Google Drive folder' });
                } else if (data.action === window.google.picker.Action.CANCEL) reject(new Error('Folder selection was cancelled'));
            })
            .build();
        picker.setVisible(true);
    });
}

async function listFilesIn(parentId: string, signal?: AbortSignal): Promise<DriveFile[]> {
    const files: DriveFile[] = [];
    let pageToken = '';
    do {
        const query = `'${parentId.replace(/'/g, "\\'")}' in parents and trashed = false`;
        const params = new URLSearchParams({ q: query, fields: 'nextPageToken,files(id,name,mimeType,modifiedTime,version,sha256Checksum)', pageSize: '1000' });
        if (pageToken) params.set('pageToken', pageToken);
        const body = await (await driveFetch(`/drive/v3/files?${params}`, { cache: "no-store", signal }, !!signal)).json();
        files.push(...(body.files || []));
        pageToken = body.nextPageToken || '';
    } while (pageToken);
    return files;
}

async function listFiles(): Promise<DriveFile[]> {
    return folder ? listFilesIn(folder.id) : [];
}

async function findSettingsFile(): Promise<DriveFile | null> {
    const root = await listFiles();
    const settingsFolder = root.find(file => file.name === 'setting' && file.mimeType === FOLDER_MIME);
    const workspaceSettings = settingsFolder && (await listFilesIn(settingsFolder.id)).find(file => file.name === 'settings.json');
    return workspaceSettings || root.find(file => file.name === SETTINGS_NAME) || null;
}

async function readText(fileId: string) {
    return await (await driveFetch(`/drive/v3/files/${encodeURIComponent(fileId)}?alt=media`)).text();
}

function assetSegments(path: string): string[] {
    const normalized = path.replace(/\\/g, '/');
    const parts = normalized.split('/');
    if (parts[0] !== 'assets' || parts.length < 2 || parts.some(part => !part || part === '.' || part === '..' || part.includes('\0'))) {
        throw new Error('Invalid image path. Images must be inside the workspace assets folder.');
    }
    return parts.slice(1);
}

async function assetDirectory(parts: string[], create: boolean): Promise<string | null> {
    if (!folder) throw new Error('No Google Drive folder is connected');
    let parentId = folder.id;
    for (const name of ['assets', ...parts]) {
        const existing = (await listFilesIn(parentId)).find(file => file.name === name && file.mimeType === FOLDER_MIME);
        if (existing) {
            parentId = existing.id;
        } else if (create) {
            const response = await driveFetch('/drive/v3/files?fields=id,name,mimeType', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ name, mimeType: FOLDER_MIME, parents: [parentId] })
            });
            parentId = (await response.json() as DriveFile).id;
        } else {
            return null;
        }
    }
    return parentId;
}

async function findAsset(path: string): Promise<DriveFile | null> {
    const parts = assetSegments(path);
    const parentId = await assetDirectory(parts.slice(0, -1), false);
    return parentId
        ? (await listFilesIn(parentId)).find(file => file.name === parts.at(-1) && file.mimeType !== FOLDER_MIME) || null
        : null;
}

async function uploadAsset(file: File, path: string, overwrite: boolean): Promise<void> {
    const parts = assetSegments(path);
    if (file.size > MAX_MULTIPART_UPLOAD_BYTES) throw new Error('Google Drive image uploads are limited to 5 MB. Choose a smaller image.');
    const parentId = await assetDirectory(parts.slice(0, -1), true);
    if (!parentId) throw new Error('Could not create the Google Drive assets folder.');
    const existing = await findAsset(path);
    if (existing && !overwrite) throw new Error('An image with this name already exists. Choose Replace or rename it.');
    if (existing?.version) {
        const latest = await (await driveFetch(`/drive/v3/files/${encodeURIComponent(existing.id)}?fields=id,name,version`)).json() as DriveFile;
        if (latest.version && latest.version !== existing.version) {
            throw new Error(`“${existing.name}” changed in Google Drive. Reload the workspace before overwriting it.`);
        }
    }
    const mimeType = file.type || 'application/octet-stream';
    const boundary = `math-note-${uuidv4()}`;
    const metadata = { name: parts.at(-1), mimeType, ...(!existing && { parents: [parentId] }) };
    const body = new Blob([
        `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(metadata)}\r\n`,
        `--${boundary}\r\nContent-Type: ${mimeType}\r\n\r\n`,
        file,
        `\r\n--${boundary}--`
    ]);
    const target = existing ? `/upload/drive/v3/files/${encodeURIComponent(existing.id)}` : '/upload/drive/v3/files';
    await driveFetch(`${target}?uploadType=multipart&fields=id,name,version`, {
        method: existing ? 'PATCH' : 'POST',
        headers: { 'Content-Type': `multipart/related; boundary=${boundary}` },
        body
    });
}

async function createTextFile(name: string, contents: string, mimeType = 'text/markdown') {
    if (!folder) throw new Error('No Google Drive folder is connected');
    const boundary = `math-note-${uuidv4()}`;
    const body = `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify({ name, parents: [folder.id], mimeType })}\r\n--${boundary}\r\nContent-Type: ${mimeType}; charset=UTF-8\r\n\r\n${contents}\r\n--${boundary}--`;
    const response = await driveFetch('/upload/drive/v3/files?uploadType=multipart&fields=id,name,modifiedTime,version,sha256Checksum', {
        method: 'POST', headers: { 'Content-Type': `multipart/related; boundary=${boundary}` }, body
    });
    return await response.json() as DriveFile;
}

async function updateTextFile(file: DriveFile, name: string, contents: string, mimeType = 'text/markdown') {
    const workspace = folder?.id;
    driveEvent('save-start', workspace, file);
    const conflictMessage = `“${name}” changed in Google Drive. Reload the workspace before saving to avoid overwriting another edit.`;
    let conflict = false;
    try {
        const response = await driveFetch(`/drive/v3/files/${encodeURIComponent(file.id)}?fields=id,name,modifiedTime,version,sha256Checksum,trashed,parents,capabilities(canModifyContent)`, { cache: 'no-store' });
        const latest = await response.json() as DriveFile & {
            trashed?: boolean; parents?: string[]; capabilities?: { canModifyContent?: boolean };
        };
        const note = mimeType === 'text/markdown';
        const changed = file.version !== latest.version;
        // Only relax the remote version check for identical bytes in the same workspace.
        const identical = !!file.sha256Checksum && /^[a-f0-9]{64}$/i.test(file.sha256Checksum)
            && file.sha256Checksum === latest.sha256Checksum;
        const checksumMismatch = file.sha256Checksum && latest.sha256Checksum && !identical;
        const validNote = workspace && latest.parents?.includes(workspace) && /\.md$/i.test(latest.name)
            && latest.trashed === false && latest.capabilities?.canModifyContent === true;
        conflict = latest.id !== file.id || !file.version || !latest.version || folder?.id !== workspace
            || !!checksumMismatch || (note && !validNote) || (changed && !(note && identical));
        driveEvent(conflict ? 'conflict' : changed ? 'version-accepted' : 'version-check', workspace, file, latest);
        if (conflict) {
            if (note && validNote && latest.id === file.id && workspace === folder?.id && latest.version) {
                throw new DriveContentConflict(`“${name}” changed in Google Drive. Your draft is still on this device.`);
            }
            throw new Error(conflictMessage);
        }
        const etag = response.headers.get('etag');
        const headers: Record<string, string> = {};
        if (etag?.startsWith('"') && etag.endsWith('"')) headers['If-Match'] = etag;
        // A content save must not undo an external rename.
        const boundary = `math-note-${uuidv4()}`;
        const body = `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n{}\r\n--${boundary}\r\nContent-Type: ${mimeType}; charset=UTF-8\r\n\r\n${contents}\r\n--${boundary}--`;
        const next = await (await driveFetch(`/upload/drive/v3/files/${encodeURIComponent(file.id)}?uploadType=multipart&fields=id,name,modifiedTime,version,sha256Checksum`, {
            method: 'PATCH', headers: { ...headers, 'Content-Type': `multipart/related; boundary=${boundary}` }, body
        })).json() as DriveFile;
        driveEvent('save-complete', workspace, file, next);
        return next;
    } catch (error) {
        if (error instanceof DriveRequestError && error.status === 412) {
            driveEvent('conflict', workspace, file, undefined, 412);
            if (mimeType === 'text/markdown') throw new DriveContentConflict('The note changed in Google Drive during upload. Your draft is still on this device.');
            throw new Error(conflictMessage);
        }
        if (!conflict) {
            driveEvent('failure', workspace, file, undefined, error instanceof DriveRequestError ? error.status : 0);
        }
        throw error;
    }
}

// A background read must never advance the save base of an editor that
// started typing while the response was in flight. Stage it until accepted.
export async function readDriveSnapshot(file: DriveFile, signal?: AbortSignal) {
    if (!file.version) throw new Error('Missing Drive revision.');
    const workspace = folder?.id;
    const path = `/drive/v3/files/${encodeURIComponent(file.id)}`;
    const get = (query: string) => driveFetch(path + query, { cache: 'no-store', signal }, !!signal);
    const text = await (await get('?alt=media')).text();
    const latest = await (await get('?fields=id,name,version,sha256Checksum,trashed,parents')).json() as
        DriveFile & { trashed?: boolean; parents?: string[] };
    if (!workspace || workspace !== folder?.id || latest.id !== file.id || !latest.version ||
        latest.trashed !== false || !latest.parents?.includes(workspace) || !/\.md$/i.test(latest.name) ||
        latest.version !== file.version) {
        throw new Error('The Drive file changed while loading. Try again.');
    }
    const { data, content } = parseFrontmatter(text);
    const id = metadataText(data.id, file.id);
    const fallback = latest.name.replace(/\.md$/i, '');
    const block: BlockData = {
        id, content, title: normalizeBlockTitle(metadataText(data.title, fallback)),
        label: normalizeBlockLabel(metadataText(data.label, fallback)), references: computeReferences(content),
        hasContent: !!content.trim(), revision: latest.version,
        _fileMeta: { driveFileId: file.id, version: latest.version, fileName: latest.name }
    };
    return { block, file: latest, text };
}

export async function previewDriveConflict(block: BlockData) {
    const id = block._fileMeta?.driveFileId;
    if (!id) throw new Error('Missing Drive identity.');
    const file = await (await driveFetch(`/drive/v3/files/${encodeURIComponent(id)}?fields=id,name,version`, { cache: 'no-store' })).json() as DriveFile;
    if (file.id !== id || !file.version) throw new Error('Cannot verify the Drive file.');
    const snapshot = await readDriveSnapshot(file);
    if (snapshot.block.id !== block.id) throw new Error('The note identity changed. Keep your local draft.');
    return snapshot;
}

export function acceptDriveSnapshot(snapshot: Awaited<ReturnType<typeof readDriveSnapshot>>) {
    const { file, block } = snapshot;
    const current = fileByBlockId.get(block.id);
    if (current && current.id !== file.id) throw new Error('Duplicate Drive note ID. Check the workspace.');
    fileByBlockId.set(block.id, file);
    driveEvent('refresh', folder?.id, current, file);
}

export function unchangedDriveNote(block: BlockData, file: DriveFile) {
    const previous = fileByBlockId.get(block.id);
    if (!previous || previous.id !== file.id || previous.version !== block.revision ||
        previous.name !== file.name) return false;
    // Metadata-only revisions do not warrant fetching the body. The save
    // preflight still validates identity, access and the original checksum.
    if (previous.sha256Checksum && file.sha256Checksum && /^[a-f0-9]{64}$/i.test(previous.sha256Checksum)) {
        return previous.sha256Checksum === file.sha256Checksum;
    }
    return file.version === block.revision;
}

export async function listDriveNotes(signal: AbortSignal) {
    if (!folder) return [];
    const files = await listFilesIn(folder.id, signal);
    return files.filter(file => file.mimeType !== FOLDER_MIME && /\.md$/i.test(file.name));
}

// Remounts can request the same body before the first read finishes.
// A new workspace or revision replaces the file object and gets a fresh read.
const pendingNoteLoads = new WeakMap<DriveFile, Promise<BlockData>>();

async function loadDriveNote(id: string, file: DriveFile): Promise<BlockData> {
    const latest = await (await driveFetch(`/drive/v3/files/${encodeURIComponent(file.id)}?fields=id,name,modifiedTime,version,sha256Checksum`)).json() as DriveFile;
    const { data, content } = parseFrontmatter(await readText(file.id));
    const current = fileByBlockId.get(id);
    if (latest.id !== file.id || current?.id !== file.id || (current !== file && current.version !== latest.version)) {
        throw new Error('Drive note changed while loading. Please reload.');
    }
    fileByBlockId.set(id, latest);
    driveEvent('load', folder?.id, file, latest);
    return { id, title: normalizeBlockTitle(metadataText(data.title, latest.name.replace(/\.md$/i, ''))), label: normalizeBlockLabel(metadataText(data.label, latest.name.replace(/\.md$/i, ''))), content, references: computeReferences(content), revision: latest.version, _fileMeta: { driveFileId: latest.id, version: latest.version, fileName: latest.name } };
}

export const googleDriveWorkspace = {
    get requiresSignIn() { return !accessToken; },
    async renewSession() { await authorize(); },
    get folderName() { return folder?.name || null; },
    get folderId() { return folder?.id || null; },
    async connect(beforeSwitch?: () => Promise<void>) {
        await authorize();
        const selected = await pickFolder();
        await beforeSwitch?.();
        folder = selected;
        driveEvent('connect', folder.id);
        fileByBlockId.clear();
        settingsFile = undefined;
        return selected;
    },
    async disconnect() {
        driveEvent('disconnect', folder?.id);
        if (accessToken) window.google?.accounts?.oauth2?.revoke(accessToken, () => undefined);
        accessToken = ''; folder = null; fileByBlockId.clear(); settingsFile = undefined;
    },
    async getAssetUrl(path: string): Promise<string> {
        const asset = await findAsset(path);
        if (!asset) throw new Error(`Image not found in Google Drive: ${path}`);
        const blob = await (await driveFetch(`/drive/v3/files/${encodeURIComponent(asset.id)}?alt=media`)).blob();
        return URL.createObjectURL(blob.type ? blob : new Blob([blob], { type: asset.mimeType || 'application/octet-stream' }));
    },
    async listAssets(): Promise<string[]> {
        const assetsId = await assetDirectory([], false);
        if (!assetsId) return [];
        const files: string[] = [];
        async function scan(parentId: string, prefix: string) {
            for (const file of await listFilesIn(parentId)) {
                const path = `${prefix}${file.name}`;
                if (file.mimeType === FOLDER_MIME) await scan(file.id, `${path}/`);
                else files.push(`assets/${path}`);
            }
        }
        await scan(assetsId, '');
        return files;
    },
    async saveAsset(file: File, filename: string, overwrite = false): Promise<string> {
        const path = `assets/${filename}`;
        await uploadAsset(file, path, overwrite);
        return path;
    },
    async assetVersion(path: string): Promise<string> {
        const asset = await findAsset(path);
        return asset ? `${asset.id}:${asset.version || asset.modifiedTime || ''}` : '';
    },
    async copyAsset(source: string, destination: string): Promise<void> {
        const asset = await findAsset(source);
        if (!asset) throw new Error('The source asset no longer exists.');
        if (await findAsset(destination)) throw new Error('An asset already exists at the destination.');
        const parts = assetSegments(destination);
        const parentId = await assetDirectory(parts.slice(0, -1), true);
        if (!parentId) throw new Error('Could not create the destination folder.');
        await driveFetch(`/drive/v3/files/${encodeURIComponent(asset.id)}/copy?fields=id,name,version`, {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ name: parts.at(-1), parents: [parentId] })
        });
    },
    async deleteAsset(path: string): Promise<void> {
        const asset = await findAsset(path);
        if (!asset) throw new Error('The source asset no longer exists.');
        await driveFetch(`/drive/v3/files/${encodeURIComponent(asset.id)}`, { method: 'DELETE' });
    },
    async loadBlocks(): Promise<BlockData[]> {
        const markdown = (await listFiles()).filter(file => file.mimeType !== FOLDER_MIME && file.name.toLowerCase().endsWith('.md'));
        const blocks = await Promise.all(markdown.map(async file => {
            const text = await readText(file.id);
            const { data, content } = parseFrontmatter(text);
            const id = metadataText(data.id, file.id);
            return { id, title: normalizeBlockTitle(metadataText(data.title, file.name.replace(/\.md$/i, ''))), label: normalizeBlockLabel(metadataText(data.label, file.name.replace(/\.md$/i, ''))), references: computeReferences(content), hasContent: content.trim().length > 0, revision: file.version, _fileMeta: { driveFileId: file.id, version: file.version, fileName: file.name } };
        }));
        const resolved = new Map<string, DriveFile>();
        for (const block of blocks) {
            const existing = resolved.get(block.id);
            if (existing) throw new Error(`Two Google Drive Markdown files use note ID "${block.id}": "${existing.name}" and "${block._fileMeta.fileName}". Give one file a different ID before opening this folder.`);
            resolved.set(block.id, markdown.find(file => file.id === block._fileMeta.driveFileId)!);
        }
        fileByBlockId.clear();
        for (const [id, file] of resolved) fileByBlockId.set(id, file);
        return blocks.sort((a, b) => a.title.localeCompare(b.title));
    },
    async loadBlock(id: string): Promise<BlockData | null> {
        const file = fileByBlockId.get(id); if (!file) return null;
        const pending = pendingNoteLoads.get(file);
        if (pending) return pending;
        const load = loadDriveNote(id, file);
        pendingNoteLoads.set(file, load);
        try {
            return await load;
        } finally {
            pendingNoteLoads.delete(file);
        }
    },
    async addBlock(data: Partial<BlockData>) {
        const block = { id: uuidv4(), title: normalizeBlockTitle(metadataText(data.title, 'New Block')), label: normalizeBlockLabel(metadataText(data.label, 'block')), content: data.content || '' };
        const file = await createTextFile(makeInitialBlockFilename(block.title, block.id), stringifyFrontmatter({ id: block.id, title: block.title, label: block.label }, block.content));
        fileByBlockId.set(block.id, file);
        driveEvent('create', folder?.id, file);
        return { ...block, references: computeReferences(block.content), revision: file.version, _fileMeta: { driveFileId: file.id, version: file.version, fileName: file.name } };
    },
    async restoreBlock(block: BlockData): Promise<BlockData> {
        if (typeof block.content !== 'string') throw new Error('Full note content is required to restore a deleted note');
        const existing = await this.loadBlocks();
        if (existing.some(candidate => candidate.id === block.id)) throw new Error(`Note ID "${block.id}" already exists`);
        if (existing.some(candidate => candidate.label === block.label)) throw new Error(`Label "${block.label}" already exists`);
        const file = await createTextFile(
            makeInitialBlockFilename(block.title, block.id),
            stringifyFrontmatter({ id: block.id, title: block.title, label: block.label }, block.content)
        );
        fileByBlockId.set(block.id, file);
        driveEvent('create', folder?.id, file);
        return {
            ...block,
            hasContent: block.content.trim().length > 0,
            references: computeReferences(block.content),
            revision: file.version, _fileMeta: { driveFileId: file.id, version: file.version, fileName: file.name }
        };
    },
    async updateBlock(block: BlockData) {
        const file = fileByBlockId.get(block.id); if (!file) throw new Error('Google Drive file not found; reload the workspace');
        if (!block.revision || block.revision !== file.version || (block._fileMeta?.driveFileId && block._fileMeta.driveFileId !== file.id)) {
            driveEvent('stale-revision', folder?.id, { id: file.id, version: block.revision }, file);
            throw new Error(`“${block.title}” has a newer saved version in this workspace. Your draft remains in the editor; reload before saving it.`);
        }
        const next = await updateTextFile(file, file.name, stringifyFrontmatter({ id: block.id, title: block.title, label: block.label }, block.content || ''));
        fileByBlockId.set(block.id, next);
        return { ...block, references: computeReferences(block.content || ''), revision: next.version, _fileMeta: { driveFileId: next.id, version: next.version, fileName: next.name } };
    },
    async deleteBlock(id: string, baseRevision?: string) {
        const file = fileByBlockId.get(id);
        if (!file) throw new Error('Google Drive file not found; reload the workspace');
        if (!baseRevision || baseRevision !== file.version) throw new Error('This note changed since it was loaded. Delete was cancelled.');
        const latest = await (await driveFetch(`/drive/v3/files/${encodeURIComponent(file.id)}?fields=id,version`)).json() as DriveFile;
        if (!latest.version || latest.version !== baseRevision) throw new Error('This note changed in Google Drive. Delete was cancelled.');
        // A trashed Drive file remains recoverable in Google Drive.
        await driveFetch(`/drive/v3/files/${encodeURIComponent(file.id)}?fields=id`, {
            method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ trashed: true })
        });
        fileByBlockId.delete(id);
    },
    async loadSettings<T>(fallback: T): Promise<T> {
        const file = await findSettingsFile();
        settingsFile = file;
        return file ? JSON.parse(await readText(file.id)) : fallback;
    },
    async saveSettings(settings: unknown) {
        const selectedFolderId = folder?.id;
        const task = settingsSaveChain.catch(() => undefined).then(async () => {
            if (!selectedFolderId || folder?.id !== selectedFolderId) throw new Error('Google Drive folder changed before preferences could be saved.');
            if (settingsFile === undefined) settingsFile = await findSettingsFile();
            const contents = JSON.stringify(settings, null, 2);
            if (settingsFile) {
                settingsFile = await updateTextFile(settingsFile, settingsFile.name, contents, 'application/json');
            } else {
                // A different device may have created preferences after this one loaded.
                if (await findSettingsFile()) throw new Error('Google Drive preferences were created elsewhere. Reload preferences before saving.');
                settingsFile = await createTextFile(SETTINGS_NAME, contents, 'application/json');
            }
        });
        settingsSaveChain = task.catch(() => undefined);
        return task;
    }
};
