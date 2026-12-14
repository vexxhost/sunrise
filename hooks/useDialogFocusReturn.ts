"use client";

import { useRef } from "react";

export function useDialogFocusReturn(getFallback?: () => HTMLElement | null) {
  const triggerRef = useRef<HTMLButtonElement>(null);
  const skipNext = useRef(false);

  function skipFocusReturn() {
    skipNext.current = true;
  }

  function focus(target: HTMLElement | null | undefined) {
    if (!target?.getClientRects().length) return false;
    target.focus({ preventScroll: true });
    return target.ownerDocument.activeElement === target;
  }

  function onCloseAutoFocus(event: Event) {
    if (skipNext.current) {
      skipNext.current = false;
      event.preventDefault();
      return;
    }

    const trigger = triggerRef.current;
    if (focus(trigger?.disabled ? null : trigger)) {
      event.preventDefault();
      return;
    }

    // A table refresh can replace the trigger without removing its resource.
    const key = trigger?.dataset.dialogFocusKey;
    if (trigger && key) {
      const buttons = trigger.ownerDocument.querySelectorAll<HTMLButtonElement>(
        "button[data-dialog-focus-key]:not(:disabled)",
      );
      for (const button of buttons) {
        if (button.dataset.dialogFocusKey === key && focus(button)) {
          event.preventDefault();
          return;
        }
      }
    }
    if (focus(getFallback?.())) {
      event.preventDefault();
    }
  }

  return { triggerRef, onCloseAutoFocus, skipFocusReturn };
}
