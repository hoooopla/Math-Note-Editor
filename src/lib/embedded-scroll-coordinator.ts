interface PanelScrollState {
    lastScrollTop: number;
    userScrollVersion: number;
    userIntentVersion: number;
    scrolling: boolean;
    idleTimer: ReturnType<typeof setTimeout> | null;
    subscribers: Set<(scrolling: boolean) => void>;
    handleScroll: () => void;
    handleUserIntent: () => void;
    handleWheel: (event: WheelEvent) => void;
    expectedProgrammaticScrollTop: number | null;
    pendingWheelInput: number[];
    preciseWheelInput: boolean;
    lastWheelAt: number;
    wheelAnchor: { element: HTMLElement; documentTop: number; text: string | null } | null;
    stabilizationFrame: number | null;
    stabilizationAnchor: HTMLElement | null;
    stabilizationAnchorTop: number;
    stabilizationUntil: number;
    guardReferences: number;
    cleanupTimer: ReturnType<typeof setTimeout> | null;
}

const panelStates = new WeakMap<HTMLElement, PanelScrollState>();

function appendWheelInput(steps: number[], movement: number) {
    if (movement === 0) return;
    if (steps.length && Math.sign(steps[steps.length - 1]) === Math.sign(movement)) steps[steps.length - 1] += movement;
    else steps.push(movement);
}

function clampPendingInputAtBoundary(panel: HTMLElement, state: PanelScrollState) {
    const maximum = Math.max(0, panel.scrollHeight - panel.clientHeight);
    if (state.lastScrollTop > 0.5 && state.lastScrollTop < maximum - 0.5) return;
    // Input blocked by a document edge must not oppose the next reversal.
    // Preserve the intermediate path: an inward step followed by an oversized
    // outward step may be delivered separately or cancel at the boundary.
    let position = Math.max(0, Math.min(maximum, state.lastScrollTop));
    const steps: number[] = [];
    for (const movement of state.pendingWheelInput) {
        const next = Math.max(0, Math.min(maximum, position + movement));
        appendWheelInput(steps, next - position);
        position = next;
    }
    state.pendingWheelInput = steps;
}

// Scroll events need not pair one-to-one with wheel events. Keep the pending
// path, including reversals, so both an intermediate step and its coalesced net
// movement are allowed. Merge adjacent steps to keep ordinary gestures small.
function pendingWheelBounds(steps: number[]) {
    let position = 0, min = 0, max = 0;
    for (const step of steps) {
        position += step;
        min = Math.min(min, position);
        max = Math.max(max, position);
    }
    return { min, max };
}

function consumeWheelInput(state: PanelScrollState, movement: number) {
    if (Math.abs(movement) < 0.000001) return;
    let position = 0;
    for (let index = 0; index < state.pendingWheelInput.length; index++) {
        const next = position + state.pendingWheelInput[index];
        if (movement >= Math.min(position, next) - 0.5 && movement <= Math.max(position, next) + 0.5) {
            // Consume the earliest matching prefix. Later input may still be
            // delivered separately, even when the newest wheel reversed it.
            const remainder = next - Math.max(Math.min(position, next), Math.min(Math.max(position, next), movement));
            state.pendingWheelInput.splice(0, index + 1);
            if (Math.abs(remainder) >= 0.000001) state.pendingWheelInput.unshift(remainder);
            return;
        }
        position = next;
    }
}

function wheelAnchorDocumentTop(panel: HTMLElement, state: PanelScrollState) {
    const anchor = state.wheelAnchor;
    if (!anchor?.element.isConnected || !panel.contains(anchor.element) || anchor.element.textContent !== anchor.text) return null;
    return anchor.element.getBoundingClientRect().top + panel.scrollTop;
}

function rememberWheelAnchorPosition(panel: HTMLElement, state: PanelScrollState) {
    const top = wheelAnchorDocumentTop(panel, state);
    if (top === null || !state.wheelAnchor) { state.wheelAnchor = null; return; }
    state.wheelAnchor.documentTop = top;
    const viewport = panel.getBoundingClientRect();
    const readingY = viewport.top + Math.min(120, viewport.height / 4);
    const rect = state.wheelAnchor.element.getBoundingClientRect();
    // A still-visible anchor can drift far below the passage being read when
    // scrolling upward. Reflow between that passage and the old anchor must
    // not move the whole viewport. Refresh only after accepting the movement,
    // so an actual unwanted jump is still judged against the prior anchor.
    if (rect.top > readingY || rect.bottom <= readingY) {
        const replacement = captureWheelAnchor(panel);
        if (replacement) state.wheelAnchor = replacement;
    }
}

