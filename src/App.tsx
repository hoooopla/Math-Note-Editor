import { DeletionDetails } from './components/DeletionDetails';
import { driveActivity } from './lib/drive-diagnostics';
/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { SourceMenu } from './components/SourceMenu';
import { DriveSync } from './components/DriveSync';
import { DriveDiagnostics } from './components/DriveDiagnostics';
import React, { useState, useEffect, useLayoutEffect, useMemo, useRef } from "react";
import { EditorView } from "@codemirror/view";
import { driveConflictId, getOrderedBlocks, hasPendingWorkspaceWrites, useStore } from "./store";
import { preloadGoogleSignIn } from "./lib/google-drive-workspace";
import { flushRecoveryWritesOnExit } from "./lib/draft-recovery";
import { registerEmbeddedPanelScrollGuard } from "./lib/embedded-scroll-coordinator";
import { BlockContainer } from "./components/Block";
import { CodeMirrorEditor } from "./components/CodeMirrorEditor";
import { EmbeddedBorderTooltip } from "./components/EmbeddedBorderTooltip";
import { Search, ScanText, Plus, X, Settings, FolderOpen, Command, FileText, Loader2, Network, FlaskConical, AlertTriangle, Boxes, Cloud, LogOut, ListTree, Undo2, Redo2, Trash2, MoreHorizontal } from "lucide-react";
import { ContentOutline } from "./components/ContentOutline";
import { useDialogFocus } from "./lib/use-dialog-focus";
import { recoverableLazy } from './components/RecoverableLazy';
import "./index.css";

const enableGoogleDrive = import.meta.env.VITE_ENABLE_GOOGLE_DRIVE === 'true';
type ExplanationTab = { id: string; math: string; content: string; parentLabel?: string; macros: Record<string, string> };

const SettingsModal = recoverableLazy('SettingsModal', () => import('./components/SettingsModal'), module => module.SettingsModal);
const ImageUploadModal = recoverableLazy('ImageUploadModal', () => import('./components/ImageUploadModal'), module => module.ImageUploadModal);
const SearchModal = recoverableLazy('SearchModal', () => import('./components/SearchModal'), module => module.SearchModal);
const FindPanel = recoverableLazy('FindPanel', () => import('./components/FindPanel'), module => module.FindPanel);
const WorkspaceIssuesModal = recoverableLazy('WorkspaceIssuesModal', () => import('./components/WorkspaceIssuesModal'), module => module.WorkspaceIssuesModal);
const GraphModal = recoverableLazy('GraphModal', () => import('./components/GraphModal'), module => module.GraphModal);
const BlockMapModal = recoverableLazy('BlockMapModal', () => import('./components/BlockMapModal'), module => module.BlockMapModal);

// A parent editor still refines its layout after its last embedded widget
// leaves the viewport. Retain protection until the tab panel itself unmounts.
// React 19 calls this stable ref's cleanup when the panel is removed.
const retainTabScrollGuard: React.RefCallback<HTMLDivElement> = panel =>
    panel ? registerEmbeddedPanelScrollGuard(panel) : undefined;

const shortcutMatches = (event: KeyboardEvent, shortcut: string) => {
    const parts = shortcut.toLowerCase().split('+').map(part => part.trim()).filter(Boolean);
    const key = parts.at(-1);
    const isMac = /Mac|iPhone|iPad/.test(navigator.platform);
    const requiresMod = parts.includes('mod');
    const requiresCtrl = parts.includes('ctrl') || (requiresMod && !isMac);
    const requiresMeta = parts.includes('cmd') || parts.includes('meta') || (requiresMod && isMac);
    const requiresShift = parts.includes('shift');
    const requiresAlt = parts.includes('alt');
    const pressedKey = event.key === ' ' ? 'space' : event.key.toLowerCase();
    return pressedKey === key
        && event.ctrlKey === requiresCtrl
        && event.metaKey === requiresMeta
        && event.shiftKey === requiresShift
        && event.altKey === requiresAlt;
};

