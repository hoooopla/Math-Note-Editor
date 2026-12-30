import { BlockData } from './index';
import { v4 as uuidv4 } from 'uuid';
import { computeReferences, metadataText, parseFrontmatter, stringifyFrontmatter } from '../lib/block-metadata';
import { makeInitialBlockFilename, normalizeBlockLabel, normalizeBlockTitle, validateBlockLabel, validateBlockMetadata, validateBlockTitle } from '../lib/label-policy';
import { applySafeRelabelPlan, buildSafeRelabelPlan, relabelPlanSignatureInput, SafeRelabelPlan } from '../lib/safe-relabel';
import { googleDriveWorkspace } from '../lib/google-drive-workspace';
import { loadDriveSession, saveDriveSession } from '../lib/drive-session-storage';
import { decodedAssetPath, encodedAssetReference, validateAssetPath } from '../lib/asset-reference';
import { assetMoveRevisionInput, buildAssetMovePlan, replaceAssetImageReferences, AssetMovePlan } from '../lib/safe-asset-move';
import { imageSignatureMatches, validateImageFilename, validateImageUpload } from '../lib/image-upload-policy';
import { localFolderRecoveryId } from '../lib/local-folder-identity';

export { computeReferences, parseFrontmatter } from '../lib/block-metadata';

export interface EditorSettings {
    macros: Record<string, string>;
    customCommands: string[];
    textCommands: string[];
    searchShortcut?: string;
    insertImageShortcut?: string;
    editMetadataShortcut?: string;
    goToParentShortcut?: string;
    closeTabShortcut?: string;
    reopenClosedTabShortcut?: string;
    nextTabShortcut?: string;
    previousTabShortcut?: string;
    outlineDockWidth?: number;
    inlineBlockTitleColorWithContent?: string;
    inlineBlockTitleColorEmpty?: string;
    smartRelativeLinks?: boolean;
    inlineBlockTitleUnderlineOpacity?: number;
    inlineBlockIndentWidth?: number;
    standoutBlockTitleColorWithContent?: string;
    standoutBlockTitleColorEmpty?: string;
    standoutBlockIndentWidth?: number;
    standoutBlockTitlePaddingLeft?: number;
    standoutBlockTitlePaddingRight?: number;
    standoutBlockTitlePaddingTop?: number;
    standoutBlockTitlePaddingBottom?: number;
    standoutBlockContentPaddingLeft?: number;
    standoutBlockContentPaddingTop?: number;
    standoutBlockContentPaddingRight?: number;
    standoutBlockContentPaddingBottom?: number;
    standoutBlockBorderColor?: string;
    standoutBlockDividerColor?: string;
    standoutBlockBorderWidth?: number;
    standoutBlockDividerWidth?: number;
    standoutBlockTitleFontSizeBase?: number;
    standoutBlockTitleFontSizeStep?: number;
    standoutBlockTitleFontSizeMin?: number;
    standoutBlockBgLightenStep?: number;
    standoutBlockBgOpacityClosed?: number;
    standoutBlockBgOpacityClosedHover?: number;
    standoutBlockBgOpacityOpen?: number;
    standoutBlockBgOpacityOpenHover?: number;
    mathHighlightColor?: string;
    mathColors?: {
        command: string;
        brace: string;
        script: string;
        comment: string;
        delimiter: string;
        align: string;
        escaped: string;
    };
    mathBlockPaddingY?: number;
    emptySetStyle?: "standard" | "slanted";
    workspaceSession?: WorkspaceSession;
}

export interface WorkspaceSession {
    openTabs: string[];
    activeTab: string | null;
    lockedTabs?: string[];
}

export interface WorkspaceBackup {
    path: string;
    modifiedAt: number;
    size: number;
}

export function createDefaultEditorSettings(macros: Record<string, string> = {}): EditorSettings {
    return {
        macros: { ...macros },
        customCommands: [],
        textCommands: [],
        searchShortcut: "mod+k",
        insertImageShortcut: "mod+i",
        editMetadataShortcut: "f2",
        goToParentShortcut: "mod+shift+arrowup",
        closeTabShortcut: "mod+w",
        reopenClosedTabShortcut: "mod+shift+t",
        nextTabShortcut: "ctrl+tab",
        previousTabShortcut: "ctrl+shift+tab",
        outlineDockWidth: 800,
        inlineBlockTitleColorWithContent: "#a8b5c2",
        inlineBlockTitleColorEmpty: "#FF997D",
        smartRelativeLinks: false,
        inlineBlockTitleUnderlineOpacity: 100,
        inlineBlockIndentWidth: 16,
        standoutBlockTitleColorWithContent: "#a8b5c2",
        standoutBlockTitleColorEmpty: "#FF997D",
        standoutBlockIndentWidth: 0,
        standoutBlockTitlePaddingLeft: 10,
        standoutBlockTitlePaddingRight: 6,
        standoutBlockTitlePaddingTop: 5,
        standoutBlockTitlePaddingBottom: 5,
        standoutBlockContentPaddingLeft: 10,
        standoutBlockContentPaddingTop: 8,
        standoutBlockContentPaddingRight: 12,
        standoutBlockContentPaddingBottom: 12,
        standoutBlockBorderColor: "#ffffff",
        standoutBlockDividerColor: "#ffffff",
        standoutBlockBorderWidth: 1,
        standoutBlockDividerWidth: 1,
        standoutBlockTitleFontSizeBase: 24,
        standoutBlockTitleFontSizeStep: 2,
        standoutBlockTitleFontSizeMin: 18,
        standoutBlockBgLightenStep: 2,
        standoutBlockBgOpacityClosed: 30,
        standoutBlockBgOpacityClosedHover: 40,
        standoutBlockBgOpacityOpen: 80,
        standoutBlockBgOpacityOpenHover: 90,
        emptySetStyle: "standard",
        mathHighlightColor: "#d19a66",
        mathColors: { command: "#61afef", brace: "#e5c07b", script: "#c678dd", comment: "#8b949e", delimiter: "#98c379", align: "#e06c75", escaped: "#56b6c2" }
    };
}

