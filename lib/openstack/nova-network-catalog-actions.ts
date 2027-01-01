"use server";

import { unstable_rethrow } from "next/navigation";
import { z } from "zod";
import { getServicePolicy } from "@/lib/deployment-config";
import { guardMutationContext } from "@/lib/mutation-context";
import {
  normalizeMutationProjectId,
  type MutationScope,
} from "@/lib/mutations";
import { openstackRequest } from "@/lib/openstack/request-server";
import { getServiceEndpoint } from "@/lib/openstack/catalog";
import { isServiceEnabled } from "@/lib/service-policy";
import type { Network, Port, SecurityGroup } from "@/types/openstack";
import { neutronCatalogNextMarker } from "./neutron-catalog-pagination";
import { neutronResourceOwnedByProject } from "./neutron-access";
import {
  MAX_NEUTRON_PORT_REFERENCES,
  type NeutronPortReference,
} from "./neutron-port-references";

export type NovaNetworkCatalog = {
  networks: Network[];
  "external-networks": Network[];
  ports: Port[];
  "security-groups": SecurityGroup[];
};

const responseKeys = {
  networks: "networks",
  "external-networks": "networks",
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
const scopeSchema = z.object({
  regionId: z.string().min(1).max(255),
  projectId: z.string().min(1).max(255),
});

async function requireNetworkScope(scope: MutationScope) {
  const guarded = await guardMutationContext(scopeSchema.parse(scope));
  if (!guarded.ok) throw new Error(guarded.result.error.message);

  const { projectId, regionId } = guarded.context.scope;
  if (!regionId || !isServiceEnabled(getServicePolicy(), "network", regionId)) {
    throw new Error("Networking is unavailable in this region.");
  }
  return { projectId, regionId, projectToken: guarded.context.projectToken! };
}

const attachedNetworkSchema = z.object({
  network: z.object({
    id: resourceId,
    name: z.string().optional(),
    "router:external": z.boolean().optional(),
  }),
});

export async function listNovaAttachedNetworks(
  scope: MutationScope,
  networkIds: string[],
) {
  const ids = [...new Set(z.array(resourceId).max(pageSize).parse(networkIds))];
  const { regionId, projectToken } = await requireNetworkScope(scope);
  if (!ids.length) return [];
  const endpoint = await getServiceEndpoint(
    regionId,
    "network",
    "neutron",
    projectToken,
  );
  if (!endpoint) throw new Error("Networking is unavailable in this region.");

  const results: z.output<typeof attachedNetworkSchema>["network"][] = [];
  const batchSize = 8;
  for (let index = 0; index < ids.length; index += batchSize) {
    const batch = await Promise.all(
      ids.slice(index, index + batchSize).map(async (id) => {
        try {
          const { network } = attachedNetworkSchema.parse(
            await openstackRequest({
              regionId,
              serviceType: "network",
              serviceName: "neutron",
              path: `/v2.0/networks/${id}`,
              endpointOverride: endpoint,
              errorMode: "throw",
            }),
          );
          return network.id === id ? network : null;
        } catch (error) {
          unstable_rethrow(error);
          return null;
        }
      }),
    );
    for (const network of batch) if (network) results.push(network);
  }
  return results;
}

export async function listNovaNetworkCatalog<
  K extends keyof NovaNetworkCatalog,
>(scope: MutationScope, resource: K): Promise<NovaNetworkCatalog[K]> {
  if (typeof resource !== "string" || !Object.hasOwn(responseKeys, resource)) {
    throw new Error("Unknown instance networking catalog.");
  }
  const { projectId, regionId } = await requireNetworkScope(scope);
  const path = `/v2.0/${resource === "external-networks" ? "networks" : resource}`;
  const key = responseKeys[resource];
  const query = new URLSearchParams({ limit: String(pageSize) });
  if (resource === "external-networks") query.set("router:external", "true");
  else if (resource !== "networks") query.set("project_id", projectId);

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
        key === "networks" ||
        normalizeMutationProjectId(value.project_id ?? value.tenant_id) ===
          ownerId
      ) {
        entries.set(value.id, value);
      }
    }

    const marker = neutronCatalogNextMarker(
      payload[`${key}_links`],
      path,
      values.at(-1)?.id,
    );
    if (!marker) return [...entries.values()] as NovaNetworkCatalog[K];
    if (seenMarkers.has(marker))
      throw new Error("Repeated Neutron catalog pagination marker.");
    seenMarkers.add(marker);
    // Keep the collection and project filter fixed even when Neutron's link differs.
    query.set("marker", marker);
  }
  throw new Error("Neutron catalog pagination exceeded its page budget.");
}

const portReferenceSchema = z.object({
  port: z.object({
    id: resourceId,
    name: z.string().nullish(),
    project_id: z.string().nullish(),
    tenant_id: z.string().nullish(),
  }),
});

export async function listNeutronPortReferences(
  scope: MutationScope,
  portIds: string[],
): Promise<NeutronPortReference[]> {
  const parsed = z.array(resourceId).max(MAX_NEUTRON_PORT_REFERENCES).safeParse(portIds);
  if (!parsed.success || !parsed.data.length) return [];
  try {
    const { projectId, regionId, projectToken } = await requireNetworkScope(scope);
    const endpoint = await getServiceEndpoint(regionId, "network", "neutron", projectToken);
    if (!endpoint) return [];
    const ids = [...new Set(parsed.data)];
    const ports: NeutronPortReference[] = [];
    const batchSize = 8;
    for (let index = 0; index < ids.length; index += batchSize) {
      const batch = await Promise.all(
        ids.slice(index, index + batchSize).map(async (id) => {
          const result = portReferenceSchema.safeParse(await openstackRequest({
            regionId,
            serviceType: "network",
            serviceName: "neutron",
            path: `/v2.0/ports/${id}`,
            endpointOverride: endpoint,
          }));
          const port = result.data?.port;
          return port?.id === id && neutronResourceOwnedByProject(port, projectId)
            ? { id, name: port.name?.trim() || id }
            : null;
        }),
      );
      for (const port of batch) if (port) ports.push(port);
    }
    return ports;
  } catch (error) {
    unstable_rethrow(error);
    return [];
  }
}

export async function loadFloatingIpTargetCatalog(scope: MutationScope) {
  try {
    const [ports, networks] = await Promise.all([
      listNovaNetworkCatalog(scope, "ports"),
      listNovaNetworkCatalog(scope, "external-networks"),
    ]);
    return { ports, externalNetworkIds: networks.map(({ id }) => id) };
  } catch (error) {
    unstable_rethrow(error);
    return null;
  }
}
