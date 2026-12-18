"use client";

import { useMemo, useState, useSyncExternalStore, type SetStateAction } from "react";

const stateKey = "sunriseInventoryPages";
const changeEvent = "sunrise:inventory-pages";
const empty: string[] = [];

function subscribe(notify: () => void) {
  window.addEventListener(changeEvent, notify);
  window.addEventListener("popstate", notify);
  return () => {
    window.removeEventListener(changeEvent, notify);
    window.removeEventListener("popstate", notify);
  };
}

function getSnapshot() {
  const value: unknown = window.history.state?.[stateKey];
  return typeof value === "string" ? value : null;
}

function getServerSnapshot() {
  return null;
}

function readPages(snapshot: string | null, scope: string | null): string[] {
  if (!snapshot || scope === null) return empty;
  try {
    const saved: unknown = JSON.parse(snapshot);
    if (Array.isArray(saved) && saved[0] === scope &&
      Array.isArray(saved[1]) && saved[1].every((cursor) => typeof cursor === "string")) {
      return saved[1];
    }
  } catch {
    // Older or unusable history entries start on page one.
  }
  return empty;
}

export function useInventoryPageHistory(scope: string | null) {
  const snapshot = useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);
  const saved = useMemo(() => readPages(snapshot, scope), [snapshot, scope]);
  const [local, setLocal] = useState<{ scope: typeof scope; snapshot: typeof snapshot; pages: string[] } | null>(null);
  const history = local && local.scope === scope && local.snapshot === snapshot ? local.pages : saved;

  function setHistory(update: SetStateAction<string[]>) {
    const pages = typeof update === "function" ? update(history) : update;
    if (pages === history) return;
    if (scope !== null) {
      try {
        // Preserve the router state and update this entry without adding a Back step or changing its URL.
        window.history.replaceState({ ...window.history.state, [stateKey]: JSON.stringify([scope, pages]) }, "");
        setLocal(null);
        window.dispatchEvent(new Event(changeEvent));
        return;
      } catch {
        // A browser history write can be throttled; paging still works until the user leaves.
      }
    }
    setLocal({ scope, snapshot, pages });
  }

  return [history, setHistory] as const;
}
