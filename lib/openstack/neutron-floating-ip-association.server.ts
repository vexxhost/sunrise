import "server-only";

import { redirect, unstable_rethrow } from "next/navigation";
import { z } from "zod";
import {
  mutationErrorForStatus,
  mutationFailure,
  normalizeMutationProjectId,
  type MutationFailure,
  type MutationResult,
  type MutationScope,
} from "@/lib/mutations";
import {
  discoverNetworkCapabilities,
  NEUTRON_FLOATING_IP_PORT_FORWARDING_EXTENSION,
  NEUTRON_REVISION_IF_MATCH_EXTENSION,
} from "@/lib/openstack/capabilities-server";
import { executeOpenStackMutation } from "@/lib/openstack/mutations";
import { OpenStackRequestError } from "@/lib/openstack/request";
import { openstackRequest } from "@/lib/openstack/request-server";

const neutron = { serviceType: "network", serviceName: "neutron" } as const;
const uuid = z.uuid().toLowerCase();
export const floatingIpPortSchema = z.object({
  portId: uuid,
  fixedIpAddress: z.ipv4(),
});
const floatingIpTargetSchema = floatingIpPortSchema.extend({
  floatingIpId: uuid,
});
export const floatingIpAssociationSchema = z.discriminatedUnion("action", [
  floatingIpTargetSchema.extend({
    action: z.enum(["associate", "disassociate"]),
  }),
  floatingIpTargetSchema.extend({
    action: z.literal("release"),
    floatingIpAddress: z.ipv4(),
  }),
]);
export const floatingIpResponse = z.object({
  floatingip: z.object({
    id: uuid,
    project_id: z.string().min(1).optional(),
    tenant_id: z.string().min(1).optional(),
    floating_ip_address: z.ipv4(),
    port_id: uuid.nullable(),
    fixed_ip_address: z.ipv4().nullable(),
    router_id: uuid.nullable().optional(),
    revision_number: z.number().int().nonnegative().optional(),
    port_forwardings: z.array(z.unknown()).optional(),
  }),
});

export type FloatingIpAssociationInput = z.input<
  typeof floatingIpAssociationSchema
>;

export function floatingIpConflict(scope: MutationScope, message: string) {
  return mutationFailure({ code: "conflict", message, retryable: true }, scope);
}

function matchesScope(
  floatingIp: z.infer<typeof floatingIpResponse>["floatingip"],
  id: string,
  projectId: string,
) {
  return (
    floatingIp.id === id &&
    normalizeMutationProjectId(
      floatingIp.project_id ?? floatingIp.tenant_id,
    ) === normalizeMutationProjectId(projectId)
  );
}

