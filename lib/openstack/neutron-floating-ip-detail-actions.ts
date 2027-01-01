"use server";

import { redirect, unstable_rethrow } from "next/navigation";
import { z } from "zod";
import { guardMutationContext } from "@/lib/mutation-context";
import { parseInput } from "@/lib/mutation-input";
import {
  mutationErrorForStatus,
  mutationFailure,
  type MutationResult,
  type MutationScope,
} from "@/lib/mutations";
import {
  discoverNetworkCapabilities,
  NEUTRON_FLOATING_IP_PORT_FORWARDING_EXTENSION,
  NEUTRON_QOS_FLOATING_IP_EXTENSION,
  NEUTRON_REVISION_IF_MATCH_EXTENSION,
} from "@/lib/openstack/capabilities-server";
import { executeOpenStackMutation } from "@/lib/openstack/mutations";
import { neutronResourceOwnedByProject } from "@/lib/openstack/neutron-access";
import {
  floatingIpConflict,
  floatingIpPortSchema,
  floatingIpResponse,
} from "@/lib/openstack/neutron-floating-ip-association.server";
import { OpenStackRequestError } from "@/lib/openstack/request";
import { openstackRequest } from "@/lib/openstack/request-server";

const neutron = { serviceType: "network", serviceName: "neutron" } as const;
const uuid = z.uuid().toLowerCase();
const reviewed = z.object({ revision: z.number().int().nonnegative() });
const changeSchema = z.discriminatedUnion("kind", [
  reviewed.extend({
    kind: z.literal("metadata"),
    description: z.string().trim().max(1024),
    qosPolicyId: uuid.nullable().optional(),
  }),
  reviewed.extend({
    kind: z.literal("association"),
    target: floatingIpPortSchema.nullable(),
  }),
  reviewed.extend({ kind: z.literal("release") }),
]);
const portResponse = z.object({
  port: z.object({
    id: uuid,
    project_id: z.string().optional(),
    tenant_id: z.string().optional(),
    network_id: uuid,
    device_owner: z.string(),
    fixed_ips: z.array(z.object({ ip_address: z.string() })),
  }),
});
const networkResponse = z.object({
  network: z.object({ id: uuid, "router:external": z.boolean() }),
});
const forwardingResponse = z.object({ port_forwardings: z.array(z.unknown()) });

export type FloatingIpDetailChange = z.input<typeof changeSchema>;

const staleMessage =
  "This floating IP changed. Close this dialog and review the current details before trying again.";

