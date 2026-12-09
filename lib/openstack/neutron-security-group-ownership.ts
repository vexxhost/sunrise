import "server-only";

import { z } from "zod";
import { neutronResourceOwnedByProject } from "./neutron-access";
import { OpenStackPayloadError, OpenStackRequestError } from "./request";
import { openstackRequest } from "./request-server";

function read(regionId: string, path: string) {
  return openstackRequest({
    regionId,
    serviceName: "neutron",
    serviceType: "network",
    path,
    errorMode: "throw",
  });
}

const groupSchema = z.object({
  security_group: z.object({
    id: z.string(),
    project_id: z.string().nullish(),
    tenant_id: z.string().nullish(),
  }),
});
const ruleSchema = z.object({
  security_group_rule: z.object({ id: z.string(), security_group_id: z.string().min(1) }),
});

export async function assertOwnedNeutronSecurityGroup(regionId: string, projectId: string, id: string) {
  const parsed = groupSchema.safeParse(
    await read(regionId, `/v2.0/security-groups/${encodeURIComponent(id)}`),
  );
  if (!parsed.success || parsed.data.security_group.id !== id)
    throw new OpenStackPayloadError("Invalid Neutron security group response");
  if (!neutronResourceOwnedByProject(parsed.data.security_group, projectId))
    throw new OpenStackRequestError(403, "Security group not owned by the active project");
}

export async function neutronSecurityGroupForRule(regionId: string, ruleId: string) {
  const parsed = ruleSchema.safeParse(
    await read(regionId, `/v2.0/security-group-rules/${encodeURIComponent(ruleId)}`),
  );
  if (!parsed.success || parsed.data.security_group_rule.id !== ruleId)
    throw new OpenStackPayloadError("Invalid Neutron security group rule response");
  return parsed.data.security_group_rule.security_group_id;
}
