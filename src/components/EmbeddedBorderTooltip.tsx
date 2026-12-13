import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { MathTitle } from './MathTitle';

const hoverDelay = 350;
const viewportPadding = 8;
const borderGap = 10;

type BorderHint = { body: HTMLElement; x: number; y: number; title: string; label: string; original?: string };

export function EmbeddedBorderTooltip() {
    const [hint, setHint] = useState<BorderHint | null>(null);
    const tooltip = useRef<HTMLDivElement>(null);

    useEffect(() => {
        let candidate: HTMLElement | null = null;
        let point = { x: 0, y: 0 };
        let timer: ReturnType<typeof setTimeout> | undefined;
        const dismiss = () => {
            if (!candidate) return;
            clearTimeout(timer);
            candidate = null;
            setHint(null);
        };
        const move = (event: PointerEvent) => {
            if (event.pointerType !== 'mouse') return;
            const hit = event.target instanceof Element ? event.target : null;
            const body = hit?.closest<HTMLElement>('[data-embed-border-title]') ?? null;
            if (event.buttons || !body || body.closest('[inert], [aria-hidden="true"], .cm-embedded-snapshot')) {
                if (candidate) dismiss();
                return;
            }
            const bounds = body.getBoundingClientRect();
            // Use the existing border and empty padding as the hit area. No
            // overlay sits between the pointer and the editor's text.
            const gutter = hit === body ? 6 : body.clientLeft;
            if (event.clientX < bounds.left || event.clientX >= bounds.left + gutter ||
                event.clientY < bounds.top || event.clientY >= bounds.bottom) {
                if (candidate) dismiss();
                return;
            }
            point = { x: bounds.left, y: event.clientY };
            if (body === candidate) return;
            dismiss();
            candidate = body;
            timer = setTimeout(() => {
                if (!body.isConnected || !body.dataset.embedBorderTitle || body.closest('[aria-hidden="true"]')) {
                    dismiss();
                    return;
                }
                setHint({ body, ...point, title: body.dataset.embedBorderTitle,
                    label: body.dataset.embedBorderLabel || '', original: body.dataset.embedBorderOriginal });
            }, hoverDelay);
        };
        const leave = (event: PointerEvent) => {
            if (!event.relatedTarget) dismiss();
        };
        const escape = (event: KeyboardEvent) => {
            if (event.key === 'Escape') dismiss();
        };

        document.addEventListener('pointermove', move, { passive: true });
        document.addEventListener('pointerout', leave, { passive: true });
        document.addEventListener('pointerdown', dismiss, true);
        document.addEventListener('keydown', escape, true);
        window.addEventListener('scroll', dismiss, { capture: true, passive: true });
        window.addEventListener('wheel', dismiss, { capture: true, passive: true });
        window.addEventListener('resize', dismiss);
        window.addEventListener('blur', dismiss);
        return () => {
            clearTimeout(timer);
            document.removeEventListener('pointermove', move);
            document.removeEventListener('pointerout', leave);
            document.removeEventListener('pointerdown', dismiss, true);
            document.removeEventListener('keydown', escape, true);
            window.removeEventListener('scroll', dismiss, true);
            window.removeEventListener('wheel', dismiss, true);
            window.removeEventListener('resize', dismiss);
            window.removeEventListener('blur', dismiss);
        };
    }, []);

    useLayoutEffect(() => {
        const element = tooltip.current;
        if (!hint || !element) return;
        const { width, height } = element.getBoundingClientRect();
        const leftRoom = hint.x - borderGap - viewportPadding;
        const fitsLeft = width <= leftRoom;
        const left = fitsLeft ? hint.x - borderGap - width : hint.x + borderGap;
        const top = fitsLeft ? hint.y - height / 2 : hint.y + borderGap;
        element.style.left = `${Math.max(viewportPadding, Math.min(left, window.innerWidth - width - viewportPadding))}px`;
        element.style.top = `${Math.max(viewportPadding, Math.min(top, window.innerHeight - height - viewportPadding))}px`;

        const observer = new ResizeObserver(() => {
            if (!hint.body.isConnected) setHint(null);
        });
        observer.observe(hint.body);
        return () => observer.disconnect();
    }, [hint]);

    if (!hint) return null;
    return createPortal(
        <div ref={tooltip} role="tooltip" data-testid="embedded-border-tooltip"
            className="pointer-events-none fixed z-[70] max-w-[min(16rem,calc(100vw-1rem))] select-none overflow-hidden rounded-md border border-outline bg-surface px-2.5 py-1.5 text-sm leading-snug text-primary [overflow-wrap:anywhere]">
            <MathTitle text={hint.title} className="font-semibold" />
            {hint.original && <div className="mt-0.5 text-xs text-secondary"><MathTitle text={hint.original} /></div>}
            {hint.label && <div data-testid="embedded-border-label" className="mt-1 border-t border-outline pt-1 font-mono text-xs text-secondary"><bdi dir="ltr">{hint.label}</bdi></div>}
        </div>, document.body
    );
}
