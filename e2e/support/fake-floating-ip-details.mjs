import { projectId, projectToken } from "./fake-block-storage.mjs";

const uuid = (number) =>
  `7206e70b-1921-44fc-bae7-fe5077f7${String(number).padStart(4, "0")}`;
export const associatedFloatingIpId = uuid(1);
export const forwardedFloatingIpId = uuid(2);
export const unavailableFloatingIpId = uuid(3);
export const editableFloatingIpId = uuid(4);
export const foreignFloatingIpId = uuid(5);
export const directlyAttachedPortId = uuid(11);
export const forwardingPortId = uuid(12);
export const unreadablePortId = uuid(13);
export const foreignPortId = uuid(15);
const externalPortId = uuid(14);
const privateNetwork = uuid(21);
const publicNetwork = uuid(22);
const ownedPort = (id, name, ip, network = privateNetwork) => ({
  id,
  name,
  project_id: projectId,
  network_id: network,
  admin_state_up: true,
  device_owner: "compute:nova",
  device_id: uuid(30),
  fixed_ips: [{ ip_address: ip }],
  security_groups: [],
});
const ports = [
  ownedPort(directlyAttachedPortId, "fixture-associated-port", "192.0.2.21"),
  ownedPort(forwardingPortId, "fixture-forwarding-port", "192.0.2.22"),
  ownedPort(
    externalPortId,
    "fixture-external-port",
    "198.51.100.21",
    publicNetwork,
  ),
];
const floatingIp = (id, address, port = null, fixed = null) => ({
  id,
  project_id: projectId,
  floating_network_id: publicNetwork,
  floating_ip_address: address,
  fixed_ip_address: fixed,
  port_id: port,
  status: port ? "ACTIVE" : "DOWN",
  revision_number: 1,
  description: "",
});
const floatingIps = [
  floatingIp(
    associatedFloatingIpId,
    "203.0.113.21",
    directlyAttachedPortId,
    "192.0.2.21",
  ),
  floatingIp(forwardedFloatingIpId, "203.0.113.22"),
  floatingIp(
    unavailableFloatingIpId,
    "203.0.113.23",
    unreadablePortId,
    "192.0.2.23",
  ),
  floatingIp(
    editableFloatingIpId,
    "203.0.113.24",
    directlyAttachedPortId,
    "192.0.2.21",
  ),
  {
    ...floatingIp(
      foreignFloatingIpId,
      "203.0.113.25",
      foreignPortId,
      "192.0.2.25",
    ),
    project_id: "fixture-foreign-project",
  },
];
const foreignPort = {
  ...ownedPort(foreignPortId, "fixture-foreign-port", "192.0.2.25"),
  project_id: "fixture-foreign-project",
};
const rules = [forwardingPortId, forwardingPortId, unreadablePortId].map(
  (id, index) => ({
    id: uuid(40 + index),
    protocol: "tcp",
    internal_port_id: id,
    internal_ip_address: id === unreadablePortId ? "192.0.2.23" : "192.0.2.22",
    external_port: 10200 + index,
    internal_port: 8200 + index,
  }),
);

const reads = {
  associated: 0,
  forwarding: 0,
  unreadable: 0,
  ports: 0,
  externalNetworks: 0,
  writes: 0,
};
let rejectPortCatalog = false;
let exactFloatingIpReads = 0;

const detailWrites = [];

export function floatingIpDetailsFixture(method, url, headers, body) {
  const json = (body, status = 200) => ({ status, body });
  const authorized = headers["x-auth-token"] === projectToken;
  const editable = floatingIps.find(({ id }) => id === editableFloatingIpId);
  if (method === "GET" && url.pathname === "/fixture-editable-floating-ip")
    return json({ editable, detailWrites });
  if (
    method === "POST" &&
    url.pathname === "/fixture-change-editable-floating-ip"
  ) {
    editable.description = "Changed by another operator";
    editable.revision_number++;
    return json(editable);
  }
  if (method === "GET" && url.pathname === "/fixture-floating-ip-detail-reads")
    return json(reads);
  if (method === "GET" && url.pathname === "/fixture-floating-ip-exact-reads")
    return json(exactFloatingIpReads);
  if (
    method === "POST" &&
    url.pathname === "/fixture-fail-next-floating-ip-targets"
  ) {
    rejectPortCatalog = true;
    return json({});
  }
  const address = floatingIps.find(
    ({ id }) =>
      url.pathname === `/v2.0/floatingips/${id}` ||
      url.pathname === `/v2.0/floatingips/${id}/port_forwardings`,
  );
  if (address) {
    if (method === "GET" && url.pathname === `/v2.0/floatingips/${address.id}`)
      exactFloatingIpReads++;
    if (!authorized) return json({}, 403);
    if (method !== "GET") {
      reads.writes++;
      if (
        address === editable &&
        url.pathname === `/v2.0/floatingips/${editable.id}`
      ) {
        const ifMatch = headers["if-match"];
        detailWrites.push({ method, ifMatch, body });
        if (ifMatch !== `"revision_number=${editable.revision_number}"`) {
          return json({}, 412);
        }
        if (method === "PUT" && body?.floatingip) {
          Object.assign(editable, body.floatingip);
          if (editable.port_id === null) editable.fixed_ip_address = null;
          editable.revision_number++;
          return json({ floatingip: editable });
        }
      }
      return json({}, 405);
    }
    return url.pathname.endsWith("/port_forwardings")
      ? json({
          port_forwardings: address.id === forwardedFloatingIpId ? rules : [],
        })
      : json({ floatingip: address });
  }
  if (method !== "GET") return null;
  if (url.pathname === `/v2.0/networks/${privateNetwork}`) {
    return authorized
      ? json({ network: { id: privateNetwork, "router:external": false } })
      : json({}, 403);
  }
  if (
    url.pathname === "/v2.0/ports" &&
    url.searchParams.get("project_id") === projectId
  ) {
    reads.ports++;
    if (!authorized) return json({}, 403);
    if (rejectPortCatalog) {
      rejectPortCatalog = false;
      return json({}, 503);
    }
    return json({ ports });
  }
  if (
    url.pathname === "/v2.0/networks" &&
    url.searchParams.get("router:external") === "true" &&
    url.searchParams.has("limit")
  ) {
    reads.externalNetworks++;
    return authorized
      ? json({ networks: [{ id: publicNetwork, "router:external": true }] })
      : json({}, 403);
  }
  if (url.pathname === `/v2.0/ports/${unreadablePortId}`) {
    reads.unreadable++;
    return json({}, 403);
  }
  if (url.pathname === `/v2.0/ports/${foreignPortId}`) {
    return authorized ? json({ port: foreignPort }) : json({}, 403);
  }
  const port = ports.find(({ id }) => url.pathname === `/v2.0/ports/${id}`);
  if (!port) return null;
  if (port.id === directlyAttachedPortId) reads.associated++;
  if (port.id === forwardingPortId) reads.forwarding++;
  return authorized ? json({ port }) : json({}, 403);
}
