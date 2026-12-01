"use server";

import { unstable_rethrow } from "next/navigation";
import { z } from "zod";
import { guardMutationContext } from "@/lib/mutation-context";
import {
  mutationErrorForStatus,
  mutationFailure,
  normalizeMutationProjectId,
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
  floatingIpConflict,
  floatingIpPortSchema,
  type FloatingIpAssociationInput,
} from "@/lib/openstack/neutron-floating-ip-association.server";
import {
  listFloatingIpsForPort,
  listUnassociatedFloatingIps,
} from "@/lib/openstack/neutron-floating-ip-server";
import { OpenStackRequestError } from "@/lib/openstack/request";
import { openstackRequest } from "@/lib/openstack/request-server";
import { canModifyServerAttachments } from "@/lib/openstack/server-lifecycle";

const uuid = z.uuid().toLowerCase();
const allocationSchema = floatingIpPortSchema.extend(
  floatingIpPoolSelectionSchema.shape,
);
const fixedIpsSchema = z.array(z.object({ ip_address: z.string() }));
const serverSchema = z.object({
  server: z.object({
    id: uuid,
    tenant_id: z.string(),
    status: z.string(),
    locked: z.boolean().optional(),
    "OS-EXT-STS:task_state": z.string().nullish(),
  }),
});
const interfaceSchema = z.object({
  interfaceAttachment: z.object({
    port_id: uuid,
    fixed_ips: fixedIpsSchema,
  }),
});
const portSchema = z.object({
  port: z.object({
    id: uuid,
    device_id: z.string(),
    device_owner: z.string(),
    project_id: z.string().optional(),
    tenant_id: z.string().optional(),
    fixed_ips: fixedIpsSchema,
  }),
});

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

async function verifyInstancePort(
  scope: MutationScope,
  serverId: string,
  { portId, fixedIpAddress }: z.output<typeof floatingIpPortSchema>,
) {
  const { projectId, regionId } = scope;
  const novaRead = (path: string) =>
    openstackRequest<unknown>({
      regionId: regionId!,
      serviceType: "compute",
      serviceName: "nova",
      path,
      apiVersion: "compute 2.79",
      errorMode: "throw",
    });
  const { server } = serverSchema.parse(await novaRead(`/servers/${serverId}`));
  if (
    server.id !== serverId ||
    normalizeMutationProjectId(server.tenant_id) !==
      normalizeMutationProjectId(projectId)
  ) {
    return mutationFailure(
      mutationErrorForStatus(404, "read this instance"),
      scope,
    );
  }
  if (
    !canModifyServerAttachments({
      ...server,
      locked: server.locked ?? false,
      "OS-EXT-STS:task_state": server["OS-EXT-STS:task_state"] ?? undefined,
    })
  ) {
    return floatingIpConflict(
      scope,
      "This instance is locked or is not in a state that allows Floating IP changes.",
    );
  }
  const { interfaceAttachment } = interfaceSchema.parse(
    await novaRead(`/servers/${serverId}/os-interface/${portId}`),
  );
  const portChanged = () =>
    floatingIpConflict(
      scope,
      "The selected port or fixed IP is no longer attached to this instance. Refresh before trying again.",
    );
  if (
    interfaceAttachment.port_id !== portId ||
    !interfaceAttachment.fixed_ips.some(
      ({ ip_address }) => ip_address === fixedIpAddress,
    )
  )
    return portChanged();
  const { port } = portSchema.parse(
    await openstackRequest<unknown>({
      regionId: regionId!,
      serviceType: "network",
      serviceName: "neutron",
      path: `/v2.0/ports/${portId}`,
      errorMode: "throw",
    }),
  );
  if (
    port.id !== portId ||
    port.device_id.toLowerCase() !== serverId ||
    !port.device_owner.startsWith("compute:") ||
    normalizeMutationProjectId(port.project_id ?? port.tenant_id) !==
      normalizeMutationProjectId(projectId) ||
    !port.fixed_ips.some(({ ip_address }) => ip_address === fixedIpAddress)
  )
    return portChanged();
  return null;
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
    verifyTarget: () => verifyInstancePort(active, server.data, parsed.data),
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
    const failure = await verifyInstancePort(active, server.data, parsed.data);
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
