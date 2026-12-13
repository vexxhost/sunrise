import "server-only";

import { z } from "zod";
import { normalizeMutationProjectId } from "@/lib/mutations";
import { magnumDetailApiVersion } from "@/lib/openstack/capabilities-server";
import { openstackRequest } from "@/lib/openstack/request-server";
import { getSession } from "@/lib/session";
import type {
  MagnumCertificate,
  MagnumCertificateResponse,
  MagnumCluster,
  MagnumClusterListOptions,
  MagnumClusterListResponse,
  MagnumClusterNodeGroup,
  MagnumClusterNodeGroupListResponse,
  MagnumClusterNodeGroupResponse,
  MagnumClusterResponse,
  MagnumClusterTemplate,
  MagnumClusterTemplateListOptions,
  MagnumClusterTemplateListResponse,
  MagnumClusterTemplateResponse,
} from "@/types/openstack";

const SERVICE_TYPE = "container-infra";
const SERVICE_NAME = "magnum";

function buildQueryString(params: Record<string, unknown> = {}) {
  const searchParams = new URLSearchParams();

  Object.entries(params).forEach(([key, value]) => {
    if (value === undefined || value === null || value === "") return;
    searchParams.set(key, String(value));
  });

  return searchParams.toString();
}

async function resolveRegionId(regionId?: string) {
  if (regionId) return regionId;

  const session = await getSession();
  if (!session.regionId) {
    throw new Error("No region available for Magnum request");
  }

  return session.regionId;
}

async function magnumGet<T>(
  path: string,
  regionId?: string,
  errorMode: "return-null" | "throw" = "return-null",
  endpointOverride?: string,
  apiVersion?: string,
): Promise<T | null> {
  const activeRegionId = await resolveRegionId(regionId);
  return openstackRequest<T>({
    regionId: activeRegionId,
    serviceType: SERVICE_TYPE,
    serviceName: SERVICE_NAME,
    apiVersion: apiVersion ?? (await magnumDetailApiVersion(activeRegionId)),
    path,
    errorMode,
    endpointOverride,
  });
}

function isKubernetesCOE(coe: string | undefined) {
  const normalized = coe?.toLowerCase();
  return normalized === "kubernetes" || normalized?.startsWith("k8s");
}

function unwrapClusterTemplate(
  data: MagnumClusterTemplateResponse | null,
): MagnumClusterTemplate | undefined {
  return (
    data?.template ??
    data?.clustertemplate ??
    (data?.uuid ? (data as MagnumClusterTemplate) : undefined)
  );
}

function unwrapCluster(
  data: MagnumClusterResponse | null,
): MagnumCluster | undefined {
  return data?.cluster ?? (data?.uuid ? (data as MagnumCluster) : undefined);
}

function unwrapNodeGroup(
  data: MagnumClusterNodeGroupResponse | null,
): MagnumClusterNodeGroup | undefined {
  return (
    data?.nodegroup ??
    (data?.uuid ? (data as MagnumClusterNodeGroup) : undefined)
  );
}

function unwrapCertificate(
  data: MagnumCertificateResponse | null,
): MagnumCertificate | undefined {
  const certificate = data?.certificate ?? data;
  if (!certificate?.cluster_uuid || !certificate.pem) return undefined;
  return certificate as MagnumCertificate;
}

export async function listClusterTemplates(
  options: MagnumClusterTemplateListOptions = {},
  regionId?: string,
): Promise<MagnumClusterTemplate[]> {
  const query = buildQueryString(options);
  const data = await magnumGet<MagnumClusterTemplateListResponse>(
    query ? `/clustertemplates?${query}` : "/clustertemplates",
    regionId,
  );
  const templates = data?.templates ?? data?.clustertemplates ?? [];

  return templates.filter((template) => isKubernetesCOE(template.coe));
}

export async function getClusterTemplate(
  uuid: string,
  regionId?: string,
): Promise<MagnumClusterTemplate> {
  const data = await magnumGet<MagnumClusterTemplateResponse>(
    `/clustertemplates/${uuid}`,
    regionId,
    "throw",
  );
  const template = unwrapClusterTemplate(data);

  if (!template || !isKubernetesCOE(template.coe)) {
    throw new Error(`Kubernetes cluster template ${uuid} not found`);
  }

  return template;
}

