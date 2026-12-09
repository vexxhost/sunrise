"use server";

import { z } from "zod";

import { getServicePolicy } from "@/lib/deployment-config";
import { guardMutationContext } from "@/lib/mutation-context";
import { normalizeMutationProjectId } from "@/lib/mutations";
import { isServiceEnabled } from "@/lib/service-policy";
import { neutronCatalogNextMarker } from "./neutron-catalog-pagination";
import type { NetworkSharingScope } from "./neutron-network-sharing";
import { openstackRequest } from "./request-server";

export type SharedNetwork = {
  id: string;
  name: string;
  ownerProjectId: string;
  status: string;
  subnetCount: number | null;
};

const path = "/v2.0/networks";
const pageBudget = 25;
const pageSchema = z.object({
  networks: z.array(z.object({
    id: z.uuid().toLowerCase(),
    name: z.string().nullish(),
    status: z.string(),
    shared: z.boolean().optional(),
    project_id: z.string().nullish(),
    tenant_id: z.string().nullish(),
    subnets: z.array(z.uuid()).optional(),
  })),
  networks_links: z.unknown().optional(),
});

export async function listSharedNeutronNetworks(expected: NetworkSharingScope): Promise<SharedNetwork[]> {
  const guarded = await guardMutationContext(expected);
  if (!guarded.ok) throw new Error(guarded.result.error.message);
  const { projectId, regionId } = guarded.context.scope;
  if (!regionId || !isServiceEnabled(getServicePolicy(), "network", regionId)) {
    throw new Error("Networking is unavailable in this region.");
  }

  const projectKey = normalizeMutationProjectId(projectId);
  const query = new URLSearchParams({
    shared: "true",
    limit: "100",
    sort_key: "id",
    sort_dir: "asc",
  });
  const result = new Map<string, SharedNetwork>();
  const markers = new Set<string>();

  for (let index = 0; index < pageBudget; index++) {
    const page = pageSchema.parse(await openstackRequest({
      serviceType: "network",
      serviceName: "neutron",
      regionId,
      path: `${path}?${query}`,
      errorMode: "throw",
    }));

    for (const net of page.networks) {
      const owner = net.project_id || net.tenant_id;
      if (!owner || net.shared !== true) continue;
      const ownerKey = normalizeMutationProjectId(owner);
      if (!ownerKey || ownerKey === projectKey) continue;
      if (net.tenant_id && normalizeMutationProjectId(net.tenant_id) !== ownerKey) continue;
      result.set(net.id, {
        id: net.id,
        name: net.name?.trim() || net.id,
        ownerProjectId: owner,
        status: net.status,
        subnetCount: net.subnets?.length ?? null,
      });
    }

    const marker = neutronCatalogNextMarker(page.networks_links, path, page.networks.at(-1)?.id);
    if (!marker) return [...result.values()];
    if (markers.has(marker)) throw new Error("Repeated Neutron catalog pagination marker.");
    markers.add(marker);
    query.set("marker", marker);
  }
  throw new Error("Neutron shared network catalog exceeded its page budget.");
}
