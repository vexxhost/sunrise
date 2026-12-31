import { normalizeMutationProjectId } from "@/lib/mutations";
import type { Port } from "@/types/openstack";
import { z } from "zod";

const networkId = z.uuid();

type PortRead = {
  status: "pending" | "error" | "success";
  data?: Port;
};

export function collectInstanceInterfaceReads(
  serverId: string,
  projectId: string,
  attachedIds: readonly string[],
  reads: readonly PortRead[],
) {
  const project = normalizeMutationProjectId(projectId);
  let loading = false;
  const unavailableIds: string[] = [];
  const ports: Port[] = [];

  attachedIds.forEach((id, index) => {
    const read = reads[index];
    if (!read || read.status === "pending") {
      loading = true;
      return;
    }

    const port = read.data;
    if (
      read.status !== "success" ||
      !port ||
      port.id !== id ||
      !networkId.safeParse(port.network_id).success ||
      port.device_id?.toLowerCase() !== serverId.toLowerCase() ||
      !port.device_owner?.startsWith("compute:") ||
      !project ||
      normalizeMutationProjectId(port.project_id ?? port.tenant_id) !==
        project ||
      !Array.isArray(port.fixed_ips) ||
      !Array.isArray(port.security_groups)
    ) {
      unavailableIds.push(id);
      return;
    }
    ports.push(port);
  });

  return { ports, unavailableIds, loading };
}
