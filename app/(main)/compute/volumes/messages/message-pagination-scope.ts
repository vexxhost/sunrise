import {
  parseCinderMessageFilter,
  parseCinderMessageResourceType,
} from "@/lib/openstack/cinder-message-filter";

function filterParam(params: Pick<URLSearchParams, "getAll">, key: string) {
  const values = params.getAll(key);
  return values.length > 1 ? values : values[0];
}

export function messagePaginationScope(
  regionId: string | null,
  projectId: string | null,
  params: Pick<URLSearchParams, "getAll">,
) {
  const search = parseCinderMessageFilter(filterParam(params, "q"));
  const resourceType = parseCinderMessageResourceType(filterParam(params, "type"));
  return JSON.stringify([
    regionId,
    projectId,
    search === undefined ? "invalid" : search,
    resourceType === undefined ? "invalid" : resourceType,
  ]);
}
