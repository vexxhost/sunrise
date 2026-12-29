/**
 * TanStack Query options for Nova (Compute) API
 */

import { queryOptions } from "@tanstack/react-query";
import { z } from "zod";
import type { MutationError } from "@/lib/mutations";
import { openstack } from "@/lib/openstack/actions";
import { getServerConsoleOutputAction } from "@/lib/openstack/nova-actions";
import { listNovaKeyPairTableRows } from "@/lib/openstack/nova-key-pair-read-actions";
import { listProjectNovaServerPage } from "@/lib/openstack/nova-server-page-actions";
import type { NovaServerCollection } from "@/lib/openstack/nova-server-pages";
import { listProjectNovaServersByTags } from "@/lib/openstack/nova-tag-filter-actions";
import {
  novaTagFilterQueryKey,
  type NovaTagFilter,
} from "@/lib/openstack/nova-tag-filters";
import type {
  ServerListResponse,
  ServerResponse,
  FlavorListResponse,
  FlavorResponse,
  KeypairListResponse,
  KeypairResponse,
  InterfaceAttachment,
  ComputeAvailabilityZoneListResponse,
} from "@/types/openstack";

export function serverAvailabilityZonesQueryOptions(
  regionId: string | undefined,
  projectId: string | undefined,
) {
  return queryOptions({
    queryKey: [regionId, projectId, "server-availability-zones"],
    queryFn: async () => {
      const data = await openstack<ComputeAvailabilityZoneListResponse>({
        regionId: regionId!,
        serviceType: "compute",
        serviceName: "nova",
        path: "/os-availability-zone",
        apiVersion: "compute 2.79",
      });

      return (data?.availabilityZoneInfo ?? [])
        .filter(({ zoneState }) => zoneState.available)
        .sort((left, right) => left.zoneName.localeCompare(right.zoneName));
    },
    enabled: !!regionId && !!projectId,
  });
}

/**
 * Query options for fetching list of servers
 */
export function serversQueryOptions(
  regionId: string | undefined,
  projectId: string | undefined,
  tagFilter?: NovaTagFilter,
) {
  return queryOptions({
    queryKey: [
      regionId,
      projectId,
      "servers",
      ...novaTagFilterQueryKey(tagFilter),
    ],
    queryFn: async () => {
      if (tagFilter) {
        return listProjectNovaServersByTags(regionId, projectId, tagFilter);
      }

      const data = await openstack<ServerListResponse>({
        regionId: regionId!,
        serviceType: "compute",
        serviceName: "nova",
        path: "/servers/detail",
        apiVersion: "compute 2.79",
        errorMode: "throw",
      });

      if (!data) {
        throw new Error("Unable to list servers");
      }

      return data.servers;
    },
    enabled: !!regionId && !!projectId,
  });
}

export function instanceListQueryOptions(
  regionId: string | undefined,
  projectId: string | undefined,
  tagFilter?: NovaTagFilter,
) {
  return queryOptions({
    queryKey: [
      regionId,
      projectId,
      "servers",
      "instance-list",
      ...novaTagFilterQueryKey(tagFilter),
    ],
    queryFn: async (): Promise<NovaServerCollection> => {
      const page = tagFilter
        ? {
            servers: await listProjectNovaServersByTags(
              regionId,
              projectId,
              tagFilter,
            ),
            nextCursor: null,
          }
        : await listProjectNovaServerPage(regionId, projectId);

      return { ...page, generation: crypto.randomUUID(), loadedCursors: [] };
    },
    enabled: !!regionId && !!projectId,
  });
}

/**
 * Query options for fetching a single server by ID
 */
export function serverQueryOptions(
  regionId: string | undefined,
  projectId: string | undefined,
  id: string,
) {
  return queryOptions({
    queryKey: [regionId, projectId, "server", id],
    queryFn: async () => {
      const data = await openstack<ServerResponse>({
        regionId: regionId!,
        serviceType: "compute",
        serviceName: "nova",
        path: `/servers/${encodeURIComponent(id)}`,
        apiVersion: "compute 2.79",
        errorMode: "throw",
      });

      if (!data) {
        throw new Error("Server not found");
      }

      return data.server;
    },
    enabled: !!id && !!regionId && !!projectId,
  });
}