export async function listClusters(
  options: MagnumClusterListOptions = {},
  regionId?: string,
  projectId?: string,
  endpointOverride?: string,
): Promise<MagnumCluster[]> {
  const activeRegionId = await resolveRegionId(regionId);
  const apiVersion = await magnumDetailApiVersion(activeRegionId);
  const query = buildQueryString(options);
  const data = await magnumGet<MagnumClusterListResponse>(
    query ? `/clusters/detail?${query}` : "/clusters/detail",
    activeRegionId,
    "return-null",
    endpointOverride,
    apiVersion,
  );
  const clusters = data?.clusters ?? [];

  const detailedClusters = await Promise.all(
    clusters.map(async (cluster) => {
      const [nodeGroups] = await Promise.allSettled([
        listClusterNodeGroups(
          cluster.uuid,
          activeRegionId,
          false,
          endpointOverride,
          apiVersion,
        ),
      ]);

      return {
        ...cluster,
        ...(nodeGroups.status === "fulfilled"
          ? { nodegroups: nodeGroups.value }
          : {}),
      };
    }),
  );

  if (!projectId) return detailedClusters;
  const normalizedProjectId = projectId.replaceAll("-", "").toLowerCase();
  return detailedClusters.filter(
    (cluster) =>
      cluster.project_id?.replaceAll("-", "").toLowerCase() ===
      normalizedProjectId,
  );
}

export async function getCluster(
  uuid: string,
  regionId?: string,
): Promise<MagnumCluster> {
  const data = await magnumGet<MagnumClusterResponse>(
    `/clusters/${uuid}`,
    regionId,
    "throw",
  );
  const cluster = unwrapCluster(data);

  if (!cluster) throw new Error(`Cluster ${uuid} not found`);
  return cluster;
}

const lifecycleDetail = z.object({
  uuid: z.uuid().toLowerCase(),
  project_id: z.string().min(1),
  status: z.string().trim().toUpperCase().nullish(),
});
const nodeGroupLifecycleDetail = lifecycleDetail.extend({
  cluster_id: z.uuid().toLowerCase().nullish(),
  project_id: z.string().min(1).nullish(),
  is_default: z.boolean().optional(),
  role: z.string().trim().toLowerCase().nullish(),
});
const nodeCount = z.int().nonnegative();
const nodeCountLabel = z.union([
  nodeCount,
  z.string().trim().regex(/^\d+$/).transform(Number).pipe(nodeCount),
]);
const inventoryItems = z.array(z.object({ uuid: z.uuid().toLowerCase() }));
const inventoryCursor = z.object({ next: z.string().min(1).nullish() });
const inventoryPages = {
  clusters: inventoryCursor.extend({ clusters: inventoryItems })
    .transform(({ clusters, next }) => ({ items: clusters, next })),
  nodegroups: inventoryCursor.extend({ nodegroups: inventoryItems })
    .transform(({ nodegroups, next }) => ({ items: nodegroups, next })),
};

export async function getOwnedClusterStatus(
  id: string,
  regionId: string,
  projectId: string,
) {
  const cluster = await getCluster(id, regionId);
  const parsed = lifecycleDetail.safeParse(cluster);
  if (!parsed.success || parsed.data.uuid !== id ||
      normalizeMutationProjectId(parsed.data.project_id) !== normalizeMutationProjectId(projectId)) {
    return null;
  }
  const scaling = z.union([z.string(), z.boolean(), z.number()]).safeParse(
    cluster.labels?.auto_scaling_enabled ?? cluster.cluster_template?.labels?.auto_scaling_enabled,
  ).data;
  return {
    ...parsed.data,
    templateId: z.uuid().toLowerCase().safeParse(cluster.cluster_template_id).data,
    autoScalingEnabled: ["1", "true", "yes", "on", "t", "y"].includes(
      String(scaling ?? "").trim().toLowerCase(),
    ),
  };
}

