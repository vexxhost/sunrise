/**
 * TanStack Query options for Cinder (Block Storage) API
 */

import { queryOptions } from '@tanstack/react-query';
import { openstack } from '@/lib/openstack/actions';
import type {
  Snapshot,
  Volume,
  VolumeAvailabilityZone,
  VolumeType,
} from '@/types/openstack';

const CINDER_API_VERSION = 'volume 3.0';

/**
 * Query options for fetching list of volumes
 */
export function volumesQueryOptions(
  regionId: string | undefined,
  projectId: string | undefined,
  errorMode: 'return-null' | 'throw' = 'return-null'
) {
  return queryOptions({
    queryKey: errorMode === 'throw'
      ? [regionId, projectId, 'volumes', 'verified']
      : [regionId, projectId, 'volumes'],
    queryFn: async () => {
      const data = await openstack<{ volumes: Volume[] }>({
        regionId: regionId!,
        serviceType: 'volumev3',
        serviceName: 'cinder',
        apiVersion: CINDER_API_VERSION,
        path: '/volumes/detail',
        errorMode,
      });

      if (!data) {
        if (errorMode === 'throw') throw new Error('Could not load volumes');
        return [];
      }

      return data.volumes;
    },
    enabled: !!regionId,
  });
}

/**
 * Query options for fetching a single volume by ID
 */
export function volumeQueryOptions(
  regionId: string | undefined,
  projectId: string | undefined,
  id: string,
  apiVersion = CINDER_API_VERSION
) {
  return queryOptions({
    queryKey: [regionId, projectId, 'volume', id, apiVersion],
    queryFn: async () => {
      const data = await openstack<{ volume: Volume }>({
        regionId: regionId!,
        serviceType: 'volumev3',
        serviceName: 'cinder',
        apiVersion,
        path: `/volumes/${id}`,
        errorMode: 'throw',
      });

      if (!data) {
        throw new Error('Volume not found');
      }

      return data.volume;
    },
    enabled: !!id && !!regionId,
  });
}

/**
 * Query options for fetching list of snapshots
 */
export function snapshotsQueryOptions(
  regionId: string | undefined,
  projectId: string | undefined
) {
  return queryOptions({
    queryKey: [regionId, projectId, 'snapshots'],
    queryFn: async () => {
      const data = await openstack<{ snapshots: Snapshot[] }>({
        regionId: regionId!,
        serviceType: 'volumev3',
        serviceName: 'cinder',
        apiVersion: CINDER_API_VERSION,
        path: '/snapshots/detail',
      });

      if (!data) {
        return [];
      }

      return data.snapshots;
    },
    enabled: !!regionId,
  });
}

/**
 * Query options for fetching a single snapshot by ID
 */
export function snapshotQueryOptions(
  regionId: string | undefined,
  projectId: string | undefined,
  id: string,
  apiVersion = CINDER_API_VERSION
) {
  return queryOptions({
    queryKey: [regionId, projectId, 'snapshot', id, apiVersion],
    queryFn: async () => {
      const data = await openstack<{ snapshot: Snapshot }>({
        regionId: regionId!,
        serviceType: 'volumev3',
        serviceName: 'cinder',
        apiVersion,
        path: `/snapshots/${id}`,
        errorMode: 'throw',
      });

      if (!data) {
        throw new Error('Snapshot not found');
      }

      return data.snapshot;
    },
    enabled: !!id && !!regionId,
  });
}

export function volumeTypesQueryOptions(
  regionId: string | undefined,
  projectId: string | undefined,
  errorMode: 'return-null' | 'throw' = 'return-null',
) {
  return queryOptions({
    queryKey: errorMode === 'throw'
      ? [regionId, projectId, 'volume-types', 'verified']
      : [regionId, projectId, 'volume-types'],
    queryFn: async () => {
      const data = await openstack<{ volume_types: VolumeType[] }>({
        regionId: regionId!,
        serviceType: 'volumev3',
        serviceName: 'cinder',
        apiVersion: CINDER_API_VERSION,
        path: '/types',
        errorMode,
      });

      if (errorMode === 'throw' && !Array.isArray(data?.volume_types)) {
        throw new Error('Could not load volume types');
      }
      return data?.volume_types ?? [];
    },
    enabled: !!regionId,
  });
}

export function volumeAvailabilityZonesQueryOptions(
  regionId: string | undefined,
  projectId: string | undefined,
) {
  return queryOptions({
    queryKey: [regionId, projectId, 'volume-availability-zones'],
    queryFn: async () => {
      const data = await openstack<{
        availabilityZoneInfo: VolumeAvailabilityZone[];
      }>({
        regionId: regionId!,
        serviceType: 'volumev3',
        serviceName: 'cinder',
        apiVersion: CINDER_API_VERSION,
        path: '/os-availability-zone',
      });

      return (data?.availabilityZoneInfo ?? []).filter(
        ({ zoneState }) => zoneState.available,
      );
    },
    enabled: !!regionId,
  });
}