function captureWheelAnchor(panel: HTMLElement) {
    const viewport = panel.getBoundingClientRect();
    const y = viewport.top + Math.min(120, viewport.height / 4);
    const hit = document.elementFromPoint(viewport.left + viewport.width / 2, y);
    const selector = '.cm-line, .cm-math-block, [data-embed-nav-title="true"]';
    let anchor = hit?.closest<HTMLElement>(selector) ?? null;
    if (!anchor || !panel.contains(anchor)) {
        anchor = null;
        let nearest = Infinity;
        for (const candidate of panel.querySelectorAll<HTMLElement>(selector)) {
            const rect = candidate.getBoundingClientRect();
            if (rect.height <= 0 || rect.bottom <= viewport.top || rect.top >= viewport.bottom ||
                getComputedStyle(candidate).visibility === 'hidden') continue;
            const distance = Math.abs(rect.top - y);
            if (distance < nearest) { nearest = distance; anchor = candidate; }
        }
    }
    if (!anchor) return null;
    return { element: anchor, documentTop: anchor.getBoundingClientRect().top + panel.scrollTop, text: anchor.textContent };
}

function writePanelScrollPosition(panel: HTMLElement, state: PanelScrollState, scrollTop: number) {
    const bounded = Math.max(0, Math.min(scrollTop, panel.scrollHeight - panel.clientHeight));
    panel.scrollTop = bounded;
    // A height change can make the old position unreachable. Record the
    // browser's actual position immediately: assigning an already-clamped
    // position may emit no subsequent scroll event to update this state.
    state.expectedProgrammaticScrollTop = panel.scrollTop;
    state.lastScrollTop = panel.scrollTop;
    clampPendingInputAtBoundary(panel, state);
    rememberWheelAnchorPosition(panel, state);
}