export async function changeFloatingIpDetails(
  expected: MutationScope,
  id: string,
  input: FloatingIpDetailChange,
): Promise<MutationResult<null>> {
  const parsedId = parseInput(uuid, id, expected);
  if (!parsedId.ok) return parsedId.result;
  const parsed = parseInput(changeSchema, input, expected);
  if (!parsed.ok) return parsed.result;
  const guarded = await guardMutationContext(expected);
  if (!guarded.ok) return guarded.result;
  const { scope } = guarded.context;
  const change = parsed.value;
  const floatingIpId = parsedId.value;
  const path = `/v2.0/floatingips/${floatingIpId}`;
  const releasing = change.kind === "release";
  const actionLabel = releasing
    ? "release this floating IP"
    : "update this floating IP";
  const read = (path: string) =>
    openstackRequest<unknown>({
      ...neutron,
      regionId: scope.regionId!,
      path,
      errorMode: "throw",
    });
  const belongsToScope = (
    resource: z.output<typeof floatingIpResponse>["floatingip"],
  ) =>
    resource.id === floatingIpId &&
    neutronResourceOwnedByProject(resource, scope.projectId);
  let current: z.output<typeof floatingIpResponse>["floatingip"];
  try {
    const capabilities = await discoverNetworkCapabilities(scope.regionId!);
    const extensions =
      capabilities.discoveryStatus === "available"
        ? (capabilities.extensions ?? [])
        : [];
    if (!extensions.includes(NEUTRON_REVISION_IF_MATCH_EXTENSION)) {
      return mutationFailure(
        {
          code: "service-unavailable",
          message:
            "Revision checks are unavailable. This floating IP is read-only.",
          retryable: false,
        },
        scope,
      );
    }
    if (
      change.kind === "metadata" &&
      change.qosPolicyId !== undefined &&
      !extensions.includes(NEUTRON_QOS_FLOATING_IP_EXTENSION)
    ) {
      return mutationFailure(
        {
          code: "service-unavailable",
          message: "Floating IP QoS policies are unavailable.",
          retryable: false,
        },
        scope,
      );
    }

    current = floatingIpResponse.parse(await read(path)).floatingip;
    if (!belongsToScope(current)) {
      return mutationFailure(mutationErrorForStatus(404, actionLabel), scope);
    }
    if (current.revision_number !== change.revision) {
      return floatingIpConflict(scope, staleMessage);
    }
    if (
      change.kind === "metadata" &&
      (current.port_id === null) !== (current.fixed_ip_address === null)
    ) {
      return floatingIpConflict(
        scope,
        "The current association is incomplete. Review the association before editing this address.",
      );
    }
    if (releasing || (change.kind === "association" && change.target)) {
      const forwardings =
        current.port_forwardings ??
        (extensions.includes(NEUTRON_FLOATING_IP_PORT_FORWARDING_EXTENSION)
          ? forwardingResponse.parse(
              await read(`${path}/port_forwardings?limit=1`),
            ).port_forwardings
          : []);
      if (forwardings.length) {
        return floatingIpConflict(
          scope,
          "Remove this floating IP's port forwarding rules before changing its association or releasing it.",
        );
      }
    }
    if (change.kind === "association" && change.target) {
      const { portId, fixedIpAddress } = change.target;
      const { port } = portResponse.parse(await read(`/v2.0/ports/${portId}`));
      const unavailable = () =>
        floatingIpConflict(
          scope,
          "The selected port address is no longer an eligible target. Review the available ports and try again.",
        );
      if (
        port.id !== portId ||
        !neutronResourceOwnedByProject(port, scope.projectId) ||
        port.device_owner.toLowerCase().startsWith("network:") ||
        !port.fixed_ips.some(({ ip_address }) => ip_address === fixedIpAddress)
      ) {
        return unavailable();
      }
      const { network } = networkResponse.parse(
        await read(`/v2.0/networks/${port.network_id}`),
      );
      if (network.id !== port.network_id || network["router:external"])
        return unavailable();
    }
  } catch (error) {
    unstable_rethrow(error);
    return mutationFailure(
      error instanceof OpenStackRequestError
        ? mutationErrorForStatus(error.status, actionLabel)
        : {
            code: "service-error",
            message:
              "Could not verify the current floating IP or target. No update was sent.",
            retryable: true,
          },
      scope,
    );
  }

  const request = {
    ...neutron,
    scope,
    path,
    actionLabel,
    headers: { "If-Match": `"revision_number=${change.revision}"` },
    invalidates: ["/networking/floating-ips", "/networking/topology"],
  };
  let result: MutationResult<null>;
  if (releasing) {
    result = await executeOpenStackMutation<null>({
      ...request,
      method: "DELETE",
      successMessage: "Floating IP released.",
      removedResource: { kind: "floating-ip", id: floatingIpId },
      transform: (payload) => {
        if (payload !== null)
          throw new Error("Unexpected floating IP release response");
        return null;
      },
    });
  } else {
    // Neutron can re-resolve the fixed address if only the port is specified.
    const association =
      change.kind === "metadata"
        ? current.port_id
          ? {
              port_id: current.port_id,
              fixed_ip_address: current.fixed_ip_address,
            }
          : {}
        : change.target
          ? {
              port_id: change.target.portId,
              fixed_ip_address: change.target.fixedIpAddress,
            }
          : { port_id: null };
    result = await executeOpenStackMutation<null>({
      ...request,
      method: "PUT",
      invalidates: [
        ...request.invalidates,
        `/networking/floating-ips/${floatingIpId}`,
      ],
      body: {
        floatingip:
          change.kind === "association"
            ? association
            : {
                ...association,
                description: change.description,
                ...(change.qosPolicyId === undefined
                  ? {}
                  : { qos_policy_id: change.qosPolicyId }),
              },
      },
      successMessage:
        change.kind === "metadata"
          ? "Floating IP updated."
          : change.target
            ? "Floating IP associated."
            : "Floating IP disassociated.",
      transform: (payload) => {
        const { floatingip: updated } = floatingIpResponse.parse(payload);
        if (
          !belongsToScope(updated) ||
          updated.floating_ip_address !== current.floating_ip_address ||
          updated.port_id !== (association.port_id ?? null) ||
          updated.fixed_ip_address !== (association.fixed_ip_address ?? null)
        ) {
          throw new Error(
            "Neutron returned an unexpected floating IP association",
          );
        }
        return null;
      },
    });
  }
  if (!result.ok && result.error.status === 401) redirect("/auth/refresh");
  if (!result.ok && result.error.status === 412) {
    return { ...result, error: { ...result.error, message: staleMessage } };
  }
  return result;
}
