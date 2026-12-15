"use client";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useRouter } from "next/navigation";
import { useEffect, useMemo } from "react";
import { startObjectStorageCredentialRefresh } from "@/lib/s3/auth-navigation";
import {
  S3InventoryScopeError,
  type S3InventoryScope,
} from "@/lib/s3/inventory-scope";
import { s3InventoryStatus } from "@/lib/s3/inventory-summary";

type Inventory = {
  ok: true;
  accessDenied?: boolean;
  activeRoleArn?: string;
};

type InventoryFailure = {
  ok: false;
  needsAuth: false;
  error: string;
  scopeChanged?: boolean;
};

export type InitialS3Inventory<T extends Inventory> = T | InventoryFailure;

export function useS3Inventory<T extends Inventory>({
  kind,
  scope: { projectId, regionId, roleArn },
  load,
  initialResult,
  restrictedReadId,
}: {
  kind: "buckets" | "roles";
  scope: S3InventoryScope;
  load: () => Promise<InitialS3Inventory<T> | { ok: false; needsAuth: true }>;
  initialResult: InitialS3Inventory<T>;
  restrictedReadId?: string;
}) {
  const router = useRouter();
  const queryClient = useQueryClient();
  const inventoryKey = useMemo(
    () => ["s3", projectId, kind, regionId, roleArn],
    [projectId, kind, regionId, roleArn],
  );
  useEffect(() => {
    // A server-side denial supersedes any inventory cached during prior access.
    if (restrictedReadId) {
      queryClient.removeQueries({ queryKey: inventoryKey, exact: true });
    }
  }, [inventoryKey, queryClient, restrictedReadId]);

  const query = useQuery({
    queryKey: restrictedReadId
      ? [...inventoryKey, restrictedReadId]
      : inventoryKey,
    queryFn: async () => {
      const result = await load();
      if (!result.ok && result.needsAuth) {
        startObjectStorageCredentialRefresh();
        throw new S3InventoryScopeError("Object Storage sign-in is required.");
      }
      if (
        result.ok
          ? result.activeRoleArn !== undefined &&
            result.activeRoleArn !== roleArn
          : result.scopeChanged
      ) {
        router.refresh();
        throw new S3InventoryScopeError(
          "The active Object Storage scope changed.",
        );
      }
      if (!result.ok) throw new Error(result.error);
      return result;
    },
    initialData: initialResult.ok ? initialResult : undefined,
    enabled: initialResult.ok,
    retry: false,
  });
  const scopeUnavailable = query.error instanceof S3InventoryScopeError;
  const inventory = scopeUnavailable ? undefined : query.data;
  const failure =
    query.error?.message ??
    (!initialResult.ok && !query.isFetchedAfterMount
      ? initialResult.error
      : null);
  return {
    inventory,
    failure,
    status: s3InventoryStatus(inventory, failure),
    scopeUnavailable,
    refetch: query.refetch,
    isFetching: query.isFetching,
    isRefetching: query.isRefetching,
  };
}
