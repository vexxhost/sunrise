"use server";

import {
  listDesignateRecordsets,
  listDesignateZoneNameservers,
  listDesignateZones,
} from "@/lib/openstack/designate-server";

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
