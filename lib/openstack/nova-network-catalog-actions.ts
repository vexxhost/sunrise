"use server";

import { z } from "zod";
import { getServicePolicy } from "@/lib/deployment-config";
import { guardMutationContext } from "@/lib/mutation-context";
import {
  normalizeMutationProjectId,
  type MutationScope,
} from "@/lib/mutations";
import { openstackRequest } from "@/lib/openstack/request-server";
import { isServiceEnabled } from "@/lib/service-policy";
import type { Network, Port, SecurityGroup } from "@/types/openstack";

export type NovaNetworkCatalog = {
  networks: Network[];
  ports: Port[];
  "security-groups": SecurityGroup[];
};

const responseKeys = {
  networks: "networks",
  ports: "ports",
  "security-groups": "security_groups",
} as const;
const pageSize = 200;
const pageBudget = 50;
const resourceId = z.uuid().toLowerCase();
const itemSchema = z.looseObject({
  id: resourceId,
  project_id: z.string().optional(),
  tenant_id: z.string().optional(),
});
const linksSchema = z
  .array(z.object({ rel: z.string(), href: z.string().min(1) }))
  .nullish();
const scopeSchema = z.object({
  regionId: z.string().min(1).max(255),
  projectId: z.string().min(1).max(255),
});

function nextMarker(
  payload: Record<string, unknown>,
  key: string,
  path: string,
  lastId: string | undefined,
) {
  const links = linksSchema.parse(payload[`${key}_links`]);
  const next = links?.filter(({ rel }) => rel === "next") ?? [];
  if (!next.length) return null;
  if (next.length !== 1)
    throw new Error("Ambiguous Neutron catalog pagination.");

  const url = new URL(next[0].href, `https://neutron.invalid${path}`);
  const markers = url.searchParams.getAll("marker");
  const marker = resourceId.safeParse(markers[0]);
  if (
    !url.pathname.endsWith(path) ||
    markers.length !== 1 ||
    !marker.success ||
    marker.data !== lastId
  ) {
    throw new Error("Invalid Neutron catalog pagination marker.");
  }
  return marker.data;
}

export async function listNovaNetworkCatalog<
  K extends keyof NovaNetworkCatalog,
>(scope: MutationScope, resource: K): Promise<NovaNetworkCatalog[K]> {
  if (typeof resource !== "string" || !Object.hasOwn(responseKeys, resource)) {
    throw new Error("Unknown instance networking catalog.");
  }
  const guarded = await guardMutationContext(scopeSchema.parse(scope));
  if (!guarded.ok) throw new Error(guarded.result.error.message);

  const { projectId, regionId } = guarded.context.scope;
  if (!regionId || !isServiceEnabled(getServicePolicy(), "network", regionId)) {
    throw new Error("Networking is unavailable in this region.");
  }
  const path = `/v2.0/${resource}`;
  const key = responseKeys[resource];
  const query = new URLSearchParams({ limit: String(pageSize) });
  if (resource !== "networks") query.set("project_id", projectId);

  const ownerId = normalizeMutationProjectId(projectId);
  const entries = new Map<string, unknown>();
  const seenMarkers = new Set<string>();

  for (let page = 0; page < pageBudget; page++) {
    const body = await openstackRequest({
      regionId,
      serviceType: "network",
      serviceName: "neutron",
      path: `${path}?${query}`,
      errorMode: "throw",
    });
    const payload = z.record(z.string(), z.unknown()).parse(body);
    const values = z.array(itemSchema).parse(payload[key]);
    for (const value of values) {
      if (
        resource === "networks" ||
        normalizeMutationProjectId(value.project_id ?? value.tenant_id) ===
          ownerId
      ) {
        entries.set(value.id, value);
      }
    }

    const marker = nextMarker(payload, key, path, values.at(-1)?.id);
    if (!marker) return [...entries.values()] as NovaNetworkCatalog[K];
    if (seenMarkers.has(marker))
      throw new Error("Repeated Neutron catalog pagination marker.");
    seenMarkers.add(marker);
    // Keep the collection and project filter fixed even when Neutron's link differs.
    query.set("marker", marker);
  }
  throw new Error("Neutron catalog pagination exceeded its page budget.");
}
