import { z } from "zod";

export const qosRuleTypes = ["bandwidth_limit", "dscp_marking", "minimum_bandwidth"] as const;
export const qosRuleDirections = ["egress", "ingress"] as const;
export const dscpMarks = [0, 8, 10, 12, 14, 16, 18, 20, 22, 24, 26, 28, 30, 32, 34, 36, 38, 40, 44, 46, 48, 56] as const;
export const qosRuleLabels = {
  bandwidth_limit: "Bandwidth limit",
  dscp_marking: "DSCP marking",
  minimum_bandwidth: "Minimum bandwidth",
} as const;

const ruleType = z.enum(qosRuleTypes);
const uuid = z.uuid().toLowerCase();
const direction = z.enum(qosRuleDirections);
export const qosRuleIntMax = 2_147_483_647;
const nonnegativeInt = z.number().int().min(0).max(qosRuleIntMax);
const value = nonnegativeInt.nullish();

export const qosPolicyRuleSchema = z.object({
  id: uuid,
  type: z.string().optional(),
  direction: z.string().nullish(),
  max_kbps: value,
  max_burst_kbps: value,
  dscp_mark: value,
  min_kbps: value,
  max_kpps: value,
  max_burst_kpps: value,
  min_kpps: value,
});

export type QosPolicyRule = z.output<typeof qosPolicyRuleSchema>;
export type QosRuleType = z.infer<typeof ruleType>;
export type QosRuleDirection = z.infer<typeof direction>;
export type QosRuleRange = { min: number; max: number };
export type QosRuleOptions =
  | {
      type: "bandwidth_limit";
      directions: QosRuleDirection[];
      sendDirection: boolean;
      rate: QosRuleRange;
      burst: QosRuleRange | null;
    }
  | { type: "minimum_bandwidth"; directions: QosRuleDirection[]; rate: QosRuleRange }
  | { type: "dscp_marking"; marks: number[] };

const qosRuleInputSchema = z.discriminatedUnion("type", [
  z.strictObject({
    type: z.literal("bandwidth_limit"),
    direction,
    maxKbps: nonnegativeInt.min(1),
    burstKbits: nonnegativeInt.optional(),
  }),
  z.strictObject({
    type: z.literal("dscp_marking"),
    dscpMark: z.number().int().min(0).max(63),
  }),
  z.strictObject({
    type: z.literal("minimum_bandwidth"),
    direction,
    minKbps: nonnegativeInt,
  }),
]);

export const qosRuleChangeSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("create"), rule: qosRuleInputSchema }),
  z.strictObject({ kind: z.literal("update"), ruleId: uuid, rule: qosRuleInputSchema }),
  z.strictObject({ kind: z.literal("delete"), ruleId: uuid, ruleType }),
]);

export type QosRuleChange = z.input<typeof qosRuleChangeSchema>;
export type QosRuleInput = z.input<typeof qosRuleInputSchema>;

export function isManagedQosRuleType(type: string | undefined): type is QosRuleType {
  return ruleType.safeParse(type).success;
}

function inRange(value: number, range: QosRuleRange) {
  return value >= range.min && value <= range.max;
}

export function qosRuleAttributes(input: QosRuleInput, options: QosRuleOptions) {
  if (input.type === "dscp_marking" && options.type === input.type && options.marks.includes(input.dscpMark)) {
    return { dscp_mark: input.dscpMark };
  }
  if (input.type === "minimum_bandwidth" && options.type === input.type) {
    return options.directions.includes(input.direction) && inRange(input.minKbps, options.rate)
      ? { min_kbps: input.minKbps, direction: input.direction } : null;
  }
  if (
    input.type !== "bandwidth_limit" || options.type !== input.type ||
    !options.directions.includes(input.direction) ||
    !inRange(input.maxKbps, options.rate) ||
    (input.burstKbits !== undefined &&
      (!options.burst || !inRange(input.burstKbits, options.burst)))
  ) return null;

  return {
    max_kbps: input.maxKbps,
    ...(input.burstKbits === undefined ? {} : { max_burst_kbps: input.burstKbits }),
    ...(options.sendDirection ? { direction: input.direction } : {}),
  };
}
