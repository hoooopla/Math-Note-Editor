import { flushSync } from "react-dom";

// React can still be preparing a distant root when a fast scroll brings
// it on screen. Recheck those mounts until they commit or leave the tree.
type Mount = { panel: HTMLElement; host: HTMLElement; render: () => void; submittedAt?: number };
const waiting = new Map<HTMLElement, Mount>();
let queued = false;
let frame: number | undefined;

function drain() {
    const now = performance.now();
    const bounds = new Map<HTMLElement, DOMRect>();
    const urgent: Array<() => void> = [];
    const background: Array<() => void> = [];
    for (const [dom, item] of waiting) {
        const { panel, host, render } = item;
        // Missing or circular targets intentionally render an empty body.
        if (!dom.isConnected || host.firstChild || (item.submittedAt !== undefined && now - item.submittedAt > 500)) {
            waiting.delete(dom);
            continue;
        }
        const viewport = bounds.get(panel) ?? panel.getBoundingClientRect();
        bounds.set(panel, viewport);
        const rect = dom.getBoundingClientRect();
        const distance = Math.max(rect.top - viewport.bottom, viewport.top - rect.bottom);
        if (panel.getAttribute('aria-hidden') !== 'true' && distance < viewport.height) {
            waiting.delete(dom);
            urgent.push(render);
        } else if (item.submittedAt === undefined) {
            item.submittedAt = now;
            background.push(render);
        }
    }
    if (urgent.length) flushSync(() => urgent.forEach(render => render()));
    for (const render of background) render();
    if (waiting.size && frame === undefined) {
        frame = requestAnimationFrame(() => {
            frame = undefined;
            drain();
        });
    }
}

export function scheduleEmbeddedMount(dom: HTMLElement, panel: HTMLElement, host: HTMLElement, render: () => void) {
    waiting.set(dom, { panel, host, render });
    if (!queued) {
        queued = true;
        queueMicrotask(() => {
            queued = false;
            drain();
        });
    }
}

export function cancelEmbeddedMount(dom: HTMLElement) {
    waiting.delete(dom);
}
