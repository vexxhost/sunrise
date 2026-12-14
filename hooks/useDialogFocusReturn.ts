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
    if (focus(trigger?.disabled ? null : trigger) || focus(getFallback?.())) {
      event.preventDefault();
    }
  }

  return { triggerRef, onCloseAutoFocus, skipFocusReturn };
}
