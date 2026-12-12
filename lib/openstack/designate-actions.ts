"use server";

import { hasDesignateServiceBindingRevision } from "@/lib/openstack/capabilities-server";
import {
  getDesignateZoneExport,
  getDesignateZoneExportStatus,
  prepareDesignateZoneExport,
} from "@/lib/openstack/designate-export-server";
import {
  getDesignateZoneImportStatus,
  importDesignateZone,
  listDesignateZoneImports,
  removeDesignateZoneImport,
} from "@/lib/openstack/designate-import-server";
import type { ZoneShareMutation } from "@/lib/openstack/designate-share-input";
import {
  listDesignateZoneShares,
  mutateDesignateZoneShare,
} from "@/lib/openstack/designate-share-server";
import {
  getDesignateRecordsetStatus,
  getDesignateZoneCreateStatus,
  getDesignateZoneDeleteStatus,
  listDesignateRecordsets,
  listDesignateZoneNameservers,
  listDesignateZones,
  listIncomingDesignateZoneRecordsets,
  listIncomingDesignateZones,
  mutateDesignateZone,
  mutateDesignateRecordset,
  resolveDesignate,
  type DesignateScope,
} from "@/lib/openstack/designate-server";
import type { RecordsetMutation } from "@/lib/openstack/designate-recordset-input";
import type { ZoneMutation } from "@/lib/openstack/designate-zone-input";
import type { ZoneTransferMutation } from "@/lib/openstack/designate-transfer-input";
import {
  getDesignateZoneTransferKey,
  listDesignateZoneTransfers,
  mutateDesignateZoneTransfer,
} from "@/lib/openstack/designate-transfer-server";

export async function listDesignateZoneTransfersAction(scope: DesignateScope) {
  return listDesignateZoneTransfers(scope);
}

export async function hasDesignateServiceBindingRevisionAction(
  scope: DesignateScope,
) {
  const { endpoint } = await resolveDesignate(scope);
  return hasDesignateServiceBindingRevision(scope.regionId, endpoint);
}

export async function getDesignateZoneTransferKeyAction(
  scope: DesignateScope,
  requestId: string,
) {
  return getDesignateZoneTransferKey(scope, requestId);
}

export async function mutateDesignateZoneTransferAction(
  scope: DesignateScope,
  input: ZoneTransferMutation,
) {
  return mutateDesignateZoneTransfer(scope, input);
}

export async function listDesignateZonesAction(
  regionId: string,
  projectId: string,
) {
  return listDesignateZones({ regionId, projectId });
}

export async function listDesignateZoneSharesAction(
  scope: DesignateScope,
  zoneId: string,
) {
  return listDesignateZoneShares(scope, zoneId);
}

export async function listIncomingDesignateZonesAction(scope: DesignateScope) {
  return listIncomingDesignateZones(scope);
}

export async function listIncomingDesignateRecordsetsAction(
  scope: DesignateScope,
  zoneId: string,
) {
  return listIncomingDesignateZoneRecordsets(scope, zoneId);
}

export async function mutateIncomingDesignateRecordsetAction(
  scope: DesignateScope,
  zoneId: string,
  input: RecordsetMutation,
) {
  return mutateDesignateRecordset(scope, zoneId, input, {
    zoneAccess: "shared",
  });
}

export async function mutateDesignateZoneShareAction(
  scope: DesignateScope,
  zoneId: string,
  input: ZoneShareMutation,
) {
  return mutateDesignateZoneShare(scope, zoneId, input);
}

export async function listDesignateZoneImportsAction(scope: DesignateScope) {
  return listDesignateZoneImports(scope);
}

export async function removeDesignateZoneImportAction(
  scope: DesignateScope,
  importId: string,
) {
  return removeDesignateZoneImport(scope, importId);
}

export async function importDesignateZoneAction(
  scope: DesignateScope,
  zonefile: string,
) {
  return importDesignateZone(scope, zonefile);
}

export async function getDesignateZoneImportStatusAction(
  scope: DesignateScope,
  importId: string,
) {
  return getDesignateZoneImportStatus(scope, importId);
}

export async function listDesignateZoneNameserversAction(
  regionId: string,
  projectId: string,
  zoneId: string,
) {
  return listDesignateZoneNameservers({ regionId, projectId }, zoneId);
}

export async function listDesignateRecordsetsAction(
  regionId: string,
  projectId: string,
  zoneId: string,
) {
  return listDesignateRecordsets({ regionId, projectId }, zoneId);
}

export async function mutateDesignateZoneAction(
  scope: { regionId: string; projectId: string },
  input: ZoneMutation,
) {
  return mutateDesignateZone(scope, input);
}

export async function getDesignateZoneCreateStatusAction(
  scope: DesignateScope,
  zoneId: unknown,
) {
  return getDesignateZoneCreateStatus(scope, zoneId);
}

export async function getDesignateZoneDeleteStatusAction(scope: DesignateScope, zoneId: unknown, name: unknown) {
  return getDesignateZoneDeleteStatus(scope, zoneId, name);
}

export async function getDesignateRecordsetStatusAction(scope: DesignateScope, input: unknown) {
  return getDesignateRecordsetStatus(scope, input);
}

export async function mutateDesignateRecordsetAction(
  scope: { regionId: string; projectId: string },
  zoneId: string,
  input: RecordsetMutation,
) {
  return mutateDesignateRecordset(scope, zoneId, input);
}

export async function prepareDesignateZoneExportAction(
  scope: { regionId: string; projectId: string },
  zoneId: string,
) {
  return prepareDesignateZoneExport(scope, zoneId);
}

export async function getDesignateZoneExportAction(
  scope: { regionId: string; projectId: string },
  zoneId: string,
  exportId: string,
) {
  return getDesignateZoneExport(scope, zoneId, exportId);
}

export async function getDesignateZoneExportStatusAction(
  scope: DesignateScope,
  zoneId: string,
  exportId: string,
) {
  return getDesignateZoneExportStatus(scope, zoneId, exportId);
}
