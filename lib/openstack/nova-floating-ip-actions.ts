"use server";

import { unstable_rethrow } from "next/navigation";
import { z } from "zod";
import { guardMutationContext } from "@/lib/mutation-context";
import {
  mutationErrorForStatus,
  mutationFailure,
  type MutationScope,
} from "@/lib/mutations";
import {
  allocateFloatingIpForPort,
  floatingIpPoolSelectionSchema,
  verifyFloatingIpPool,
} from "@/lib/openstack/neutron-floating-ip-allocation.server";
import {
  changeFloatingIpAssociation,
  floatingIpAssociationSchema,
  floatingIpPortSchema,
  type FloatingIpAssociationInput,
} from "@/lib/openstack/neutron-floating-ip-association.server";
import {
  listFloatingIpsForPort,
  listUnassociatedFloatingIps,
} from "@/lib/openstack/neutron-floating-ip-server";
import { verifyInstancePort } from "@/lib/openstack/nova-instance-port.server";
import { OpenStackRequestError } from "@/lib/openstack/request";

const uuid = z.uuid().toLowerCase();
const allocationSchema = floatingIpPortSchema.extend(
  floatingIpPoolSelectionSchema.shape,
);

function invalidTarget(scope: MutationScope) {
  return mutationFailure(
    {
      code: "validation-failed",
      message: "Select an attached instance port and a fixed IPv4 address.",
      retryable: false,
    },
    scope,
  );
}

function instancePaths(serverId: string) {
  return [
    "/compute/instances",
    `/compute/instances/${serverId}`,
    `/compute/instances/${serverId}/interfaces`,
  ];
}

export async function listNovaPortFloatingIpsAction(
  regionId: string,
  projectId: string,
  portId: string,
) {
  return listFloatingIpsForPort(portId, regionId, projectId);
}

export async function listNovaFloatingIpChoicesAction(
  regionId: string,
  projectId: string,
) {
  return listUnassociatedFloatingIps(regionId, projectId);
}

export async function changeNovaFloatingIpAssociationAction(
  scope: MutationScope,
  serverId: string,
  input: FloatingIpAssociationInput,
) {
  const server = uuid.safeParse(serverId);
  const parsed = floatingIpAssociationSchema.safeParse(input);
  if (!server.success || !parsed.success) return invalidTarget(scope);
  const guarded = await guardMutationContext(scope);
  if (!guarded.ok) return guarded.result;
  const active = guarded.context.scope;
  return changeFloatingIpAssociation({
    scope: active,
    input: parsed.data,
    verifyTarget: () =>
      verifyInstancePort(active, server.data, parsed.data, "association"),
    invalidates: instancePaths(server.data),
    associationMismatch:
      "This floating IP is no longer associated with the selected instance port and fixed IP.",
  });
}

export async function allocateNovaFloatingIpAction(
  scope: MutationScope,
  serverId: string,
  input: z.input<typeof allocationSchema>,
) {
  const server = uuid.safeParse(serverId);
  const parsed = allocationSchema.safeParse(input);
  if (!server.success || !parsed.success) return invalidTarget(scope);
  const guarded = await guardMutationContext(scope);
  if (!guarded.ok) return guarded.result;
  const active = guarded.context.scope;
  const pool = await verifyFloatingIpPool(active, parsed.data);
  if (!pool.ok) return pool;
  try {
    const failure = await verifyInstancePort(
      active,
      server.data,
      parsed.data,
      "association",
    );
    if (failure) return failure;
  } catch (error) {
    unstable_rethrow(error);
    return mutationFailure(
      error instanceof OpenStackRequestError
        ? mutationErrorForStatus(error.status, "read this instance port")
        : {
            code: "service-error",
            message:
              "The instance port could not be verified. No request was sent.",
            retryable: true,
          },
      active,
    );
  }
  return allocateFloatingIpForPort({
    scope: active,
    pool: parsed.data,
    subnetCidr: pool.subnetCidr,
    portId: parsed.data.portId,
    fixedIpAddress: parsed.data.fixedIpAddress,
    invalidates: instancePaths(server.data),
  });
}
