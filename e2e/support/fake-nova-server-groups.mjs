import { projectId, projectToken } from "./fake-block-storage.mjs";

export const serverGroupName = "Fixture placement group";
export const serverGroupId = "9ac197ef-d2f0-4462-bd9d-33985b6cea01";
export const serverGroupMemberIds = Array.from({ length: 12 }, (_, index) =>
  `9ac197ef-d2f0-4462-bd9d-33985b6ceb${String(index + 1).padStart(2, "0")}`,
);
const group = {
  id: serverGroupId, name: serverGroupName, project_id: projectId,
  policy: "anti-affinity", rules: { max_server_per_host: 2 },
  members: serverGroupMemberIds,
};
let scenario;

export function novaServerGroupsFixture(method, url, headers, body) {
  const json = (body, status = 200) => ({ status, body });
  if (url.pathname === "/fixture-nova-server-group") {
    if (method === "POST") {
      if (body?.reset) scenario = undefined;
      else scenario = { groupReads: 0, memberReads: [], instanceReads: [], catalogReads: 0, transient: true };
    }
    return json(scenario ?? null);
  }
  if (!scenario || method !== "GET") return null;
  const authorized = headers["x-auth-token"] === projectToken;
  const version = headers["openstack-api-version"];
  if (url.pathname === "/v2.1/servers/detail") {
    scenario.catalogReads++;
    return null;
  }
  if (url.pathname === "/v2.1/os-server-groups") {
    if (!authorized || version !== "compute 2.64") return json({}, 403);
    return json({ server_groups: url.searchParams.get("offset") === "0" ? [group] : [] });
  }
  if (url.pathname === `/v2.1/os-server-groups/${serverGroupId}`) {
    scenario.groupReads++;
    if (!authorized || version !== "compute 2.64") return json({}, 403);
    return json({ server_group: group });
  }
  const id = /^\/v2\.1\/servers\/([^/]+)$/.exec(url.pathname)?.[1];
  const index = serverGroupMemberIds.indexOf(id);
  if (index < 0) return null;
  if (version === "compute 2.64") scenario.memberReads.push(id);
  else scenario.instanceReads.push(id);
  if (!authorized) return json({}, 403);
  if (index === 2) return json({}, 404);
  if (index === 3 && scenario.transient) {
    scenario.transient = false;
    return json({}, 503);
  }
  return json({ server: {
    id,
    tenant_id: index === 1 ? "foreign-project" : projectId,
    name: index === 1 ? "Unrelated private instance" : `Fixture worker ${index + 1}`,
    status: "ACTIVE",
    locked: false,
    "OS-EXT-STS:task_state": null,
    "os-extended-volumes:volumes_attached": [],
    updated: "2025-01-01T00:00:00Z",
    created: "2025-01-01T00:00:00Z",
    addresses: {},
    image: "",
    flavor: { original_name: "Small fixture flavor", vcpus: 1, ram: 512, disk: 8 },
    server_groups: [serverGroupId],
  } });
}
