"use client";

import { useRef } from "react";

export function useDialogFocusReturn() {
  const triggerRef = useRef<HTMLButtonElement>(null);
  const skipNext = useRef(false);

  function skipFocusReturn() {
    skipNext.current = true;
  }

  function onCloseAutoFocus(event: Event) {
    if (skipNext.current) {
      skipNext.current = false;
      event.preventDefault();
      return;
    }

    const trigger = triggerRef.current;
    if (!trigger?.getClientRects().length || trigger.disabled) return;

    trigger.focus({ preventScroll: true });
    if (trigger.ownerDocument.activeElement === trigger) event.preventDefault();
  }

  return { triggerRef, onCloseAutoFocus, skipFocusReturn };
}
