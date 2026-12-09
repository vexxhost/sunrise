import "server-only";

import { getSession } from "@/lib/session";
import {
  manilaDetailApiVersion,
  manilaRecycleBinSupport,
  manilaShareLocksSupport,
} from "@/lib/openstack/capabilities-server";
import { OpenStackRequestError } from "@/lib/openstack/request";
import { openstackRequest } from "@/lib/openstack/request-server";
import {
  MANILA_BASELINE_MICROVERSION,
  manilaMicroversion,
} from "@/lib/openstack/manila-microversions";
import type {
  ManilaAvailabilityZone,
  ManilaExportLocation,
  ManilaRecycledShare,
  ManilaShare,
  ManilaShareAccessRule,
  ManilaShareDeletionLock,
  ManilaShareNetwork,
  ManilaShareNetworkSubnet,
  ManilaSecurityService,
  ManilaSecurityServiceNetworkRef,
  ManilaShareSnapshot,
  ManilaShareType,
  ManilaUserMessage,
  Network,
  Subnet,
} from "@/types/openstack";

export const MANILA_SERVICE = {
  serviceType: "sharev2",
  serviceName: "manila",
} as const;

function resourceId(value: string, label: string) {
  const normalized = value.trim();
  if (!normalized || normalized.length > 255 || /[\\/\r\n]/.test(normalized)) {
    throw new Error(`Invalid ${label}`);
  }
  return encodeURIComponent(normalized);
}

async function activeManilaContext() {
  const session = await getSession();
  if (!session.projectId || !session.regionId) {
    throw new Error("Select a project and region to use Shared File System.");
  }

  return {
    projectId: session.projectId,
    projectPathId: encodeURIComponent(session.projectId),
    regionId: session.regionId,
  };
}

async function manilaRequest<T>(
  path: string,
  apiVersion = MANILA_BASELINE_MICROVERSION,
) {
  const { regionId } = await activeManilaContext();
  return openstackRequest<T>({
    ...MANILA_SERVICE,
    ...manilaMicroversion(apiVersion),
    regionId,
    path,
    errorMode: "throw",
  });
}

function normalizeProjectId(value: string) {
  return value.replace(/-/g, "").toLowerCase();
}

function assertActiveProject(
  resourceProjectId: string | undefined,
  activeProjectId: string,
) {
  if (
    resourceProjectId &&
    normalizeProjectId(resourceProjectId) !==
      normalizeProjectId(activeProjectId)
  ) {
    throw new OpenStackRequestError(404, "Not Found");
  }
}

export async function listShares() {
  const { projectId, projectPathId } = await activeManilaContext();
  const payload = await manilaRequest<{ shares?: ManilaShare[] }>(
    `/${projectPathId}/shares/detail?all_tenants=0`,
  );
  return (payload?.shares ?? []).filter(
    (share) =>
      share.is_soft_deleted !== true &&
      (!share.project_id ||
        normalizeProjectId(share.project_id) === normalizeProjectId(projectId)),
  );
}

export async function listRecycledShares(): Promise<ManilaRecycledShare[]> {
  const { projectId, projectPathId, regionId } = await activeManilaContext();
  const support = await manilaRecycleBinSupport(regionId);
  if (support.status !== "supported" || !support.requestedMicroversion) {
    throw new Error(support.message);
  }
  const payload = await manilaRequest<{ shares?: ManilaShare[] }>(
    `/${projectPathId}/shares/detail?all_tenants=0&is_soft_deleted=true`,
    support.requestedMicroversion,
  );
  if (!Array.isArray(payload?.shares)) {
    throw new Error("Manila did not return the recycled shares");
  }
  return payload.shares
    .filter(
      (share) =>
        share.is_soft_deleted === true &&
        !!share.project_id &&
        normalizeProjectId(share.project_id) === normalizeProjectId(projectId),
    )
    .map(({ id, name, size, status, scheduled_to_be_deleted_at }) => ({
      id,
      name,
      size,
      status,
      is_soft_deleted: true,
      scheduled_to_be_deleted_at,
    }));
}

