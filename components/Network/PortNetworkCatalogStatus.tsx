"use client";

import type { UseQueryResult } from "@tanstack/react-query";
import { RefreshCw } from "lucide-react";

import { Button } from "@/components/ui/button";
import type { Network } from "@/types/openstack";

export type PortNetworkCatalog = Pick<
  UseQueryResult<Network[]>,
  "data" | "isError" | "isFetching" | "isPending" | "refetch"
>;

export function PortNetworkCatalogStatus({
  catalog,
  forPicker = false,
  disabled,
  onRetryFocus,
}: {
  catalog: PortNetworkCatalog;
  forPicker?: boolean;
  disabled?: boolean;
  onRetryFocus: () => void;
}) {
  const { data, isError, isFetching, isPending, refetch } = catalog;
  if (!isError) {
    if (!forPicker || data?.length) return null;
    return (
      <p role="status" className="text-xs text-muted-foreground">
        {isPending ? "Loading networks..." : "No networks available."}
      </p>
    );
  }

  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
      <p role="status" className="text-xs text-muted-foreground">
        {data?.length
          ? "Could not refresh the network catalog."
          : forPicker
            ? "Could not load networks."
            : "Could not load network names."}
      </p>
      <Button
        type="button"
        size="sm"
        variant="outline"
        loading={isFetching}
        disabled={disabled}
        onClick={() => {
          onRetryFocus();
          void refetch();
        }}
      >
        <RefreshCw className="size-4" />
        Retry networks
      </Button>
    </div>
  );
}