export default function App() {
    const fileInputRef = React.useRef<HTMLInputElement>(null);
    const settingsButtonRef = React.useRef<HTMLButtonElement>(null);
    const loadViewerFiles = useStore(state => state.loadViewerFiles);
    const blocksRevision = useStore(state => state.blocksRevision);
    const blocks = useMemo(() => getOrderedBlocks(useStore.getState()), [blocksRevision]);
    const backendMode = useStore(state => state.backendMode);
    const isLoaded = useStore(state => state.isLoaded);
    const isLoadingFiles = useStore(state => state.isLoadingFiles);
    const addBlock = useStore(state => state.addBlock);
    const historyState = useStore(state => state.historyState);
    const historyRequest = useStore(state => state.historyRequest);
    const actionRequest = useStore(state => state.actionRequest);
    const setActiveBlock = useStore(state => state.setActiveBlock);
    const initBackend = useStore(state => state.initBackend);
    const loadSettings = useStore(state => state.loadSettings);
    const connectLocalFS = useStore(state => state.connectLocalFS);
    const connectGoogleDrive = useStore(state => state.connectGoogleDrive);
    const disconnectGoogleDrive = useStore(state => state.disconnectGoogleDrive);
    const googleFolderName = useStore(state => state.googleFolderName);
    const openTabs = useStore(state => state.openTabs);
    const activeTab = useStore(state => state.activeTab);
    const setOpenTabs = useStore(state => state.setOpenTabs);
    const setActiveTab = useStore(state => state.setActiveTab);
    const activateRootBlock = useStore(state => state.activateRootBlock);
    const activateTab = useStore(state => state.activateTab);
    const closeStoreTab = useStore(state => state.closeTab);
    const settings = useStore(state => state.settings);
    const unreadableNotes = useStore(state => state.unreadableNotes);
    const syncInterrupted = useStore(state => state.syncInterrupted);
    const persistenceError = useStore(state => state.persistenceError);
    const conflict = useStore(() => driveConflictId());
    const recoveredDrafts = useStore(state => state.recoveredDrafts);
    const blocksById = useStore(state => state.blocksById);
    const workspaceIssues = useStore(state => state.workspaceIssues);
    const imageUploadParams = useStore(state => state.imageUploadParams);
    const setImageUploadParams = useStore(state => state.setImageUploadParams);
    const clearPersistenceError = useStore(state => state.clearPersistenceError);
    const flushBlock = useStore(state => state.flushBlock);
    const flushPendingSaves = useStore(state => state.flushPendingSaves);
    const [isMacroModalOpen, setIsMacroModalOpen] = useState(false);
    const [isSearchModalOpen, setIsSearchModalOpen] = useState(false);
    const [isFindOpen, setIsFindOpen] = useState(false);
    const [isGraphModalOpen, setIsGraphModalOpen] = useState(false);
    const [isBlockMapOpen, setIsBlockMapOpen] = useState(false);
    const [isOutlineOpen, setIsOutlineOpen] = useState(false);
    const outlineAreaRef = useRef<HTMLDivElement>(null);
    const [outlineAreaWidth, setOutlineAreaWidth] = useState(0);
    const [isTestMode, setIsTestMode] = useState(false);
    const [isDesktop, setIsDesktop] = useState(false);
    const [googleSignInReady, setGoogleSignInReady] = useState(false);
    const [googleSignInError, setGoogleSignInError] = useState<string | null>(null);
    const [isWorkspaceIssuesOpen, setIsWorkspaceIssuesOpen] = useState(false);
    const previousWorkspaceIssueCount = useRef(0);
    const editorDragRef = useRef<{ x: number; y: number; content: HTMLElement; moved: boolean } | null>(null);
    const lastFocusedEditorRef = useRef<EditorView | null>(null);
    const [imageInsertError, setImageInsertError] = useState('');
    const toolbarMoreRef = useRef<HTMLDetailsElement>(null);
    const toolbarMoreButtonRef = useRef<HTMLElement>(null);
    const confirmationDialogRef = useRef<HTMLDivElement>(null);
    const recoveryDialogRef = useRef<HTMLDivElement>(null);
    const [showRecovery, setShowRecovery] = useState(false);
    const recoveryPromptSeen = useRef(false);

    useEffect(() => {
        if (recoveredDrafts.length && !recoveryPromptSeen.current) {
            recoveryPromptSeen.current = true;
            setShowRecovery(true);
        }
        if (!recoveredDrafts.length) { recoveryPromptSeen.current = false; setShowRecovery(false); }
    }, [recoveredDrafts.length]);

    const confirmationOpen = !!(historyRequest || actionRequest);
    const recoveryVisible = showRecovery && recoveredDrafts.length > 0 && !confirmationOpen;
    useDialogFocus(confirmationDialogRef, confirmationOpen, () => {
        if (useStore.getState().historyRequest) useStore.getState().cancelHistoryRequest();
        else useStore.getState().cancelWorkspaceAction();
    }, actionRequest?.destructive ? '[data-confirm-cancel]' : '[data-confirm-submit]');
    useDialogFocus(recoveryDialogRef, recoveryVisible, () => setShowRecovery(false));

    useLayoutEffect(() => {
        const onHistoryKeyDown = (event: KeyboardEvent) => {
            const store = useStore.getState();
            if (event.key === 'Escape' && (store.historyRequest || store.actionRequest)) {
                event.preventDefault();
                event.stopPropagation();
                if (store.historyRequest) store.cancelHistoryRequest();
                else store.cancelWorkspaceAction();
                return;
            }
            if (event.isComposing || store.historyRequest || store.actionRequest) return;
            const target = event.target instanceof HTMLElement ? event.target : null;
            if (target?.closest("[data-explanation-draft]") && !target.closest("[data-source-id]")) return;
            // Keep native undo within ordinary form fields, including search and metadata inputs.
            if (target?.closest('input, textarea, select, [contenteditable="true"]') && !target.closest('.cm-content')) return;
            const undo = shortcutMatches(event, 'mod+z');
            const redo = shortcutMatches(event, 'mod+shift+z') || shortcutMatches(event, 'ctrl+y');
            if (!undo && !redo) return;
            event.preventDefault();
            event.stopPropagation();
            if (undo) void store.historyUndo();
            else void store.historyRedo();
        };
        window.addEventListener('keydown', onHistoryKeyDown, true);
        return () => window.removeEventListener('keydown', onHistoryKeyDown, true);
    }, []);

    useLayoutEffect(() => {
        const area = outlineAreaRef.current;
        if (!area) return;
        const observer = new ResizeObserver(() => setOutlineAreaWidth(area.getBoundingClientRect().width));
        observer.observe(area);
        setOutlineAreaWidth(area.getBoundingClientRect().width);
        return () => observer.disconnect();
    }, []);

    useEffect(() => {
        const rememberEditor = (event: FocusEvent) => {
            if (!(event.target instanceof HTMLElement)) return;
            const view = EditorView.findFromDOM(event.target);
            if (view) lastFocusedEditorRef.current = view;
        };
        document.addEventListener('focusin', rememberEditor);
        return () => document.removeEventListener('focusin', rememberEditor);
    }, []);

    const openImagePicker = () => {
        const panel = document.querySelector<HTMLElement>('[role="tabpanel"][aria-hidden="false"]');
        const remembered = lastFocusedEditorRef.current;
        const view = remembered?.dom.isConnected && panel?.contains(remembered.dom)
            ? remembered
            : panel?.querySelector<HTMLElement>('.cm-editor') && EditorView.findFromDOM(panel.querySelector<HTMLElement>('.cm-content')!);
        if (!view || view.state.readOnly) {
            setImageInsertError('Focus an editable note before inserting an image.');
            return;
        }
        setImageInsertError('');
        const selection = view.state.selection.main;
        const originalDoc = view.state.doc;
        const assertInsertable = () => {
            if (!view.dom.isConnected || view.state.readOnly || !panel?.contains(view.dom)) {
                throw new Error('The original note is no longer editable. Open the picker again from the intended note.');
            }
            if (view.state.doc !== originalDoc) {
                throw new Error('The note changed while the image picker was open. Open the picker again at the intended position.');
            }
        };
        setImageUploadParams({
            file: null,
            assertInsertable,
            onInsert: text => {
                assertInsertable();
                view.dispatch({ changes: { from: selection.from, to: selection.to, insert: text }, selection: { anchor: selection.from + text.length }, userEvent: 'input' });
                // Let the image picker restore focus after its modal closes.
            }
        });
    };
    useLayoutEffect(() => {
        const handleInsertImageShortcut = (event: KeyboardEvent) => {
            if (event.isComposing || backendMode === 'viewer' || imageUploadParams
                || isMacroModalOpen || isSearchModalOpen || isGraphModalOpen
                || isBlockMapOpen || isWorkspaceIssuesOpen
                || !shortcutMatches(event, settings.insertImageShortcut || 'mod+i')) return;
            // Capture this before CodeMirror handles the same combination as an editor command.
            event.preventDefault();
            event.stopPropagation();
            openImagePicker();
        };
        window.addEventListener('keydown', handleInsertImageShortcut, true);
        return () => window.removeEventListener('keydown', handleInsertImageShortcut, true);
    }, [backendMode, imageUploadParams, isMacroModalOpen, isSearchModalOpen, isGraphModalOpen,
        isBlockMapOpen, isWorkspaceIssuesOpen, settings.insertImageShortcut]);
    const closeSettings = React.useCallback(() => {
        setIsMacroModalOpen(false);
        window.requestAnimationFrame(() => {
            const settingsButton = settingsButtonRef.current;
            if (settingsButton?.getClientRects().length) settingsButton.focus();
            else toolbarMoreButtonRef.current?.focus();
        });
    }, []);
    const closeToolbarMore = () => {
        if (toolbarMoreRef.current) toolbarMoreRef.current.open = false;
        toolbarMoreButtonRef.current?.focus();
    };

    useEffect(() => {
        const closeOnOutside = (event: PointerEvent) => {
            if (toolbarMoreRef.current?.open && !toolbarMoreRef.current.contains(event.target as Node)) {
                toolbarMoreRef.current.open = false;
            }
        };
        const closeOnEscape = (event: KeyboardEvent) => {
            if (event.key === 'Escape' && toolbarMoreRef.current?.open) {
                event.preventDefault();
                toolbarMoreRef.current.open = false;
                toolbarMoreButtonRef.current?.focus();
            }
        };
        document.addEventListener('pointerdown', closeOnOutside);
        document.addEventListener('keydown', closeOnEscape);
        return () => {
            document.removeEventListener('pointerdown', closeOnOutside);
            document.removeEventListener('keydown', closeOnEscape);
        };
    }, []);

    useEffect(() => {
        if (isMacroModalOpen || isSearchModalOpen || isFindOpen || isGraphModalOpen || isBlockMapOpen || isWorkspaceIssuesOpen) {
            if (toolbarMoreRef.current) toolbarMoreRef.current.open = false;
        }
    }, [isMacroModalOpen, isSearchModalOpen, isFindOpen, isGraphModalOpen, isBlockMapOpen, isWorkspaceIssuesOpen]);
    
    // Drag state for tabs
    const [draggedTab, setDraggedTab] = useState<string | null>(null);
    const [explanationTabs, setExplanationTabs] = useState<ExplanationTab[]>([]);
    const [activeExplanationId, setActiveExplanationId] = useState<string | null>(null);
    const activeExplanationRef = useRef<string | null>(null);
    activeExplanationRef.current = activeExplanationId;

    useEffect(() => {
        const open = (event: Event) => {
            const detail = (event as CustomEvent<Omit<ExplanationTab, 'id'>>).detail;
            const id = `explanation:${crypto.randomUUID()}`;
            setExplanationTabs(tabs => [...tabs, { ...detail, id }]);
            setActiveExplanationId(id);
        };
        window.addEventListener('math-explanation-open-tab', open);
        return () => window.removeEventListener('math-explanation-open-tab', open);
    }, []);

    useLayoutEffect(() => {
        if (activeExplanationId) document.getElementById(`explanation-tab-panel-${activeExplanationId}`)?.focus({ preventScroll: true });
    }, [activeExplanationId]);

    useEffect(() => { setActiveExplanationId(null); }, [activeTab]);
    useEffect(() => { window.dispatchEvent(new Event('math-explanation-dismiss')); }, [activeTab, activeExplanationId]);

    useEffect(() => {
        initBackend();
    }, [initBackend]);

    useEffect(() => {
        if (!enableGoogleDrive) return;
        void preloadGoogleSignIn()
            .then(() => setGoogleSignInReady(true))
            .catch(error => setGoogleSignInError(error instanceof Error ? error.message : String(error)));
    }, []);

    useEffect(() => {
        if (workspaceIssues.length > 0 && previousWorkspaceIssueCount.current === 0) {
            setIsWorkspaceIssuesOpen(true);
        }
        previousWorkspaceIssueCount.current = workspaceIssues.length;
    }, [workspaceIssues.length]);

    useEffect(() => {
        fetch('/api/runtime')
            .then(response => response.ok ? response.json() : null)
            .then(runtime => {
                setIsTestMode(runtime?.testMode === true);
                setIsDesktop(runtime?.desktop === true);
            })
            .catch(() => {
                setIsTestMode(false);
                setIsDesktop(false);
            });
    }, []);

    useEffect(() => {
        return window.mathNotesDesktop?.onCommand(command => {
            if (command === 'close-tab') {
                if (activeExplanationRef.current) {
                    const id = activeExplanationRef.current;
                    setExplanationTabs(tabs => tabs.filter(tab => tab.id !== id));
                    setActiveExplanationId(null);
                    return;
                }
                const current = useStore.getState().activeTab;
                if (current) void useStore.getState().closeTab(current);
            } else if (command === 'reopen-tab') {
                useStore.getState().reopenClosedTab();
            } else if (command === 'next-tab') {
                useStore.getState().cycleTab(1);
            } else if (command === 'previous-tab') {
                useStore.getState().cycleTab(-1);
            } else if (command === 'go-to-parent') {
                useStore.getState().goToNearestParent();
            } else if (command === 'undo') {
                void useStore.getState().historyUndo();
            } else if (command === 'redo') {
                void useStore.getState().historyRedo();
            }
        });
    }, []);

    useEffect(() => {
        return window.mathNotesDesktop?.onPrepareWorkspaceChange(() => {
            const store = useStore.getState();
            if (store.historyState.busy) throw new Error('Wait for undo or redo to finish before leaving this workspace.');
            return store.flushPendingSaves();
        });
    }, []);

    useEffect(() => {
        const handlePageHide = () => { flushRecoveryWritesOnExit(); void flushPendingSaves(); };
        const handleBeforeUnload = (event: BeforeUnloadEvent) => {
            if (window.mathNotesDesktop && hasPendingWorkspaceWrites()) {
                // Electron cancels this attempt, flushes through the still-live
                // authenticated frame, and resumes the navigation after saving.
                event.preventDefault();
                event.returnValue = '';
            }
        };
        const handleVisibilityChange = () => {
            if (useStore.getState().backendMode === 'google') driveActivity(document.hidden ? 'page-hidden' : 'page-visible');
            if (document.visibilityState === 'hidden') { flushRecoveryWritesOnExit(); void flushPendingSaves(); }
        };

        window.addEventListener('pagehide', handlePageHide);
        window.addEventListener('beforeunload', handleBeforeUnload);
        document.addEventListener('visibilitychange', handleVisibilityChange);
        return () => {
            window.removeEventListener('pagehide', handlePageHide);
            window.removeEventListener('beforeunload', handleBeforeUnload);
            document.removeEventListener('visibilitychange', handleVisibilityChange);
        };
    }, [flushPendingSaves]);

    useEffect(() => {
        if (!isLoaded) return;
        const validTabs = openTabs.filter(t => blocks.some(b => b.id === t));
        if (validTabs.length !== openTabs.length) {
            setOpenTabs(validTabs);
            if (activeTab && !validTabs.includes(activeTab)) {
                const fallback = validTabs[validTabs.length - 1];
                if (fallback) activateRootBlock(fallback);
                else {
                    setActiveTab(null);
                    setActiveBlock(null);
                }
            }
        }
    }, [isLoaded, blocks, openTabs, activeTab, setOpenTabs, setActiveTab, setActiveBlock, activateRootBlock]);

    useEffect(() => {
        if (openTabs.length === 0 && blocks.length > 0) {
            const welcome = blocks.find(b => b.label === "showcase:main");
            const first = welcome || blocks[0];
            if (first) {
                activateRootBlock(first.id);
            }
        }
    }, [blocks, openTabs.length, activateRootBlock]);

    useEffect(() => {
        window.mathNotesDesktop?.updateShortcuts({
            closeTab: settings.closeTabShortcut || 'mod+w',
            reopenTab: settings.reopenClosedTabShortcut || 'mod+shift+t',
            nextTab: settings.nextTabShortcut || 'ctrl+tab',
            previousTab: settings.previousTabShortcut || 'ctrl+shift+tab',
            goToParent: settings.goToParentShortcut || 'mod+shift+arrowup'
        });
    }, [settings.closeTabShortcut, settings.reopenClosedTabShortcut, settings.nextTabShortcut, settings.previousTabShortcut, settings.goToParentShortcut]);

    useLayoutEffect(() => {
        const handleKeyDown = (e: KeyboardEvent) => {
            if (e.target instanceof Element && e.target.closest('dialog[open]')) return;
            if (e.key === 'Escape') {
                if (isMacroModalOpen) closeSettings();
                else if (isSearchModalOpen) setIsSearchModalOpen(false);
                else if (isFindOpen) setIsFindOpen(false);
                else if (isGraphModalOpen) setIsGraphModalOpen(false);
                else if (isBlockMapOpen) setIsBlockMapOpen(false);
                else if (isWorkspaceIssuesOpen) setIsWorkspaceIssuesOpen(false);
                else if (imageUploadParams) setImageUploadParams(null);
                else return;
                e.preventDefault();
                return;
            }
            if (shortcutMatches(e, 'mod+f')) {
                e.preventDefault();
                if (isFindOpen) document.querySelector<HTMLInputElement>('[aria-label="Find in content"]')?.focus();
                else { setIsSearchModalOpen(false); setIsFindOpen(true); }
                return;
            }
            if (shortcutMatches(e, settings.searchShortcut || 'mod+k')) {
                e.preventDefault();
                setIsFindOpen(false);
                setIsSearchModalOpen(true);
                return;
            }

            if (!isMacroModalOpen && !isSearchModalOpen && !isGraphModalOpen && !isBlockMapOpen
                && shortcutMatches(e, settings.editMetadataShortcut || 'f2')) {
                const rootBlockId = useStore.getState().activeTab;
                if (rootBlockId) {
                    e.preventDefault();
                    window.dispatchEvent(new CustomEvent('math-notes-edit-block-metadata', {
                        detail: { blockId: rootBlockId }
                    }));
                }
                return;
            }

            if (!isMacroModalOpen && !isSearchModalOpen && !isGraphModalOpen && !isBlockMapOpen
                && shortcutMatches(e, settings.goToParentShortcut || 'mod+shift+arrowup')) {
                if (useStore.getState().goToNearestParent()) e.preventDefault();
                return;
            }

            // Electron owns these accelerators so they continue working even
            // when an editor input has focus. The browser fallback supports
            // custom combinations that are not reserved by the browser.
            if (window.mathNotesDesktop) return;
            const state = useStore.getState();
            if (shortcutMatches(e, settings.closeTabShortcut || 'mod+w')) {
                if (activeExplanationId) {
                    setExplanationTabs(tabs => tabs.filter(tab => tab.id !== activeExplanationId));
                    setActiveExplanationId(null);
                } else if (state.activeTab) void state.closeTab(state.activeTab);
            } else if (shortcutMatches(e, settings.reopenClosedTabShortcut || 'mod+shift+t')) {
                state.reopenClosedTab();
            } else if (shortcutMatches(e, settings.nextTabShortcut || 'ctrl+tab')) {
                state.cycleTab(1);
            } else if (shortcutMatches(e, settings.previousTabShortcut || 'ctrl+shift+tab')) {
                state.cycleTab(-1);
            } else return;
            e.preventDefault();
        };

        window.addEventListener('keydown', handleKeyDown);
        return () => window.removeEventListener('keydown', handleKeyDown);
    }, [settings.searchShortcut, settings.editMetadataShortcut, settings.goToParentShortcut, settings.closeTabShortcut, settings.reopenClosedTabShortcut, settings.nextTabShortcut, settings.previousTabShortcut, isMacroModalOpen, isSearchModalOpen, isFindOpen, isGraphModalOpen, isBlockMapOpen, isWorkspaceIssuesOpen, imageUploadParams, setImageUploadParams, closeSettings, activeExplanationId]);

    const closeTab = (id: string, e?: React.SyntheticEvent) => {
        e?.stopPropagation();
        void closeStoreTab(id);
    };

    const tabRefs = useRef(new Map<string, HTMLDivElement>());
    const handleTabKeyDown = (event: React.KeyboardEvent<HTMLDivElement>, id: string) => {
        const currentIndex = openTabs.indexOf(id);
        let nextIndex: number | null = null;
        if (event.key === 'ArrowLeft') nextIndex = (currentIndex - 1 + openTabs.length) % openTabs.length;
        if (event.key === 'ArrowRight') nextIndex = (currentIndex + 1) % openTabs.length;
        if (event.key === 'Home') nextIndex = 0;
        if (event.key === 'End') nextIndex = openTabs.length - 1;
        if (nextIndex !== null) {
            event.preventDefault();
            tabRefs.current.get(openTabs[nextIndex])?.focus();
            return;
        }
        if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault();
            activateTab(id);
        } else if (event.key === 'Delete' || event.key === 'Backspace') {
            event.preventDefault();
            closeTab(id, event);
        }
    };

    const handleDragStart = (e: React.DragEvent<HTMLElement>, id: string) => {
        setDraggedTab(id);
        e.dataTransfer.effectAllowed = 'move';
        e.dataTransfer.setData('text/plain', id); // needed for Firefox
        
        // Slightly delay hiding the dragged element visually if needed
        const target = e.currentTarget as HTMLElement;
        setTimeout(() => {
            target.style.opacity = '0.5';
        }, 0);
    };

    const handleDragOver = (e: React.DragEvent<HTMLElement>) => {
        e.preventDefault(); // Necessary to allow dropping
        e.dataTransfer.dropEffect = 'move';
    };

    const handleDrop = (e: React.DragEvent<HTMLElement>, targetId: string) => {
        e.preventDefault();
        e.currentTarget.style.opacity = '1';
        
        if (!draggedTab || draggedTab === targetId) {
            setDraggedTab(null);
            return;
        }
        
        const newTabs = [...openTabs];
        const dragIndex = newTabs.indexOf(draggedTab);
        const dropIndex = newTabs.indexOf(targetId);
        
        newTabs.splice(dragIndex, 1);
        newTabs.splice(dropIndex, 0, draggedTab);
        
        setOpenTabs(newTabs);
        setDraggedTab(null);
    };

    const handleDragEnd = (e: React.DragEvent<HTMLElement>) => {
        e.currentTarget.style.opacity = '1';
        setDraggedTab(null);
    };

    return (
        <div 
            className="min-h-screen bg-base text-primary font-sans flex flex-col h-screen overflow-hidden selection:bg-accent/30 selection:text-white"
            style={{ 
                "--math-highlight-color": settings.mathHighlightColor || "#d19a66",
                "--math-color-command": settings.mathColors?.command || "#61afef",
                "--math-color-brace": settings.mathColors?.brace || "#e5c07b",
                "--math-color-script": settings.mathColors?.script || "#c678dd",
                "--math-color-comment": settings.mathColors?.comment || "#8b949e",
                "--math-color-delimiter": settings.mathColors?.delimiter || "#98c379",
                "--math-color-align": settings.mathColors?.align || "#e06c75",
                "--math-color-escaped": settings.mathColors?.escaped || "#56b6c2",
                "--math-block-padding-y": `${settings.mathBlockPaddingY ?? 4}px`
            } as React.CSSProperties}
        >
            <SourceMenu />
            <div className="flex h-12 w-full min-w-0 shrink-0 items-center justify-between gap-2 border-b border-outline bg-surface px-2 sm:px-4" data-testid="app-toolbar">
                <div className="flex min-w-0 items-center gap-4">
                    <h1 className="flex min-w-0 items-center gap-2 whitespace-nowrap text-[16px] font-bold tracking-tight text-primary" aria-label="Math Note Editor">
                        <Command className="text-accent" size={20} />
                        {isTestMode && (
                            <span
                                className="flex items-center gap-1 rounded border border-amber-400/40 bg-amber-400/10 px-1.5 py-0.5 text-[10px] font-semibold tracking-wider text-amber-300"
                                title="Test mode: edits are stored in memory and discarded when the server stops"
                                aria-label="In-memory test mode"
                            >
                                <FlaskConical size={13} aria-hidden="true" /> TEST
                            </span>
                        )}
                        {isDesktop && (
                            <span className="rounded border border-accent/40 bg-accent/10 px-1.5 py-0.5 text-[10px] font-semibold tracking-wider text-accent" aria-label="Desktop application">
                                DESKTOP
                            </span>
                        )}
                        <span className="hidden md:inline">Math Note Editor</span>
                    </h1>
                </div>

                <div className="flex shrink-0 items-center gap-1 sm:gap-2">
                    <button
                        onClick={() => setIsSearchModalOpen(true)}
                        className="p-1.5 hover:bg-accent/20 rounded text-secondary hover:text-accent transition-colors"
                        title={`Search (${settings.searchShortcut || 'mod+k'})`}
                        aria-label="Search"
                    >
                        <Search size={18} />
                    </button>
                    <button type="button" onClick={() => void useStore.getState().historyUndo()}
                        disabled={!historyState.undoLabel || historyState.busy}
                        className="rounded p-1.5 text-secondary transition-colors hover:bg-accent/20 hover:text-accent disabled:cursor-not-allowed disabled:opacity-35"
                        title={historyState.undoLabel ? `Undo ${historyState.undoLabel} (Cmd/Ctrl+Z)` : 'Nothing to undo'}
                        aria-label="Undo">
                        <Undo2 size={18} />
                    </button>
                    <button type="button" onClick={() => void useStore.getState().historyRedo()}
                        disabled={!historyState.redoLabel || historyState.busy}
                        className="rounded p-1.5 text-secondary transition-colors hover:bg-accent/20 hover:text-accent disabled:cursor-not-allowed disabled:opacity-35"
                        title={historyState.redoLabel ? `Redo ${historyState.redoLabel} (Cmd/Ctrl+Shift+Z)` : 'Nothing to redo'}
                        aria-label="Redo">
                        <Redo2 size={18} />
                    </button>
                    {backendMode === 'google' && (
                        <div className="mr-2 hidden items-center gap-1 rounded-lg border border-outline bg-base px-2 py-1 text-xs text-secondary md:flex" title="The connected Google Drive folder">
                            <Cloud size={14} className="text-accent" />
                            <span className="max-w-40 truncate">{googleFolderName || 'Google Drive'}</span>
                            <button onClick={() => void disconnectGoogleDrive()} className="ml-1 rounded p-1 hover:bg-outline hover:text-primary" aria-label="Disconnect Google Drive" title="Disconnect Google Drive">
                                <LogOut size={13} />
                            </button>
                        </div>
                    )}
                    {enableGoogleDrive && backendMode !== 'google' && backendMode !== 'viewer' && (
                        <button
                            onClick={() => void connectGoogleDrive()}
                            disabled={isLoadingFiles || !googleSignInReady}
                            className="hidden rounded p-1.5 text-secondary transition-colors hover:bg-accent/20 hover:text-accent disabled:opacity-50 md:inline-flex"
                            title="Sign in to Google and choose a Drive folder. This app needs Drive access to edit files in the chosen folder."
                            aria-label="Google Drive"
                        >
                            {isLoadingFiles ? <Loader2 size={18} className="animate-spin" /> : <Cloud size={18} />}
                        </button>
                    )}
{backendMode === "none" && (
                        <div className="hidden items-center gap-2 md:flex">
                            <button 
                                onClick={() => connectLocalFS()}
                                disabled={isLoadingFiles}
                                className="px-3 py-1.5 bg-accent/20 text-accent rounded-lg font-medium text-sm hover:bg-accent/30 transition-colors flex items-center gap-2 mr-2 disabled:opacity-50"
                            >
                                {isLoadingFiles ? <Loader2 size={16} className="animate-spin" /> : <FolderOpen size={16} />} 
                                Open Local Folder
                            </button>
                        </div>
                    )}
                    {!isDesktop && <>
                        <input
                            type="file"
                            ref={fileInputRef}
                            style={{ display: 'none' }}
                            webkitdirectory=""
                            onChange={event => {
                                if (event.target.files?.length) void loadViewerFiles(event.target.files);
                                event.target.value = '';
                            }}
                        />
                        <button
                            onClick={() => fileInputRef.current?.click()}
                            disabled={isLoadingFiles}
                            className="hidden rounded p-1.5 text-secondary transition-colors hover:bg-accent/20 hover:text-accent disabled:opacity-50 md:inline-flex"
                            title="View a local folder without changing its files"
                            aria-label="Read-Only Viewer"
                        >
                            {isLoadingFiles ? <Loader2 size={18} className="animate-spin" /> : <FileText size={18} />}
                        </button>
                    </>}
                    <button type="button" onClick={() => setIsFindOpen(true)}
                        className="hidden rounded p-1.5 text-secondary transition-colors hover:bg-accent/20 hover:text-accent md:inline-flex"
                        title="Find in content (Cmd/Ctrl+F)" aria-label="Find in content">
                        <ScanText size={18} />
                    </button>
                    <button 
                        onClick={() => setIsGraphModalOpen(true)}
                        className="hidden rounded p-1.5 text-secondary transition-colors hover:bg-accent/20 hover:text-accent md:inline-flex"
                        title="Graph View"
                        aria-label="Open graph view"
                    >
                        <Network size={18} />
                    </button>
                    <button
                        onClick={() => setIsBlockMapOpen(true)}
                        className="hidden rounded p-1.5 text-secondary transition-colors hover:bg-accent/20 hover:text-accent md:inline-flex"
                        title="Blocks View"
                        aria-label="Open blocks view"
                    >
                        <Boxes size={18} />
                    </button>
                    <div className="mx-1 hidden h-6 w-px bg-outline md:block"></div>
                    <button 
                        ref={settingsButtonRef}
                        onClick={() => setIsMacroModalOpen(true)}
                        className="hidden rounded p-1.5 text-secondary transition-colors hover:bg-accent/20 hover:text-accent md:inline-flex"
                        title="Settings"
                        aria-label="Open settings"
                    >
                        <Settings size={18} />
                    </button>
                    {backendMode !== "viewer" && (
                        <button 
                            onClick={() => { void useStore.getState().requestWorkspaceAction('Create note', 'A new note will be added to this workspace.', async () => {
                                const newBlock = await addBlock();
                                if (newBlock) activateRootBlock(newBlock.id, "start");
                            }); }}
                            className="p-1.5 hover:bg-accent/20 rounded text-accent transition-colors"
                            title="New Block"
                            aria-label="Create new block"
                        >
                            <Plus size={18} />
                        </button>
                    )}
                    <details ref={toolbarMoreRef} className="relative md:hidden">
                        <summary
                            ref={toolbarMoreButtonRef}
                            role="button"
                            aria-label="More tools"
                            title="More tools"
                            className="flex cursor-pointer list-none items-center rounded p-1.5 text-secondary transition-colors hover:bg-accent/20 hover:text-accent [&::-webkit-details-marker]:hidden"
                        >
                            <MoreHorizontal size={18} aria-hidden="true" />
                        </summary>
                        <div className="absolute right-0 top-full z-50 mt-2 max-h-[calc(100dvh-4rem)] w-56 overflow-y-auto rounded-lg border border-outline bg-surface p-1 text-sm text-primary shadow-xl shadow-black/40" aria-label="More tools">
                            <button type="button" className="flex w-full items-center gap-2 rounded px-3 py-2 text-left hover:bg-base" onClick={() => { closeToolbarMore(); setIsFindOpen(true); }}><ScanText size={16} />Find in content</button>
                            <button type="button" className="flex w-full items-center gap-2 rounded px-3 py-2 text-left hover:bg-base" onClick={() => { closeToolbarMore(); setIsGraphModalOpen(true); }}><Network size={16} />Graph View</button>
                            <button type="button" className="flex w-full items-center gap-2 rounded px-3 py-2 text-left hover:bg-base" onClick={() => { closeToolbarMore(); setIsBlockMapOpen(true); }}><Boxes size={16} />Blocks View</button>
                            <button type="button" className="flex w-full items-center gap-2 rounded px-3 py-2 text-left hover:bg-base" onClick={() => { closeToolbarMore(); setIsMacroModalOpen(true); }}><Settings size={16} />Settings</button>
                            {!isDesktop && <button type="button" disabled={isLoadingFiles} className="flex w-full items-center gap-2 rounded px-3 py-2 text-left hover:bg-base disabled:opacity-50" onClick={() => { closeToolbarMore(); fileInputRef.current?.click(); }}><FileText size={16} />Read-Only Viewer</button>}
                            {backendMode === "none" && <button type="button" disabled={isLoadingFiles} className="flex w-full items-center gap-2 rounded px-3 py-2 text-left hover:bg-base disabled:opacity-50" onClick={() => { closeToolbarMore(); void connectLocalFS(); }}><FolderOpen size={16} />Open Local Folder</button>}
                            {enableGoogleDrive && backendMode !== 'google' && backendMode !== 'viewer' && <button type="button" disabled={isLoadingFiles || !googleSignInReady} className="flex w-full items-center gap-2 rounded px-3 py-2 text-left hover:bg-base disabled:opacity-50" onClick={() => { closeToolbarMore(); void connectGoogleDrive(); }}><Cloud size={16} />Google Drive</button>}
                            {backendMode === 'google' && <button type="button" className="flex w-full items-center gap-2 rounded px-3 py-2 text-left hover:bg-base" title={`Connected to ${googleFolderName || 'Google Drive'}`} onClick={() => { closeToolbarMore(); void disconnectGoogleDrive(); }}><LogOut size={16} />Disconnect Google Drive</button>}
                        </div>
                    </details>
                </div>
            </div>

            {unreadableNotes > 0 && backendMode === 'server' && (
                <div role="status" className="mx-4 mt-3 rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-sm text-amber-300">
                    Could not verify {unreadableNotes === 1 ? 'one note' : `${unreadableNotes} notes`} on disk. The editor kept the last known version. Check workspace access before reloading.
                </div>
            )}
            {syncInterrupted && backendMode === 'server' && !persistenceError && (
                <div role="status" className="mx-4 mt-3 rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-sm text-amber-300">
                    Live workspace updates are paused. Changes from other windows may be out of date.
                </div>
            )}
            {backendMode === 'google' && isLoaded && <DriveSync />}
            {persistenceError && !conflict && (
                <div className="mx-4 mt-3 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-red-500/40 bg-red-500/10 px-3 py-2 text-sm text-red-300" role="alert">
                    <span className="min-w-0 flex-auto break-words">Changes may not have been saved: {persistenceError}</span>
                    {backendMode === 'google' && <DriveDiagnostics compact />}
                    <div className="flex shrink-0 items-center gap-2">
                        <button
                            onClick={() => {
                                if (backendMode === 'google' && /(?:settings\.json|preferences).*?(?:changed in Google Drive|created elsewhere)/i.test(persistenceError)) {
                                    if (!window.confirm('Discard unsaved preference changes and reload preferences from Google Drive? Your open tabs will be kept.')) return;
                                    setIsMacroModalOpen(false);
                                    clearPersistenceError();
                                    void loadSettings(true);
                                } else if (backendMode === 'google') {
                                    void connectGoogleDrive();
                                } else if (backendMode === 'local') {
                                    void useStore.getState().flushPendingSaves().catch(error => {
                                        useStore.setState({ persistenceError: error instanceof Error ? error.message : String(error) });
                                    });
                                } else {
                                    clearPersistenceError();
                                    void initBackend();
                                }
                            }}
                            className="rounded px-2 py-1 font-medium hover:bg-red-500/20"
                        >
                            {backendMode === 'google' && /(?:settings\.json|preferences).*?(?:changed in Google Drive|created elsewhere)/i.test(persistenceError)
                                ? 'Reload preferences' : backendMode === 'google' ? 'Reconnect Drive' : backendMode === 'local' ? 'Retry save' : 'Reconnect'}
                        </button>
                        <button onClick={clearPersistenceError} className="rounded p-1 hover:bg-red-500/20" aria-label="Dismiss save error">
                            <X size={16} />
                        </button>
                    </div>
                </div>
            )}

            {recoveredDrafts.length > 0 && (
                <div className="mx-4 mt-3 flex items-center justify-between gap-3 rounded-lg border border-amber-400/40 bg-amber-400/10 px-3 py-2 text-sm text-amber-100" role="status">
                    <span>{recoveredDrafts.length} saved draft{recoveredDrafts.length === 1 ? '' : 's'} need review.</span>
                    <button type="button" className="rounded px-2 py-1 font-semibold hover:bg-amber-400/20" onClick={() => setShowRecovery(true)}>Review drafts</button>
                </div>
            )}

            {imageInsertError && (
                <div role="alert" className="mx-4 mt-3 flex items-center justify-between gap-2 rounded-lg border border-amber-400/40 bg-amber-400/10 px-3 py-2 text-sm text-amber-200">
                    <span>{imageInsertError}</span>
                    <button type="button" onClick={() => setImageInsertError('')} aria-label="Dismiss image insertion message"><X size={16} /></button>
                </div>
            )}

            {googleSignInError && (
                <div className="mx-4 mt-3 flex items-center justify-between gap-3 rounded-lg border border-red-500/40 bg-red-500/10 px-3 py-2 text-sm text-red-300" role="alert">
                    <span>Google sign-in could not load: {googleSignInError}</span>
                    <button onClick={() => {
                        setGoogleSignInError(null);
                        void preloadGoogleSignIn()
                            .then(() => setGoogleSignInReady(true))
                            .catch(error => setGoogleSignInError(error instanceof Error ? error.message : String(error)));
                    }} className="shrink-0 rounded px-2 py-1 font-medium hover:bg-red-500/20">Retry</button>
                </div>
            )}

            {workspaceIssues.length > 0 && (
                <div className="mx-4 mt-3 flex items-center justify-between gap-3 rounded-lg border border-amber-400/40 bg-amber-400/10 px-3 py-2 text-sm text-amber-200" role="alert">
                    <span className="flex items-center gap-2"><AlertTriangle size={16}/>{workspaceIssues.length} duplicate label {workspaceIssues.length === 1 ? "group needs" : "groups need"} attention. Affected blocks are read-only until repaired.</span>
                    <button onClick={() => setIsWorkspaceIssuesOpen(true)} className="shrink-0 rounded px-2 py-1 font-medium hover:bg-amber-400/15">Review</button>
                </div>
            )}

            <div className="flex flex-1 min-h-0 overflow-hidden relative">
                <div className="flex-1 flex flex-col min-w-0 h-full">
                <div role="tablist" aria-label="Open tabs" className="open-tabs-strip flex border-b border-outline bg-surface shrink-0 hidden-scrollbar items-end h-[43px] px-2 pt-2 gap-1">
                    {openTabs.map(id => {
                        const b = blocks.find(x => x.id === id);
                        if (!b) return null;
                        const isActive = activeTab === id && !activeExplanationId;
                        return (
                            <div 
                                key={id}
                                ref={element => { if (element) tabRefs.current.set(id, element); else tabRefs.current.delete(id); }}
                                role="tab"
                                aria-selected={isActive}
                                aria-controls={`block-tab-panel-${id}`}
                                tabIndex={isActive ? 0 : -1}
                                draggable
                                onDragStart={(e) => handleDragStart(e, id)}
                                onDragOver={handleDragOver}
                                onDrop={(e) => handleDrop(e, id)}
                                onDragEnd={handleDragEnd}
                                onClick={() => { setActiveExplanationId(null); activateTab(id); }}
                                onKeyDown={(event) => handleTabKeyDown(event, id)}
                                className={`flex items-center gap-2 px-3 py-1.5 rounded-t-lg min-w-[100px] max-w-[200px] cursor-pointer text-sm transition-colors border-t border-x ${isActive ? 'bg-base border-outline z-10 text-primary font-semibold' : 'bg-surface border-transparent text-secondary hover:bg-accent/10 hover:text-primary z-0 border-b-outline'}`}
                                style={isActive ? { borderBottomColor: 'transparent' } : { borderBottomWidth: '1px' }}
                            >
                                <span className="truncate flex-1 select-none pointer-events-none">{b.title || b.label}</span>
                                <button 
                                    onClick={(e) => closeTab(id, e)} 
                                    aria-label={`Close ${b.title || b.label}`}
                                    tabIndex={-1}
                                    className="p-1 hover:bg-red-500/20 hover:text-red-500 rounded text-secondary transition-colors"
                                >
                                    <X size={12} />
                                </button>
                            </div>
                        );
                    })}
                    {explanationTabs.map(tab => <div key={tab.id} role="tab" aria-selected={activeExplanationId === tab.id}
                        aria-controls={`explanation-tab-panel-${tab.id}`} tabIndex={activeExplanationId === tab.id ? 0 : -1}
                        onClick={() => setActiveExplanationId(tab.id)}
                        onKeyDown={event => {
                            if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); setActiveExplanationId(tab.id); }
                            if (event.key === 'Delete' || event.key === 'Backspace') {
                                event.preventDefault();
                                setExplanationTabs(tabs => tabs.filter(item => item.id !== tab.id));
                                if (activeExplanationId === tab.id) setActiveExplanationId(null);
                            }
                        }}
                        className={`flex items-center gap-2 px-3 py-1.5 rounded-t-lg min-w-[100px] max-w-[220px] cursor-pointer text-sm border-t border-x ${activeExplanationId === tab.id ? 'bg-base border-outline text-primary font-semibold' : 'bg-surface border-transparent text-secondary hover:bg-accent/10'}`}>
                        <span className="truncate flex-1 select-none">Explanation: {tab.math}</span>
                        <button aria-label={`Close explanation for ${tab.math}`} tabIndex={-1} className="p-1 rounded hover:bg-red-500/20"
                            onClick={event => {
                                event.stopPropagation();
                                setExplanationTabs(tabs => tabs.filter(item => item.id !== tab.id));
                                if (activeExplanationId === tab.id) setActiveExplanationId(null);
                            }}><X size={12} /></button>
                    </div>)}
                </div>

                <div ref={outlineAreaRef} className={`outline-content-area relative flex-1 min-h-0 bg-base ${isOutlineOpen && activeTab && !activeExplanationId ? outlineAreaWidth >= 1408 ? 'outline-free' : outlineAreaWidth >= (settings.outlineDockWidth ?? 800) ? 'outline-docked' : '' : ''}`}>
                    {activeTab && !activeExplanationId && <div key={activeTab} className={`absolute inset-y-0 left-0 z-40 shadow-xl ${isOutlineOpen ? '' : 'hidden'}`}><ContentOutline rootId={activeTab} isOpen={isOutlineOpen} onClose={() => {
                        const previous = document.activeElement;
                        setIsOutlineOpen(false);
                        requestAnimationFrame(() => {
                            if (document.activeElement !== document.body && document.activeElement !== previous) return;
                            outlineAreaRef.current?.querySelector<HTMLButtonElement>('[aria-label="Open content outline"]')?.focus({ preventScroll: true });
                        });
                    }}/></div>}
                    {activeTab && !activeExplanationId && !isOutlineOpen && <button type="button" onClick={event => {
                        const keyboard = event.detail === 0;
                        const trigger = event.currentTarget;
                        setIsOutlineOpen(true);
                        if (keyboard) requestAnimationFrame(() => {
                            if (document.activeElement !== document.body && document.activeElement !== trigger) return;
                            outlineAreaRef.current?.querySelector<HTMLElement>('[role="treeitem"][tabindex="0"], [role="tree"][tabindex="0"]')?.focus({ preventScroll: true });
                        });
                    }}
                        aria-label="Open content outline" title="Open content outline" className="absolute left-3 top-3 z-50 rounded-lg border border-outline bg-surface p-2 text-secondary shadow-lg transition-colors hover:bg-[#263247] hover:text-accent">
                        <ListTree size={18}/>
                    </button>}
                    {openTabs.map(id => (
                        <div
                            key={id}
                            ref={retainTabScrollGuard}
                            id={`block-tab-panel-${id}`}
                            role="tabpanel"
                            aria-hidden={activeTab !== id || !!activeExplanationId}
                            className={`outline-tab-panel absolute inset-0 overflow-y-auto px-4 pb-4 pt-16 md:px-8 md:pb-8 md:pt-16 bg-base ${activeTab === id && !activeExplanationId ? 'visible pointer-events-auto' : 'invisible pointer-events-none'}`}
                            onMouseDownCapture={(e) => {
                                const target = e.target;
                                const content = e.button === 0 && target instanceof Element
                                    ? target.closest<HTMLElement>('.cm-content')
                                    : null;
                                editorDragRef.current = content && target instanceof Element && target.closest('[data-block-root]')
                                    ? { x: e.clientX, y: e.clientY, content, moved: false }
                                    : null;
                            }}
                            onMouseMoveCapture={(e) => {
                                const drag = editorDragRef.current;
                                if (drag && (e.buttons & 1) && Math.hypot(e.clientX - drag.x, e.clientY - drag.y) >= 4) {
                                    drag.moved = true;
                                }
                            }}
                            onClick={(e) => {
                                const drag = editorDragRef.current;
                                editorDragRef.current = null;
                                const target = e.target;
                                if (target instanceof Element && !target.closest('[data-block-root]')) {
                                    // A text drag can end on this background and produce a
                                    // click here. Keep its editor focused; a separate click
                                    // on empty space should still dismiss the editor.
                                    if (drag?.moved && drag.content.isConnected) {
                                        if (!drag.content.contains(document.activeElement)) drag.content.focus({ preventScroll: true });
                                        return;
                                    }
                                    setActiveBlock(null);
                                    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
                                }
                            }}
                        >
                            <div className="max-w-4xl mx-auto pb-64" data-testid="block-workspace-background">
                                <BlockContainer id={id} />
                            </div>
                        </div>
                    ))}
                    {explanationTabs.map(tab => <div key={tab.id} ref={retainTabScrollGuard} id={`explanation-tab-panel-${tab.id}`}
                        role="tabpanel" tabIndex={-1} aria-label={`Explanation for ${tab.math}`} aria-hidden={activeExplanationId !== tab.id}
                        className={`absolute inset-0 overflow-y-auto p-4 md:p-8 bg-base ${activeExplanationId === tab.id ? 'visible pointer-events-auto' : 'invisible pointer-events-none'}`}>
                        <div className="max-w-3xl mx-auto rounded-xl border border-outline bg-surface p-5">
                            <div className="mb-4 text-sm text-secondary">Explanation for <span className="font-mono text-primary">{tab.math}</span></div>
                            <CodeMirrorEditor content={tab.content} isReadOnly isFocused={false} macros={tab.macros}
                                focusDirection={null} onBlur={() => undefined} parentLabel={tab.parentLabel}
                                visitedLabels={tab.parentLabel ? [tab.parentLabel] : []} />
                        </div>
                    </div>)}
                    {!activeTab && !activeExplanationId && (
                        <div className="absolute inset-0 overflow-y-auto p-4 md:p-8 bg-base">
                          <div className="max-w-4xl mx-auto pb-64">
                            <div className="text-center text-secondary h-full flex flex-col items-center justify-center pt-24">
                                {isLoadingFiles ? (
                                    <>
                                        <Loader2 size={48} className="mb-4 text-accent animate-spin" />
                                        <p className="mb-4">Loading your blocks...</p>
                                    </>
                                ) : backendMode === "none" ? (
                                    <>
                                        <FolderOpen size={48} className="mb-4 opacity-50 text-accent" />
                                        <p className="mb-4">Connect a workspace folder to begin.</p>
                                        <div className="flex flex-col gap-3">
                                            {enableGoogleDrive && <button
                                                onClick={() => void connectGoogleDrive()}
                                                disabled={isLoadingFiles || !googleSignInReady}
                                                className="px-4 py-2 bg-accent/20 hover:bg-accent/30 text-accent rounded-lg transition-colors flex items-center gap-2 justify-center disabled:opacity-50"
                                                title="Sign in to Google and choose a Drive folder. This app needs Drive access to edit files in the chosen folder."
                                            >
                                                {isLoadingFiles ? <Loader2 size={16} className="animate-spin" /> : <Cloud size={16} />}
                                                Choose Google Drive Folder
                                            </button>}
                                            <button 
                                                onClick={() => connectLocalFS()}
                                                disabled={isLoadingFiles}
                                                className="px-4 py-2 bg-accent/20 hover:bg-accent/30 text-accent rounded-lg transition-colors flex items-center gap-2 justify-center disabled:opacity-50"
                                            >
                                                {isLoadingFiles ? <Loader2 size={16} className="animate-spin" /> : <FolderOpen size={16} />} 
                                                Open Local Folder
                                            </button>
                                            <button 
                                                onClick={() => fileInputRef.current?.click()}
                                                disabled={isLoadingFiles}
                                                className="px-4 py-2 border border-outline hover:bg-outline rounded-lg transition-colors flex items-center gap-2 justify-center disabled:opacity-50"
                                                title="Read-only viewer (Works on iPad)"
                                            >
                                                {isLoadingFiles ? <Loader2 size={16} className="animate-spin" /> : <FileText size={16} />} 
                                                View Folder (Read-Only)
                                            </button>
                                        </div>
                                    </>
                                ) : (
                                    <>
                                        <Search size={48} className="mb-4 opacity-50 text-accent" />
                                        <p>Search for a block or create a new one to begin.</p>
                                        <button 
                                            onClick={() => setIsSearchModalOpen(true)}
                                            className="mt-4 px-4 py-2 bg-outline/50 hover:bg-outline rounded-lg text-primary transition-colors flex items-center gap-2"
                                        >
                                            <Search size={16} /> Open Search
                                        </button>
                                    </>
                                )}
                            </div>
                          </div>
                        </div>
                    )}
                </div>
            </div>
            {isWorkspaceIssuesOpen && workspaceIssues.length > 0 && <React.Suspense fallback={<ModalLoading label="Loading workspace issues"/>}><WorkspaceIssuesModal recoveryLabel="workspace issues" onRecoveryClose={() => setIsWorkspaceIssuesOpen(false)} onClose={() => setIsWorkspaceIssuesOpen(false)}/></React.Suspense>}
            </div>
            
            {isSearchModalOpen && <React.Suspense fallback={<ModalLoading label="Loading search"/>}><SearchModal recoveryLabel="search" onRecoveryClose={() => setIsSearchModalOpen(false)} isOpen onClose={() => setIsSearchModalOpen(false)} /></React.Suspense>}
            <EmbeddedBorderTooltip />
            {isFindOpen && <React.Suspense fallback={null}><FindPanel recoveryLabel="content search" onRecoveryClose={() => setIsFindOpen(false)} onClose={() => setIsFindOpen(false)} /></React.Suspense>}
            {isGraphModalOpen && (
                <React.Suspense fallback={
                    <div className="fixed inset-0 bg-black/50 z-50 flex items-center justify-center" role="status" aria-label="Loading graph view">
                        <Loader2 size={32} className="animate-spin text-accent" aria-hidden="true" />
                    </div>
                }>
                    <GraphModal recoveryLabel="graph view" onRecoveryClose={() => setIsGraphModalOpen(false)} isOpen onClose={() => setIsGraphModalOpen(false)} />
                </React.Suspense>
            )}
            {isBlockMapOpen && (
                <React.Suspense fallback={
                    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50" role="status" aria-label="Loading blocks view">
                        <Loader2 size={32} className="animate-spin text-accent" aria-hidden="true" />
                    </div>
                }>
                    <BlockMapModal recoveryLabel="blocks view" onRecoveryClose={() => setIsBlockMapOpen(false)} isOpen onClose={() => setIsBlockMapOpen(false)} />
                </React.Suspense>
            )}
            {isMacroModalOpen && <React.Suspense fallback={<ModalLoading label="Loading settings"/>}><SettingsModal recoveryLabel="settings" onRecoveryClose={closeSettings} isOpen onClose={closeSettings} /></React.Suspense>}
            {imageUploadParams && <React.Suspense fallback={<ModalLoading label="Loading image upload"/>}><ImageUploadModal recoveryLabel="image upload" onRecoveryClose={() => setImageUploadParams(null)} /></React.Suspense>}
            {(historyRequest || actionRequest) && (
                <div className="fixed inset-0 z-[400] flex items-center justify-center bg-black/60 p-4"
                    onMouseDown={event => { if (event.target === event.currentTarget) {
                        if (historyRequest) useStore.getState().cancelHistoryRequest();
                        else useStore.getState().cancelWorkspaceAction();
                    } }}>
                    <div ref={confirmationDialogRef} role="dialog" aria-modal="true"
                        aria-label={historyRequest ? `${historyRequest.direction === 'undo' ? 'Undo' : 'Redo'} ${historyRequest.label}` : actionRequest!.label}
                        className="max-h-[calc(100vh-2rem)] w-full max-w-md overflow-y-auto rounded-xl border border-outline bg-surface p-5 shadow-2xl shadow-black/40">
                        <div className="flex items-center gap-2">
                            {actionRequest?.destructive && <Trash2 size={18} className="shrink-0 text-red-400" aria-hidden="true" />}
                            <h2 className="text-base font-semibold text-primary">
                                {historyRequest ? `${historyRequest.direction === 'undo' ? 'Undo' : 'Redo'} change` : actionRequest!.label}
                            </h2>
                        </div>
                        {historyRequest ? <div className="mt-3 space-y-3 text-sm text-secondary">
                            {historyRequest.change ? <div>
                                <p className="mb-2 text-xs font-medium text-secondary">{historyRequest.change.kind} change</p>
                                <div className="space-y-2">
                                    <div className="rounded-lg border border-outline bg-base/60 px-3 py-2">
                                        <div className="text-[11px] font-semibold uppercase tracking-wide text-secondary">From</div>
                                        <div className="mt-1 break-all font-mono text-xs text-primary">{historyRequest.change.from}</div>
                                    </div>
                                    <div className="rounded-lg border border-accent/40 bg-accent/10 px-3 py-2">
                                        <div className="text-[11px] font-semibold uppercase tracking-wide text-accent">To</div>
                                        <div className="mt-1 break-all font-mono text-xs text-primary">{historyRequest.change.to}</div>
                                    </div>
                                </div>
                            </div> : <p>{historyRequest.direction === 'undo' ? 'Reverse' : 'Repeat'} <span className="font-medium text-primary">{historyRequest.label}</span>.</p>}
                            {historyRequest.crossTab && <p>This change affects another tab.</p>}
                            {historyRequest.affectedNotes.length > 0 && <div>
                                <p className="mb-1.5 text-xs font-medium text-secondary">{historyRequest.affectedNotes.length === 1 ? 'Note affected' : `${historyRequest.affectedNotes.length} notes affected`}</p>
                                <ul className="max-h-44 space-y-2 overflow-y-auto">
                                    {historyRequest.affectedNotes.map((note, index) => <li key={`${note.label || note.title}-${index}`} className="flex gap-2 rounded-lg border border-outline bg-base/60 px-3 py-2">
                                        <span className="shrink-0 text-xs font-medium text-secondary">{index + 1}.</span>
                                        <div className="min-w-0">
                                            <div className="break-words font-medium text-primary">{note.title}</div>
                                            {note.label && <div className="mt-0.5 break-all text-xs text-secondary"><span className="mr-1">Label:</span><span className="font-mono">{note.label}</span></div>}
                                        </div>
                                    </li>)}
                                </ul>
                            </div>}
                        </div> : <div className="mt-3 space-y-3 text-sm text-secondary">
                            <p>{actionRequest!.detail}</p>
                            {!!actionRequest!.notes?.length && <div>
                                <p className="mb-1.5 text-xs font-medium text-secondary">{actionRequest!.deletion ? 'Note to delete' : actionRequest!.notes!.length === 1 ? 'Note affected' : `${actionRequest!.notes!.length} notes affected`}</p>
                                <ul className="max-h-40 space-y-1 overflow-y-auto rounded-lg border border-outline bg-base/60 p-2">
                                    {actionRequest!.notes!.map((note, index) => <li key={`${note.label || note.title}-${index}`} className="min-w-0 px-1 py-0.5">
                                        <div className="break-words font-semibold text-primary">{note.title || 'Untitled note'}</div>
                                        {note.label && <div className="mt-0.5 break-all text-xs text-secondary"><span className="mr-1 font-sans">Label:</span><span className="font-mono">{note.label}</span></div>}
                                    </li>)}
                                </ul>
                            </div>}
                            {actionRequest?.deletion && <DeletionDetails {...actionRequest.deletion} label={actionRequest.notes![0].label!} />}
                        </div>}
                        <div className="mt-5 flex justify-end gap-2">
                            <button data-confirm-cancel type="button" className="rounded-lg px-3 py-1.5 text-sm text-secondary hover:bg-outline"
                                onClick={() => { if (historyRequest) useStore.getState().cancelHistoryRequest(); else useStore.getState().cancelWorkspaceAction(); }}>
                                Cancel
                            </button>
                            <button data-confirm-submit type="button" disabled={historyState.busy}
                                className={`rounded-lg px-3 py-1.5 text-sm font-semibold text-white hover:opacity-90 disabled:opacity-50 ${actionRequest?.destructive ? 'bg-red-600' : 'bg-accent'}`}
                                onClick={() => { if (historyRequest) void useStore.getState().confirmHistoryRequest(); else void useStore.getState().confirmWorkspaceAction(); }}>
                                {historyRequest ? (historyRequest.direction === 'undo' ? 'Undo' : 'Redo') : actionRequest!.label}
                            </button>
                        </div>
                    </div>
                </div>
            )}
            {recoveryVisible && (
                <div className="fixed inset-0 z-[390] flex items-center justify-center bg-black/65 p-4" onMouseDown={event => { if (event.target === event.currentTarget) setShowRecovery(false); }}>
                    <div ref={recoveryDialogRef} role="dialog" aria-modal="true" aria-labelledby="recovery-title" tabIndex={-1}
                        className="max-h-[calc(100vh-2rem)] w-full max-w-lg overflow-y-auto rounded-xl border border-outline bg-surface p-5 shadow-2xl">
                        <div className="flex items-start justify-between gap-3">
                            <div><h2 id="recovery-title" className="text-lg font-semibold text-primary">Review saved drafts</h2>
                                <p className="mt-1 text-sm text-secondary">These edits were left before the notes finished saving. Choose what to keep.</p></div>
                            <button type="button" className="rounded p-1 text-secondary hover:bg-outline" aria-label="Close draft review" onClick={() => setShowRecovery(false)}><X size={18}/></button>
                        </div>
                        <div className="mt-4 space-y-3">
                            {recoveredDrafts.map(draft => {
                                const current = blocksById[draft.id];
                                const canRestore = !draft.legacyUnverified && !!current && !!draft.baseRevision && current.revision === draft.baseRevision;
                                return <section key={draft.id} className="rounded-lg border border-outline bg-base/60 p-3">
                                    <div className="font-semibold text-primary">{draft.title || 'Untitled note'}</div>
                                    <div className="mt-0.5 break-all font-mono text-xs text-secondary">{draft.label}</div>
                                    <p className="mt-2 text-xs text-secondary">{draft.legacyUnverified ? 'This draft came from an older folder connection. Its folder cannot be verified; save it as a new note to preserve both versions.' : canRestore ? 'The saved note is unchanged since this draft.' : 'The saved note has changed, is missing, or cannot be verified. Keep both versions by making a new note.'}</p>
                                    {draft.content && <p className="mt-2 max-h-20 overflow-hidden whitespace-pre-wrap break-words rounded bg-surface px-2 py-1 text-xs text-secondary">{draft.content.slice(0, 240)}</p>}
                                    <div className="mt-3 flex flex-wrap justify-end gap-2">
                                        <button type="button" className="rounded px-2 py-1 text-xs text-secondary hover:bg-outline" onClick={() => void useStore.getState().discardRecoveryDraft(draft.id)}>Discard draft</button>
                                        <button type="button" className="rounded border border-outline px-2 py-1 text-xs text-primary hover:bg-outline" onClick={() => void useStore.getState().copyRecoveryDraft(draft.id)}>Save as new note</button>
                                        {canRestore && <button type="button" className="rounded bg-accent px-2 py-1 text-xs font-semibold text-white" onClick={() => void useStore.getState().restoreRecoveryDraft(draft.id)}>Restore in note</button>}
                                    </div>
                                </section>;
                            })}
                        </div>
                    </div>
                </div>
            )}
        </div>
    );
}

function ModalLoading({ label }: { label: string }) {
    return <div className="fixed inset-0 z-[100] flex items-center justify-center bg-black/50" role="status" aria-label={label}><Loader2 size={32} className="animate-spin text-accent" aria-hidden="true"/></div>;
}