/**
 * Query options for fetching list of flavors
 */
export function flavorsQueryOptions(
  regionId: string | undefined,
  projectId: string | undefined,
) {
  return queryOptions({
    queryKey: [regionId, projectId, "flavors"],
    queryFn: async () => {
      const data = await openstack<FlavorListResponse>({
        regionId: regionId!,
        serviceType: "compute",
        serviceName: "nova",
        path: "/flavors/detail",
        apiVersion: "compute 2.79",
      });

      if (!data) {
        return [];
      }

      return data.flavors;
    },
    enabled: !!regionId,
  });
}

/**
 * Query options for fetching a single flavor by ID
 */
export function flavorQueryOptions(
  regionId: string | undefined,
  projectId: string | undefined,
  id: string,
) {
  return queryOptions({
    queryKey: [regionId, projectId, "flavor", id],
    queryFn: async () => {
      const data = await openstack<FlavorResponse>({
        regionId: regionId!,
        serviceType: "compute",
        serviceName: "nova",
        path: `/flavors/${encodeURIComponent(id)}`,
        apiVersion: "compute 2.79",
        errorMode: "throw",
      });

      if (!data) {
        throw new Error("Flavor not found");
      }

      return data.flavor;
    },
    enabled: !!id && !!regionId,
  });
}

/**
 * Query options for fetching server interface attachments
 */
export function serverInterfacesQueryOptions(
  regionId: string | undefined,
  projectId: string | undefined,
  serverId: string,
) {
  return queryOptions({
    queryKey: [regionId, projectId, "server-interfaces", serverId],
    queryFn: async () => {
      const data = await openstack<{
        interfaceAttachments: InterfaceAttachment[];
      }>({
        regionId: regionId!,
        serviceType: "compute",
        serviceName: "nova",
        path: `/servers/${encodeURIComponent(serverId)}/os-interface`,
        apiVersion: "compute 2.79",
        errorMode: "throw",
      });

      if (
        !Array.isArray(data?.interfaceAttachments) ||
        data.interfaceAttachments.some(
          (attachment) =>
            !attachment ||
            typeof attachment.port_id !== "string" ||
            !attachment.port_id,
        )
      ) {
        throw new Error("Unable to read instance interfaces.");
      }

      return data.interfaceAttachments;
    },
    enabled: !!serverId && !!regionId && !!projectId,
  });
}

/**
 * Query options for fetching list of keypairs
 */
export function keypairsQueryOptions(
  regionId: string | undefined,
  projectId: string | undefined,
) {
  return queryOptions({
    queryKey: [regionId, projectId, "keypairs"],
    queryFn: async () => {
      const data = await openstack<KeypairListResponse>({
        regionId: regionId!,
        serviceType: "compute",
        serviceName: "nova",
        path: "/os-keypairs",
        apiVersion: "compute 2.79",
      });

      if (!data) {
        return [];
      }

      return data.keypairs.map((item) => item.keypair);
    },
    enabled: !!regionId,
  });
}

export function keypairTableQueryOptions(
  regionId: string | undefined,
  projectId: string | undefined,
) {
  return queryOptions({
    queryKey: [regionId, projectId, "keypairs", "table"],
    queryFn: async () => {
      const result = await listNovaKeyPairTableRows({
        regionId,
        projectId: projectId!,
      });
      if (!result.ok) throw new Error(result.error.message);
      return result.data;
    },
    enabled: Boolean(regionId && projectId),
  });
}

/**
 * Query options for fetching a single keypair by name
 */
export function keypairQueryOptions(
  regionId: string | undefined,
  projectId: string | undefined,
  name: string,
) {
  return queryOptions({
    queryKey: [regionId, projectId, "keypair", name],
    queryFn: async () => {
      const data = await openstack<KeypairResponse>({
        regionId: regionId!,
        serviceType: "compute",
        serviceName: "nova",
        path: `/os-keypairs/${encodeURIComponent(name)}`,
        apiVersion: "compute 2.79",
        errorMode: "throw",
      });

      if (!data) {
        throw new Error("Keypair not found");
      }

      return data.keypair;
    },
    enabled: !!name && !!regionId,
  });
}