function ensurePanelState(panel: HTMLElement): PanelScrollState {
    const existing = panelStates.get(panel);
    if (existing) {
        if (existing.cleanupTimer) {
            clearTimeout(existing.cleanupTimer);
            existing.cleanupTimer = null;
        }
        return existing;
    }
    const state: PanelScrollState = {
        lastScrollTop: panel.scrollTop,
        userScrollVersion: 0,
        userIntentVersion: 0,
        scrolling: false,
        idleTimer: null,
        subscribers: new Set(),
        handleScroll: () => undefined,
        handleUserIntent: () => undefined,
        handleWheel: () => undefined,
        expectedProgrammaticScrollTop: null,
        pendingWheelInput: [],
        preciseWheelInput: true,
        lastWheelAt: -Infinity,
        wheelAnchor: null,
        stabilizationFrame: null,
        stabilizationAnchor: null,
        stabilizationAnchorTop: 0,
        stabilizationUntil: 0,
        guardReferences: 0,
        cleanupTimer: null
    };
    const cancelStabilization = () => {
        if (state.stabilizationFrame !== null) cancelAnimationFrame(state.stabilizationFrame);
        state.stabilizationFrame = null;
        state.stabilizationAnchor = null;
        state.stabilizationUntil = 0;
    };
    const findStabilizationAnchor = () => {
        const panelRect = panel.getBoundingClientRect();
        const targetY = panelRect.top + Math.min(120, panelRect.height / 4);
        const nearestFor = (selector: string) => {
            let nearest: { element: HTMLElement; distance: number } | null = null;
            panel.querySelectorAll<HTMLElement>(selector).forEach(element => {
                const rect = element.getBoundingClientRect();
                if (rect.bottom <= panelRect.top || rect.top >= panelRect.bottom || rect.height <= 0) return;
                const distance = Math.abs(rect.top - targetY);
                if (!nearest || distance < nearest.distance) nearest = { element, distance };
            });
            return nearest?.element ?? null;
        };
        // Embedded titles are React-owned and survive CodeMirror's viewport
        // line recycling, so prefer them over ordinary .cm-line nodes.
        return nearestFor('[data-embed-nav-title="true"]') ?? nearestFor('.cm-line');
    };
    const beginStabilization = () => {
        cancelStabilization();
        const anchor = findStabilizationAnchor();
        if (!anchor) return;
        state.stabilizationAnchor = anchor;
        state.stabilizationAnchorTop = anchor.getBoundingClientRect().top;
        state.stabilizationUntil = performance.now() + 700;
        const stabilize = () => {
            const currentAnchor = state.stabilizationAnchor;
            if (!currentAnchor?.isConnected || state.scrolling || performance.now() > state.stabilizationUntil) {
                cancelStabilization();
                return;
            }
            const currentTop = currentAnchor.getBoundingClientRect().top;
            const visualDelta = currentTop - state.stabilizationAnchorTop;
            if (Math.abs(visualDelta) > 0.5) {
                const target = Math.max(
                    0,
                    Math.min(panel.scrollTop + visualDelta, panel.scrollHeight - panel.clientHeight)
                );
                if (Math.abs(target - panel.scrollTop) > 0.5) {
                    writePanelScrollPosition(panel, state, target);
                }
            }
            state.stabilizationFrame = requestAnimationFrame(stabilize);
        };
        state.stabilizationFrame = requestAnimationFrame(stabilize);
    };
    state.handleUserIntent = () => {
        cancelStabilization();
        state.userScrollVersion += 1;
        state.userIntentVersion += 1;
        state.expectedProgrammaticScrollTop = null;
        state.pendingWheelInput = [];
        state.preciseWheelInput = true;
        state.lastWheelAt = -Infinity;
        state.wheelAnchor = null;
    };
    state.handleWheel = event => {
        cancelStabilization();
        if (event.ctrlKey || !Number.isFinite(event.deltaY)) {
            state.handleUserIntent();
            return;
        }
        if (event.deltaY === 0) return;
        state.userScrollVersion += 1;
        state.userIntentVersion += 1;
        state.expectedProgrammaticScrollTop = null;
        const now = performance.now();
        // A long renderer task can delay scroll notification past the idle
        // window. Preserve its input when the compositor has already moved.
        if (now - state.lastWheelAt > 700 && Math.abs(panel.scrollTop - state.lastScrollTop) <= 0.5) {
            state.pendingWheelInput = [];
            state.preciseWheelInput = true;
            state.wheelAnchor = null;
        }
        state.lastWheelAt = now;
        if (Math.abs(panel.scrollTop - state.lastScrollTop) <= 0.5) clampPendingInputAtBoundary(panel, state);
        // Line/page units have browser-specific pixel distances. An unusually
        // long unconsumed reversal sequence is similarly ambiguous. In either
        // case keep idle stabilization, but do not guess a movement limit.
        if (event.deltaMode !== WheelEvent.DOM_DELTA_PIXEL) state.preciseWheelInput = false;
        if (state.preciseWheelInput) {
            const steps = state.pendingWheelInput;
            appendWheelInput(steps, event.deltaY);
            if (steps.length > 256) {
                state.pendingWheelInput = [];
                state.preciseWheelInput = false;
            }
        }
        // Reuse a still-visible anchor without resetting its layout baseline
        // on every wheel event. Hit-testing a large nested tree can force work.
        const anchor = state.wheelAnchor;
        const rect = anchor?.element.getBoundingClientRect();
        const viewport = panel.getBoundingClientRect();
        if (wheelAnchorDocumentTop(panel, state) === null || !rect || rect.bottom <= viewport.top || rect.top >= viewport.bottom) {
            state.wheelAnchor = captureWheelAnchor(panel);
        }
    };
    state.handleScroll = () => {
        const nextScrollTop = panel.scrollTop;
        const scrollDelta = nextScrollTop - state.lastScrollTop;
        const wasExpectedProgrammaticScroll = state.expectedProgrammaticScrollTop !== null
            && Math.abs(nextScrollTop - state.expectedProgrammaticScrollTop) <= 0.5;
        if (wasExpectedProgrammaticScroll) {
            state.expectedProgrammaticScrollTop = null;
            state.lastScrollTop = nextScrollTop;
            clampPendingInputAtBoundary(panel, state);
            rememberWheelAnchorPosition(panel, state);
            return;
        }
        // Embedded heights settle only after the 180 ms scroll-idle boundary.
        // Keep the gesture direction through that first measurement pass so a
        // delayed browser/CodeMirror anchor correction cannot visibly reverse
        // the viewport after the user's fingers have just stopped. Pointer and
        // keyboard intent clear this guard immediately in handleUserIntent.
        const wheelIsActive = performance.now() - state.lastWheelAt <= 700;
        const anchorTop = wheelIsActive ? wheelAnchorDocumentTop(panel, state) : null;
        const layoutDelta = anchorTop !== null && state.wheelAnchor
            ? anchorTop - state.wheelAnchor.documentTop : 0;
        // A height correction can reverse scrollTop while keeping the text
        // perfectly still. Judge motion relative to the same visible content,
        // preserving valid compensation instead of turning it into a jump.
        const visualScrollDelta = scrollDelta - layoutDelta;
        const { min, max } = pendingWheelBounds(state.pendingWheelInput);
        if (wheelIsActive && state.preciseWheelInput && anchorTop !== null &&
            (visualScrollDelta < min - 0.5 || visualScrollDelta > max + 0.5)) {
            // Only correct movement the same unchanged visual anchor proves
            // is outside *all* pending input. DOM recycling can invalidate the
            // anchor; missing evidence must not reject a real gesture.
            const intendedMovement = Math.max(min, Math.min(max, visualScrollDelta));
            consumeWheelInput(state, intendedMovement);
            writePanelScrollPosition(panel, state, state.lastScrollTop + layoutDelta + intendedMovement);
            return;
        }
        state.expectedProgrammaticScrollTop = null;
        if (wheelIsActive) consumeWheelInput(state, visualScrollDelta);
        // Scroll events caused by an anchor correction must not invalidate that
        // same transaction. Every other movement is user or browser intent and
        // cancels pending corrections in either direction.
        if (!wasExpectedProgrammaticScroll && Math.abs(nextScrollTop - state.lastScrollTop) > 0.5) {
            state.userScrollVersion += 1;
        }
        state.lastScrollTop = nextScrollTop;
        clampPendingInputAtBoundary(panel, state);
        rememberWheelAnchorPosition(panel, state);
        if (!state.scrolling) {
            state.scrolling = true;
            state.subscribers.forEach(subscriber => subscriber(true));
        }
        if (state.idleTimer) clearTimeout(state.idleTimer);
        state.idleTimer = setTimeout(() => {
            state.scrolling = false;
            state.idleTimer = null;
            beginStabilization();
            state.subscribers.forEach(subscriber => subscriber(false));
        }, 180);
    };
    panel.addEventListener("scroll", state.handleScroll, { passive: true });
    panel.addEventListener("wheel", state.handleWheel, { passive: true, capture: true });
    panel.addEventListener("touchmove", state.handleUserIntent, { passive: true, capture: true });
    // Sidebar, toolbar, and tab actions can deliberately navigate this panel
    // without an event inside it. End the preceding wheel gesture first.
    const intentTarget = panel.ownerDocument.defaultView || panel.ownerDocument;
    intentTarget.addEventListener("pointerdown", state.handleUserIntent, { passive: true, capture: true });
    intentTarget.addEventListener("keydown", state.handleUserIntent, { capture: true });
    panelStates.set(panel, state);
    return state;
}

