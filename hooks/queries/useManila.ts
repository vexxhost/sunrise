import { queryOptions } from "@tanstack/react-query";

import {
  getShareAction,
  getShareNetworkAction,
  getSecurityServiceAction,
  getShareSnapshotAction,
  getUserMessageAction,
  listManilaAvailabilityZonesAction,
  listRecycledSharesAction,
  listShareDeletionLocksAction,
  listShareAccessRulesAction,
  listShareExportLocationsAction,
  listShareNetworksAction,
  listShareNetworkSecurityServicesAction,
  listShareNetworkSubnetsAction,
  listShareSnapshotsAction,
  listSharesAction,
  listShareTypesAction,
  listSecurityServicesAction,
  listUserMessagesAction,
} from "@/lib/openstack/manila";
import { MANILA_BASELINE_MICROVERSION } from "@/lib/openstack/manila-microversions";

export function sharesQueryOptions(
  regionId: string | undefined,
  projectId: string | undefined,
) {
  return queryOptions({
    queryKey: [regionId, projectId, "manila", "shares"],
    queryFn: () => listSharesAction(),
    enabled: !!regionId && !!projectId,
  });
}

export function recycledSharesQueryOptions(
  regionId?: string,
  projectId?: string,
) {
  return queryOptions({
    queryKey: [regionId, projectId, "manila", "recycled-shares"],
    queryFn: () =>
      listRecycledSharesAction({ regionId, projectId: projectId ?? "" }),
    enabled: !!regionId && !!projectId,
    retry: false,
  });
}

export function shareDeletionLocksQueryOptions(
  regionId?: string,
  projectId?: string,
) {
  return queryOptions({
    queryKey: [regionId, projectId, "manila", "share-deletion-locks"],
    queryFn: () =>
      listShareDeletionLocksAction({ regionId, projectId: projectId ?? "" }),
    enabled: !!regionId && !!projectId,
    retry: false,
  });
}

export function shareQueryOptions(
  regionId: string | undefined,
  projectId: string | undefined,
  shareId: string,
) {
  return queryOptions({
    queryKey: [regionId, projectId, "manila", "share", shareId],
    queryFn: () => getShareAction(shareId),
    enabled: !!regionId && !!projectId && !!shareId,
  });
}

export function userMessagesQueryOptions(
  regionId: string | undefined,
  projectId: string | undefined,
) {
  return queryOptions({
    queryKey: [regionId, projectId, "manila", "user-messages"],
    queryFn: () => listUserMessagesAction(),
    enabled: !!regionId && !!projectId,
  });
}

export function userMessageQueryOptions(
  regionId: string | undefined,
  projectId: string | undefined,
  messageId: string,
) {
  return queryOptions({
    queryKey: [regionId, projectId, "manila", "user-message", messageId],
    queryFn: () => getUserMessageAction(messageId),
    enabled: !!regionId && !!projectId && !!messageId,
  });
}

export function shareNetworksQueryOptions(
  regionId: string | undefined,
  projectId: string | undefined,
) {
  return queryOptions({
    queryKey: [regionId, projectId, "manila", "share-networks"],
    queryFn: () => listShareNetworksAction(),
    enabled: !!regionId && !!projectId,
  });
}

export function shareNetworkQueryOptions(
  regionId: string | undefined,
  projectId: string | undefined,
  networkId: string,
  apiVersion = MANILA_BASELINE_MICROVERSION,
) {
  return queryOptions({
    queryKey: [
      regionId,
      projectId,
      "manila",
      "share-network",
      networkId,
      apiVersion,
    ],
    queryFn: () => getShareNetworkAction(networkId, apiVersion),
    enabled: !!regionId && !!projectId && !!networkId,
  });
}

export function shareNetworkSubnetsQueryOptions(
  regionId: string | undefined,
  projectId: string | undefined,
  networkId: string,
) {
  return queryOptions({
    queryKey: [
      regionId,
      projectId,
      "manila",
      "share-network",
      networkId,
      "subnets",
    ],
    queryFn: () => listShareNetworkSubnetsAction(networkId),
    enabled: !!regionId && !!projectId && !!networkId,
  });
}

export function securityServicesQueryOptions(
  regionId: string | undefined,
  projectId: string | undefined,
) {
  return queryOptions({
    queryKey: [regionId, projectId, "manila", "security-services"],
    queryFn: () => listSecurityServicesAction(),
    enabled: !!regionId && !!projectId,
  });
}

export function securityServiceQueryOptions(
  regionId: string | undefined,
  projectId: string | undefined,
  serviceId: string,
) {
  return queryOptions({
    queryKey: [regionId, projectId, "manila", "security-service", serviceId],
    queryFn: () => getSecurityServiceAction(serviceId),
    enabled: !!regionId && !!projectId && !!serviceId,
  });
}

export function shareNetworkSecurityServicesQueryOptions(
  regionId: string | undefined,
  projectId: string | undefined,
  networkId: string,
) {
  return queryOptions({
    queryKey: [
      regionId,
      projectId,
      "manila",
      "share-network",
      networkId,
      "security-services",
    ],
    queryFn: () => listShareNetworkSecurityServicesAction(networkId),
    enabled: !!regionId && !!projectId && !!networkId,
  });
}

export function shareSnapshotsQueryOptions(
  regionId: string | undefined,
  projectId: string | undefined,
) {
  return queryOptions({
    queryKey: [regionId, projectId, "manila", "share-snapshots"],
    queryFn: () => listShareSnapshotsAction(),
    enabled: !!regionId && !!projectId,
  });
}

export function shareSnapshotQueryOptions(
  regionId: string | undefined,
  projectId: string | undefined,
  snapshotId: string,
) {
  return queryOptions({
    queryKey: [regionId, projectId, "manila", "share-snapshot", snapshotId],
    queryFn: () => getShareSnapshotAction(snapshotId),
    enabled: !!regionId && !!projectId && !!snapshotId,
  });
}

export function shareTypesQueryOptions(
  regionId: string | undefined,
  projectId: string | undefined,
) {
  return queryOptions({
    queryKey: [regionId, projectId, "manila", "share-types"],
    queryFn: () => listShareTypesAction(),
    enabled: !!regionId && !!projectId,
  });
}

export function manilaAvailabilityZonesQueryOptions(
  regionId: string | undefined,
  projectId: string | undefined,
) {
  return queryOptions({
    queryKey: [regionId, projectId, "manila", "availability-zones"],
    queryFn: () => listManilaAvailabilityZonesAction(),
    enabled: !!regionId && !!projectId,
  });
}

export function shareExportLocationsQueryOptions(
  regionId: string | undefined,
  projectId: string | undefined,
  shareId: string,
) {
  return queryOptions({
    queryKey: [regionId, projectId, "manila", "share", shareId, "exports"],
    queryFn: () => listShareExportLocationsAction(shareId),
    enabled: !!regionId && !!projectId && !!shareId,
  });
}

export function shareAccessRulesQueryOptions(
  regionId: string | undefined,
  projectId: string | undefined,
  shareId: string,
) {
  return queryOptions({
    queryKey: [regionId, projectId, "manila", "share", shareId, "access"],
    queryFn: () => listShareAccessRulesAction(shareId),
    enabled: !!regionId && !!projectId && !!shareId,
  });
}