export interface BackendApi {
    mode: "server" | "local" | "google" | "none" | "viewer";
    localFolderName: string | null;
    localFolderRecoveryId: string | null;
    init: () => Promise<boolean>;
    connectLocalFS: (beforeSwitch?: () => Promise<void>) => Promise<boolean>;
    connectGoogleDrive: (beforeSwitch?: () => Promise<void>) => Promise<{ id: string, name: string }>;
    disconnectGoogleDrive: () => Promise<void>;
    loadSettings: () => Promise<EditorSettings>;
    saveSettings: (settings: EditorSettings) => Promise<void>;
    saveWorkspaceSession: (session: WorkspaceSession) => Promise<void>;
    listBackups: () => Promise<WorkspaceBackup[]>;
    restoreBackup: (path: string) => Promise<void>;
    saveAsset: (file: File, filename: string, overwrite?: boolean) => Promise<string>;
    listAssets: () => Promise<string[]>;
    getAssetUrl: (path: string) => Promise<string>;
    previewAssetMove: (source: string, destination: string) => Promise<AssetMovePlan>;
    commitAssetMove: (plan: AssetMovePlan) => Promise<{ plan: AssetMovePlan; updatedBlocks: BlockData[]; previousBlocks?: BlockData[]; warning?: string }>;
    setViewerFiles: (files: readonly File[]) => void;
    loadBlocks: () => Promise<BlockData[]>;
    loadBlockContent: (id: string) => Promise<BlockData | null>;
    addBlock: (data: Partial<BlockData>) => Promise<BlockData>;
    restoreBlock: (block: BlockData) => Promise<BlockData>;
    updateBlock: (id: string, data: BlockData) => Promise<{ block: BlockData, updatedBlocks?: BlockData[] }>;
    repairDuplicateLabel: (id: string, newLabel: string) => Promise<BlockData>;
    undoDuplicateLabelRepair: (id: string, currentLabel: string, oldLabel: string) => Promise<BlockData>;
    previewRelabel: (oldPrefix: string, newPrefix: string) => Promise<SafeRelabelPlan>;
    commitRelabel: (plan: SafeRelabelPlan) => Promise<{ plan: SafeRelabelPlan, updatedBlocks: BlockData[], previousBlocks?: BlockData[] }>;
    deleteBlock: (id: string, baseRevision?: string) => Promise<void>;
}

function originalChangedBlocks(blocks: BlockData[], updated: BlockData[]) {
    const changedIds = new Set(updated.map(block => block.id));
    return blocks.filter(block => changedIds.has(block.id));
}

let dirHandle: FileSystemDirectoryHandle | null = null;
let connectedLocalRecoveryId: string | null = null;
let useServer = true;
let inflightKeepaliveBytes = 0;
const MAX_NOTE_KEEPALIVE_BYTES = 60 * 1024;
const viewerSources = new Map<string, File>();
const viewerAssets = new Map<string, File>();
const LOCAL_BACKUP_DIRECTORY = '.math-note-backups';

interface LocalBlockFile {
    handle: FileSystemFileHandle;
    directory: FileSystemDirectoryHandle;
    name: string;
    relativePath: string;
}

const replaceLocalFile = async (handle: FileSystemFileHandle, contents: string | Blob) => {
    const writable = await handle.createWritable();
    try {
        await writable.write(contents);
        await writable.close();
    } catch (error) {
        await writable.abort(error).catch(() => {});
        throw error;
    }
};

const localTextRevision = async (text: string) => {
    const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
    return Array.from(new Uint8Array(bytes), byte => byte.toString(16).padStart(2, '0')).join('');
};

const assertLocalRevision = async (handle: FileSystemFileHandle, expected: string) => {
    if (await localTextRevision(await (await handle.getFile()).text()) !== expected) {
        throw new Error('This note changed outside the app. Your draft is still in the editor; review the saved file before trying again.');
    }
};

const getLocalBackupHandle = async (relativePath: string) => {
    if (!dirHandle) throw new Error('No writable backend is connected');
    const pathParts = relativePath.replace(/\\/g, '/').split('/').filter(Boolean);
    const fileName = pathParts.pop();
    if (!fileName) throw new Error(`Invalid backup path: ${relativePath}`);
    let backupDirectory = await dirHandle.getDirectoryHandle(LOCAL_BACKUP_DIRECTORY, { create: true });
    for (const part of pathParts) {
        backupDirectory = await backupDirectory.getDirectoryHandle(part, { create: true });
    }
    let existed = true;
    let handle: FileSystemFileHandle;
    try {
        handle = await backupDirectory.getFileHandle(`${fileName}.bak`);
    } catch {
        existed = false;
        handle = await backupDirectory.getFileHandle(`${fileName}.bak`, { create: true });
    }
    return { handle, existed };
};

const backupLocalFile = async (file: LocalBlockFile) => {
    const backup = await getLocalBackupHandle(file.relativePath);
    await replaceLocalFile(backup.handle, await file.handle.getFile());
    await file.directory.removeEntry(`${file.name}.bak`).catch(() => {});
};

const writeLocalFile = async (file: LocalBlockFile, contents: string | Blob, createBackup = true, expectedRevision?: string) => {
    if (expectedRevision) await assertLocalRevision(file.handle, expectedRevision);
    if (createBackup) await backupLocalFile(file);
    if (expectedRevision) await assertLocalRevision(file.handle, expectedRevision);
    await replaceLocalFile(file.handle, contents);
};

const migrateLocalLegacyBackups = async (
    currentDirectory: FileSystemDirectoryHandle,
    currentPath = ''
): Promise<void> => {
    for await (const entry of currentDirectory.values()) {
        if (entry.kind === 'directory') {
            if (!currentPath && entry.name === LOCAL_BACKUP_DIRECTORY) continue;
            const nextPath = currentPath ? `${currentPath}/${entry.name}` : entry.name;
            await migrateLocalLegacyBackups(entry, nextPath);
            continue;
        }
        if (!entry.name.endsWith('.bak')) continue;
        const legacyRelativePath = currentPath ? `${currentPath}/${entry.name}` : entry.name;
        const originalRelativePath = legacyRelativePath.slice(0, -4);
        const backup = await getLocalBackupHandle(originalRelativePath);
        const sourceFile = await entry.getFile();
        const destinationIsNewer = backup.existed
            && (await backup.handle.getFile()).lastModified >= sourceFile.lastModified;
        if (!destinationIsNewer) await replaceLocalFile(backup.handle, sourceFile);
        await currentDirectory.removeEntry(entry.name);
    }
};

const localRevision = (blocks: BlockData[]) => {
    const text = JSON.stringify(blocks.map(block => [block.id, block.title, block.label, block.content || '']).sort());
    let hash = 2166136261;
    for (let index = 0; index < text.length; index++) hash = Math.imul(hash ^ text.charCodeAt(index), 16777619);
    return (hash >>> 0).toString(16);
};

const shortHash = (text: string) => {
    let hash = 2166136261;
    for (let index = 0; index < text.length; index++) hash = Math.imul(hash ^ text.charCodeAt(index), 16777619);
    return (hash >>> 0).toString(16);
};

