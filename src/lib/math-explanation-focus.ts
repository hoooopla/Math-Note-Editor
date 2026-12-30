/** Focus order for nonmodal explanation portals, including pending lazy loads. */
export interface ExplanationFocus {
    id: string;
    layer: number;
    target: HTMLElement;
    card: HTMLElement | null;
    keyboard: boolean;
    pendingFocus: boolean;
    close: (restore?: boolean) => void;
    fallback: () => void;
}
let sequence = 0;
const entries: ExplanationFocus[] = [];
const selector = 'button, a[href], input, select, textarea, [tabindex], [contenteditable="true"]';
function tabbable(element: HTMLElement) {
    return element.tabIndex >= 0 && !element.matches(':disabled') && !element.closest('[inert], [aria-hidden="true"]')
        && element.getClientRects().length > 0 && getComputedStyle(element).visibility !== 'hidden';
}
function inCard(element: Element | null) { return entries.find(entry => entry.card?.contains(element)); }
function ownsFocus(entry: ExplanationFocus, active: Element | null) {
    let owner = inCard(active);
    while (owner) {
        if (owner === entry) return true;
        owner = inCard(owner.target);
    }
    return false;
}
function logicalOrder() {
    const order: HTMLElement[] = [];
    const append = (element: HTMLElement) => {
        order.push(element);
        const entry = entries.find(item => item.target === element && item.card);
        if (entry?.card) for (const child of entry.card.querySelectorAll<HTMLElement>(selector)) if (tabbable(child)) append(child);
    };
    for (const element of document.querySelectorAll<HTMLElement>(selector)) {
        if (tabbable(element) && !inCard(element)) append(element);
    }
    return order;
}
function keydown(event: KeyboardEvent) {
    const top = entries.at(-1);
    const active = document.activeElement as HTMLElement | null;
    if (!top || !active) return;
    // A modal opened above an explanation owns its own keys.
    const modal = active.closest('[role="dialog"][aria-modal="true"]');
    if (modal && !top.card?.contains(modal)) return;
    if (active.closest('[data-explanation-draft]')) return;
    const cardEntry = inCard(active);
    const editingOutside = !cardEntry && active.matches('input, textarea, select, [contenteditable="true"]');
    if (event.key === 'Escape' && !editingOutside) {
        event.preventDefault(); event.stopImmediatePropagation(); top.close(true); return;
    }
    for (const entry of entries) if (!entry.card) entry.pendingFocus = false;
    if (event.key !== 'Tab' || event.ctrlKey || event.metaKey || event.altKey || editingOutside) return;
    const order = logicalOrder();
    let next: HTMLElement | undefined;
    if (cardEntry?.card === active) {
        const anchor = order.indexOf(cardEntry.target);
        next = order[anchor + (event.shiftKey ? 0 : 1)];
    } else {
        const index = order.indexOf(active);
        if (index < 0) return;
        next = order[index + (event.shiftKey ? -1 : 1)];
    }
    // Intervene only at an explanation's logical boundaries, not in ordinary
    // controls or an editable CodeMirror's Tab/indentation handling.
    if (!cardEntry && !entries.some(entry => entry.target === active) && !inCard(next || null)) return;
    if (!next) return; // Let the browser leave the document at its outer edge.
    event.preventDefault(); event.stopImmediatePropagation(); next.focus();
}
function pointerdown() { for (const entry of entries) entry.pendingFocus = false; }
function focusin(event: FocusEvent) {
    for (const entry of entries) if (!entry.card && event.target !== entry.target) entry.pendingFocus = false;
}
// Keep the parent chain mounted if an external refresh removes an anchor
// while a draft is open. Apply still verifies the original document.
export function hasExplanationDraft(target: HTMLElement): boolean {
    const item = entries.find(entry => entry.target === target);
    return !!item?.card && (!!item.card.querySelector('[data-explanation-draft]') ||
        entries.some(child => item.card!.contains(child.target) && hasExplanationDraft(child.target)));
}

let observer: MutationObserver | null = null;
function watch() {
    if (entries.length !== 1) return;
    document.addEventListener('keydown', keydown, true);
    document.addEventListener('pointerdown', pointerdown, true);
    document.addEventListener('focusin', focusin, true);
    observer = new MutationObserver(() => {
        for (const entry of [...entries].reverse()) if (!entry.target.isConnected && !hasExplanationDraft(entry.target)) {
            const active = document.activeElement;
            entry.close(entry.keyboard && (ownsFocus(entry, active) || active === document.body));
        }
    });
    observer.observe(document.body, { childList: true, subtree: true });
}
export function registerExplanation(target: HTMLElement, keyboard: boolean, close: ExplanationFocus['close'], fallback: () => void): ExplanationFocus {
    const layer = ++sequence;
    const entry: ExplanationFocus = { id: `math-explanation-${layer}`, layer, target, card: null, keyboard, pendingFocus: keyboard, close, fallback };
    target.setAttribute('aria-expanded', 'true');
    target.setAttribute('aria-controls', entry.id);
    target.setAttribute('aria-busy', 'true');
    entries.push(entry); watch();
    return entry;
}
export function attachExplanation(entry: ExplanationFocus, card: HTMLElement) {
    if (!entries.includes(entry)) return;
    entry.card = card;
    entry.target.removeAttribute('aria-busy');
    if (entry.keyboard && entry.pendingFocus && document.activeElement === entry.target) card.focus({ preventScroll: true });
    entry.pendingFocus = false;
}
export function disposeExplanation(entry: ExplanationFocus, restore: boolean) {
    const index = entries.indexOf(entry);
    if (index < 0) return;
    for (const child of [...entries].reverse()) if (entry.card?.contains(child.target)) child.close(false);
    entries.splice(entries.indexOf(entry), 1);
    entry.target.setAttribute('aria-expanded', 'false');
    entry.target.removeAttribute('aria-controls');
    entry.target.removeAttribute('aria-busy');
    if (!entries.length) {
        document.removeEventListener('keydown', keydown, true);
        document.removeEventListener('pointerdown', pointerdown, true);
        document.removeEventListener('focusin', focusin, true);
        observer?.disconnect(); observer = null;
    }
    if (restore) {
        if (entry.target.isConnected) entry.target.focus({ preventScroll: true });
        else entry.fallback();
    }
}
