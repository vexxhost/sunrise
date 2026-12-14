"use server";

import { unstable_rethrow } from "next/navigation";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { guardMutationContext } from "@/lib/mutation-context";
import {
  mutationErrorForStatus,
  mutationFailure,
  mutationSuccess,
  normalizeMutationProjectId,
  type MutationError,
  type MutationResult,
  type MutationScope,
} from "@/lib/mutations";
import { executeOpenStackMutation } from "./mutations";
import { OpenStackConnectionError, OpenStackRequestError } from "./request";
import { openstackRequest } from "./request-server";
import { resolveNovaHostnameApiVersion } from "./nova-instance-configuration-actions";
import { novaHostname } from "./nova-hostname";
import {
  couldBeUnconfirmedNovaWrite,
  unconfirmedNovaIdentityMessage,
} from "./nova-mutation-outcome";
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
const editInput = z
  .strictObject({
    expected: z.strictObject({
      name: z.string().max(255),
      description: z.string().max(255).nullable(),
      hostname: z.string().min(1).max(255).optional(),
    }),
    changes: z
      .strictObject({
        name: instanceDisplayName.optional(),
        description: instanceDescription.optional(),
        hostname: novaHostname.optional(),
      })
      .refine(
        ({ name, description, hostname }) =>
          name !== undefined ||
          description !== undefined ||
          hostname !== undefined,
        "Change the display name, description, or hostname.",
      ),
  })
  .refine(
    ({ expected, changes }) =>
      changes.hostname === undefined || expected.hostname !== undefined,
    "Refresh the instance to verify its current hostname before changing it.",
  );
const identityResponse = z
  .object({
    server: z.object({
      id: uuid,
      tenant_id: z.string().min(1),
      name: z.string(),
      description: z.string().nullable(),
      "OS-EXT-SRV-ATTR:hostname": z.string().trim().nullish(),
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

async function readIdentity(
  scope: MutationScope,
  id: string,
  apiVersion: string,
): Promise<MutationResult<z.output<typeof identityResponse>>> {
  let payload: unknown;
  try {
    payload = await openstackRequest({
      ...nova,
      apiVersion,
      regionId: scope.regionId!,
      path: `/servers/${id}`,
      errorMode: "throw",
    });
  } catch (error) {
    unstable_rethrow(error);
    const failure: MutationError =
      error instanceof OpenStackRequestError
        ? mutationErrorForStatus(error.status, "read this instance")
        : {
            code:
              error instanceof OpenStackConnectionError
                ? "network-error"
                : "service-error",
            message:
              "The instance details could not be verified. Try again shortly.",
            retryable: true,
          };
    return mutationFailure({ ...failure, requestAttempted: false }, scope);
  }
  const current = identityResponse.safeParse(payload);
  if (!current.success) {
    return mutationFailure(
      {
        code: "invalid-response",
        message: "Nova did not return verifiable instance details.",
        retryable: true,
        requestAttempted: false,
      },
      scope,
    );
  }
  if (!isOwnedInstance(current.data, id, scope.projectId)) {
    return mutationFailure(
      mutationErrorForStatus(403, "edit this instance"),
      scope,
    );
  }
  return mutationSuccess({
    data: current.data,
    message: "Instance details verified.",
    scope,
  });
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
  const { expected, changes } = parsed.data;
  let active: MutationScope;
  let apiVersion: string = nova.apiVersion;
  if (changes.hostname !== undefined) {
    const verified = await resolveNovaHostnameApiVersion(
      scope,
      changes.hostname,
    );
    if (!verified.ok) return verified;
    active = verified.scope;
    apiVersion = verified.data;
  } else {
    const guarded = await guardMutationContext(scope);
    if (!guarded.ok) return guarded.result;
    active = guarded.context.scope;
  }
  const serverId = parsedId.data;
  const path = `/servers/${serverId}`;
  const current = await readIdentity(active, serverId, apiVersion);
  if (!current.ok) return current;

  const {
    name,
    description,
    "OS-EXT-SRV-ATTR:hostname": hostname,
  } = current.data;
  // Only compare fields included in the edit so another field can change
  // without this request overwriting it.
  if (
    (changes.name !== undefined && expected.name !== name) ||
    (changes.description !== undefined &&
      expected.description !== description) ||
    (changes.hostname !== undefined && expected.hostname !== hostname)
  ) {
    return mutationFailure(
      {
        code: "conflict",
        message:
          "The instance details changed while this dialog was open. Refresh and reopen it before saving.",
        retryable: true,
        requestAttempted: false,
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
    ...(changes.hostname !== undefined && changes.hostname !== hostname
      ? { hostname: changes.hostname }
      : {}),
  };
  if (!Object.keys(patch).length) {
    return mutationSuccess({
      data: { name, description },
      message: "Instance details unchanged.",
      scope: active,
    });
  }

  const verifiedDetails = (
    saved: z.output<typeof identityResponse>,
  ): InstanceIdentity | undefined => {
    if (
      !isOwnedInstance(saved, serverId, active.projectId) ||
      (patch.name !== undefined && saved.name !== patch.name) ||
      (patch.description !== undefined &&
        saved.description !== patch.description) ||
      (patch.hostname !== undefined &&
        saved["OS-EXT-SRV-ATTR:hostname"] !== patch.hostname)
    )
      return undefined;
    return {
      name: saved.name,
      description: saved.description,
      ...(patch.hostname !== undefined ? { hostname: patch.hostname } : {}),
    };
  };
  const invalidates = [
    "/compute",
    "/compute/instances",
    `/compute/instances/${serverId}`,
    `/compute/instances/${serverId}/overview`,
  ];
  const result = await executeOpenStackMutation<InstanceIdentity>({
    ...nova,
    apiVersion,
    scope: active,
    actionLabel: "save instance details",
    method: "PUT",
    path,
    body: { server: patch },
    invalidates,
    successMessage: "Instance details saved.",
    transform: (result) => {
      const saved = verifiedDetails(identityResponse.parse(result));
      if (!saved) {
        throw new Error("Nova did not confirm the requested instance details.");
      }
      return saved;
    },
  });
  if (result.ok || !couldBeUnconfirmedNovaWrite(result.error)) return result;

  const readback = await readIdentity(active, serverId, apiVersion);
  const saved = readback.ok ? verifiedDetails(readback.data) : undefined;
  if (saved) {
    for (const route of invalidates) revalidatePath(route);
    return mutationSuccess({
      data: saved,
      message: "Instance details verified.",
      scope: active,
    });
  }
  return mutationFailure(
    {
      ...result.error,
      message: unconfirmedNovaIdentityMessage,
      retryable: false,
    },
    active,
  );
}
