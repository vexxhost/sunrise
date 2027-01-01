import { projectId, projectToken } from "./fake-block-storage.mjs";

const servers = ["Accepted", "Retryable", "Unconfirmed", "Denied", "Preflight"].map((label, index) => ({
  id: `3a80cfde-1504-402c-8e7c-83961f21700${index + 1}`,
  tenant_id: projectId,
  name: `Fixture ${label} instance`,
  status: "ACTIVE",
  locked: false,
  "OS-EXT-STS:task_state": null,
  "OS-EXT-STS:power_state": 1,
  created: "2025-01-01T00:00:00Z",
  addresses: {},
  image: "",
  flavor: { original_name: "Fixture flavor", vcpus: 1, ram: 512, disk: 8 },
}));
const stopResponses = [[202], [409, 202], [408], [403], []];
const keypairs = ["confirmed", "retryable", "unconfirmed", "denied", "unacknowledged"].map((label) => ({
  name: `fixture-${label}-key`,
  type: "ssh",
  public_key: "fixture public key",
  fingerprint: "fixture",
  created_at: "2025-01-01T00:00:00Z",
}));
const keypairDeletes = [[204], [409, 204], [503], [403], [202]];
const deletedKeys = new Set();

export function novaFixture(method, url, headers, body) {
  const json = (body, status = 200, headers) => ({ status, body, headers });
  if (method === "GET" && url.pathname === "/v2.1/servers/detail") {
    if (headers["x-auth-token"] !== projectToken) return json({}, 403);
    const status = url.searchParams.get("status");
    return json({ servers: servers.filter((server) => !status || server.status === status) });
  }
  if (method === "GET" && url.pathname === "/v2.1/flavors/detail") return json({ flavors: [] });
  if (method === "GET" && url.pathname === "/v2.1/os-keypairs") {
    if (headers["x-auth-token"] !== projectToken) return json({}, 403);
    return json({
      keypairs: keypairs.filter(({ name }) => !deletedKeys.has(name)).map((keypair) => ({ keypair })),
    });
  }
  if (method === "DELETE" && url.pathname.startsWith("/v2.1/os-keypairs/")) {
    if (headers["x-auth-token"] !== projectToken) return json({}, 403);
    if (headers["openstack-api-version"] !== "compute 2.79") return json({}, 406);
    const index = keypairs.findIndex(({ name }) => url.pathname === `/v2.1/os-keypairs/${name}`);
    if (index < 0) return json({}, 404);
    const status = keypairDeletes[index].shift();
    if (!status) return json({ message: "Unexpected replay" }, 400);
    if (status === 204) deletedKeys.add(keypairs[index].name);
    return json(null, status);
  }

  const [, id, path] = url.pathname.match(/^\/v2\.1\/servers\/([^/]+)(.*)$/) ?? [];
  const index = servers.findIndex((server) => server.id === id);
  if (index < 0) return null;
  if (headers["x-auth-token"] !== projectToken) return json({}, 403);
  const server = servers[index];
  const requestId = `req-${id}`;
  if (method === "GET" && !path) return index === 4 ? json({}, 429) : json({ server });
  if (method === "GET" && path === "/os-instance-actions" && index === 2) {
    if (headers["openstack-api-version"] !== "compute 2.79" || url.searchParams.get("limit") !== "25") {
      return json({}, 400);
    }
    return json({ instanceActions: [] });
  }
  if (method === "POST" && path === "/action") {
    if (headers["openstack-api-version"] !== "compute 2.79" || body?.["os-stop"] !== null) return json({}, 400);
    const status = stopResponses[index].shift();
    if (!status) return json({ message: "Unexpected replay" }, 400);
    if (status === 202) {
      server.status = "SHUTOFF";
      server["OS-EXT-STS:power_state"] = 4;
    }
    return json(null, status, { "x-openstack-request-id": requestId });
  }
  if (method === "GET" && path === `/os-instance-actions/${requestId}` && server.status === "SHUTOFF") {
    return json({ instanceAction: {
      action: "stop", instance_uuid: id, project_id: projectId, request_id: requestId,
      events: [{ event: "compute_stop_instance", result: "Success", finish_time: "2025-01-01T00:00:02Z" }],
    } });
  }
  return null;
}
