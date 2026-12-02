import "server-only";

import { z } from "zod";
import {
  mutationErrorForStatus,
  mutationFailure,
  normalizeMutationProjectId,
  type MutationScope,
} from "@/lib/mutations";
import {
  floatingIpConflict,
  floatingIpPortSchema,
} from "@/lib/openstack/neutron-floating-ip-association.server";
import { openstackRequest } from "@/lib/openstack/request-server";
import { canModifyServerAttachments } from "@/lib/openstack/server-lifecycle";

const uuid = z.uuid().toLowerCase();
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

export async function verifyInstancePort(
  scope: MutationScope,
  serverId: string,
  { portId, fixedIpAddress }: z.output<typeof floatingIpPortSchema>,
  mode: "association" | "dns",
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
    mode === "association" &&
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
