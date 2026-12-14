"use client";

import { skipToken, useQuery, useQueryClient } from "@tanstack/react-query";
import { useMemo } from "react";
import type { MutationScope } from "@/lib/mutations";

export type IamRoleRecovery =
  | { action: "create"; name: string }
  | { action: "delete"; name: string; roleId: string };

function recoveryKey({ action, name }: Pick<IamRoleRecovery, "action" | "name">) {
  return JSON.stringify([action, name.toLowerCase()]);
}

export function useIamRoleRecovery(scope: MutationScope, activeRoleArn: string) {
  const queryClient = useQueryClient();
  const { projectId, regionId } = scope;
  const queryKey = useMemo(
    () => ["s3", projectId, "iam-role-recovery", regionId, activeRoleArn],
    [projectId, regionId, activeRoleArn],
  );
  const { data } = useQuery<ReadonlyMap<string, IamRoleRecovery>>({
    queryKey,
    queryFn: skipToken,
    gcTime: Infinity,
  });
  const remember = (recovery: IamRoleRecovery) =>
    queryClient.setQueryData<ReadonlyMap<string, IamRoleRecovery>>(
      queryKey,
      (current) => new Map(current).set(recoveryKey(recovery), recovery),
    );
  const forget = (recovery: IamRoleRecovery) =>
    queryClient.setQueryData<ReadonlyMap<string, IamRoleRecovery>>(queryKey, (current) => {
      const key = recoveryKey(recovery);
      if (current?.get(key) !== recovery) return current;
      const next = new Map(current);
      next.delete(key);
      return next;
    });

  const find = (action: IamRoleRecovery["action"], name: string) =>
    data?.get(recoveryKey({ action, name }));

  return { entries: data, find, remember, forget };
}
