"use client";

import { useEffect, useRef } from "react";

export function useFocusOnFragment<T extends HTMLElement>(id: string) {
  const ref = useRef<T>(null);
  useEffect(() => {
    if (window.location.hash === `#${id}`)
      ref.current?.focus({ preventScroll: true });
  }, [id]);
  return ref;
}
