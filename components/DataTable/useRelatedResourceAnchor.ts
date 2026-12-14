"use client";

import { useEffect, useRef, useSyncExternalStore } from "react";
import { compactTableAnchor } from "./CompactTable";

function subscribeToFragment(onStoreChange: () => void) {
  window.addEventListener("hashchange", onStoreChange);
  window.addEventListener("popstate", onStoreChange);
  return () => {
    window.removeEventListener("hashchange", onStoreChange);
    window.removeEventListener("popstate", onStoreChange);
  };
}

const readFragment = () => window.location.hash.slice(1);
const noFragment = () => "";

export function useRelatedResourceAnchor(
  getRowId: (fragment: string) => string | undefined,
) {
  const sectionRef = useRef<HTMLElement>(null);
  const fragment = useSyncExternalStore(
    subscribeToFragment,
    readFragment,
    noFragment,
  );
  const rowId = fragment ? getRowId(fragment) : undefined;

  useEffect(() => {
    if (!rowId) return;
    // The target may arrive after the initial page navigation.
    const frame = window.requestAnimationFrame(() => {
      const compact = document.getElementById(compactTableAnchor(fragment));
      const element = compact?.getClientRects().length
        ? compact
        : document.getElementById(fragment);
      if (element && sectionRef.current?.contains(element)) {
        element.scrollIntoView({ block: "start", inline: "nearest" });
      }
    });
    return () => window.cancelAnimationFrame(frame);
  }, [fragment, rowId]);

  return { sectionRef, rowId, tableKey: rowId ? fragment : undefined };
}
