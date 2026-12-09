import "server-only";

import { z } from "zod";
import { neutronResourceOwnedByProject } from "./neutron-access";
import { OpenStackPayloadError, OpenStackRequestError } from "./request";
import { openstackRequest } from "./request-server";

const identity = z.object({
  id: z.string(),
  project_id: z
    .string()
    .nullish()
    .transform((value) => value?.trim() || undefined),
  tenant_id: z
    .string()
    .nullish()
    .transform((value) => value?.trim() || undefined),
});
const detail = z.object({ address_group: identity });
const collection = z.object({ address_groups: z.array(identity) });

export async function assertOwnedNeutronAddressGroup(
  regionId: string,
  projectId: string,
  id: string,
) {
  function read(path: string) {
    return openstackRequest({
      serviceName: "neutron",
      serviceType: "network",
      regionId,
      path,
      errorMode: "throw",
    });
  }
  const parsed = detail.safeParse(
    await read(`/v2.0/address-groups/${encodeURIComponent(id)}`),
  );
  if (!parsed.success || parsed.data.address_group.id !== id) {
    throw new OpenStackPayloadError("Invalid Neutron address group response");
  }
  const group = parsed.data.address_group;
  if (neutronResourceOwnedByProject(group, projectId)) return;
  if (!group.project_id && !group.tenant_id) {
    // Some deployments omit ownership on detail responses but include it on lists.
    const query = new URLSearchParams({ id, project_id: projectId });
    const { address_groups } = collection.parse(
      await read(`/v2.0/address-groups?${query}`),
    );
    const match = address_groups.filter((candidate) => candidate.id === id);
    if (
      match.length === 1 &&
      neutronResourceOwnedByProject(match[0], projectId)
    )
      return;
  }
  throw new OpenStackRequestError(
    403,
    "Address group not owned by the active project",
  );
}
