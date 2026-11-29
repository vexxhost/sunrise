import "server-only";

import { BlockList } from "node:net";
import { unstable_rethrow } from "next/navigation";
import { z } from "zod";
import {
  mutationErrorForStatus,
  mutationFailure,
  normalizeMutationProjectId,
  type MutationFailure,
  type MutationScope,
} from "@/lib/mutations";
import { executeOpenStackMutation } from "@/lib/openstack/mutations";
import { OpenStackRequestError } from "@/lib/openstack/request";
import { openstackRequest } from "@/lib/openstack/request-server";

const neutron = { serviceType: "network", serviceName: "neutron" } as const;
const uuid = z.uuid().toLowerCase();
export const floatingIpPoolSelectionSchema = z.object({
  floatingNetworkId: uuid,
  subnetId: uuid.optional(),
});

const allocationResponse = z.object({
  floatingip: z.object({
    id: uuid,
    project_id: z.string().min(1).optional(),
    tenant_id: z.string().min(1).optional(),
    floating_network_id: uuid,
    floating_ip_address: z.ipv4(),
    port_id: uuid,
    fixed_ip_address: z.ipv4(),
  }),
});

export async function verifyFloatingIpPool(
  scope: MutationScope,
  {
    floatingNetworkId,
    subnetId,
  }: z.infer<typeof floatingIpPoolSelectionSchema>,
): Promise<MutationFailure | { ok: true; subnetCidr?: string }> {
  const read = (path: string) =>
    openstackRequest<unknown>({
      ...neutron,
      regionId: scope.regionId!,
      path,
      errorMode: "throw",
    });
  const unavailablePool = () =>
    mutationFailure(
      {
        code: "validation-failed",
        message: "Select an available public network and IPv4 address pool.",
        retryable: false,
      },
      scope,
    );

  try {
    const { network } = z
      .object({
        network: z.object({ id: uuid, "router:external": z.boolean() }),
      })
      .parse(await read(`/v2.0/networks/${floatingNetworkId}`));
    if (network.id !== floatingNetworkId || !network["router:external"])
      return unavailablePool();
    if (!subnetId) return { ok: true };

    const { subnet } = z
      .object({
        subnet: z.object({
          id: uuid,
          network_id: uuid,
          ip_version: z.number(),
          cidr: z.string(),
        }),
      })
      .parse(await read(`/v2.0/subnets/${subnetId}`));
    if (
      subnet.id !== subnetId ||
      subnet.network_id !== floatingNetworkId ||
      subnet.ip_version !== 4
    )
      return unavailablePool();
    return { ok: true, subnetCidr: z.cidrv4().parse(subnet.cidr) };
  } catch (error) {
    unstable_rethrow(error);
    if (error instanceof OpenStackRequestError) {
      return mutationFailure(
        mutationErrorForStatus(error.status, "read the floating IP pool"),
        scope,
      );
    }
    return mutationFailure(
      {
        code: "service-error",
        message:
          "The floating IP pool could not be verified. No request was sent.",
        retryable: true,
      },
      scope,
    );
  }
}

/** The caller verifies the destination resource; Neutron allocates and binds atomically. */
export async function allocateFloatingIpForPort({
  scope,
  pool: { floatingNetworkId, subnetId },
  subnetCidr,
  portId,
  fixedIpAddress,
  invalidates,
}: {
  scope: MutationScope;
  pool: z.infer<typeof floatingIpPoolSelectionSchema>;
  subnetCidr?: string;
  portId: string;
  fixedIpAddress: string;
  invalidates: string[];
}) {
  const requestedRange = subnetCidr ? new BlockList() : undefined;
  if (subnetCidr && requestedRange) {
    const [address, prefix] = subnetCidr.split("/");
    requestedRange.addSubnet(address, Number(prefix));
  }
  const result = await executeOpenStackMutation({
    ...neutron,
    scope,
    method: "POST",
    path: "/v2.0/floatingips",
    body: {
      floatingip: {
        project_id: scope.projectId,
        floating_network_id: floatingNetworkId,
        ...(subnetId ? { subnet_id: subnetId } : {}),
        port_id: portId,
        fixed_ip_address: fixedIpAddress,
      },
    },
    actionLabel: "allocate and associate a floating IP",
    successMessage: "Floating IP allocated and associated.",
    invalidates: [
      ...invalidates,
      "/networking/floating-ips",
      "/networking/topology",
    ],
    transform: (payload) => {
      const { floatingip } = allocationResponse.parse(payload);
      if (
        normalizeMutationProjectId(
          floatingip.project_id ?? floatingip.tenant_id,
        ) !== normalizeMutationProjectId(scope.projectId) ||
        floatingip.floating_network_id !== floatingNetworkId ||
        floatingip.port_id !== portId ||
        floatingip.fixed_ip_address !== fixedIpAddress ||
        (requestedRange &&
          !requestedRange.check(floatingip.floating_ip_address))
      ) {
        throw new Error(
          "Neutron returned an unexpected floating IP allocation",
        );
      }
      return { id: floatingip.id, address: floatingip.floating_ip_address };
    },
  });
  if (!result.ok && result.error.code === "not-found") {
    return mutationFailure(
      {
        ...result.error,
        message:
          "Neutron could not find the network, pool, or port, or there is no router from the target subnet to the selected public network.",
      },
      scope,
    );
  }
  return result;
}