export async function getShare(
  id: string,
  {
    includeRecycled = false,
    apiVersion,
  }: {
    includeRecycled?: boolean;
    apiVersion?: string;
  } = {},
) {
  const { projectId, projectPathId, regionId } = await activeManilaContext();
  const payload = await manilaRequest<{ share?: ManilaShare }>(
    `/${projectPathId}/shares/${resourceId(id, "share ID")}`,
    apiVersion ?? (await manilaDetailApiVersion(regionId)),
  );
  if (!payload?.share) throw new Error("Manila did not return the share");
  assertActiveProject(payload.share.project_id, projectId);
  if (payload.share.is_soft_deleted === true) {
    if (!payload.share.project_id) {
      throw new OpenStackRequestError(404, "Not Found");
    }
    if (!includeRecycled) {
      throw new OpenStackRequestError(409, "Share is in the recycle bin");
    }
  }
  return payload.share;
}

function isProjectShareDeletionLock(
  lock: ManilaShareDeletionLock | undefined,
  projectId: string,
): lock is ManilaShareDeletionLock {
  return (
    !!lock?.id &&
    !!lock.resource_id &&
    typeof lock.project_id === "string" &&
    normalizeProjectId(lock.project_id) === normalizeProjectId(projectId) &&
    lock.resource_type === "share" &&
    lock.resource_action === "delete"
  );
}

export async function listShareDeletionLocks() {
  const { projectId, projectPathId, regionId } = await activeManilaContext();
  const support = await manilaShareLocksSupport(regionId);
  if (support.status !== "supported" || !support.requestedMicroversion) {
    throw new Error(support.message);
  }
  const params = new URLSearchParams({
    project_id: projectId,
    resource_type: "share",
    resource_action: "delete",
    sort_key: "id",
    sort_dir: "asc",
    limit: "100",
    with_count: "true",
  });
  const locks = new Map<string, ManilaShareDeletionLock>();
  const seen = new Set<string>();
  let offset = 0;
  for (let page = 0; page < 100; page++) {
    params.set("offset", String(offset));
    const payload = await manilaRequest<{
      resource_locks?: ManilaShareDeletionLock[];
      count?: number;
    }>(
      `/${projectPathId}/resource-locks?${params}`,
      support.requestedMicroversion,
    );
    const entries = payload?.resource_locks;
    if (!Array.isArray(entries)) {
      throw new Error("Manila did not return resource locks");
    }
    if (entries.length === 0) return [...locks.values()];
    const first = entries[0]?.id;
    if (!first || seen.has(first)) {
      throw new Error("Manila returned a repeated page of resource locks");
    }
    seen.add(first);
    for (const lock of entries) {
      if (!isProjectShareDeletionLock(lock, projectId)) continue;
      const { id, resource_id, lock_context, lock_reason, created_at } = lock;
      locks.set(id, {
        id,
        project_id: projectId,
        resource_id,
        resource_type: "share",
        resource_action: "delete",
        lock_context,
        lock_reason,
        created_at,
      });
    }
    offset += entries.length;
    if (typeof payload?.count === "number" && offset >= payload.count) {
      return [...locks.values()];
    }
  }
  throw new Error("The resource lock list could not be loaded in full");
}

export async function getShareDeletionLock(
  shareId: string,
  lockId: string,
  apiVersion: string,
) {
  const { projectId, projectPathId } = await activeManilaContext();
  const payload = await manilaRequest<{ resource_lock?: ManilaShareDeletionLock }>(
    `/${projectPathId}/resource-locks/${resourceId(lockId, "lock ID")}`,
    apiVersion,
  );
  const lock = payload?.resource_lock;
  if (
    !isProjectShareDeletionLock(lock, projectId) ||
    lock.resource_id !== shareId ||
    lock.id !== lockId
  ) {
    throw new OpenStackRequestError(404, "Not Found");
  }
  return lock;
}

export async function listUserMessages() {
  const { projectId, projectPathId } = await activeManilaContext();
  const payload = await manilaRequest<{ messages?: ManilaUserMessage[] }>(
    `/${projectPathId}/messages?sort_key=created_at&sort_dir=desc`,
  );
  return (payload?.messages ?? []).filter(
    (message) =>
      !message.project_id ||
      normalizeProjectId(message.project_id) === normalizeProjectId(projectId),
  );
}

