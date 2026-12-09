"use server";

import { guardMutationContext } from "@/lib/mutation-context";
import type { MutationScope } from "@/lib/mutations";
import {
  getShare,
  getShareNetwork,
  getSecurityService,
  getShareSnapshot,
  getUserMessage,
  listManilaAvailabilityZones,
  listRecycledShares,
  listShareDeletionLocks,
  listShareAccessRules,
  listShareExportLocations,
  listShareNetworks,
  listShareNetworkSecurityServices,
  listShareNetworkSubnets,
  listShareSnapshots,
  listShares,
  listShareTypes,
  listSecurityServices,
  listUserMessages,
} from "@/lib/openstack/manila-server";

export async function listSharesAction() {
  return listShares();
}

export async function getShareAction(id: string) {
  return getShare(id, { includeRecycled: true });
}

export async function listRecycledSharesAction(scope: MutationScope) {
  const guarded = await guardMutationContext(scope);
  if (!guarded.ok) throw new Error(guarded.result.error.message);
  return listRecycledShares();
}

export async function listShareDeletionLocksAction(scope: MutationScope) {
  const guarded = await guardMutationContext(scope);
  if (!guarded.ok) throw new Error(guarded.result.error.message);
  return listShareDeletionLocks();
}

export async function listUserMessagesAction() {
  return listUserMessages();
}

export async function getUserMessageAction(id: string) {
  return getUserMessage(id);
}

export async function listShareNetworksAction() {
  return listShareNetworks();
}

export async function getShareNetworkAction(id: string, apiVersion?: string) {
  return getShareNetwork(id, apiVersion);
}

export async function listShareNetworkSubnetsAction(shareNetworkId: string) {
  return listShareNetworkSubnets(shareNetworkId);
}

export async function listSecurityServicesAction() {
  return listSecurityServices();
}

export async function getSecurityServiceAction(id: string) {
  return getSecurityService(id);
}

export async function listShareNetworkSecurityServicesAction(
  shareNetworkId: string,
) {
  return listShareNetworkSecurityServices(shareNetworkId);
}

export async function listShareSnapshotsAction() {
  return listShareSnapshots();
}

export async function getShareSnapshotAction(id: string) {
  return getShareSnapshot(id);
}

export async function listShareTypesAction() {
  return listShareTypes();
}

export async function listManilaAvailabilityZonesAction() {
  return listManilaAvailabilityZones();
}

export async function listShareExportLocationsAction(shareId: string) {
  return listShareExportLocations(shareId);
}

export async function listShareAccessRulesAction(shareId: string) {
  return listShareAccessRules(shareId);
}