function releasePanelState(panel: HTMLElement, state: PanelScrollState) {
    if (state.subscribers.size > 0 || state.guardReferences > 0) return;
    if (state.cleanupTimer) clearTimeout(state.cleanupTimer);
    // CodeMirror may remove every embedded widget for only a few frames while
    // it swaps viewport ranges. Preserve the panel's active-scroll state across
    // that gap; otherwise newly mounted widgets believe the same gesture is
    // idle and overwrite their settled height with partial geometry.
    state.cleanupTimer = setTimeout(() => {
        state.cleanupTimer = null;
        if (state.subscribers.size > 0 || state.guardReferences > 0) return;
        panel.removeEventListener("scroll", state.handleScroll);
        panel.removeEventListener("wheel", state.handleWheel, true);
        panel.removeEventListener("touchmove", state.handleUserIntent, true);
        const intentTarget = panel.ownerDocument.defaultView || panel.ownerDocument;
        intentTarget.removeEventListener("pointerdown", state.handleUserIntent, true);
        intentTarget.removeEventListener("keydown", state.handleUserIntent, true);
        if (state.idleTimer) clearTimeout(state.idleTimer);
        if (state.stabilizationFrame !== null) cancelAnimationFrame(state.stabilizationFrame);
        state.stabilizationFrame = null;
        state.stabilizationAnchor = null;
        state.stabilizationUntil = 0;
        panelStates.delete(panel);
    }, 1500);
}

export function subscribeToEmbeddedPanelScroll(panel: HTMLElement, subscriber: (scrolling: boolean) => void) {
    const state = ensurePanelState(panel);
    state.subscribers.add(subscriber);
    subscriber(state.scrolling);
    return () => {
        state.subscribers.delete(subscriber);
        releasePanelState(panel, state);
    };
}

export function registerEmbeddedPanelScrollGuard(panel: HTMLElement) {
    const state = ensurePanelState(panel);
    state.guardReferences += 1;
    return () => {
        state.guardReferences = Math.max(0, state.guardReferences - 1);
        releasePanelState(panel, state);
    };
}

export function getEmbeddedPanelScrollVersion(panel: HTMLElement) {
    return ensurePanelState(panel).userScrollVersion;
}

/** Explicit input, excluding browser scroll clamping and layout corrections. */
export function getEmbeddedPanelUserIntentVersion(panel: HTMLElement) {
    return ensurePanelState(panel).userIntentVersion;
}

export function isEmbeddedPanelScrolling(panel: HTMLElement) {
    const state = panelStates.get(panel);
    if (!state) return false;
    // A wheel event can make CodeMirror recycle viewport DOM before the
    // browser emits the corresponding scroll event. Treat that short intent
    // window as active scrolling too, so destroy/remount measurements cannot
    // publish partial nested geometry between those two events.
    return state.scrolling || performance.now() - state.lastWheelAt <= 700;
}

export function setEmbeddedPanelScrollTop(panel: HTMLElement, scrollTop: number) {
    const state = ensurePanelState(panel);
    writePanelScrollPosition(panel, state, scrollTop);
}
