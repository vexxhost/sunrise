"use server";

import { unstable_rethrow } from "next/navigation";
import { z } from "zod";
import { guardMutationContext } from "@/lib/mutation-context";
import {
  mutationErrorForStatus,
  mutationFailure,
  type MutationResult,
  type MutationScope,
} from "@/lib/mutations";
import {
  allocateFloatingIpForPort,
  floatingIpPoolSelectionSchema,
  verifyFloatingIpPool,
} from "@/lib/openstack/neutron-floating-ip-allocation.server";
import { listUnassociatedFloatingIps } from "@/lib/openstack/neutron-floating-ip-server";
import {
  canChangeOctaviaListener,
  canChangeOctaviaListeners,
  isOctaviaAmphoraProvider,
} from "@/lib/openstack/octavia";
import { getLoadBalancer } from "@/lib/openstack/octavia-server";
import { OpenStackRequestError } from "@/lib/openstack/request";
import { changeFloatingIpAssociation } from "@/lib/openstack/neutron-floating-ip-association.server";

const uuid = z.uuid().toLowerCase();
const vipSchema = z.object({
  vipPortId: uuid,
  vipAddress: z.ipv4(),
});
const floatingIpTargetSchema = vipSchema.extend({
  floatingIpId: uuid,
});
const inputSchema = z.discriminatedUnion("action", [
  floatingIpTargetSchema.extend({
    action: z.enum(["associate", "disassociate"]),
  }),
  floatingIpTargetSchema.extend({
    action: z.literal("release"),
    floatingIpAddress: z.ipv4(),
  }),
]);
const allocationSchema = vipSchema.extend(floatingIpPoolSelectionSchema.shape);

export type OctaviaFloatingIpAssociation = z.input<typeof inputSchema>;
export type OctaviaFloatingIpAllocation = z.input<typeof allocationSchema>;

export async function listOctaviaFloatingIpChoicesAction(
  regionId: string,
  projectId: string,
) {
  return listUnassociatedFloatingIps(regionId, projectId);
}

function conflict(scope: MutationScope, message: string) {
  return mutationFailure({ code: "conflict", message, retryable: true }, scope);
}

async function verifyPrimaryVip(
  scope: MutationScope,
  loadBalancerId: string,
  { vipPortId, vipAddress }: z.infer<typeof vipSchema>,
  allowErrorState = false,
) {
  const loadBalancer = await getLoadBalancer(
    loadBalancerId,
    scope.regionId,
    scope.projectId,
  );
  if (loadBalancer.id !== loadBalancerId) {
    return mutationFailure(
      mutationErrorForStatus(404, "read this load balancer"),
      scope,
    );
  }
  if (!isOctaviaAmphoraProvider(loadBalancer.provider)) {
    return mutationFailure(
      {
        code: "service-unavailable",
        message:
          "Changing floating IPs is not supported for this load balancer provider.",
        retryable: false,
      },
      scope,
    );
  }
  if (
    loadBalancer.vip_port_id !== vipPortId ||
    loadBalancer.vip_address !== vipAddress
  ) {
    return conflict(
      scope,
      "The load balancer VIP changed. Refresh before changing its floating IPs.",
    );
  }
  if (
    !(allowErrorState
      ? canChangeOctaviaListener(loadBalancer)
      : canChangeOctaviaListeners(loadBalancer))
  ) {
    return conflict(scope, "Wait for the load balancer operation to finish.");
  }
  return null;
}

export async function allocateOctaviaFloatingIpAction(
  scope: MutationScope,
  loadBalancerId: string,
  input: OctaviaFloatingIpAllocation,
) {
  const parent = uuid.safeParse(loadBalancerId);
  const parsed = allocationSchema.safeParse(input);
  if (!parent.success || !parsed.success) {
    return mutationFailure(
      {
        code: "validation-failed",
        message:
          "Select a public network and a load balancer with a primary IPv4 VIP.",
        retryable: false,
      },
      scope,
    );
  }
  const guarded = await guardMutationContext(scope);
  if (!guarded.ok) return guarded.result;
  const active = guarded.context.scope;
  const pool = await verifyFloatingIpPool(active, parsed.data);
  if (!pool.ok) return pool;

  try {
    const vipFailure = await verifyPrimaryVip(active, parent.data, parsed.data);
    if (vipFailure) return vipFailure;
  } catch (error) {
    unstable_rethrow(error);
    return mutationFailure(
      error instanceof OpenStackRequestError
        ? mutationErrorForStatus(error.status, "read this load balancer")
        : {
            code: "service-error",
            message:
              "The load balancer VIP could not be verified. No request was sent.",
            retryable: true,
          },
      active,
    );
  }

  return allocateFloatingIpForPort({
    scope: active,
    pool: parsed.data,
    subnetCidr: pool.subnetCidr,
    portId: parsed.data.vipPortId,
    fixedIpAddress: parsed.data.vipAddress,
    invalidates: [`/networking/load-balancers/${parent.data}`, "/kubernetes"],
  });
}

export async function changeOctaviaFloatingIpAssociationAction(
  scope: MutationScope,
  loadBalancerId: string,
  input: OctaviaFloatingIpAssociation,
): Promise<MutationResult<null>> {
  const parent = uuid.safeParse(loadBalancerId);
  const parsed = inputSchema.safeParse(input);
  if (!parent.success || !parsed.success) {
    return mutationFailure(
      {
        code: "validation-failed",
        message:
          "Select a floating IP and a load balancer with a primary IPv4 VIP.",
        retryable: false,
      },
      scope,
    );
  }
  const guarded = await guardMutationContext(scope);
  if (!guarded.ok) return guarded.result;
  const active = guarded.context.scope;
  const { vipPortId, vipAddress, ...association } = parsed.data;
  return changeFloatingIpAssociation({
    scope: active,
    input: { ...association, portId: vipPortId, fixedIpAddress: vipAddress },
    verifyTarget: () =>
      verifyPrimaryVip(
        active,
        parent.data,
        parsed.data,
        association.action !== "associate",
      ),
    invalidates: [`/networking/load-balancers/${parent.data}`, "/kubernetes"],
    associationMismatch:
      "This floating IP is no longer associated with the primary VIP.",
  });
}
