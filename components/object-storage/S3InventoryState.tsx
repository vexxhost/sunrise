"use client";

import { RefreshCw } from "lucide-react";
import type { ReactNode } from "react";
import { MutationAlert } from "@/components/mutations/MutationAlert";
import { Button } from "@/components/ui/button";
import type { S3InventoryStatus } from "@/lib/s3/inventory-summary";

export function S3InventoryState({
  resource,
  status,
  failure,
  onRetry,
  isFetching,
  deniedDetail,
  staleDetail,
  children,
}: {
  resource: "Bucket" | "Role";
  status: S3InventoryStatus;
  failure: string | null;
  onRetry: () => void;
  isFetching: boolean;
  deniedDetail: ReactNode;
  staleDetail: ReactNode;
  children: ReactNode;
}) {
  if (status === "ready") return children;
  if (status === "stale") {
    return (
      <>
        <MutationAlert
          variant="warning"
          title={`${resource} list could not be refreshed`}
        >
          {staleDetail}
        </MutationAlert>
        {children}
      </>
    );
  }

  const name = resource.toLowerCase();
  const title =
    status === "denied"
      ? `${resource} listing not permitted`
      : status === "unavailable"
        ? `${resource} list unavailable`
        : `Loading ${name}s`;
  return (
    <MutationAlert
      variant={
        status === "denied"
          ? "warning"
          : status === "unavailable"
            ? "error"
            : "info"
      }
      title={title}
    >
      <div className="space-y-2">
        {status === "denied" ? deniedDetail : failure ? <p>{failure}</p> : null}
        <Button
          type="button"
          size="sm"
          variant="outline"
          loading={isFetching}
          onClick={onRetry}
        >
          <RefreshCw />
          Retry {name} listing
        </Button>
      </div>
    </MutationAlert>
  );
}
