"use server";

import { unstable_rethrow } from "next/navigation";
import { z } from "zod";
import { guardMutationContext } from "@/lib/mutation-context";
import { extensionSupport } from "./capabilities";
import {
  discoverNetworkCapabilities,
  NEUTRON_QOS_EXTENSION,
  NEUTRON_QOS_PORT_NETWORK_POLICY_EXTENSION,
} from "./capabilities-server";
import { neutronResourceOwnedByProject } from "./neutron-access";
import { readNeutronCatalogPages } from "./neutron-catalog-pagination";
import type { NetworkSharingScope } from "./neutron-network-sharing";
import { listQosPolicyChoices } from "./neutron-policy-resource-choices";
import { openstackRequest } from "./request-server";

const uuid = z.uuid().toLowerCase();
const network = z.object({
  id: uuid,
  name: z.string().nullish(),
  project_id: z.string().nullish(),
  tenant_id: z.string().nullish(),
  qos_policy_id: uuid.nullish(),
});
const port = network.extend({
  qos_network_policy_id: uuid.nullish(),
  device_owner: z.string().nullish(),
});
const fields = ["id", "name", "project_id", "tenant_id", "qos_policy_id"];

export type QosPolicyBinding = {
  id: string;
  name: string | null;
  kind: "network" | "port";
  binding: "network" | "direct" | "inherited";
};

type UsageSection = {
  status: "available" | "incomplete" | "unavailable";
  bindings: QosPolicyBinding[];
};

export async function listProjectQosUsage(expected: NetworkSharingScope, id: string) {
  const guarded = await guardMutationContext(expected);
  if (!guarded.ok) throw new Error(guarded.result.error.message);
  const { projectId, regionId } = guarded.context.scope;
  const parsed = uuid.safeParse(id);
  if (!regionId || !parsed.success) throw new Error("Choose a valid QoS policy and region.");
  const scope = { projectId, regionId };
  const policyId = parsed.data;
  const capabilities = await discoverNetworkCapabilities(regionId);
  const supports = (alias: string) => extensionSupport(capabilities, alias, "QoS bindings").status === "supported";
  if (!supports(NEUTRON_QOS_EXTENSION)) throw new Error("QoS is unavailable in this region.");
  const [policy] = await listQosPolicyChoices(scope, policyId);
  if (policy?.id !== policyId) throw new Error("This QoS policy is not available in the active project.");
  const supportsInheritance = supports(NEUTRON_QOS_PORT_NETWORK_POLICY_EXTENSION);

  async function load<Row extends z.output<typeof network>>(
    key: "networks" | "ports",
    schema: z.ZodType<Row>,
    requestedFields: string[],
    chooseBinding: (item: Row) => QosPolicyBinding["binding"] | null | undefined,
  ): Promise<UsageSection> {
    const path = `/v2.0/${key}`;
    const query = new URLSearchParams({
      project_id: projectId,
      sort_key: "id",
      sort_dir: "asc",
      limit: "100",
    });
    for (const field of requestedFields) query.append("fields", field);
    try {
      const rows = await readNeutronCatalogPages(path, query, async (pageQuery) => {
        const page = z.record(z.string(), z.unknown()).parse(await openstackRequest({
          regionId: scope.regionId,
          serviceType: "network",
          serviceName: "neutron",
          path: `${path}?${pageQuery}`,
          errorMode: "throw",
        }));
        return { rows: z.array(schema).parse(page[key]), links: page[`${key}_links`] };
      });
      let incomplete = false;
      const bindings = new Map<string, QosPolicyBinding>();
      for (const row of rows) {
        if (!row.project_id?.trim() && !row.tenant_id?.trim()) {
          incomplete = true;
          continue;
        }
        if (!neutronResourceOwnedByProject(row, projectId)) continue;
        const binding = chooseBinding(row);
        if (binding === undefined) incomplete = true;
        if (!binding) continue;
        bindings.set(row.id, {
          id: row.id,
          name: row.name?.trim() || null,
          kind: key === "networks" ? "network" : "port",
          binding,
        });
      }
      return { status: incomplete ? "incomplete" : "available", bindings: [...bindings.values()] };
    } catch (error) {
      unstable_rethrow(error);
      return { status: "unavailable", bindings: [] };
    }
  }

  // Neutron reports QoS IDs on these collections but does not support filtering by them.
  const [networks, ports] = await Promise.all([
    load("networks", network, fields, (row) => {
      if (row.qos_policy_id === undefined) return undefined;
      return row.qos_policy_id === policyId ? "network" : null;
    }),
    load("ports", port, supportsInheritance ? [...fields, "qos_network_policy_id", "device_owner"] : fields, (row) => {
      if (row.qos_policy_id === undefined) return undefined;
      if (row.qos_policy_id === policyId) return "direct";
      if (row.qos_policy_id || !supportsInheritance) return null;
      if (row.qos_network_policy_id === undefined) return undefined;
      if (row.qos_network_policy_id !== policyId) return null;
      // Service-owned ports such as DHCP and router interfaces do not inherit network QoS.
      if (row.device_owner == null) return undefined;
      return row.device_owner.startsWith("network:") ? null : "inherited";
    }),
  ]);
  return { networks, ports, supportsInheritance };
}
