import { regionEnvironmentSuffix } from "@/lib/service-policy";

const operatorAdvisoryGroups = ["networking", "object-storage"] as const;
export type OperatorAdvisoryGroup = (typeof operatorAdvisoryGroups)[number];

export const operatorAdvisoryGroupById = {
  "networking.port-forwarding-unsupported": "networking",
  "networking.conntrack-helpers-unsupported": "networking",
  "networking.static-route-changes-unsupported": "networking",
  "object-storage.direct-browser-cors": "object-storage",
} as const satisfies Record<string, OperatorAdvisoryGroup>;

export type OperatorAdvisoryId = keyof typeof operatorAdvisoryGroupById;

type Groups = readonly OperatorAdvisoryGroup[];
type OperatorAdvisoryPolicy = {
  defaultGroups: Groups;
  groupsByRegion: ReadonlyMap<string, Groups>;
};

const setting = "SUNRISE_OPERATOR_ADVISORIES";
const regionPrefix = `${setting}_`;

function parseGroups(value: string | undefined, source: string): Groups {
  const configured = value?.trim().toLowerCase();
  if (!configured || configured === "off") return [];
  if (configured === "all") return operatorAdvisoryGroups;

  const groups = new Set<OperatorAdvisoryGroup>();
  for (const candidate of configured.split(",").map((part) => part.trim())) {
    const group = operatorAdvisoryGroups.find((group) => group === candidate);
    if (!group) {
      throw new Error(
        `${source} must be off, all, or a comma-separated list of advisory groups: ${operatorAdvisoryGroups.join(", ")}`,
      );
    }
    groups.add(group);
  }
  return [...groups];
}

export function parseOperatorAdvisoryPolicy(
  environment: Record<string, string | undefined> = {},
): OperatorAdvisoryPolicy {
  const groupsByRegion = new Map<string, Groups>();
  for (const [key, value] of Object.entries(environment)) {
    if (!key.startsWith(regionPrefix) || value === undefined) continue;

    const suffix = regionEnvironmentSuffix(key.slice(regionPrefix.length));
    if (groupsByRegion.has(suffix)) {
      throw new Error(
        `${key} duplicates the advisory policy for region suffix ${suffix}`,
      );
    }
    groupsByRegion.set(suffix, parseGroups(value, key));
  }
  return {
    defaultGroups: parseGroups(environment[setting], setting),
    groupsByRegion,
  };
}

export function enabledOperatorAdvisoryGroups(
  policy: OperatorAdvisoryPolicy,
  regionId?: string | null,
): Groups {
  if (!regionId || policy.groupsByRegion.size === 0)
    return policy.defaultGroups;
  return (
    policy.groupsByRegion.get(regionEnvironmentSuffix(regionId)) ??
    policy.defaultGroups
  );
}
