import type { CinderMessageResourceType } from "./openstack/cinder-message-filter";
import { withResourceLinkScope, type ResourceLinkScope } from "./resource-link-scope";

const detailPaths = {
  instance: "/compute/instances",
  "instance-flavor": "/compute/instance-flavors",
  "instance-snapshot": "/compute/snapshots",
  image: "/compute/images",
  volume: "/compute/volumes",
  cluster: "/kubernetes/clusters",
  "cluster-template": "/kubernetes/templates",
  "load-balancer": "/networking/load-balancers",
  network: "/networking/networks",
  router: "/networking/routers",
  port: "/networking/ports",
  "floating-ip": "/networking/floating-ips",
  "security-group": "/networking/security-groups",
  "address-group": "/networking/address-groups",
  "address-scope": "/networking/address-scopes",
  "qos-policy": "/networking/qos-policies",
  "subnet-pool": "/networking/subnet-pools",
  "dns-zone": "/dns/zones",
  bucket: "/object-storage/buckets",
  share: "/shared-file-systems/shares",
  "share-snapshot": "/shared-file-systems/snapshots",
  "share-network": "/shared-file-systems/share-networks",
  "security-service": "/shared-file-systems/security-services",
  "user-message": "/shared-file-systems/user-messages",
  secret: "/key-manager/secrets",
  "secret-container": "/key-manager/containers",
  "secret-order": "/key-manager/orders",
  "application-credential": "/identity/application-credentials",
} as const;

export type ResourceDetailKind = keyof typeof detailPaths;
export const DNS_ZONE_LIST_ID = "dns-zone-list";
export const DNS_ZONE_HEADING_ID = "dns-zone-heading";
export const VOLUME_LIST_ID = "volume-list";
export const VOLUME_ATTACHMENTS_HEADING_ID = "volume-attachments-heading";
export const VOLUME_ATTACHMENT_INSTANCE_PARAM = "instance";
export const SNAPSHOT_LIST_ID = "snapshot-list";
export const SHARE_LIST_ID = "share-list";
export const SHARE_SNAPSHOT_LIST_ID = "share-snapshot-list";
export const SHARE_NETWORK_LIST_ID = "share-network-list";
export const SECURITY_SERVICE_LIST_ID = "security-service-list";
export const USER_MESSAGE_LIST_ID = "user-message-list";
export const IMAGE_LIST_ID = "image-list";
export const INSTANCE_LIST_ID = "instance-list";
export const LOAD_BALANCER_LIST_ID = "load-balancer-list";
export const KEY_PAIR_LIST_ID = "key-pair-list";
export const SERVER_GROUP_LIST_ID = "server-group-list";
export const KEY_MANAGER_LIST_IDS = {
  secret: "secret-list",
  "secret-container": "secret-container-list",
  "secret-order": "secret-order-list",
} as const;

export function keyManagerListHref(kind: keyof typeof KEY_MANAGER_LIST_IDS) {
  return `${detailPaths[kind]}#${KEY_MANAGER_LIST_IDS[kind]}`;
}

export function imageListHref() {
  return `${detailPaths.image}#${IMAGE_LIST_ID}`;
}

export function userMessageListHref() {
  return `${detailPaths["user-message"]}#${USER_MESSAGE_LIST_ID}`;
}

export function shareNetworkListHref() {
  return `${detailPaths["share-network"]}#${SHARE_NETWORK_LIST_ID}`;
}

export function securityServiceListHref() {
  return `${detailPaths["security-service"]}#${SECURITY_SERVICE_LIST_ID}`;
}

export function shareListHref() {
  return `${detailPaths.share}#${SHARE_LIST_ID}`;
}

export function shareSnapshotListHref() {
  return `${detailPaths["share-snapshot"]}#${SHARE_SNAPSHOT_LIST_ID}`;
}

export function volumeListHref() {
  return `${detailPaths.volume}#${VOLUME_LIST_ID}`;
}

export function volumeAttachmentsHref(id: string, scope?: ResourceLinkScope, instanceId?: string) {
  const query = instanceId
    ? "?" + new URLSearchParams({ [VOLUME_ATTACHMENT_INSTANCE_PARAM]: instanceId })
    : "";
  return withResourceLinkScope(
    resourceDetailHref("volume", id) + query + "#" + VOLUME_ATTACHMENTS_HEADING_ID,
    scope,
  );
}

export function volumeInventoryHref(status?: string | null, name?: string | null) {
  return storageInventoryHref(detailPaths.volume, undefined, status, name);
}

export function volumeTransfersHref() {
  return `${detailPaths.volume}/transfers`;
}

export function cinderMessageListHref(search?: string, resourceType?: CinderMessageResourceType | null) {
  const path = `${detailPaths.volume}/messages`;
  const query = new URLSearchParams();
  if (search) query.set("q", search);
  if (resourceType) query.set("type", resourceType);
  return query.size ? `${path}?${query}` : path;
}

export function cinderMessageHref(id: string, search?: string, resourceType?: CinderMessageResourceType | null) {
  const query = new URLSearchParams({ id });
  if (search) query.set("q", search);
  if (resourceType) query.set("type", resourceType);
  return `${cinderMessageListHref()}?${query}`;
}

export function volumeBackupsHref(
  volumeId?: string | null,
  status?: string | null,
  name?: string | null,
) {
  return storageInventoryHref("/compute/backups", volumeId, status, name);
}

function storageInventoryHref(
  path: string,
  volumeId?: string | null,
  status?: string | null,
  name?: string | null,
) {
  const query = new URLSearchParams();
  if (volumeId) query.set("volume", volumeId);
  if (status) query.set("status", status);
  if (name) query.set("name", name);
  return query.size ? `${path}?${query}` : path;
}

export function loadBalancerListHref() {
  return `${detailPaths["load-balancer"]}#${LOAD_BALANCER_LIST_ID}`;
}

export function snapshotListHref() {
  return `${detailPaths["instance-snapshot"]}#${SNAPSHOT_LIST_ID}`;
}

export function volumeSnapshotsHref(
  volumeId?: string | null,
  status?: string | null,
  name?: string | null,
) {
  return storageInventoryHref(detailPaths["instance-snapshot"], volumeId, status, name);
}

export function dnsZoneListHref() {
  return `${detailPaths["dns-zone"]}#${DNS_ZONE_LIST_ID}`;
}

export function resourceDetailHref(kind: ResourceDetailKind, id: string) {
  const url = `${detailPaths[kind]}/${encodeURIComponent(id)}`;
  return kind === "instance" || kind === "cluster" ? `${url}/overview` : url;
}

export function zoneRecordsetsHref(
  zoneId: string,
  recordsetId?: string,
  zoneAccess: "owned" | "shared" = "owned",
) {
  const query = recordsetId
    ? `?${new URLSearchParams({ recordset: recordsetId })}`
    : "";
  const zoneHref =
    zoneAccess === "shared"
      ? sharedDnsZoneHref(zoneId)
      : resourceDetailHref("dns-zone", zoneId);
  return `${zoneHref}${query}#zone-recordsets`;
}

export function sharedDnsZoneHref(zoneId: string) {
  return `/dns/shared-zones/${encodeURIComponent(zoneId)}`;
}

export function networkSubnetHref(networkId: string, subnetId: string) {
  return `${resourceDetailHref("network", networkId)}?${new URLSearchParams({ subnet: subnetId })}`;
}

export function dnsRecordsForAddressHref(address: string) {
  return `/dns/recordsets?${new URLSearchParams({ address })}`;
}
