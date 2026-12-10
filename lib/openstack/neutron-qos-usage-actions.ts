"use server";

import { unstable_rethrow } from "next/navigation";
import { z } from "zod";
import { guardMutationContext } from "@/lib/mutation-context";
import { extensionSupport } from "./capabilities";
import {
  discoverNetworkCapabilities,
  NEUTRON_QOS_EXTENSION,
  NEUTRON_QOS_FLOATING_IP_EXTENSION,
  NEUTRON_QOS_FLOATING_IP_NETWORK_POLICY_EXTENSION,
  NEUTRON_QOS_GATEWAY_IP_EXTENSION,
  NEUTRON_QOS_PORT_NETWORK_POLICY_EXTENSION,
} from "./capabilities-server";
import { neutronResourceOwnedByProject } from "./neutron-access";
import { readNeutronCatalogPages } from "./neutron-catalog-pagination";
import { neutronPrimaryGatewayQos } from "./neutron-gateway-qos";
import type { NetworkSharingScope } from "./neutron-network-sharing";
import { listQosPolicyChoices } from "./neutron-policy-resource-choices";
import { openstackRequest } from "./request-server";

const uuid = z.uuid().toLowerCase();
const identity = z.object({
  id: uuid,
  name: z.string().nullish(),
  project_id: z.string().nullish(),
  tenant_id: z.string().nullish(),
});
const network = identity.extend({ qos_policy_id: uuid.nullish() });
const inheritedPolicy = { qos_network_policy_id: uuid.nullish() };
const port = network.extend({
  ...inheritedPolicy,
  device_owner: z.string().nullish(),
});
const floatingIp = network.extend({
  ...inheritedPolicy,
  floating_ip_address: z.string().nullish(),
});
const router = network.extend({
  ...inheritedPolicy,
  external_gateway_info: z.object({ network_id: uuid, qos_policy_id: uuid.nullish() }).nullish(),
});
const fields = ["id", "project_id", "tenant_id", "qos_policy_id"];
const collections = {
  network: { key: "networks", fields: [...fields, "name"] },
  port: { key: "ports", fields: [...fields, "name"] },
  "floating-ip": { key: "floatingips", fields: [...fields, "floating_ip_address"] },
  router: { key: "routers", fields: [...fields, "name", "qos_network_policy_id", "external_gateway_info"] },
} as const;

export type QosPolicyBinding = {
  id: string;
  name: string | null;
  kind: keyof typeof collections;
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
  const supportsFloatingIp = supports(NEUTRON_QOS_FLOATING_IP_EXTENSION);
  const supportsFloatingIpInheritance = supportsFloatingIp && supports(NEUTRON_QOS_FLOATING_IP_NETWORK_POLICY_EXTENSION);
  const supportsGateway = supports(NEUTRON_QOS_GATEWAY_IP_EXTENSION);

  async function load<Row extends z.output<typeof identity>>(
    kind: QosPolicyBinding["kind"],
    schema: z.ZodType<Row>,
    additionalFields: string[],
    chooseBinding: (item: Row) => QosPolicyBinding["binding"] | null | undefined,
    resourceName: (item: Row) => string | null | undefined = (row) => row.name,
  ): Promise<UsageSection> {
    const { key, fields } = collections[kind];
    const path = `/v2.0/${key}`;
    const query = new URLSearchParams({
      project_id: projectId,
      sort_key: "id",
      sort_dir: "asc",
      limit: "100",
    });
    for (const field of [...fields, ...additionalFields]) query.append("fields", field);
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
          name: resourceName(row)?.trim() || null,
          kind,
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
  const [networks, ports, floatingIps, gateways] = await Promise.all([
    load("network", network, [], (row) => {
      if (row.qos_policy_id === undefined) return undefined;
      return row.qos_policy_id === policyId ? "network" : null;
    }),
    load("port", port, supportsInheritance ? ["qos_network_policy_id", "device_owner"] : [], (row) => {
      if (row.qos_policy_id === undefined) return undefined;
      if (row.qos_policy_id === policyId) return "direct";
      if (row.qos_policy_id || !supportsInheritance) return null;
      if (row.qos_network_policy_id === undefined) return undefined;
      if (row.qos_network_policy_id !== policyId) return null;
      // Service-owned ports such as DHCP and router interfaces do not inherit network QoS.
      if (row.device_owner == null) return undefined;
      return row.device_owner.startsWith("network:") ? null : "inherited";
    }),
    supportsFloatingIp ? load(
      "floating-ip",
      floatingIp,
      supportsFloatingIpInheritance ? ["qos_network_policy_id"] : [],
      (row) => {
        if (row.qos_policy_id === undefined) return undefined;
        if (row.qos_policy_id === policyId) return "direct";
        if (row.qos_policy_id || !supportsFloatingIpInheritance) return null;
        if (row.qos_network_policy_id === undefined) return undefined;
        return row.qos_network_policy_id === policyId ? "inherited" : null;
      },
      (row) => row.floating_ip_address,
    ) : null,
    supportsGateway ? load("router", router, [], (row) => {
      const binding = neutronPrimaryGatewayQos(row);
      if (!binding) return undefined;
      if (binding.direct) return binding.direct === policyId ? "direct" : null;
      return binding.inherited === policyId ? "inherited" : null;
    }) : null,
  ]);
  return { networks, ports, floatingIps, gateways, supportsInheritance, supportsFloatingIpInheritance };
}
