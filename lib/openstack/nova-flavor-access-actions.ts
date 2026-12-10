"use server";

import { unstable_rethrow } from "next/navigation";
import { z } from "zod";

import { getServicePolicy } from "@/lib/deployment-config";
import { guardMutationContext } from "@/lib/mutation-context";
import {
  mutationErrorForStatus,
  mutationFailure,
  mutationSuccess,
  type MutationResult,
  type MutationScope,
} from "@/lib/mutations";
import { isServiceEnabled } from "@/lib/service-policy";
import { executeOpenStackMutation } from "./mutations";
import { OpenStackConnectionError, OpenStackRequestError } from "./request";
import { openstackRequest } from "./request-server";

const nova = { serviceType: "compute", serviceName: "nova" } as const;
const flavorIdSchema = z.string().min(1).max(255)
  .regex(/^(?! )[A-Za-z0-9._ -]+(?<! )$/)
  .refine((id) => id !== "." && id !== "..");
const projectIdSchema = z.string().trim().min(1).max(255).regex(/^[^\s\p{C}]+$/u);
const accessSchema = z.object({
  flavor_access: z.array(z.object({
    flavor_id: flavorIdSchema,
    tenant_id: projectIdSchema,
  })),
});
const changeSchema = z.strictObject({
  kind: z.enum(["grant", "revoke"]),
  projectId: projectIdSchema,
});

export async function listNovaFlavorAccess(
  scope: MutationScope,
  flavorId: string,
): Promise<MutationResult<string[]>> {
  const parsedId = flavorIdSchema.safeParse(flavorId);
  if (!parsedId.success) {
    return mutationFailure(
      { code: "validation-failed", message: "Invalid flavor ID.", retryable: false },
      scope,
    );
  }
  const guarded = await guardMutationContext(scope);
  if (!guarded.ok) return guarded.result;
  const active = guarded.context.scope;
  if (!isServiceEnabled(getServicePolicy(), "compute", active.regionId!)) {
    return mutationFailure(
      {
        code: "service-unavailable",
        message: "Compute is unavailable in this region.",
        retryable: false,
      },
      active,
    );
  }

  try {
    const response = accessSchema.parse(await openstackRequest({
      ...nova,
      regionId: active.regionId!,
      path: `/flavors/${encodeURIComponent(parsedId.data)}/os-flavor-access`,
      errorMode: "throw",
    }));
    if (response.flavor_access.some((grant) => grant.flavor_id !== parsedId.data)) {
      throw new Error("Flavor access response contains an unexpected flavor ID.");
    }
    return mutationSuccess({
      data: [...new Set(response.flavor_access.map((grant) => grant.tenant_id))],
      scope: active,
      message: "Project access loaded.",
    });
  } catch (error) {
    unstable_rethrow(error);
    return mutationFailure(
      error instanceof OpenStackRequestError
        ? mutationErrorForStatus(error.status, "read flavor access")
        : {
            code: error instanceof OpenStackConnectionError
              ? "network-error" : "invalid-response",
            message: "Could not read the flavor's project access.",
            retryable: true,
          },
      active,
    );
  }
}

export async function changeNovaFlavorAccess(
  scope: MutationScope,
  flavorId: string,
  input: z.input<typeof changeSchema>,
): Promise<MutationResult<null>> {
  const change = changeSchema.safeParse(input);
  if (!change.success) {
    return mutationFailure(
      { code: "validation-failed", message: "Enter a valid project ID.", retryable: false },
      scope,
    );
  }

  // Nova only returns an access list for a private flavor.
  const access = await listNovaFlavorAccess(scope, flavorId);
  if (!access.ok) return access;
  const { kind, projectId } = change.data;
  const grant = kind === "grant";
  if (access.data.includes(projectId) === grant) {
    return mutationFailure(
      {
        code: "conflict",
        message: grant
          ? "This project already has access."
          : "This project no longer has access.",
        retryable: false,
      },
      access.scope,
    );
  }
  return executeOpenStackMutation({
    ...nova,
    scope: access.scope,
    apiVersion: "compute 2.7",
    path: `/flavors/${encodeURIComponent(flavorId)}/action`,
    method: "POST",
    body: { [grant ? "addTenantAccess" : "removeTenantAccess"]: { tenant: projectId } },
    actionLabel: grant ? "grant flavor access" : "revoke flavor access",
    successMessage: grant ? "Flavor access granted." : "Flavor access revoked.",
  });
}
