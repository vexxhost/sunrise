"use client";

import type { UseQueryResult } from "@tanstack/react-query";
import { RefreshCw } from "lucide-react";

import { Button } from "@/components/ui/button";
import type { Network } from "@/types/openstack";

type CatalogQuery<T> = Pick<
  UseQueryResult<T[]>,
  "data" | "isError" | "isFetching" | "isPending" | "refetch"
>;

export type NetworkCatalog = CatalogQuery<Network>;

export function NetworkCatalogStatus<T>({
  catalog,
  forPicker = false,
  resource = "network",
  disabled,
  onRetryFocus,
}: {
  catalog: CatalogQuery<T>;
  forPicker?: boolean;
  resource?: "network" | "subnet";
  disabled?: boolean;
  onRetryFocus: () => void;
}) {
  const { data, isError, isFetching, isPending, refetch } = catalog;
  if (!isError) {
    if (!forPicker || data?.length) return null;
    return (
      <p role="status" className="text-xs text-muted-foreground">
        {isPending ? `Loading ${resource}s...` : `No ${resource}s available.`}
      </p>
    );
  }

  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
      <p role="status" className="text-xs text-muted-foreground">
        {data?.length
          ? `Could not refresh the ${resource} catalog.`
          : forPicker
            ? `Could not load ${resource}s.`
            : resource === "subnet"
              ? "Could not load subnet details."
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
        Retry {resource}s
      </Button>
    </div>
  );
}
