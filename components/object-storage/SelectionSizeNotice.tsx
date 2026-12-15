"use client";

import bytes from "bytes";
import { RefreshCw } from "lucide-react";
import { MutationAlert } from "@/components/mutations/MutationAlert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import type { SelectionSizeState } from "@/hooks/useS3SelectionSize";
import { startObjectStorageCredentialRefresh } from "@/lib/s3/auth-navigation";
import type { SelectionSizeProblem } from "@/lib/s3/selection-size";

const messages: Record<SelectionSizeProblem, string> = {
  incomplete: "Object Storage did not return a complete listing or size for every object. No total is available.",
  "too-large": "This selection exceeds the calculation limits. Try smaller folders or fewer items.",
  denied: "You do not have permission to read the size of every selected item.",
  "needs-auth": "Renew Object Storage access before calculating the selection size.",
  "scope-changed": "The active Object Storage scope changed. Select the items again in the current scope.",
  unavailable: "Object Storage could not finish the calculation. No total is available.",
};

export function SelectionSizeNotice({ state, onRetry }: {
  state: SelectionSizeState | null;
  onRetry: () => void;
}) {
  if (!state) return null;
  if (state.status === "pending") {
    return <p role="status" className="text-sm text-muted-foreground">Calculating size...</p>;
  }
  if (state.status === "failed") {
    const { problem } = state;
    const retry = problem === "incomplete" || problem === "unavailable";
    return (
      <MutationAlert title="Could not calculate size">
        <p>{messages[problem]}</p>
        {(retry || problem === "needs-auth") && (
          <Button type="button" variant="outline" size="sm" className="mt-2"
            onClick={retry ? onRetry : startObjectStorageCredentialRefresh}
          >
            <RefreshCw aria-hidden />
            {retry ? "Retry calculation" : "Renew access"}
          </Button>
        )}
      </MutationAlert>
    );
  }

  const { totalBytes, objectCount, folderCount } = state.size;
  return (
    <div role="status" className="flex flex-wrap items-center gap-2 rounded-md border p-3 text-sm">
      <span className="min-w-0 wrap-anywhere font-medium">{state.label}</span>
      <Badge variant="secondary">{bytes(totalBytes, { unitSeparator: " " })}</Badge>
      <span className="text-muted-foreground">
        {totalBytes} bytes across {objectCount} {objectCount === 1 ? "object" : "objects"}
        {folderCount > 0 && ` in ${folderCount} ${folderCount === 1 ? "folder" : "folders"}`}
      </span>
    </div>
  );
}