const activityActionSchema = z.object({
  action: z.string(),
  instance_uuid: z.string(),
  request_id: z.string().min(1),
  user_id: z.string().nullable(),
  project_id: z.string().nullable(),
  start_time: z.string(),
  message: z.string().nullable(),
});
const activityListSchema = z.object({
  instanceActions: z.array(activityActionSchema),
});
const activityDetailSchema = z.object({
  instanceAction: activityActionSchema.extend({
    events: z
      .array(
        z.object({
          event: z.string(),
          start_time: z.string().nullable(),
          finish_time: z.string().nullable(),
          result: z.string().nullable(),
          host: z.string().nullish(),
          hostId: z.string().nullish(),
        }),
      )
      .optional(),
  }),
});

/**
 * Query options for fetching the action log for a server
 */
export function serverActionsQueryOptions(
  regionId: string | undefined,
  projectId: string | undefined,
  serverId: string,
) {
  return queryOptions({
    queryKey: [regionId, projectId, "server-actions", serverId],
    queryFn: async () => {
      const data = await openstack<unknown>({
        regionId: regionId!,
        serviceType: "compute",
        serviceName: "nova",
        path: `/servers/${encodeURIComponent(serverId)}/os-instance-actions`,
        apiVersion: "compute 2.79",
        errorMode: "throw",
      });

      const parsed = activityListSchema.safeParse(data);
      if (
        !parsed.success ||
        parsed.data.instanceActions.some(
          (action) =>
            action.instance_uuid.toLowerCase() !== serverId.toLowerCase(),
        )
      ) {
        throw new Error("Unable to read instance activity.");
      }

      const seen = new Set<string>();
      return parsed.data.instanceActions.filter(({ request_id }) => {
        if (seen.has(request_id)) return false;
        seen.add(request_id);
        return true;
      });
    },
    enabled: Boolean(serverId && regionId && projectId),
    retry: false,
  });
}

/**
 * Query options for fetching a single action (with events) for a server
 */
export function serverActionQueryOptions(
  regionId: string | undefined,
  projectId: string | undefined,
  serverId: string,
  requestId: string,
) {
  return queryOptions({
    queryKey: [regionId, projectId, "server-action", serverId, requestId],
    queryFn: async () => {
      const data = await openstack<unknown>({
        regionId: regionId!,
        serviceType: "compute",
        serviceName: "nova",
        path: `/servers/${encodeURIComponent(serverId)}/os-instance-actions/${encodeURIComponent(requestId)}`,
        apiVersion: "compute 2.79",
        errorMode: "throw",
      });

      const parsed = activityDetailSchema.safeParse(data);
      const action = parsed.data?.instanceAction;
      if (
        !action ||
        action.instance_uuid.toLowerCase() !== serverId.toLowerCase() ||
        action.request_id !== requestId
      ) {
        throw new Error("Unable to read instance activity events.");
      }

      return action;
    },
    enabled: Boolean(serverId && requestId && regionId && projectId),
    retry: false,
  });
}

export class ConsoleOutputError extends Error {
  constructor(readonly issue: MutationError) {
    super(issue.message);
  }
}

const retainConsoleOutputOn = new Set<MutationError["code"]>([
  "network-error",
  "rate-limited",
  "service-error",
  "invalid-response",
]);

/** Queries the guest console log only when the instance tab is mounted. */
export function serverConsoleOutputQueryOptions(
  regionId: string | undefined,
  projectId: string | undefined,
  serverId: string,
  length: number | null,
) {
  return queryOptions({
    queryKey: [
      regionId,
      projectId,
      "server-console-output",
      serverId,
      length ?? "full",
    ],
    queryFn: async ({ client, queryKey }): Promise<string | null> => {
      try {
        const result = await getServerConsoleOutputAction(
          { projectId: projectId!, regionId },
          serverId,
          length,
        );
        if (!result.ok) throw new ConsoleOutputError(result.error);
        return result.data;
      } catch (error) {
        if (
          !(error instanceof ConsoleOutputError) ||
          !retainConsoleOutputOn.has(error.issue.code)
        ) {
          // A later transient error must not restore output after access is lost.
          client.setQueryData(queryKey, null);
        }
        throw error;
      }
    },
    enabled: Boolean(serverId && regionId && projectId),
    gcTime: 0,
    retry: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });
}
