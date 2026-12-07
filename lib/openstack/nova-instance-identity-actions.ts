"use server";

import { z } from "zod";
import { guardMutationContext } from "@/lib/mutation-context";
import {
  mutationErrorForStatus,
  mutationFailure,
  mutationSuccess,
  normalizeMutationProjectId,
  type MutationResult,
  type MutationScope,
} from "@/lib/mutations";
import { executeOpenStackMutation } from "./mutations";
import { OpenStackConnectionError, OpenStackRequestError } from "./request";
import { openstackRequest } from "./request-server";
import {
  instanceDescription,
  instanceDisplayName,
  type InstanceIdentity,
} from "./nova-instance-identity";

const nova = {
  serviceType: "compute",
  serviceName: "nova",
  apiVersion: "compute 2.79",
} as const;
const uuid = z.uuid().toLowerCase();
const editInput = z.strictObject({
  expected: z.strictObject({
    name: z.string().max(255),
    description: z.string().max(255).nullable(),
  }),
  changes: z
    .strictObject({
      name: instanceDisplayName.optional(),
      description: instanceDescription.optional(),
    })
    .refine(
      ({ name, description }) =>
        name !== undefined || description !== undefined,
      "Change the display name or description.",
    ),
});
const identityResponse = z
  .object({
    server: z.object({
      id: uuid,
      tenant_id: z.string().min(1),
      name: z.string(),
      description: z.string().nullable(),
    }),
  })
  .transform(({ server }) => server);

function isOwnedInstance(
  server: z.output<typeof identityResponse>,
  id: string,
  projectId: string,
) {
  return (
    server.id === id &&
    normalizeMutationProjectId(server.tenant_id) ===
      normalizeMutationProjectId(projectId)
  );
}

export async function updateInstanceIdentityAction(
  scope: MutationScope,
  id: unknown,
  input: unknown,
): Promise<MutationResult<InstanceIdentity>> {
  const parsedId = uuid.safeParse(id);
  const parsed = editInput.safeParse(input);
  if (!parsedId.success || !parsed.success) {
    return mutationFailure(
      {
        code: "validation-failed",
        message: !parsedId.success
          ? "Select a valid instance."
          : (parsed.error?.issues[0]?.message ??
            "Review the instance details."),
        retryable: false,
      },
      scope,
    );
  }
  const guarded = await guardMutationContext(scope);
  if (!guarded.ok) return guarded.result;
  const active = guarded.context.scope;
  const serverId = parsedId.data;
  const path = `/servers/${serverId}`;
  let payload: unknown;
  try {
    payload = await openstackRequest({
      ...nova,
      regionId: active.regionId!,
      path,
      errorMode: "throw",
    });
  } catch (error) {
    if (error instanceof OpenStackRequestError) {
      return mutationFailure(
        mutationErrorForStatus(error.status, "read this instance"),
        active,
      );
    }
    return mutationFailure(
      {
        code:
          error instanceof OpenStackConnectionError
            ? "network-error"
            : "service-error",
        message:
          "The instance details could not be verified. Try again shortly.",
        retryable: true,
      },
      active,
    );
  }
  const current = identityResponse.safeParse(payload);
  if (!current.success) {
    return mutationFailure(
      {
        code: "invalid-response",
        message: "Nova did not return verifiable instance details.",
        retryable: true,
      },
      active,
    );
  }
  if (!isOwnedInstance(current.data, serverId, active.projectId)) {
    return mutationFailure(
      mutationErrorForStatus(403, "edit this instance"),
      active,
    );
  }

  const { expected, changes } = parsed.data;
  const { name, description } = current.data;
  // Only compare fields included in the edit so another field can change
  // without this request overwriting it.
  if (
    (changes.name !== undefined && expected.name !== name) ||
    (changes.description !== undefined && expected.description !== description)
  ) {
    return mutationFailure(
      {
        code: "conflict",
        message:
          "The instance details changed while this dialog was open. Refresh and reopen it before saving.",
        retryable: true,
      },
      active,
    );
  }
  const patch = {
    ...(changes.name !== undefined && changes.name !== name
      ? { name: changes.name }
      : {}),
    ...(changes.description !== undefined && changes.description !== description
      ? { description: changes.description }
      : {}),
  };
  if (!Object.keys(patch).length) {
    return mutationSuccess({
      data: { name, description },
      message: "Instance details unchanged.",
      scope: active,
    });
  }

  return executeOpenStackMutation<InstanceIdentity>({
    ...nova,
    scope: active,
    actionLabel: "save instance details",
    method: "PUT",
    path,
    body: { server: patch },
    invalidates: [
      "/compute",
      "/compute/instances",
      `/compute/instances/${serverId}`,
      `/compute/instances/${serverId}/overview`,
    ],
    successMessage: "Instance details saved.",
    transform: (result) => {
      const saved = identityResponse.parse(result);
      if (
        !isOwnedInstance(saved, serverId, active.projectId) ||
        (patch.name !== undefined && saved.name !== patch.name) ||
        (patch.description !== undefined &&
          saved.description !== patch.description)
      ) {
        throw new Error("Nova did not confirm the requested instance details.");
      }
      return { name: saved.name, description: saved.description };
    },
  });
}
