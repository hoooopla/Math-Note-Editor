import { useEffect, useRef, type RefObject } from 'react';

const dialogFocusStack: HTMLElement[] = [];

/** Keeps keyboard focus in an open dialog and returns it to its trigger. */
export function useDialogFocus(ref: RefObject<HTMLElement | null>, open: boolean, onEscape: () => void, initialSelector?: string) {
  const closeRef = useRef(onEscape);
  closeRef.current = onEscape;

  useEffect(() => {
    if (!open || !ref.current) return;
    const dialog = ref.current;
    dialogFocusStack.push(dialog);
    const hadTabIndex = dialog.hasAttribute('tabindex');
    if (!hadTabIndex) dialog.tabIndex = -1;
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const focusableSelector = 'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';
    const available = (item: HTMLElement) => !item.matches(':disabled') && !item.closest('[inert], [aria-hidden="true"]') && item.getClientRects().length > 0 && getComputedStyle(item).visibility !== 'hidden';
    const items = () => Array.from(dialog.querySelectorAll<HTMLElement>(focusableSelector)).filter(item => item.tabIndex >= 0 && available(item));
    const initial = () => {
      const requested = initialSelector ? dialog.querySelector<HTMLElement>(initialSelector) : null;
      return requested && available(requested) ? requested : items()[0] || dialog;
    };
    initial().focus();
    if (!dialog.contains(document.activeElement)) {
      const first = items()[0];
      if (first) first.focus();
      else dialog.focus();
    }
    // Editors can finish mounting after a dialog and take focus back. Restore
    // the dialog's initial focus after that frame, unless a child dialog opened.
    const settleFocus = requestAnimationFrame(() => {
      if (!dialog.isConnected || dialog.contains(document.activeElement)) return;
      const activeDialog = document.activeElement instanceof HTMLElement
        ? document.activeElement.closest('[role="dialog"]') : null;
      if (activeDialog && activeDialog !== dialog) return;
      initial().focus();
      if (!dialog.contains(document.activeElement)) items()[0]?.focus();
      if (!dialog.contains(document.activeElement)) dialog.focus();
    });

    let lastFocused = dialog.contains(document.activeElement) ? document.activeElement as HTMLElement : null;
    const keepFocusInside = (event: FocusEvent) => {
      if (dialogFocusStack.at(-1) !== dialog || !dialog.isConnected || !(event.target instanceof HTMLElement)) return;
      if (dialog.contains(event.target)) { lastFocused = event.target; return; }
      // A separately managed child dialog can receive focus. Registered parent
      // dialogs must still yield to the topmost dialog in this stack.
      const otherDialog = event.target.closest<HTMLElement>('[role="dialog"]');
      if (otherDialog && !dialogFocusStack.includes(otherDialog)) return;
      const target = lastFocused?.isConnected && dialog.contains(lastFocused) && available(lastFocused) ? lastFocused
        : initial();
      target.focus({ preventScroll: true });
    };

    const onKeyDown = (event: KeyboardEvent) => {
      if (!dialog.contains(document.activeElement)) return;
      if (event.target instanceof HTMLElement && event.target.closest('[role="dialog"]') !== dialog) return;
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        closeRef.current();
        return;
      }
      if (event.key !== 'Tab') return;
      const controls = items();
      if (!controls.length) { event.preventDefault(); dialog.focus(); return; }
      const first = controls[0], last = controls[controls.length - 1];
      if (document.activeElement === dialog || !controls.includes(document.activeElement as HTMLElement)) { event.preventDefault(); (event.shiftKey ? last : first).focus(); }
      else if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
      else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
    };
    dialog.addEventListener('keydown', onKeyDown);
    document.addEventListener('focusin', keepFocusInside, true);
    return () => {
      cancelAnimationFrame(settleFocus);
      dialog.removeEventListener('keydown', onKeyDown);
      document.removeEventListener('focusin', keepFocusInside, true);
      const index = dialogFocusStack.lastIndexOf(dialog);
      if (index >= 0) dialogFocusStack.splice(index, 1);
      if (!hadTabIndex) dialog.removeAttribute('tabindex');
      if (previous?.isConnected) previous.focus();
    };
  }, [ref, open, initialSelector]);
}
