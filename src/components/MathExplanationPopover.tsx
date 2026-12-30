import { hasExplanationDraft, attachExplanation, type ExplanationFocus } from '../lib/math-explanation-focus';
import { useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ExternalLink, Pencil, X } from 'lucide-react';
import { parseMathExplanations } from "../lib/editor/math-tooltip-syntax";
import { CodeMirrorEditor, type ExplanationSource } from './CodeMirrorEditor';

export interface OpenMathExplanation {
    target: HTMLElement;
    content: string;
    math: string;
    keyboard?: boolean;
    start: number;
    index: number;
    source?: ExplanationSource;
    focus?: ExplanationFocus;
}

interface Props extends OpenMathExplanation {
    macros: Record<string, string>;
    parentLabel?: string;
    visitedLabels?: string[];
    onClose: (restoreFocus?: boolean) => void;
    onOpenTab: () => void;
}

export function MathExplanationPopover({ source, target, content, math, macros, parentLabel, visitedLabels, focus, onClose, onOpenTab }: Props) {
    const cardRef = useRef<HTMLElement>(null);
    const [draft, setDraft] = useState<string | null>(null);
    const [error, setError] = useState('');
    const editing = draft !== null;
    const autosave = (value: string) => {
        setDraft(value);
        const wrapped = '\\tooltip{x}{' + value + '}';
        if (parseMathExplanations(wrapped)[0]?.to !== wrapped.length) {
            setError('Saving paused. Balance the braces or escape literal braces.');
            return;
        }
        try {
            source?.apply(value);
            setError('');
        } catch (e) { setError(e instanceof Error ? e.message : 'Could not save this edit.'); }
    };
    const closeEditor = () => {
        if (error && !window.confirm('Discard unsaved changes since the last valid explanation?')) return false;
        source?.finish();
        onClose(true);
        return true;
    };
    useLayoutEffect(() => {
        if (!editing) return;
        const keys = (event: KeyboardEvent) => {
            if (event.isComposing) return;
            if (event.key === 'Escape' || ((event.metaKey || event.ctrlKey) && event.key === 'Enter')) {
                event.preventDefault();
                event.stopImmediatePropagation();
                closeEditor();
            }
        };
        const outside = (event: PointerEvent) => {
            if (event.composedPath().includes(cardRef.current!) ||
                (event.target instanceof Element && event.target.closest('.cm-tooltip'))) return;
            if (!closeEditor()) {
                event.stopImmediatePropagation();
                event.preventDefault();
                const blockClick = (click: MouseEvent) => { click.preventDefault(); click.stopImmediatePropagation(); };
                window.addEventListener('click', blockClick, { capture: true, once: true });
                window.setTimeout(() => window.removeEventListener('click', blockClick, true), 500);
            }
        };
        window.addEventListener('keydown', keys, true);
        window.addEventListener('pointerdown', outside, true);
        return () => {
            window.removeEventListener('keydown', keys, true);
            window.removeEventListener('pointerdown', outside, true);
        };
    });
    const [position, setPosition] = useState({ left: 12, top: 12, maxHeight: 620, ready: false });
    useLayoutEffect(() => {
        if (position.ready && focus && cardRef.current) attachExplanation(focus, cardRef.current);
    }, [position.ready, focus]);

    useLayoutEffect(() => {
        // Make room below the selected symbol near the viewport edge. Display
        // explanations intentionally anchor to the symbol rather than the
        // bottom of the whole equation, even when that overlays later rows.
        if (window.innerHeight - target.getBoundingClientRect().bottom < 220) {
            target.scrollIntoView({ block: 'center', inline: 'nearest' });
        }
        const update = () => {
            const card = cardRef.current;
            if (!card || !target.isConnected) { if (!target.isConnected && !hasExplanationDraft(target)) onClose(); return; }
            const symbol = target.getBoundingClientRect();
            const width = card.offsetWidth;
            const margin = 12;
            const left = Math.max(margin, Math.min(window.innerWidth - width - margin,
                symbol.left + symbol.width / 2 - width / 2));
            const top = Math.max(margin, symbol.bottom + 8);
            const maxHeight = Math.max(80, Math.min(620, window.innerHeight - top - margin));
            setPosition(previous => previous.left === left && previous.top === top && previous.maxHeight === maxHeight && previous.ready
                ? previous : { left, top, maxHeight, ready: true });
        };
        update();
        const observer = new ResizeObserver(update);
        if (cardRef.current) observer.observe(cardRef.current);
        window.addEventListener('resize', update);
        window.addEventListener('scroll', update, true);
        return () => {
            observer.disconnect();
            window.removeEventListener('resize', update);
            window.removeEventListener('scroll', update, true);
        };
    }, [target, content, onClose]);

    useLayoutEffect(() => {
        const outside = (event: PointerEvent) => {
            const path = event.composedPath();
            if (path.some(el => el instanceof Element && el.closest('.cm-tooltip'))) return;
            const targetRect = target.getBoundingClientRect();
            // KaTeX's multiline vlists can sit transparently above a marked
            // symbol. Treat the symbol's visible rectangle as part of the
            // target even when that layout layer owns the pointer event.
            const insideTargetRect = event.clientX >= targetRect.left && event.clientX <= targetRect.right &&
                event.clientY >= targetRect.top && event.clientY <= targetRect.bottom;
            if (path.includes(target) || insideTargetRect ||
                path.some(item => item instanceof Element && item.matches('.math-explanation-popover'))) return;
            onClose();
        };
        document.addEventListener('pointerdown', outside, true);
        return () => {
            document.removeEventListener('pointerdown', outside, true);
        };
    }, [target, onClose]);

    return createPortal(
        // React portal clicks bubble to the workspace background, which blurs
        // the active editor for clicks outside a note.
        <section onClick={event => event.stopPropagation()} ref={cardRef} className="math-explanation-popover" data-explanation-popover="true"
            id={focus?.id} tabIndex={-1} role="dialog" aria-modal="false" aria-label={`Explanation for ${math}`}
            onKeyDown={event => {
                if (event.target !== event.currentTarget || event.ctrlKey || event.metaKey || event.altKey) return;
                const body = event.currentTarget.querySelector<HTMLElement>('.math-explanation-body');
                if (!body) return;
                const distance = ({ ArrowDown: 40, ArrowUp: -40, PageDown: body.clientHeight * 0.85,
                    PageUp: -body.clientHeight * 0.85, Home: -body.scrollHeight, End: body.scrollHeight })[event.key];
                if (distance === undefined) return;
                event.preventDefault(); event.stopPropagation(); body.scrollBy({ top: distance });
            }}
            style={{ left: position.left, top: position.top, maxHeight: position.maxHeight,
                zIndex: 10050 + (focus?.layer || 0), visibility: position.ready ? 'visible' : 'hidden' }}>
            {editing ? <header className="math-explanation-header">
                <span>Edit explanation</span>
                <div>
                    <button type="button" onClick={closeEditor} aria-label="Close explanation" title="Close (Esc)"><X size={15} /></button>
                </div>
            </header> : <header className="math-explanation-header">
                <span>Explanation</span>
                <div>
                    {source && <button type="button" onClick={() => setDraft(content)} aria-label="Edit explanation" title="Edit explanation"><Pencil size={14} /></button>}
                    <button type="button" onClick={onOpenTab} aria-label="Open explanation in tab" title="Open explanation in tab"><ExternalLink size={15} /></button>
                    <button type="button" onClick={() => onClose(true)} aria-label="Close explanation"><X size={15} /></button>
                </div>
            </header>}
            {error && <div role="alert" className="px-3 py-1 text-sm text-red-400">{error}</div>}
            <div className="math-explanation-body" data-explanation-draft={editing || undefined}>
                {editing ? <CodeMirrorEditor key="draft" explanationDraft content={draft} onChange={autosave}
                    isFocused macros={macros} focusDirection="end" onBlur={() => undefined}
                    parentLabel={parentLabel} visitedLabels={visitedLabels} /> :
                <CodeMirrorEditor key="preview" explanationSource={source} content={content} isReadOnly isFocused={false} macros={macros}
                    focusDirection={null} onBlur={() => undefined} parentLabel={parentLabel}
                    visitedLabels={visitedLabels || (parentLabel ? [parentLabel] : [])} />}
            </div>
        </section>, document.body
    );
}