export async function getUserMessage(id: string) {
  const { projectId, projectPathId } = await activeManilaContext();
  const payload = await manilaRequest<{ message?: ManilaUserMessage }>(
    `/${projectPathId}/messages/${resourceId(id, "user message ID")}`,
  );
  if (!payload?.message) {
    throw new Error("Manila did not return the user message");
  }
  assertActiveProject(payload.message.project_id, projectId);
  return payload.message;
}

export async function listShareNetworks() {
  const { projectId, projectPathId } = await activeManilaContext();
  const payload = await manilaRequest<{
    share_networks?: ManilaShareNetwork[];
  }>(`/${projectPathId}/share-networks/detail?all_tenants=0`);
  return (payload?.share_networks ?? []).filter(
    (network) =>
      !network.project_id ||
      normalizeProjectId(network.project_id) === normalizeProjectId(projectId),
  );
}

export async function getShareNetwork(
  id: string,
  apiVersion = MANILA_BASELINE_MICROVERSION,
) {
  const { projectId, projectPathId } = await activeManilaContext();
  const payload = await manilaRequest<{ share_network?: ManilaShareNetwork }>(
    `/${projectPathId}/share-networks/${resourceId(id, "share network ID")}`,
    apiVersion,
  );
  if (!payload?.share_network) {
    throw new Error("Manila did not return the share network");
  }
  assertActiveProject(payload.share_network.project_id, projectId);
  return payload.share_network;
}

export async function listShareNetworkSubnets(shareNetworkId: string) {
  await getShareNetwork(shareNetworkId);
  const { projectPathId } = await activeManilaContext();
  const networkId = resourceId(shareNetworkId, "share network ID");
  const payload = await manilaRequest<{
    share_network_subnets?: ManilaShareNetworkSubnet[];
  }>(`/${projectPathId}/share-networks/${networkId}/subnets`);
  return (payload?.share_network_subnets ?? []).filter(
    (subnet) =>
      !subnet.share_network_id || subnet.share_network_id === shareNetworkId,
  );
}

export async function getShareNetworkSubnet(
  shareNetworkId: string,
  subnetId: string,
) {
  await getShareNetwork(shareNetworkId);
  const { projectPathId } = await activeManilaContext();
  const payload = await manilaRequest<{
    share_network_subnet?: ManilaShareNetworkSubnet;
  }>(
    `/${projectPathId}/share-networks/${resourceId(shareNetworkId, "share network ID")}/subnets/${resourceId(subnetId, "share network subnet ID")}`,
  );
  if (!payload?.share_network_subnet) {
    throw new Error("Manila did not return the share network subnet");
  }
  if (
    payload.share_network_subnet.share_network_id &&
    payload.share_network_subnet.share_network_id !== shareNetworkId
  ) {
    throw new OpenStackRequestError(404, "Not Found");
  }
  return payload.share_network_subnet;
}

type ManilaSecurityServiceResponse = Omit<
  ManilaSecurityService,
  "share_networks"
> & {
  password?: string | null;
  share_networks?: Array<string | ManilaSecurityServiceNetworkRef>;
};

export function normalizeSecurityService(
  service: ManilaSecurityServiceResponse,
): ManilaSecurityService {
  const {
    password: _password,
    share_networks: shareNetworks,
    ...safeService
  } = service;
  return {
    ...safeService,
    ...(shareNetworks
      ? {
          share_networks: shareNetworks.map((network) =>
            typeof network === "string" ? { id: network } : network,
          ),
        }
      : {}),
  };
}

export async function listSecurityServices() {
  const { projectId, projectPathId } = await activeManilaContext();
  const payload = await manilaRequest<{
    security_services?: ManilaSecurityServiceResponse[];
  }>(`/${projectPathId}/security-services/detail?all_tenants=0`);
  return (payload?.security_services ?? [])
    .filter(
      (service) =>
        !service.project_id ||
        normalizeProjectId(service.project_id) ===
          normalizeProjectId(projectId),
    )
    .map(normalizeSecurityService);
}

