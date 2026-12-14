"use client";

import { useCallback, useRef, useState } from "react";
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
  queryKey,
  resetPages,
}: {
  remove: (targets: BrowserObjectRow[]) => Promise<RemoveSelectionResult>;
  queryKey: QueryKey;
  resetPages: () => void;
}) {
  const queryClient = useQueryClient();
  const [targets, setTargets] = useState<BrowserObjectRow[]>([]);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [outcome, setOutcome] = useState<
    ObjectRemovalResult | "unknown" | null
  >(null);
  const [refreshFailed, setRefreshFailed] = useState(false);
  const inFlight = useRef(false);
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
      setTargets(rows);
      setError(null);
      clearOutcome();
      setDialogOpen(true);
    },
    [clearOutcome, triggerRef],
  );

  const close = () => {
    if (!inFlight.current) setDialogOpen(false);
  };
  const confirm = async () => {
    if (!dialogOpen || !targets.length || inFlight.current) return;
    inFlight.current = true;
    setPending(true);
    setError(null);
    try {
      const result = await remove(targets).catch(() => undefined);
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
      setDialogOpen(false);
    } finally {
      inFlight.current = false;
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
