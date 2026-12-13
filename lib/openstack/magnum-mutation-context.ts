import "server-only";

import { getServicePolicy } from "@/lib/deployment-config";
import { guardMutationContext } from "@/lib/mutation-context";
import { mutationFailure, type MutationScope } from "@/lib/mutations";
import { isServiceEnabled } from "@/lib/service-policy";

export async function guardMagnumMutationContext(scope: MutationScope) {
  const guarded = await guardMutationContext(scope);
  if (!guarded.ok) return guarded;
  const active = guarded.context.scope;
  if (!isServiceEnabled(getServicePolicy(), "container-infra", active.regionId)) {
    return {
      ok: false,
      result: mutationFailure({
        code: "service-unavailable", message: "Kubernetes is unavailable in this region.", retryable: false,
      }, active),
    } as const;
  }
  return guarded;
}