const localAssetLocation = async (path: string, createDirectory = false) => {
    if (!dirHandle) throw new Error('No writable workspace is connected');
    const relative = path.replace(/^assets\//, '');
    const error = validateAssetPath(relative);
    if (error) throw new Error(error);
    const parts = relative.split('/');
    const root = await dirHandle.getDirectoryHandle('assets', { create: createDirectory });
    const directory = await getDirectoryForPath(root, parts.slice(0, -1), createDirectory);
    return { directory, name: parts.at(-1)! };
};

const assetContentVersion = async (file: File) => {
    const digest = await crypto.subtle.digest('SHA-256', await file.arrayBuffer());
    return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
};

const createClientAssetMovePlan = async (source: string, destination: string) => {
    const blocks = api.mode === 'google' ? await loadAllGoogleBlocks() : await loadAllLocalBlocks();
    const assets = (await api.listAssets()).map(path => path.startsWith('assets/') ? path : `assets/${path}`);
    let sourceVersion = '';
    if (api.mode === 'google') sourceVersion = await googleDriveWorkspace.assetVersion(source);
    else {
        try { const location = await localAssetLocation(source); sourceVersion = await assetContentVersion(await (await location.directory.getFileHandle(location.name)).getFile()); }
        catch (error) { if (!(error instanceof DOMException && error.name === 'NotFoundError')) throw error; }
    }
    const plan = buildAssetMovePlan(blocks, assets, source, destination, sourceVersion);
    plan.revision = shortHash(assetMoveRevisionInput(blocks, assets, plan));
    return { plan, blocks };
};

const loadAllLocalBlocks = async (): Promise<BlockData[]> => {
    if (!dirHandle) return [];
    const metadata = await api.loadBlocks();
    return (await Promise.all(metadata.map(block => api.loadBlockContent(block.id))))
        .filter((block): block is BlockData => !!block);
};

const loadAllGoogleBlocks = async (): Promise<BlockData[]> => {
    const metadata = await googleDriveWorkspace.loadBlocks();
    return (await Promise.all(metadata.map(block => googleDriveWorkspace.loadBlock(block.id))))
        .filter((block): block is BlockData => !!block);
};

const requireOk = async (response: Response, operation: string) => {
    if (response.ok) return;
    let detail = '';
    try {
        const body = await response.json();
        detail = body?.error ? `: ${body.error}` : '';
    } catch {
        // The status still provides a useful error if the response is not JSON.
    }
    throw new Error(`${operation} failed (${response.status})${detail}`);
};

const portableAssetPath = decodedAssetPath;

const getFileLocationByBlockId = async (
    id: string,
    currentHandle: FileSystemDirectoryHandle | null = dirHandle,
    currentPath = ''
): Promise<LocalBlockFile | null> => {
    if (!currentHandle) return null;
    try {
        for await (const entry of currentHandle.values()) {
            if (entry.kind === 'file' && entry.name.endsWith('.md')) {
                const file = await entry.getFile();
                const text = await file.text();
                const { data } = parseFrontmatter(text);
                // In recursive search, if we check by file name alone and there are duplicate names in diff folders, it might give the first.
                // It is better to rely on data.id first, or name replacing.
                if (metadataText(data.id, (currentPath ? currentPath + '/' : '') + entry.name.replace('.md', '')) === id) {
                    return {
                        handle: entry,
                        directory: currentHandle,
                        name: entry.name,
                        relativePath: currentPath ? `${currentPath}/${entry.name}` : entry.name
                    };
                }
            } else if (entry.kind === 'directory') {
                const nextPath = currentPath ? `${currentPath}/${entry.name}` : entry.name;
                const found = await getFileLocationByBlockId(id, entry, nextPath);
                if (found) return found;
            }
        }
    } catch(e) { }
    return null;
}

const getFileByBlockId = async (id: string) => (await getFileLocationByBlockId(id))?.handle || null;

const getDirectoryForPath = async (root: FileSystemDirectoryHandle, parts: string[], create = false) => {
    let current = root;
    for (const part of parts) current = await current.getDirectoryHandle(part, { create });
    return current;
};

export async function readNoteSource(block: BlockData): Promise<{ path: string; text: string; simulated?: boolean }> {
    if (api.mode === 'server') {
        const response = await fetch(`/api/blocks/${encodeURIComponent(block.id)}/source`, { cache: 'no-store' });
        if (response.ok) return response.json();
    } else if (api.mode === 'google') {
        const { previewDriveConflict } = await import('../lib/google-drive-workspace');
        const { file, text } = await previewDriveConflict(block);
        return { path: file.name, text };
    } else if (api.mode === 'viewer') {
        const path = block._fileMeta?.fileName;
        const file = viewerSources.get(path);
        if (file) return { path: path.replace(/^[^/]+\//, ''), text: await file.text() };
    } else if (api.mode === 'local') {
        const entry = await getFileLocationByBlockId(block.id);
        if (entry) {
            const text = await (await entry.handle.getFile()).text();
            if (metadataText(parseFrontmatter(text).data.id, entry.relativePath.replace(/\.md$/, '')) === block.id)
                return { path: entry.relativePath, text };
        }
    }
    throw new Error('Cannot verify this Markdown file. Refresh the note and try again.');
}

export const api: BackendApi = {
    mode: "none",
    get localFolderName() { return dirHandle?.name || null; },
    get localFolderRecoveryId() { return connectedLocalRecoveryId; },
    init: async () => {
        try {
            const res = await fetch('/api/blocks?metaOnly=true');
            if (res.ok) {
                useServer = true;
                api.mode = "server";
                return true;
            }
        } catch (e) {
            console.log("Server API not available, falling back to local FS mode");
        }
        useServer = false;
        api.mode = "none"; // requires user gesture to connect
        return false;
    },
    connectLocalFS: async (beforeSwitch) => {
        if (typeof window.showDirectoryPicker !== 'function') {
            throw new Error('This browser cannot open a writable local folder. Use a supported browser or View Folder (Read-Only).');
        }
        try {
            const selected = await window.showDirectoryPicker({ mode: 'readwrite' });
            await beforeSwitch?.();
            await migrateLocalLegacyBackups(selected).catch(error => console.warn('Could not migrate legacy backups', error));
            const recoveryId = await localFolderRecoveryId(selected);
            if (api.mode === 'google') await googleDriveWorkspace.disconnect();
            dirHandle = selected;
            connectedLocalRecoveryId = recoveryId;
            useServer = false;
            api.mode = "local";
            return true;
        } catch (e) {
            if (e instanceof DOMException && e.name === 'AbortError') return false;
            throw e;
        }
    },
    connectGoogleDrive: async (beforeSwitch) => {
        const selected = await googleDriveWorkspace.connect(beforeSwitch);
        useServer = false;
        api.mode = 'google';
        return selected;
    },
    disconnectGoogleDrive: async () => {
        await googleDriveWorkspace.disconnect();
        api.mode = 'none';
    },
    loadSettings: async () => {
        const defaultSettings = createDefaultEditorSettings();
        if (useServer) {
            const res = await fetch('/api/settings');
            await requireOk(res, 'Loading settings');
            return await res.json();
        }
        if (api.mode === 'google') {
            const remote = await googleDriveWorkspace.loadSettings(defaultSettings);
            const folderId = googleDriveWorkspace.folderId;
            if (!folderId) throw new Error('No Google Drive folder is connected');
            return { ...remote, workspaceSession: loadDriveSession(folderId, remote.workspaceSession) || undefined };
        }
        if (api.mode === "local" && dirHandle) {
            try {
                const settingDirHandle = await dirHandle.getDirectoryHandle('setting');
                const fileHandle = await settingDirHandle.getFileHandle('settings.json');
                const file = await fileHandle.getFile();
                return JSON.parse(await file.text());
            } catch(e) {
                return defaultSettings;
            }
        }
        return defaultSettings;
    },
    saveSettings: async (settings) => {
        if (useServer) {
            const res = await fetch('/api/settings', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(settings),
            });
            await requireOk(res, 'Saving settings');
        } else if (api.mode === 'google') {
            const { workspaceSession: _deviceSession, ...preferences } = settings;
            await googleDriveWorkspace.saveSettings(preferences);
        } else if (api.mode === "local" && dirHandle) {
            const settingDirHandle = await dirHandle.getDirectoryHandle('setting', { create: true });
            let existed = true;
            let fileHandle: FileSystemFileHandle;
            try {
                fileHandle = await settingDirHandle.getFileHandle('settings.json');
            } catch {
                existed = false;
                fileHandle = await settingDirHandle.getFileHandle('settings.json', { create: true });
            }
            const file: LocalBlockFile = {
                handle: fileHandle,
                directory: settingDirHandle,
                name: 'settings.json',
                relativePath: 'setting/settings.json'
            };
            await writeLocalFile(file, JSON.stringify(settings, null, 2), existed);
        }
    },
    saveWorkspaceSession: async (session) => {
        if (useServer) {
            const res = await fetch('/api/workspace/session', {
                method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(session)
            });
            await requireOk(res, 'Saving workspace session');
        } else if (api.mode === 'google') {
            const folderId = googleDriveWorkspace.folderId;
            if (!folderId) throw new Error('No Google Drive folder is connected');
            saveDriveSession(folderId, session);
        } else if (api.mode === 'local' && dirHandle) {
            const current = await api.loadSettings();
            await api.saveSettings({ ...current, workspaceSession: session });
        }
    },
    listBackups: async () => {
        if (useServer) {
            const res = await fetch('/api/backups');
            await requireOk(res, 'Listing backups');
            return await res.json();
        }
        if (api.mode !== 'local' || !dirHandle) return [];
        const results: WorkspaceBackup[] = [];
        try {
            const root = await dirHandle.getDirectoryHandle(LOCAL_BACKUP_DIRECTORY);
            const scan = async (directory: FileSystemDirectoryHandle, prefix = ''): Promise<void> => {
                for await (const entry of directory.values()) {
                    const relative = prefix ? `${prefix}/${entry.name}` : entry.name;
                    if (entry.kind === 'directory') await scan(entry, relative);
                    else if (entry.name.endsWith('.bak')) {
                        const file = await entry.getFile();
                        results.push({ path: relative.slice(0, -4), modifiedAt: file.lastModified, size: file.size });
                    }
                }
            };
            await scan(root);
        } catch { return []; }
        return results.sort((a, b) => b.modifiedAt - a.modifiedAt);
    },
    restoreBackup: async (relativePath) => {
        if (useServer) {
            const res = await fetch('/api/backups/restore', {
                method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ path: relativePath })
            });
            await requireOk(res, 'Restoring backup');
            return;
        }
        if (api.mode !== 'local' || !dirHandle) throw new Error('No writable workspace is connected');
        const parts = relativePath.replace(/\\/g, '/').split('/').filter(Boolean);
        if (!parts.length || parts.some(part => part === '..' || part === '.')) throw new Error('Invalid backup path');
        const name = parts.pop()!;
        const backupRoot = await dirHandle.getDirectoryHandle(LOCAL_BACKUP_DIRECTORY);
        const backupDirectory = await getDirectoryForPath(backupRoot, parts);
        const backupHandle = await backupDirectory.getFileHandle(`${name}.bak`);
        const backupContents = await backupHandle.getFile();
        const targetDirectory = await getDirectoryForPath(dirHandle, parts, true);
        let targetHandle: FileSystemFileHandle;
        let currentContents: File | null = null;
        try {
            targetHandle = await targetDirectory.getFileHandle(name);
            currentContents = await targetHandle.getFile();
        } catch {
            targetHandle = await targetDirectory.getFileHandle(name, { create: true });
        }
        await replaceLocalFile(targetHandle, backupContents);
        if (currentContents) await replaceLocalFile(backupHandle, currentContents);
    },
    saveAsset: async (file, filename, overwrite = false) => {
        const pathError = validateAssetPath(filename);
        if (pathError) throw new Error(pathError);
        const fileError = validateImageUpload(file, api.mode);
        if (fileError) throw new Error(fileError);
        const nameError = validateImageFilename(filename, file.type);
        if (nameError) throw new Error(nameError);
        if (!imageSignatureMatches(new Uint8Array(await file.slice(0, 64).arrayBuffer()), file.type)) {
            throw new Error('The selected file does not match its image format.');
        }
        if (api.mode === 'google') return googleDriveWorkspace.saveAsset(file, filename, overwrite);
        if (useServer) {
            const base64: string = await new Promise((resolve, reject) => {
                const reader = new FileReader();
                reader.onload = () => resolve(reader.result as string);
                reader.onerror = reject;
                reader.readAsDataURL(file);
            });
            const res = await fetch('/api/assets', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ filePath: 'assets/' + filename, content: base64, overwrite }),
            });
            await requireOk(res, 'Saving asset');
            const json = await res.json();
            if (!json.url) throw new Error('Saving asset failed: server returned no URL');
            return json.url;
        } else if (api.mode === "local" && dirHandle) {
            const assetsDir = await dirHandle.getDirectoryHandle('assets', { create: true });
            const pathParts = filename.split('/');
            let currentDir = assetsDir;
            for (let i = 0; i < pathParts.length - 1; i++) {
                currentDir = await currentDir.getDirectoryHandle(pathParts[i], { create: true });
            }
            const assetName = pathParts[pathParts.length - 1];
            let existed = true;
            let fileHandle: FileSystemFileHandle;
            try {
                fileHandle = await currentDir.getFileHandle(assetName);
            } catch {
                existed = false;
                fileHandle = await currentDir.getFileHandle(assetName, { create: true });
            }
            if (existed && !overwrite) throw new Error('An image with this name already exists. Choose Replace or rename it.');
            await writeLocalFile({
                handle: fileHandle,
                directory: currentDir,
                name: assetName,
                relativePath: `assets/${filename}`
            }, file, existed);
            return 'assets/' + filename; 
        }
        throw new Error('Connect a writable workspace before saving an image.');
    },
    listAssets: async () => {
        if (api.mode === 'google') return googleDriveWorkspace.listAssets();
        if (useServer) {
            const res = await fetch('/api/assets-list');
            await requireOk(res, 'Listing assets');
            return await res.json();
        }
        if (api.mode === "local" && dirHandle) {
            const files: string[] = [];
            let assetsDir: FileSystemDirectoryHandle;
            try {
                assetsDir = await dirHandle.getDirectoryHandle('assets', { create: false });
            } catch (error) {
                if (error instanceof DOMException && error.name === 'NotFoundError') return [];
                throw error;
            }
            async function scanDir(handle: FileSystemDirectoryHandle, currentPath = '') {
                for await (const entry of handle.values()) {
                    if (entry.kind === 'file') {
                        files.push(currentPath ? `${currentPath}/${entry.name}` : entry.name);
                    } else if (entry.kind === 'directory') {
                        await scanDir(entry, currentPath ? `${currentPath}/${entry.name}` : entry.name);
                    }
                }
            }
            await scanDir(assetsDir);
            return files;
        }
        if (api.mode === "viewer") return Array.from(viewerAssets.keys());
        return [];
    },
    setViewerFiles: (files) => {
        useServer = false;
        viewerAssets.clear();
        viewerSources.clear();
        for (const file of Array.from(files)) {
            const relativePath = file.webkitRelativePath.replace(/\\/g, '/');
            if (file.name.endsWith('.md')) viewerSources.set(relativePath || file.name, file);
            const assetsMarker = relativePath.indexOf('/assets/');
            const assetPath = relativePath.startsWith('assets/')
                ? relativePath
                : assetsMarker >= 0
                    ? `assets/${relativePath.slice(assetsMarker + '/assets/'.length)}`
                    : null;
            if (assetPath) viewerAssets.set(assetPath, file);
        }
    },
    getAssetUrl: async (path) => {
        if (/^(?:https?:|data:|blob:)/.test(path)) return path;
        const assetPath = portableAssetPath(path);
        if (api.mode === 'google' && assetPath) return googleDriveWorkspace.getAssetUrl(assetPath);
        if (useServer) {
            if (assetPath) return `/api/${encodedAssetReference(assetPath)}`;
            return path; // fallback
        }
        if (api.mode === "local" && dirHandle) {
            if (assetPath) {
                try {
                    const assetsDir = await dirHandle.getDirectoryHandle('assets', { create: false });
                    const pathParts = assetPath.replace('assets/', '').split('/');
                    let currentDir = assetsDir;
                    for (let i = 0; i < pathParts.length - 1; i++) {
                        currentDir = await currentDir.getDirectoryHandle(pathParts[i], { create: false });
                    }
                    const fileHandle = await currentDir.getFileHandle(pathParts[pathParts.length - 1], { create: false });
                    const file = await fileHandle.getFile();
                    return URL.createObjectURL(file);
                } catch (e) {
                    return path;
                }
            }
        }
        if (api.mode === "viewer" && assetPath) {
            const file = viewerAssets.get(assetPath);
            if (file) return URL.createObjectURL(file);
        }
        return path;
    },
    previewAssetMove: async (source, destination) => {
        if (api.mode === 'viewer' || api.mode === 'none') throw new Error('Connect a writable workspace to manage assets.');
        if (useServer) {
            const res = await fetch('/api/assets/move/preview', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ source, destination }) });
            await requireOk(res, 'Previewing asset move');
            return await res.json();
        }
        return (await createClientAssetMovePlan(source, destination)).plan;
    },
    commitAssetMove: async (preview) => {
        if (api.mode === 'viewer' || api.mode === 'none') throw new Error('Connect a writable workspace to manage assets.');
        if (useServer) {
            const res = await fetch('/api/assets/move/commit', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(preview) });
            await requireOk(res, 'Moving asset');
            return await res.json();
        }
        const { plan, blocks } = await createClientAssetMovePlan(preview.source, preview.destination);
        if (plan.conflicts.length) throw new Error(plan.conflicts.join(' '));
        if (plan.revision !== preview.revision) throw new Error('The workspace or image changed. Review the move again.');
        if (api.mode === 'google') await googleDriveWorkspace.copyAsset(plan.source, plan.destination);
        else {
            const source = await localAssetLocation(plan.source);
            const destination = await localAssetLocation(plan.destination, true);
            const sourceFile = await (await source.directory.getFileHandle(source.name)).getFile();
            try { await destination.directory.getFileHandle(destination.name); throw new Error('An asset appeared at the destination. Review the move again.'); }
            catch (error) { if (!(error instanceof DOMException && error.name === 'NotFoundError')) throw error; }
            const destinationHandle = await destination.directory.getFileHandle(destination.name, { create: true });
            await replaceLocalFile(destinationHandle, sourceFile);
        }
        const updatedBlocks = blocks.flatMap(block => {
            const result = replaceAssetImageReferences(block.content || '', plan.source, plan.destination);
            return result.references.length ? [{ ...block, content: result.content, references: computeReferences(result.content), hasContent: result.content.trim().length > 0 }] : [];
        });
        if (api.mode === 'google') {
            const written: BlockData[] = [];
            try {
                for (const block of updatedBlocks) written.push(await googleDriveWorkspace.updateBlock(block));
            } catch (error) {
                const rollbackErrors: string[] = [];
                for (const block of written) {
                    const original = blocks.find(candidate => candidate.id === block.id);
                    if (original) {
                        try { await googleDriveWorkspace.updateBlock({ ...original, revision: block.revision }); }
                        catch (rollbackError) { rollbackErrors.push(`${original.title}: ${String(rollbackError)}`); }
                    }
                }
                throw new Error(`Could not update every note. The original and copied image remain available. ${String(error)}${rollbackErrors.length ? ` Rollback also failed for ${rollbackErrors.join('; ')}. Review those notes in Drive.` : ''}`);
            }
            let warning: string | undefined;
            try { await googleDriveWorkspace.deleteAsset(plan.source); }
            catch { warning = 'The notes now use the new image, but the original could not be removed. Both copies remain; remove the old one after checking the workspace.'; }
            return { plan, updatedBlocks: written, previousBlocks: originalChangedBlocks(blocks, written), warning };
        }
        const prepared = await Promise.all(updatedBlocks.map(async block => {
            const file = await getFileLocationByBlockId(block.id);
            if (!file) throw new Error(`Could not find the file for “${block.title}”.`);
            const original = await (await file.handle.getFile()).text();
            if (!block.revision || await localTextRevision(original) !== block.revision) {
                throw new Error(`“${block.title}” changed outside the app. Review the image move again.`);
            }
            return { block, file, original };
        }));
        const written: typeof prepared = [];
        try {
            for (const item of prepared) {
                const contents = stringifyFrontmatter({ id: item.block.id, title: item.block.title, label: item.block.label }, item.block.content || '');
                await writeLocalFile(item.file, contents, true, await localTextRevision(item.original));
                item.block.revision = await localTextRevision(contents);
                written.push(item);
            }
        } catch (error) {
            const rollbackErrors: string[] = [];
            for (const item of written) {
                try { await assertLocalRevision(item.file.handle, item.block.revision!); await replaceLocalFile(item.file.handle, item.original); }
                catch (rollbackError) { rollbackErrors.push(`${item.block.title}: ${String(rollbackError)}`); }
            }
            throw new Error(`Could not update every note. The original and copied image remain available. ${String(error)}${rollbackErrors.length ? ` Rollback could not safely restore ${rollbackErrors.join('; ')}; review those notes.` : ''}`);
        }
        const source = await localAssetLocation(plan.source);
        const handle = await source.directory.getFileHandle(source.name);
        let warning: string | undefined;
        try {
            await backupLocalFile({ handle, directory: source.directory, name: source.name, relativePath: plan.source });
            await source.directory.removeEntry(source.name);
        } catch { warning = 'The notes now use the new image, but the original could not be removed. Both copies remain; remove the old one after checking the workspace.'; }
        return { plan, updatedBlocks, previousBlocks: originalChangedBlocks(blocks, updatedBlocks), warning };
    },
    loadBlocks: async () => {
        if (useServer) {
            const res = await fetch('/api/blocks?metaOnly=true');
            await requireOk(res, 'Loading blocks');
            return await res.json();
        }
        if (api.mode === 'google') return googleDriveWorkspace.loadBlocks();
        if (api.mode === "local" && dirHandle) {
            const blocksMap = new Map<string, BlockData>();
            
            async function scanDir(handle: FileSystemDirectoryHandle, currentPath = '') {
                for await (const entry of handle.values()) {
                    if (entry.kind === 'file' && entry.name.endsWith('.md')) {
                        const file = await entry.getFile();
                        const text = await file.text();
                        const { data, content } = parseFrontmatter(text);
                        // Store the relative path instead of just the name in the map, or use data.id
                        const fileId = currentPath ? `${currentPath}/${entry.name}`.replace('.md', '') : entry.name.replace('.md', '');
                        const id = metadataText(data.id, fileId);
                        const fileName = currentPath ? `${currentPath}/${entry.name}` : entry.name;
                        if (blocksMap.has(id)) throw new Error(`Two Markdown files use note ID "${id}": "${blocksMap.get(id)?._fileMeta?.fileName}" and "${fileName}". Give one file a different ID before opening this folder.`);
                        blocksMap.set(id, {
                            id,
                            title: normalizeBlockTitle(metadataText(data.title)),
                            label: normalizeBlockLabel(metadataText(data.label)),
                            references: computeReferences(content),
                            hasContent: content.trim().length > 0,
                            revision: await localTextRevision(text),
                            _fileMeta: { fileName }
                        });
                    } else if (entry.kind === 'directory') {
                        const newPath = currentPath ? `${currentPath}/${entry.name}` : entry.name;
                        await scanDir(entry, newPath);
                    }
                }
            }
            
            await scanDir(dirHandle);

            const blocks = Array.from(blocksMap.values());
            blocks.sort((a,b) => a.title.localeCompare(b.title));
            return blocks;
        }
        return [];
    },
    loadBlockContent: async (id) => {
        if (useServer) {
            const res = await fetch(`/api/blocks/${encodeURIComponent(id)}`);
            if (res.status === 404) return null;
            await requireOk(res, 'Loading block');
            return await res.json();
        }
        if (api.mode === 'google') return googleDriveWorkspace.loadBlock(id);
        if (api.mode === "local" && dirHandle) {
            const entry = await getFileByBlockId(id);
            if (entry) {
                const file = await entry.getFile();
                const text = await file.text();
                const { data, content } = parseFrontmatter(text);
                return {
                    id: metadataText(data.id, id),
                    title: normalizeBlockTitle(metadataText(data.title)),
                    label: normalizeBlockLabel(metadataText(data.label)),
                    content,
                    revision: await localTextRevision(text)
                };
            }
        }
        return null;
    },
    addBlock: async (data) => {
        if (useServer) {
            const res = await fetch('/api/blocks', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(data)
            });
            await requireOk(res, 'Creating block');
            return await res.json();
        }
        if (api.mode === 'google') {
            const title = normalizeBlockTitle(metadataText(data.title, 'New Block'));
            const label = normalizeBlockLabel(metadataText(data.label, 'block'));
            const metadataError = validateBlockMetadata(title, label);
            if (metadataError) throw new Error(metadataError);
            return googleDriveWorkspace.addBlock({ ...data, title, label });
        }
        if (api.mode === "local" && dirHandle) {
            const id = uuidv4();
            const title = normalizeBlockTitle(metadataText(data.title, "New Block"));
            const label = normalizeBlockLabel(metadataText(data.label, "block"));
            const metadataError = validateBlockMetadata(title, label);
            if (metadataError) throw new Error(metadataError);
            const block = { id, title, label, content: data.content || "", references: computeReferences(data.content || "") };

            const baseFilename = makeInitialBlockFilename(block.title, block.id);
            let newFilename = baseFilename;
            let counter = 1;
            while(true) {
                try {
                    await dirHandle.getFileHandle(newFilename);
                    newFilename = baseFilename.replace(/\.md$/, `-${counter}.md`);
                    counter++;
                } catch(e) {
                    break;
                }
            }

            const fileHandle = await dirHandle.getFileHandle(newFilename, { create: true });
            const contents = stringifyFrontmatter({ id: block.id, title: block.title, label: block.label }, block.content);
            await replaceLocalFile(fileHandle, contents);
            return { ...block, revision: await localTextRevision(contents) };
        }
        throw new Error(api.mode === 'viewer' ? 'Read-only viewer cannot create blocks' : 'No writable backend is connected');
    },
    restoreBlock: async (block) => {
        const id = block.id;
        const title = normalizeBlockTitle(metadataText(block.title));
        const label = normalizeBlockLabel(metadataText(block.label));
        const content = block.content;
        const metadataError = validateBlockMetadata(title, label);
        if (typeof id !== 'string' || !id || id.length > 256) throw new Error('A valid note ID is required');
        if (metadataError) throw new Error(metadataError);
        if (typeof content !== 'string') throw new Error('Full note content is required to restore a deleted note');
        const restored = { id, title, label, content, hasContent: content.trim().length > 0, references: computeReferences(content) };
        if (useServer) {
            const res = await fetch('/api/blocks/restore', {
                method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(restored)
            });
            await requireOk(res, 'Restoring block');
            return await res.json();
        }
        if (api.mode === 'google') return googleDriveWorkspace.restoreBlock(restored);
        if (api.mode === 'local' && dirHandle) {
            const existing = await api.loadBlocks();
            if (existing.some(candidate => candidate.id === id)) throw new Error(`Note ID "${id}" already exists`);
            if (existing.some(candidate => candidate.label === label)) throw new Error(`Label "${label}" already exists`);
            const filename = makeInitialBlockFilename(title, id);
            let fileHandle: FileSystemFileHandle;
            try {
                fileHandle = await dirHandle.getFileHandle(filename);
                throw new Error(`A file named "${filename}" already exists`);
            } catch (error) {
                if (!(error instanceof DOMException && error.name === 'NotFoundError')) throw error;
            }
            fileHandle = await dirHandle.getFileHandle(filename, { create: true });
            const contents = stringifyFrontmatter({ id, title, label }, content);
            try {
                await replaceLocalFile(fileHandle, contents);
            } catch (error) {
                await dirHandle.removeEntry(filename).catch(() => {});
                throw error;
            }
            return { ...restored, revision: await localTextRevision(contents) };
        }
        throw new Error(api.mode === 'viewer' ? 'Read-only viewer cannot restore blocks' : 'No writable backend is connected');
    },
    updateBlock: async (id, block) => {
        const normalizedBlock = {
            ...block,
            title: normalizeBlockTitle(metadataText(block.title)),
            label: normalizeBlockLabel(metadataText(block.label))
        };
        const metadataError = validateBlockTitle(normalizedBlock.title) || validateBlockLabel(normalizedBlock.label);
        if (metadataError) throw new Error(metadataError);
        block = normalizedBlock;
        if (useServer) {
            const body = JSON.stringify({ ...block, baseRevision: block.revision });
            const bodyBytes = new Blob([body]).size;
            // The Fetch limit applies to the total size of *in-flight* keepalive
            // bodies, not each request independently. Large or concurrent saves
            // use normal fetch; small saves retain page-exit protection.
            const keepalive = inflightKeepaliveBytes + bodyBytes <= MAX_NOTE_KEEPALIVE_BYTES;
            if (keepalive) inflightKeepaliveBytes += bodyBytes;
            try {
                const res = await fetch(`/api/blocks/${encodeURIComponent(id)}`, {
                    method: 'PUT',
                    headers: { 'Content-Type': 'application/json' },
                    body,
                    keepalive
                });
                await requireOk(res, 'Saving block');
                return await res.json();
            } finally {
                if (keepalive) inflightKeepaliveBytes -= bodyBytes;
            }
        }
        if (api.mode === 'google') {
            const updated = await googleDriveWorkspace.updateBlock(block);
            return { block: updated };
        }
        if (api.mode === "local" && dirHandle) {
            const location = await getFileLocationByBlockId(id);
            if (location) {
                if (!block.revision) throw new Error('Reload this note before saving; its base revision is missing.');
                const contents = stringifyFrontmatter({ id: block.id, title: block.title, label: block.label }, block.content || "");
                await writeLocalFile(location, contents, true, block.revision);
                
                // Client-side cascades (simplified for FS mode)
                block.references = computeReferences(block.content || "");
                block.revision = await localTextRevision(contents);
                return { block };
            }
        }
        if (api.mode === 'viewer') throw new Error('Read-only viewer cannot update blocks');
        throw new Error('No writable backend is connected');
    },
    repairDuplicateLabel: async (id, newLabel) => {
        newLabel = normalizeBlockLabel(metadataText(newLabel));
        const labelError = validateBlockLabel(newLabel);
        if (labelError) throw new Error(labelError);
        if (useServer) {
            const res = await fetch(`/api/workspace/duplicate-labels/${encodeURIComponent(id)}/resolve`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ newLabel })
            });
            await requireOk(res, 'Resolving duplicate label');
            return await res.json();
        }
        if ((api.mode === 'local' && dirHandle) || api.mode === 'google') {
            const blocks = api.mode === 'google' ? await loadAllGoogleBlocks() : await loadAllLocalBlocks();
            const current = blocks.find(block => block.id === id);
            if (!current) throw new Error('Block not found');
            const duplicateCount = blocks.filter(block => normalizeBlockLabel(block.label) === current.label).length;
            if (duplicateCount < 2) throw new Error(`Label "${current.label}" is no longer duplicated`);
            if (blocks.some(block => block.id !== id && normalizeBlockLabel(block.label) === newLabel)) {
                throw new Error(`Label "${newLabel}" already exists`);
            }
            const result = await api.updateBlock(id, { ...current, label: newLabel });
            return result.block;
        }
        throw new Error(api.mode === 'viewer' ? 'Read-only viewer cannot repair labels' : 'No writable backend is connected');
    },
    undoDuplicateLabelRepair: async (id, currentLabel, oldLabel) => {
        if (useServer) {
            const res = await fetch(`/api/workspace/duplicate-labels/${encodeURIComponent(id)}/undo-resolve`, {
                method: 'POST', headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ currentLabel, oldLabel })
            });
            await requireOk(res, 'Undoing duplicate label repair');
            return await res.json();
        }
        if ((api.mode === 'local' && dirHandle) || api.mode === 'google') {
            const blocks = api.mode === 'google' ? await loadAllGoogleBlocks() : await loadAllLocalBlocks();
            const current = blocks.find(block => block.id === id);
            if (!current || current.label !== currentLabel || !blocks.some(block => block.id !== id && block.label === oldLabel)) {
                throw new Error('The duplicate label repair changed since it was recorded.');
            }
            return (await api.updateBlock(id, { ...current, label: oldLabel })).block;
        }
        throw new Error('No writable backend is connected');
    },
    previewRelabel: async (oldPrefix, newPrefix) => {
        if (useServer) {
            const res = await fetch('/api/relabel/preview', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ oldPrefix, newPrefix })
            });
            await requireOk(res, 'Previewing tree transformation');
            return await res.json();
        }
        if ((api.mode === 'local' && dirHandle) || api.mode === 'google') {
            const blocks = api.mode === 'google' ? await loadAllGoogleBlocks() : await loadAllLocalBlocks();
            const plan = buildSafeRelabelPlan(blocks, oldPrefix, newPrefix);
            plan.revision = localRevision(blocks);
            plan.signature = shortHash(relabelPlanSignatureInput(plan));
            const fileNames = new Map<string, string>();
            for (const id of new Set([
                ...plan.blockChanges.map(change => change.id),
                ...plan.referenceImpacts.map(impact => impact.blockId)
            ])) {
                if (api.mode === 'google') {
                    const block = blocks.find(item => item.id === id);
                    if (block?._fileMeta?.fileName) fileNames.set(id, block._fileMeta.fileName);
                } else {
                    const location = await getFileLocationByBlockId(id);
                    if (location) fileNames.set(id, location.relativePath);
                }
            }
            for (const change of plan.blockChanges) change.fileName = fileNames.get(change.id);
            for (const impact of plan.referenceImpacts) impact.fileName = fileNames.get(impact.blockId);
            return plan;
        }
        throw new Error(api.mode === 'viewer' ? 'Read-only viewer cannot relabel blocks' : 'No writable backend is connected');
    },
    commitRelabel: async (preview) => {
        if (useServer) {
            const res = await fetch('/api/relabel/commit', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ oldPrefix: preview.oldPrefix, newPrefix: preview.newPrefix, revision: preview.revision, signature: preview.signature, historyRestore: preview.historyRestore })
            });
            await requireOk(res, 'Applying tree transformation');
            return await res.json();
        }
        if ((api.mode === 'local' && dirHandle) || api.mode === 'google') {
            const blocks = api.mode === 'google' ? await loadAllGoogleBlocks() : await loadAllLocalBlocks();
            const current = buildSafeRelabelPlan(blocks, preview.oldPrefix, preview.newPrefix);
            current.revision = localRevision(blocks);
            current.signature = shortHash(relabelPlanSignatureInput(current));
            if (current.revision !== preview.revision && current.signature !== preview.signature) {
                throw new Error('The workspace changed after this preview. Review it again before confirming.');
            }
            if (current.conflicts.length) throw new Error(current.conflicts.join(' '));
            current.historyRestore = preview.historyRestore;
            const planned = applySafeRelabelPlan(blocks, current);
            if (api.mode === 'google') {
                const updatedBlocks: BlockData[] = [];
                try {
                    for (let index = 0; index < blocks.length; index++) {
                        const before = blocks[index];
                        const after = planned[index];
                        if (before.title === after.title && before.label === after.label && before.content === after.content) continue;
                        updatedBlocks.push(await googleDriveWorkspace.updateBlock({
                            ...before,
                            title: after.title,
                            label: after.label,
                            content: after.content,
                            references: computeReferences(after.content || ''),
                            hasContent: (after.content || '').trim().length > 0
                        }));
                    }
                } catch (error) {
                    const rollbackErrors: string[] = [];
                    for (const updated of [...updatedBlocks].reverse()) {
                        const original = blocks.find(candidate => candidate.id === updated.id);
                        if (!original) continue;
                        try { await googleDriveWorkspace.updateBlock({ ...original, revision: updated.revision }); }
                        catch (rollbackError) { rollbackErrors.push(`${original.title}: ${String(rollbackError)}`); }
                    }
                    throw new Error(`Rename stopped before every note was updated. ${String(error)}${rollbackErrors.length ? ` Rollback also failed for ${rollbackErrors.join('; ')}. Review those notes in Drive.` : ''}`);
                }
                return { plan: current, updatedBlocks, previousBlocks: originalChangedBlocks(blocks, updatedBlocks) };
            }
            const updatedBlocks: BlockData[] = [];
            const prepared: Array<{ file: LocalBlockFile, original: string, updated: BlockData }> = [];
            for (let index = 0; index < blocks.length; index++) {
                const before = blocks[index];
                const after = planned[index];
                if (before.title === after.title && before.label === after.label && before.content === after.content) continue;
                const file = await getFileLocationByBlockId(before.id);
                if (!file) throw new Error(`Could not find the file for “${before.title}”.`);
                const updated: BlockData = {
                    ...before,
                    title: after.title,
                    label: after.label,
                    content: after.content,
                    references: computeReferences(after.content || ''),
                    hasContent: (after.content || '').trim().length > 0
                };
                const original = await (await file.handle.getFile()).text();
                if (!before.revision || await localTextRevision(original) !== before.revision) {
                    throw new Error(`“${before.title}” changed outside the app. Review the rename again.`);
                }
                prepared.push({ file, original, updated });
                updatedBlocks.push(updated);
            }
            const written: typeof prepared = [];
            try {
                for (const item of prepared) {
                    const contents = stringifyFrontmatter({ id: item.updated.id, title: item.updated.title, label: item.updated.label }, item.updated.content || '');
                    await writeLocalFile(
                        item.file,
                        contents, true, await localTextRevision(item.original)
                    );
                    item.updated.revision = await localTextRevision(contents);
                    written.push(item);
                }
            } catch (error) {
                const rollbackErrors: string[] = [];
                for (const item of written) {
                    try { await assertLocalRevision(item.file.handle, item.updated.revision!); await replaceLocalFile(item.file.handle, item.original); }
                    catch (rollbackError) { rollbackErrors.push(`${item.updated.title}: ${String(rollbackError)}`); }
                }
                if (rollbackErrors.length) throw new Error(`${String(error)} Rollback could not safely restore ${rollbackErrors.join('; ')}; review those notes.`);
                throw error;
            }
            return { plan: current, updatedBlocks, previousBlocks: originalChangedBlocks(blocks, updatedBlocks) };
        }
        throw new Error(api.mode === 'viewer' ? 'Read-only viewer cannot relabel blocks' : 'No writable backend is connected');
    },
    deleteBlock: async (id, baseRevision) => {
        if (useServer) {
            const res = await fetch(`/api/blocks/${encodeURIComponent(id)}`, { method: 'DELETE', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ baseRevision }) });
            await requireOk(res, 'Deleting block');
        } else if (api.mode === 'google') {
            await googleDriveWorkspace.deleteBlock(id, baseRevision);
        } else if (api.mode === "local" && dirHandle) {
            const file = await getFileLocationByBlockId(id);
            if (file) {
                if (!baseRevision) throw new Error('Reload this note before deleting; its base revision is missing.');
                await assertLocalRevision(file.handle, baseRevision);
                await backupLocalFile(file);
                await assertLocalRevision(file.handle, baseRevision);
                await file.directory.removeEntry(file.name);
            }
        } else if (api.mode === 'viewer') {
            throw new Error('Read-only viewer cannot delete blocks');
        } else {
            throw new Error('No writable backend is connected');
        }
    }
};
