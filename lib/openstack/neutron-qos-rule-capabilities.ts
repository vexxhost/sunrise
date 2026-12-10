import "server-only";

import { z } from "zod";
import { extensionSupport, type OpenStackServiceCapabilities } from "./capabilities";
import {
  NEUTRON_QOS_BANDWIDTH_DIRECTION_EXTENSION,
  NEUTRON_QOS_MINIMUM_BANDWIDTH_INGRESS_EXTENSION,
  NEUTRON_QOS_RULE_TYPE_DETAILS_EXTENSION,
} from "./capabilities-server";
import {
  dscpMarks,
  isManagedQosRuleType,
  qosRuleDirections,
  qosRuleIntMax,
  type QosRuleOptions,
  type QosRuleRange,
  type QosRuleType,
} from "./neutron-qos-rules";
import { OpenStackRequestError } from "./request";
import { openstackRequest } from "./request-server";

const path = "/v2.0/qos/rule-types";
const catalog = z.object({ rule_types: z.array(z.object({ type: z.string() })) });
const details = z.object({
  drivers: z.array(z.object({
    supported_parameters: z.array(z.object({
      parameter_name: z.string(),
      parameter_type: z.string(),
      parameter_values: z.unknown(),
    })),
  })).nonempty(),
});
const rangeSchema = z.object({ start: z.number().int(), end: z.number().int() });

type Driver = z.infer<typeof details>["drivers"][number];

function intersectRange(drivers: Driver[], name: string, initial: QosRuleRange) {
  let { min, max } = initial;
  for (const driver of drivers) {
    const param = driver.supported_parameters.find((p) => p.parameter_name === name);
    if (param?.parameter_type !== "range") return null;
    const range = rangeSchema.safeParse(param.parameter_values);
    if (!range.success) return null;
    min = Math.max(min, range.data.start);
    max = Math.min(max, range.data.end);
  }
  return min <= max ? { min, max } : null;
}

function choices(driver: Driver, name: string) {
  const param = driver.supported_parameters.find((p) => p.parameter_name === name);
  return param?.parameter_type === "choices" && Array.isArray(param.parameter_values)
    ? param.parameter_values : undefined;
}

function resolveOptions(type: QosRuleType, drivers: Driver[] | null, sendDirection: boolean): QosRuleOptions | null {
  if (type === "dscp_marking") {
    const marks = dscpMarks.filter((mark) => !drivers ||
      drivers.every((driver) => choices(driver, "dscp_mark")?.includes(mark)));
    return marks.length ? { type, marks } : null;
  }
  if (type === "minimum_bandwidth") {
    if (!drivers) return null;
    const directions = qosRuleDirections.filter((direction) =>
      (direction === "egress" || sendDirection) &&
      drivers.every((driver) => choices(driver, "direction")?.includes(direction)),
    );
    const rate = intersectRange(drivers, "min_kbps", { min: 0, max: qosRuleIntMax });
    return rate && directions.length ? { type, directions, rate } : null;
  }
  const maximum = { min: 1, max: qosRuleIntMax };
  const maximumBurst = { min: 0, max: qosRuleIntMax };
  const directions = qosRuleDirections.filter((direction) =>
    (direction === "egress" || (sendDirection && drivers !== null)) &&
    (!drivers || drivers.every((driver) => (choices(driver, "direction") ?? ["egress"]).includes(direction))),
  );
  const rate = drivers ? intersectRange(drivers, "max_kbps", maximum) : maximum;
  const burst = drivers ? intersectRange(drivers, "max_burst_kbps", maximumBurst) : maximumBurst;
  return rate && directions.length ? { type, directions, sendDirection, rate, burst } : null;
}

export async function discoverQosRuleOptions(regionId: string, capabilities: OpenStackServiceCapabilities) {
  const read = (path: string) => openstackRequest({
    regionId, serviceName: "neutron", serviceType: "network", path, errorMode: "throw",
  });
  const supports = (alias: string) => extensionSupport(capabilities, alias, "QoS rule options").status === "supported";
  const hasDetails = supports(NEUTRON_QOS_RULE_TYPE_DETAILS_EXTENSION);
  const bandwidthDirection = supports(NEUTRON_QOS_BANDWIDTH_DIRECTION_EXTENSION);
  const minimumBandwidthIngress = supports(NEUTRON_QOS_MINIMUM_BANDWIDTH_INGRESS_EXTENSION);
  const types = [...new Set(catalog.parse(await read(path)).rule_types.map(({ type }) => type))].filter(isManagedQosRuleType);
  const available = await Promise.all(types.map(async (type) => {
    let drivers: Driver[] | null = null;
    if (hasDetails) {
      try {
        const result = await read(`${path}/${type}`);
        const detail = z.union([z.object({ rule_type: details }), details]).safeParse(result);
        if (!detail.success) {
          if (type === "minimum_bandwidth") return null;
          throw detail.error;
        }
        drivers = ("rule_type" in detail.data ? detail.data.rule_type : detail.data).drivers;
      } catch (error) {
        // Some deployments allow the catalog to project managers but reserve driver details for admins.
        if (!(error instanceof OpenStackRequestError) ||
          (error.status !== 403 && !(type === "minimum_bandwidth" && error.status === 404))) throw error;
      }
    }
    return resolveOptions(type, drivers, type === "minimum_bandwidth" ? minimumBandwidthIngress : bandwidthDirection);
  }));
  return available.filter((option) => option !== null);
}