export async function getSecurityService(id: string) {
  const { projectId, projectPathId } = await activeManilaContext();
  const payload = await manilaRequest<{
    security_service?: ManilaSecurityServiceResponse;
  }>(
    `/${projectPathId}/security-services/${resourceId(id, "security service ID")}`,
  );
  if (!payload?.security_service) {
    throw new Error("Manila did not return the security service");
  }
  assertActiveProject(payload.security_service.project_id, projectId);
  return normalizeSecurityService(payload.security_service);
}

export async function listShareNetworkSecurityServices(shareNetworkId: string) {
  await getShareNetwork(shareNetworkId);
  const services = await listSecurityServices();
  return services.filter((service) =>
    service.share_networks?.some((network) => network.id === shareNetworkId),
  );
}

export async function assertShareNetworkPlacement(
  neutronNetworkId: string,
  neutronSubnetId: string,
) {
  const { projectId, regionId } = await activeManilaContext();
  const [networkPayload, subnetPayload] = await Promise.all([
    openstackRequest<{ network?: Network }>({
      serviceType: "network",
      serviceName: "neutron",
      regionId,
      path: `/v2.0/networks/${resourceId(neutronNetworkId, "network ID")}`,
      errorMode: "throw",
    }),
    openstackRequest<{ subnet?: Subnet }>({
      serviceType: "network",
      serviceName: "neutron",
      regionId,
      path: `/v2.0/subnets/${resourceId(neutronSubnetId, "subnet ID")}`,
      errorMode: "throw",
    }),
  ]);
  if (!networkPayload?.network || !subnetPayload?.subnet) {
    throw new Error("Neutron did not return the selected network placement");
  }

  const network = networkPayload.network;
  const subnet = subnetPayload.subnet;
  assertActiveProject(network.project_id || network.tenant_id, projectId);
  assertActiveProject(subnet.project_id || subnet.tenant_id, projectId);
  if (subnet.network_id !== network.id) {
    throw new OpenStackRequestError(
      400,
      "The selected subnet does not belong to the selected network",
    );
  }
}

export async function listShareSnapshots() {
  const { projectId, projectPathId } = await activeManilaContext();
  const payload = await manilaRequest<{ snapshots?: ManilaShareSnapshot[] }>(
    `/${projectPathId}/snapshots/detail?all_tenants=0`,
  );
  return (payload?.snapshots ?? []).filter(
    (snapshot) =>
      !snapshot.project_id ||
      normalizeProjectId(snapshot.project_id) === normalizeProjectId(projectId),
  );
}

export async function getShareSnapshot(id: string) {
  const { projectId, projectPathId } = await activeManilaContext();
  const payload = await manilaRequest<{ snapshot?: ManilaShareSnapshot }>(
    `/${projectPathId}/snapshots/${resourceId(id, "share snapshot ID")}`,
  );
  if (!payload?.snapshot) {
    throw new Error("Manila did not return the share snapshot");
  }
  assertActiveProject(payload.snapshot.project_id, projectId);
  return payload.snapshot;
}

export async function listShareTypes() {
  const { projectPathId } = await activeManilaContext();
  const payload = await manilaRequest<{
    share_types?: ManilaShareType[];
    volume_types?: ManilaShareType[];
  }>(`/${projectPathId}/types?is_public=all`);
  return payload?.share_types ?? payload?.volume_types ?? [];
}

export async function listManilaAvailabilityZones() {
  const { projectPathId } = await activeManilaContext();
  const payload = await manilaRequest<{
    availability_zones?: ManilaAvailabilityZone[];
  }>(`/${projectPathId}/availability-zones`);
  return payload?.availability_zones ?? [];
}

export async function listShareExportLocations(shareId: string) {
  await getShare(shareId);
  const { projectPathId } = await activeManilaContext();
  const payload = await manilaRequest<{
    export_locations?: ManilaExportLocation[];
  }>(
    `/${projectPathId}/shares/${resourceId(shareId, "share ID")}/export_locations`,
  );
  return payload?.export_locations ?? [];
}

export async function listShareAccessRules(shareId: string) {
  await getShare(shareId);
  const { projectPathId } = await activeManilaContext();
  const query = new URLSearchParams({ share_id: shareId });
  const payload = await manilaRequest<{
    access_list?: ManilaShareAccessRule[];
  }>(`/${projectPathId}/share-access-rules?${query}`);
  return payload?.access_list ?? [];
}
