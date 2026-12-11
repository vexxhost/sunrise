"use server";

import { unstable_rethrow } from "next/navigation";
import { z } from "zod";
import { getServicePolicy } from "@/lib/deployment-config";
import { guardMutationContext } from "@/lib/mutation-context";
import {
  mutationFailure,
  mutationSuccess,
  type MutationResult,
  type MutationScope,
} from "@/lib/mutations";
import type { OperationReadback } from "@/lib/operation-messages";
import { isServiceEnabled } from "@/lib/service-policy";
import { getOrder } from "./barbican-server";
import { OpenStackConnectionError, OpenStackRequestError } from "./request";

const uuid = z.uuid().toLowerCase();
const receiptSchema = z.object({
  id: uuid,
  type: z.enum(["key", "asymmetric"]),
});

function isResourceRef(ref: string | null, collection: string) {
  if (!ref) return false;
  const url = URL.parse(ref, "https://barbican.invalid");
  const path = url?.pathname.split("/").filter(Boolean);
  return path?.at(-2) === collection && uuid.safeParse(path.at(-1)).success;
}

export async function getBarbicanOrderStatus(
  scope: MutationScope,
  receipt: unknown,
): Promise<MutationResult<OperationReadback>> {
  const parsed = receiptSchema.safeParse(receipt);
  if (!parsed.success)
    return mutationFailure({
      code: "validation-failed", message: "Invalid key generation receipt.", retryable: false,
    }, scope);
  const guarded = await guardMutationContext(scope);
  if (!guarded.ok) return guarded.result;
  const active = guarded.context.scope;
  if (!isServiceEnabled(getServicePolicy(), "key-manager", active.regionId!))
    return mutationFailure({
      code: "service-unavailable", message: "Key Manager is unavailable in this region.", retryable: false,
    }, active);

  const { id, type } = parsed.data;
  try {
    // Barbican authorizes the order against the active project token. The
    // details response has no project ID or generated key payload.
    const order = await getOrder(id);
    if (order.id.toLowerCase() !== id || order.type !== type)
      return mutationFailure({
        code: "not-found", message: "Could not verify the submitted key order.", retryable: false,
      }, active);
    let data: OperationReadback = "unverified";
    if (order.status === "PENDING") data = "pending";
    if (order.status === "ERROR") data = "failed";
    if (order.status === "ACTIVE") {
      // Check the expected result reference without requesting it.
      const generated = type === "key"
        ? isResourceRef(order.secret_ref, "secrets")
        : isResourceRef(order.container_ref, "containers");
      if (generated) data = "succeeded";
    }
    return mutationSuccess({ scope: active, data, message: "Key order status checked." });
  } catch (error) {
    unstable_rethrow(error);
    const status = error instanceof OpenStackRequestError ? error.status : undefined;
    return mutationFailure({
      code: status === 403 ? "permission-denied" : "service-unavailable",
      message: "Could not verify key generation status.",
      retryable: error instanceof OpenStackConnectionError || status === 404 || status === 408 ||
        status === 429 || (status !== undefined && status >= 500),
    }, active);
  }
}
