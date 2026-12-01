"use server";

import {
  listDesignateRecordsets,
  listDesignateZoneNameservers,
  listDesignateZones,
  mutateDesignatePrimaryZone,
} from "@/lib/openstack/designate-server";
import type { PrimaryZoneMutation } from "@/lib/openstack/designate-zone-input";

export async function listDesignateZonesAction(
  regionId: string,
  projectId: string,
) {
  return listDesignateZones({ regionId, projectId });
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

export async function mutateDesignatePrimaryZoneAction(
  scope: { regionId: string; projectId: string },
  input: PrimaryZoneMutation,
) {
  return mutateDesignatePrimaryZone(scope, input);
}