async function confirmMagnumResourceAbsent(
  path: string, collection: keyof typeof inventoryPages, id: string, regionId: string,
) {
  const apiVersion = await magnumDetailApiVersion(regionId);
  const markers = new Set<string>();
  const query = new URLSearchParams({ limit: "100", sort_key: "id", sort_dir: "asc" });
  for (let page = 0; page < 100; page++) {
    const result = await magnumGet<unknown>(
      `${path}?${query}`,
      regionId,
      "throw",
      undefined,
      apiVersion,
    );
    const parsed = inventoryPages[collection].safeParse(result);
    if (!parsed.success || parsed.data.items.some(({ uuid }) => uuid === id)) return false;
    if (!parsed.data.next) return true;
    // Rebuild the cursor against the catalog endpoint. Never follow a service-provided URL.
    const marker = parsed.data.items.at(-1)?.uuid;
    if (!marker || markers.has(marker)) return false;
    markers.add(marker);
    query.set("marker", marker);
  }
  return false;
}

export function confirmClusterAbsent(id: string, regionId: string) {
  return confirmMagnumResourceAbsent("/clusters", "clusters", id, regionId);
}

export function confirmNodeGroupAbsent(clusterId: string, id: string, regionId: string) {
  return confirmMagnumResourceAbsent(`/clusters/${clusterId}/nodegroups`, "nodegroups", id, regionId);
}

export async function getOwnedNodeGroupStatus(
  clusterId: string, nodeGroupId: string, regionId: string, projectId: string,
) {
  const group = await getClusterNodeGroup(clusterId, nodeGroupId, regionId);
  const parsed = nodeGroupLifecycleDetail.safeParse(group);
  if (!parsed.success || parsed.data.uuid !== nodeGroupId ||
      (parsed.data.cluster_id != null && parsed.data.cluster_id !== clusterId) ||
      (parsed.data.project_id != null &&
        normalizeMutationProjectId(parsed.data.project_id) !== normalizeMutationProjectId(projectId))) {
    return null;
  }
  // The lookup itself is already scoped to a verified parent when older Magnum omits its fields.
  return {
    ...parsed.data,
    nodeCount: nodeCount.safeParse(group.node_count).data,
    minNodeCount: nodeCount.safeParse(group.min_node_count).data,
    maxNodeCount: nodeCount.safeParse(group.max_node_count).data,
    labeledMaxNodeCount: nodeCountLabel.safeParse(group.labels?.max_node_count).data,
  };
}

export async function listClusterNodeGroups(
  clusterId: string,
  regionId?: string,
  detailed = false,
  endpointOverride?: string,
  apiVersion?: string,
): Promise<MagnumClusterNodeGroup[]> {
  const activeRegionId = await resolveRegionId(regionId);
  const selectedApiVersion =
    apiVersion ?? (await magnumDetailApiVersion(activeRegionId));
  const data = await magnumGet<MagnumClusterNodeGroupListResponse>(
    `/clusters/${clusterId}/nodegroups`,
    activeRegionId,
    "return-null",
    endpointOverride,
    selectedApiVersion,
  );
  const nodeGroups = data?.nodegroups ?? [];
  if (!detailed) return nodeGroups;

  return Promise.all(
    nodeGroups.map(async (nodeGroup) => {
      try {
        return await getClusterNodeGroup(
          clusterId,
          nodeGroup.uuid,
          activeRegionId,
          selectedApiVersion,
          endpointOverride,
        );
      } catch {
        return nodeGroup;
      }
    }),
  );
}

export async function getClusterNodeGroup(
  clusterId: string,
  nodeGroupId: string,
  regionId?: string,
  apiVersion?: string,
  endpointOverride?: string,
): Promise<MagnumClusterNodeGroup> {
  const data = await magnumGet<MagnumClusterNodeGroupResponse>(
    `/clusters/${clusterId}/nodegroups/${nodeGroupId}`,
    regionId,
    "throw",
    endpointOverride,
    apiVersion,
  );
  const nodeGroup = unwrapNodeGroup(data);

  if (!nodeGroup) throw new Error(`Node group ${nodeGroupId} not found`);
  return nodeGroup;
}

export async function getClusterCertificate(
  clusterId: string,
  regionId?: string,
): Promise<MagnumCertificate> {
  const data = await magnumGet<MagnumCertificateResponse>(
    `/certificates/${encodeURIComponent(clusterId)}`,
    regionId,
  );
  const certificate = unwrapCertificate(data);

  if (!certificate) {
    throw new Error(`Certificate authority for cluster ${clusterId} not found`);
  }

  return certificate;
}