/** Callers validate the target with the service that owns it. */
export async function changeFloatingIpAssociation({
  scope,
  input,
  verifyTarget,
  invalidates,
  associationMismatch,
}: {
  scope: MutationScope;
  input: z.output<typeof floatingIpAssociationSchema>;
  verifyTarget: () => Promise<MutationFailure | null>;
  invalidates: string[];
  associationMismatch: string;
}): Promise<MutationResult<null>> {
  const { projectId, regionId } = scope;
  const { action, floatingIpId, portId, fixedIpAddress } = input;
  const associating = action === "associate";
  const actionLabel = `${action} this floating IP`;
  const path = `/v2.0/floatingips/${floatingIpId}`;
  let revision: number;
  let address: string;
  try {
    const targetFailure = await verifyTarget();
    if (targetFailure) return targetFailure;

    const capabilities = await discoverNetworkCapabilities(regionId!);
    const extensions =
      capabilities.discoveryStatus === "available"
        ? capabilities.extensions
        : undefined;
    if (!extensions?.includes(NEUTRON_REVISION_IF_MATCH_EXTENSION)) {
      return mutationFailure(
        {
          code: "service-unavailable",
          message:
            "Neutron revision preconditions could not be verified. Floating IP associations are read-only.",
          retryable: false,
        },
        scope,
      );
    }
    const read = (path: string) =>
      openstackRequest<unknown>({
        ...neutron,
        regionId: regionId!,
        path,
        errorMode: "throw",
      });
    const response = floatingIpResponse.safeParse(await read(path));
    if (!response.success) throw new Error("Invalid floating IP response");
    const current = response.data.floatingip;
    if (!matchesScope(current, floatingIpId, projectId)) {
      return mutationFailure(
        mutationErrorForStatus(404, "read this floating IP"),
        scope,
      );
    }
    if (current.revision_number === undefined) {
      return floatingIpConflict(
        scope,
        "Neutron did not report a revision for this floating IP.",
      );
    }
    if (associating) {
      if (
        current.port_id !== null ||
        current.fixed_ip_address !== null ||
        current.router_id !== null
      ) {
        return floatingIpConflict(
          scope,
          "This floating IP is no longer unassociated. Select a different address.",
        );
      }
    } else if (
      current.port_id !== portId ||
      current.fixed_ip_address !== fixedIpAddress
    ) {
      return floatingIpConflict(scope, associationMismatch);
    }
    if (
      input.action === "release" &&
      current.floating_ip_address !== input.floatingIpAddress
    ) {
      return floatingIpConflict(
        scope,
        "The floating IP address changed. Refresh before releasing it.",
      );
    }
    if (associating || action === "release") {
      let forwardings = current.port_forwardings;
      if (
        forwardings === undefined &&
        extensions.includes(NEUTRON_FLOATING_IP_PORT_FORWARDING_EXTENSION)
      ) {
        const result = z
          .object({ port_forwardings: z.array(z.unknown()) })
          .safeParse(await read(`${path}/port_forwardings?limit=1`));
        if (!result.success)
          throw new Error("Invalid floating IP port-forwarding response");
        forwardings = result.data.port_forwardings;
      }
      if (forwardings?.length) {
        return floatingIpConflict(
          scope,
          associating
            ? "This floating IP has port forwarding rules. Select a different address."
            : "Remove this floating IP's port forwarding rules before releasing it.",
        );
      }
    }
    revision = current.revision_number;
    address = current.floating_ip_address;
  } catch (error) {
    unstable_rethrow(error);
    if (error instanceof OpenStackRequestError) {
      return mutationFailure(
        mutationErrorForStatus(error.status, actionLabel),
        scope,
      );
    }
    return mutationFailure(
      {
        code: "service-error",
        message:
          "The floating IP association could not be verified. No update was sent.",
        retryable: true,
      },
      scope,
    );
  }
  const request = {
    ...neutron,
    scope,
    path,
    headers: { "If-Match": `"revision_number=${revision}"` },
    actionLabel,
    invalidates: [
      ...invalidates,
      "/networking/floating-ips",
      `/networking/floating-ips/${floatingIpId}`,
      "/networking/topology",
    ],
  };
  if (action === "release") {
    const result = await executeOpenStackMutation<null>({
      ...request,
      method: "DELETE",
      successMessage: "Floating IP disassociated and released.",
      removedResource: { kind: "floating-ip", id: floatingIpId },
      transform: (payload) => {
        if (payload !== null)
          throw new Error("Unexpected floating IP release response");
        return null;
      },
    });
    if (!result.ok && result.error.status === 401) redirect("/auth/refresh");
    return result;
  }
  const association = associating
    ? { port_id: portId, fixed_ip_address: fixedIpAddress }
    : { port_id: null };
  const result = await executeOpenStackMutation<null>({
    ...request,
    method: "PUT",
    body: { floatingip: association },
    successMessage: associating
      ? "Floating IP associated."
      : "Floating IP disassociated.",
    transform: (payload) => {
      const result = floatingIpResponse.safeParse(payload);
      if (
        !result.success ||
        !matchesScope(result.data.floatingip, floatingIpId, projectId) ||
        result.data.floatingip.floating_ip_address !== address ||
        result.data.floatingip.port_id !== association.port_id ||
        result.data.floatingip.fixed_ip_address !==
          (associating ? fixedIpAddress : null)
      )
        throw new Error(
          "Neutron returned an unexpected floating IP association",
        );
      return null;
    },
  });
  if (!result.ok && result.error.status === 401) redirect("/auth/refresh");
  return result;
}
