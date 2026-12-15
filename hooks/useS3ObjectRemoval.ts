"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useQueryClient, type QueryKey } from "@tanstack/react-query";
import { useDialogFocusReturn } from "@/hooks/useDialogFocusReturn";
import { startObjectStorageCredentialRefresh } from "@/lib/s3/auth-navigation";
import type { BrowserObjectRow } from "@/lib/s3/browser-objects";
import type {
  ObjectRemovalResult,
  RemoveSelectionResult,
} from "@/lib/s3/object-removal";

export function useS3ObjectRemoval({
  remove,
  scope,
  queryKey,
  resetPages,
}: {
  remove: (targets: BrowserObjectRow[], signal: AbortSignal) => Promise<RemoveSelectionResult>;
  scope: string;
  queryKey: QueryKey;
  resetPages: () => void;
}) {
  const queryClient = useQueryClient();
  const [selection, setSelection] = useState<{ scope: string; targets: BrowserObjectRow[] } | null>(null);
  const dialogOpen = selection?.scope === scope;
  const targets = dialogOpen ? selection.targets : [];
  if (selection && !dialogOpen) setSelection(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [outcome, setOutcome] = useState<
    ObjectRemovalResult | "unknown" | null
  >(null);
  const [refreshFailed, setRefreshFailed] = useState(false);
  const inFlight = useRef<{ scope: string; controller: AbortController } | null>(null);
  useEffect(() => () => {
    if (inFlight.current?.scope === scope) inFlight.current.controller.abort();
  }, [scope]);
  const tableRegion = useRef<HTMLElement>(null);
  const { triggerRef, onCloseAutoFocus } = useDialogFocusReturn(
    () => tableRegion.current,
  );
  const clearOutcome = useCallback(() => {
    setOutcome(null);
    setRefreshFailed(false);
  }, []);

  const open = useCallback(
    (rows: BrowserObjectRow[], trigger: HTMLButtonElement | null) => {
      if (!rows.length || inFlight.current) return;
      triggerRef.current = trigger;
      setSelection({ scope, targets: rows });
      setError(null);
      clearOutcome();
    },
    [clearOutcome, scope, triggerRef],
  );

  const close = () => {
    if (!inFlight.current) setSelection(null);
  };
  const confirm = async () => {
    if (!dialogOpen || !targets.length || inFlight.current) return;
    const controller = new AbortController();
    inFlight.current = { scope, controller };
    setPending(true);
    setError(null);
    try {
      const result = await remove(targets, controller.signal).catch(() => undefined);
      if (controller.signal.aborted) return;
      if (result && !result.ok) {
        if (result.needsAuth) startObjectStorageCredentialRefresh();
        else setError(result.error);
        return;
      }

      // Discard the old selection even when the response was lost. A new
      // selection must come from the refreshed listing, not the old folder scan.
      triggerRef.current = null;
      setOutcome(result ?? "unknown");
      resetPages();
      try {
        await queryClient.invalidateQueries(
          { queryKey },
          { throwOnError: true },
        );
      } catch {
        setRefreshFailed(true);
      }
      setSelection(null);
    } finally {
      inFlight.current = null;
      setPending(false);
    }
  };
  return {
    tableRegion,
    open,
    close,
    confirm,
    onCloseAutoFocus,
    dialogOpen,
    targets,
    pending,
    error,
    outcome,
    refreshFailed,
    clearOutcome,
  };
}
