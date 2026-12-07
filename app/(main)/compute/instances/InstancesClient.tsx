"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import {
  useMutation,
  useQueries,
  useQueryClient,
  useSuspenseQuery,
} from "@tanstack/react-query";
import { DataTable } from "@/components/DataTable";
import {
  InstanceLifecycleDialog,
  type InstanceMutationKind,
} from "@/components/Instance/InstanceLifecycleDialog";
import type { Server } from "@/types/openstack";
import {
  CircleStop,
  ListPlus,
  Pause,
  Play,
  RotateCw,
  Server as ServerIcon,
  Trash2,
  Zap,
} from "lucide-react";
import {
  serverQueryOptions,
  instanceListQueryOptions,
  flavorsQueryOptions,
} from "@/hooks/queries/useServers";
import { volumesQueryOptions } from "@/hooks/queries/useVolumes";
import {
  imageQueryOptions,
  imagesQueryOptions,
} from "@/hooks/queries/useImages";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ProgressStatusBadge } from "@/components/resources/ProgressStatusBadge";
import { ColumnDef } from "@tanstack/react-table";
import { OsIcon } from "@/components/icons/OsIcon";
import { imageOperatingSystemMetadata } from "@/lib/openstack/image-metadata";
import {
  formatServerActivity,
  formatServerPowerState,
  formatServerStatus,
  formatServerTaskState,
  serverStatusBadgeVariant,
} from "@/lib/openstack/server-state";
import { cn } from "@/lib/utils";
import {
  canDeleteServer,
  canRunServerLifecycleAction,
  hasSettledServerPowerAction,
  isServerTransitioning,
  markServersDeleting,
  mergeServerUpdates,
  selectServerPollingTargets,
} from "@/lib/openstack/server-lifecycle";
import { collectTransitionUpdates } from "@/lib/openstack/transition-poll";
import { resolveServerFlavor } from "@/lib/openstack/server-flavor";
import {
  getServerImageId,
  getServerImageLookupTargets,
} from "@/lib/openstack/server-images";
import { ResourceLink } from "@/components/resources/ResourceLink";
import { ResourceNameCell } from "@/components/DataTable/ResourceNameCell";
import { resourceDetailHref } from "@/lib/resource-detail-paths";
import { InstanceTagFilterControl } from "@/components/Instance/InstanceTagFilter";
import { InstanceResourceTagList } from "@/components/Instance/InstanceResourceTag";
import {
  serverMatchesNovaTagFilter,
  type NovaTagFilter,
} from "@/lib/openstack/nova-tag-filters";
import { listProjectNovaServerPage } from "@/lib/openstack/nova-server-page-actions";
import {
  appendNovaServerPage,
  type NovaServerCollection,
} from "@/lib/openstack/nova-server-pages";

const TRANSITION_REFETCH_INTERVAL_MS = 5_000;
const POWER_ACTION_MAX_WAIT_MS = 45_000;
const TAG_FILTER_VISIBLE_COLUMNS = ["tags"];

type AcceptedPowerTarget = {
  expectedStatus: "ACTIVE" | "PAUSED";
  acceptedAt: number;
};

const IpAddress = ({
  addresses,
}: {
  addresses: {
    [key: string]: {
      version: string;
      addr: string;
      "OS-EXT-IPS:type": string;
      "OS-EXT-IPS-MAC:mac_addr": string;
    }[];
  };
}) => {
  return Object.keys(addresses ?? {}).map((key: string) => {
    return (
      <div className="flex items-start gap-2 pb-1" key={key}>
        <small className="shrink-0 font-bold">{key}</small>
        <div>
          {addresses[key].map((address) => (
            <div key={address.addr}>{address.addr}</div>
          ))}
        </div>
      </div>
    );
  });
};

interface InstancesClientProps {
  regionId?: string;
  projectId?: string;
  initialPendingDeletionIds?: string[];
  tagFilter?: NovaTagFilter;
  tagFilterError?: string;
}

type ServerTableRow = Server & {
  imageId?: string;
  imageUnavailable: boolean;
  imageOsLabel: string;
  imageOsSlug: string;
  imageOsText?: string;
  imageName: string;
};

function FadedTableText({
  value,
  className,
}: {
  value: string;
  className?: string;
}) {
  const displayValue = value || "-";
  const spacerValue = displayValue.slice(0, 16);

  return (
    <span
      className={cn(
        "group/faded relative block w-full min-w-0 flex-shrink-0",
        className,
      )}
    >
      <span
        className={cn(
          "absolute left-0 top-0 z-10 block w-full overflow-hidden whitespace-nowrap",
          "[mask-image:linear-gradient(to_right,black_calc(100%_-_3rem),transparent)] [-webkit-mask-image:linear-gradient(to_right,black_calc(100%_-_3rem),transparent)]",
          "group-hover/faded:left-[-9px] group-hover/faded:top-[-5px] group-hover/faded:z-50 group-hover/faded:w-auto group-hover/faded:max-w-[min(80vw,48rem)]",
          "group-hover/faded:overflow-visible group-hover/faded:rounded-md group-hover/faded:border group-hover/faded:border-border group-hover/faded:bg-popover",
          "group-hover/faded:px-2 group-hover/faded:py-1 group-hover/faded:text-popover-foreground group-hover/faded:underline",
          "group-hover/faded:[mask-image:none] group-hover/faded:[-webkit-mask-image:none]",
        )}
      >
        {displayValue}
      </span>
      <span className="invisible block whitespace-nowrap">{spacerValue}</span>
    </span>
  );
}

export function InstancesClient({
  initialPendingDeletionIds = [],
  regionId,
  projectId,
  tagFilter,
  tagFilterError,
}: InstancesClientProps) {
  const queryClient = useQueryClient();
  const listOptions = useMemo(
    () => instanceListQueryOptions(regionId, projectId, tagFilter),
    [projectId, regionId, tagFilter],
  );
  const {
    data: collection,
    isRefetching: isRefetchingServers,
    refetch: refetchServers,
  } = useSuspenseQuery(listOptions);
  const {
    servers: serversData,
    generation,
    nextCursor,
    loadedCursors,
  } = collection;
  const loadMore = useMutation({
    mutationFn: async (request: {
      cursor: string;
      generation: string;
      loadedCursors: string[];
    }) => {
      const page = await listProjectNovaServerPage(
        regionId,
        projectId,
        request.cursor,
      );
      if (page.nextCursor && request.loadedCursors.includes(page.nextCursor)) {
        throw new Error("Repeated Compute page cursor.");
      }
      return page;
    },
    onSuccess: (page, request) => {
      queryClient.setQueryData<NovaServerCollection>(
        listOptions.queryKey,
        (current) => appendNovaServerPage(current, request, page),
      );
    },
  });
  const isCurrentLoad =
    loadMore.variables?.generation === generation &&
    loadMore.variables.cursor === nextCursor;
  const [visiblePageServers, setVisiblePageServers] = useState<Server[]>([]);
  const [pendingAction, setPendingAction] =
    useState<InstanceMutationKind | null>(null);
  const [actionTargets, setActionTargets] = useState<Server[]>([]);
  const [pendingDeletionIds, setPendingDeletionIds] = useState(
    () => new Set(initialPendingDeletionIds),
  );
  const [acceptedPowerTargets, setAcceptedPowerTargets] = useState(
    () => new Map<string, AcceptedPowerTarget>(),
  );
  const hasPendingServers = serversData.some(({ id }) =>
    pendingDeletionIds.has(id),
  );

  useEffect(() => {
    if (hasPendingServers || typeof window === "undefined") return;
    const url = new URL(window.location.href);
    if (!url.searchParams.has("deleting")) return;
    url.searchParams.delete("deleting");
    window.history.replaceState(null, "", `${url.pathname}${url.search}`);
  }, [hasPendingServers]);

  const pollingTargets = useMemo(() => {
    const pendingIds = new Set([
      ...pendingDeletionIds,
      ...acceptedPowerTargets.keys(),
    ]);
    return selectServerPollingTargets(
      serversData,
      visiblePageServers,
      pendingIds,
    );
  }, [
    acceptedPowerTargets,
    pendingDeletionIds,
    serversData,
    visiblePageServers,
  ]);
  const transitioningUpdates = useQueries({
    queries: pollingTargets.map((server) => ({
      ...serverQueryOptions(regionId, projectId, server.id),
      refetchInterval: TRANSITION_REFETCH_INTERVAL_MS,
      refetchOnReconnect: false,
      refetchOnWindowFocus: false,
    })),
    combine: collectTransitionUpdates<Server>,
  });

  useEffect(() => {
    if (transitioningUpdates.hasErrors) {
      void queryClient.invalidateQueries({ queryKey: listOptions.queryKey });
    }
    if (transitioningUpdates.updates.size) {
      queryClient.setQueryData<NovaServerCollection>(
        listOptions.queryKey,
        (current) => {
          if (!current) return current;
          const updated = mergeServerUpdates(
            current.servers,
            transitioningUpdates.updates,
          );
          return {
            ...current,
            servers: tagFilter
              ? updated.filter((server) =>
                  serverMatchesNovaTagFilter(server.tags ?? [], tagFilter),
                )
              : updated,
          };
        },
      );
    }
  }, [listOptions.queryKey, queryClient, tagFilter, transitioningUpdates]);

  useEffect(() => {
    if (!acceptedPowerTargets.size) return;
    const settled = new Map<string, AcceptedPowerTarget>();
    let deadline = Infinity;
    for (const [id, target] of acceptedPowerTargets) {
      const observed = transitioningUpdates.updates.get(id);
      const observedAt = queryClient.getQueryState([
        regionId,
        projectId,
        "server",
        id,
      ])?.dataUpdatedAt;
      if (
        observed &&
        observedAt &&
        observedAt >= target.acceptedAt &&
        hasSettledServerPowerAction(observed, target.expectedStatus)
      ) {
        settled.set(id, target);
      } else {
        deadline = Math.min(
          deadline,
          target.acceptedAt + POWER_ACTION_MAX_WAIT_MS,
        );
      }
    }
    const timer = window.setTimeout(
      () => {
        const cutoff = Date.now() - POWER_ACTION_MAX_WAIT_MS;
        setAcceptedPowerTargets(
          (current) =>
            new Map(
              [...current].filter(
                ([id, target]) =>
                  settled.get(id) !== target && target.acceptedAt > cutoff,
              ),
            ),
        );
      },
      settled.size ? 0 : Math.max(0, deadline - Date.now()),
    );
    return () => window.clearTimeout(timer);
  }, [
    acceptedPowerTargets,
    projectId,
    queryClient,
    regionId,
    transitioningUpdates,
  ]);

  const handlePageRowsChange = useCallback((rows: ServerTableRow[]) => {
    setVisiblePageServers(rows);
  }, []);

  const openAction = useCallback(
    (action: InstanceMutationKind, instances: Server[]) => {
      setActionTargets(instances);
      setPendingAction(action);
    },
    [],
  );

  const closeAction = useCallback(() => {
    setPendingAction(null);
    setActionTargets([]);
  }, []);

  const refreshAfterAction = useCallback(
    async (action: InstanceMutationKind, acceptedInstances: Server[]) => {
      if (action === "delete" && acceptedInstances.length) {
        const deletingIds = new Set(acceptedInstances.map(({ id }) => id));
        setPendingDeletionIds(
          (current) => new Set([...current, ...deletingIds]),
        );
        queryClient.setQueryData<NovaServerCollection>(
          listOptions.queryKey,
          (current) =>
            current && {
              ...current,
              servers: markServersDeleting(current.servers, deletingIds),
            },
        );
        for (const server of acceptedInstances) {
          queryClient.setQueryData<Server>(
            [regionId, projectId, "server", server.id],
            (current) =>
              current
                ? markServersDeleting([current], deletingIds)[0]
                : current,
          );
        }
        return;
      }

      if (
        acceptedInstances.length &&
        (action === "pause" || action === "unpause")
      ) {
        // A 202 can reach the list before Nova exposes a new task or status.
        const target: AcceptedPowerTarget = {
          expectedStatus: action === "pause" ? "PAUSED" : "ACTIVE",
          acceptedAt: Date.now(),
        };
        setAcceptedPowerTargets((current) => {
          const next = new Map(current);
          for (const { id } of acceptedInstances) next.set(id, target);
          return next;
        });
      }

      await queryClient.invalidateQueries({ queryKey: listOptions.queryKey });
      await Promise.all(
        acceptedInstances.map((server) =>
          queryClient.invalidateQueries({
            queryKey: [regionId, projectId, "server", server.id],
          }),
        ),
      );
    },
    [listOptions.queryKey, projectId, queryClient, regionId],
  );

  // Fetch volumes
  const { data: volumesData } = useSuspenseQuery(
    volumesQueryOptions(regionId, projectId),
  );

  // Fetch images
  const { data: imagesData } = useSuspenseQuery(
    imagesQueryOptions(regionId, projectId),
  );

  // Fetch flavors
  const { data: flavorsData } = useSuspenseQuery(
    flavorsQueryOptions(regionId, projectId),
  );

  const imageIdsByServer = useMemo(() => {
    const volumesById = new Map(
      volumesData.map((volume) => [volume.id, volume]),
    );
    const ids = new Map<string, string>();
    for (const server of serversData) {
      const id = getServerImageId(server, volumesById);
      if (id) ids.set(server.id, id);
    }
    return ids;
  }, [serversData, volumesData]);
  const imagesById = useMemo(
    () => new Map(imagesData.map((image) => [image.id, image])),
    [imagesData],
  );
  const imageLookupTargets = useMemo(
    () =>
      getServerImageLookupTargets(
        imageIdsByServer,
        imagesById,
        new Set(visiblePageServers.map(({ id }) => id)),
      ),
    [imageIdsByServer, imagesById, visiblePageServers],
  );
  const { detailsById, isRefetching: isRefetchingImageDetails } = useQueries({
    queries: imageLookupTargets.map(({ imageId, visible }) => ({
      ...imageQueryOptions(regionId, projectId, imageId),
      enabled: !!regionId && !!projectId && visible,
      retry: false,
      refetchOnReconnect: false,
    })),
    combine: (results) => ({
      detailsById: Object.fromEntries(
        results.map(({ data, isError }, index) => {
          const { imageId } = imageLookupTargets[index];
          return [
            imageId,
            {
              image: !isError && data?.id === imageId ? data : undefined,
              unavailable:
                isError || (data !== undefined && data.id !== imageId),
            },
          ];
        }),
      ),
      isRefetching: results.some((result) => result.isRefetching),
    }),
  });

  const refreshInstances = () =>
    Promise.all([
      refetchServers(),
      queryClient.refetchQueries({
        queryKey: [regionId, projectId, "image"],
        type: "active",
      }),
    ]);

  const servers = useMemo<ServerTableRow[]>(() => {
    return serversData.map((server) => {
      const visibleServer = pendingDeletionIds.has(server.id)
        ? markServersDeleting([server], pendingDeletionIds)[0]
        : server;
      const imageId = imageIdsByServer.get(server.id);
      const detail = imageId ? detailsById[imageId] : undefined;
      const image = imageId
        ? (imagesById.get(imageId) ?? detail?.image)
        : undefined;
      const imageOs = imageOperatingSystemMetadata(image);

      return {
        ...visibleServer,
        imageId,
        imageName: image ? image.name || "Unnamed image" : "",
        imageUnavailable:
          !!imageId && (!regionId || !projectId || !!detail?.unavailable),
        imageOsLabel: imageOs?.label ?? "VM",
        imageOsSlug: imageOs?.slug ?? "vm",
        imageOsText: imageOs?.known ? imageOs.version : imageOs?.label,
      };
    });
  }, [
    detailsById,
    imageIdsByServer,
    imagesById,
    pendingDeletionIds,
    projectId,
    regionId,
    serversData,
  ]);

  const columns = useMemo(
    (): ColumnDef<ServerTableRow>[] => [
      {
        accessorKey: "name",
        header: "Instance Name",
        cell: ({ row }) => (
          <ResourceNameCell
            href={resourceDetailHref("instance", row.original.id)}
            value={row.original.name || "Unnamed instance"}
          />
        ),
        meta: {
          fieldType: "string",
          visible: true,
        },
      },
      {
        accessorKey: "id",
        header: "ID",
        meta: {
          idResourceKind: "instance",
          fieldType: "string",
          visible: true,
        },
      },
      {
        accessorKey: "imageName",
        header: "Image Name",
        cell: ({ row }) => {
          const { imageId, imageName, imageUnavailable } = row.original;
          if (!imageName) {
            const hasVolumes =
              (row.original["os-extended-volumes:volumes_attached"]?.length ??
                0) > 0;
            return (
              <span
                className="flex min-h-9 items-center text-muted-foreground"
                title={imageId}
              >
                {!imageId
                  ? hasVolumes
                    ? "Unknown"
                    : "-"
                  : imageUnavailable
                    ? "Image unavailable"
                    : "Loading image..."}
              </span>
            );
          }
          const content = (
            <div
              className="flex w-64 max-w-64 min-w-0 flex-col gap-0.5"
              title={`${imageName}\n${row.original.imageOsLabel}`}
            >
              <FadedTableText value={imageName} />
              <span className="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
                <OsIcon
                  className="size-3.5"
                  decorative
                  slug={row.original.imageOsSlug}
                />
                {row.original.imageOsText ? (
                  <span className="block min-w-0 truncate">
                    {row.original.imageOsText}
                  </span>
                ) : null}
              </span>
            </div>
          );

          return imageId ? (
            <ResourceLink
              href={resourceDetailHref("image", imageId)}
              className="block w-fit max-w-full"
            >
              {content}
            </ResourceLink>
          ) : (
            content
          );
        },
        meta: {
          fieldType: "string",
          visible: true,
        },
      },
      {
        accessorKey: "addresses",
        header: "IP Address",
        cell: ({ row }) => <IpAddress addresses={row.getValue("addresses")} />,
        meta: {
          fieldType: "string",
          visible: true,
        },
      },
      {
        accessorKey: "flavor",
        header: "Flavor",
        cell: ({ row }) => {
          const flavor = resolveServerFlavor(row.original, flavorsData);
          return flavor.id ? (
            <ResourceLink
              href={`/compute/instance-flavors/${encodeURIComponent(flavor.id)}`}
            >
              {flavor.name}
            </ResourceLink>
          ) : (
            flavor.name
          );
        },
        meta: {
          fieldType: "string",
          visible: true,
        },
      },
      {
        accessorKey: "key_name",
        header: "Key Pair",
        meta: {
          fieldType: "string",
          visible: false,
        },
      },
      {
        accessorKey: "tags",
        header: "Tags",
        cell: ({ row }) =>
          row.original.tags?.length ? (
            <InstanceResourceTagList tags={row.original.tags} />
          ) : (
            "-"
          ),
        meta: {
          fieldType: "string",
          visible: false,
        },
      },
      {
        accessorKey: "status",
        header: "Status",
        cell: ({ row }) => {
          const status = row.getValue("status");
          const taskState = row.original["OS-EXT-STS:task_state"];
          const transitioning = isServerTransitioning(row.original);
          const statusLabel = formatServerStatus(status);
          const powerLabel = formatServerPowerState(
            row.original["OS-EXT-STS:power_state"],
          );
          return (
            <div className="space-y-1">
              {transitioning ? (
                <ProgressStatusBadge
                  label={formatServerActivity(status, taskState)}
                  title={`Nova status: ${statusLabel}`}
                />
              ) : (
                <Badge
                  className="text-xs"
                  variant={serverStatusBadgeVariant(status)}
                >
                  <span className="font-bold">{statusLabel}</span>
                </Badge>
              )}
              {transitioning || powerLabel !== statusLabel ? (
                <p className="whitespace-nowrap text-xs text-muted-foreground">
                  {transitioning && powerLabel !== statusLabel
                    ? `${statusLabel} · ${powerLabel}`
                    : powerLabel}
                </p>
              ) : null}
            </div>
          );
        },
        meta: {
          fieldType: "string",
          visible: true,
        },
      },
      {
        accessorKey: "OS-EXT-AZ:availability_zone",
        header: "Availability Zone",
        meta: {
          fieldType: "string",
          visible: false,
        },
      },
      {
        id: "task",
        accessorFn: (row) => row["OS-EXT-STS:task_state"],
        header: "Task",
        cell: ({ row }) =>
          formatServerTaskState(row.original["OS-EXT-STS:task_state"]),
        meta: {
          fieldType: "string",
          visible: false,
        },
      },
      {
        accessorKey: "OS-EXT-STS:power_state",
        header: "Power State",
        cell: ({ row }) =>
          formatServerPowerState(row.getValue("OS-EXT-STS:power_state")),
        meta: {
          fieldType: "number",
          visible: false,
        },
      },
      {
        accessorKey: "created",
        header: "Age",
        meta: {
          fieldType: "date",
          dateDisplay: "age",
          visible: true,
        },
      },
    ],
    [flavorsData],
  );

  return (
    <>
      <DataTable
        additionalFilters={
          <>
            <InstanceTagFilterControl
              filter={tagFilter}
              initialError={tagFilterError}
            />
            {nextCursor && (
              <Button
                size="lg"
                variant="outline"
                loading={isCurrentLoad && loadMore.isPending}
                disabled={isRefetchingServers}
                onClick={() =>
                  loadMore.mutate({
                    cursor: nextCursor,
                    generation,
                    loadedCursors,
                  })
                }
              >
                <ListPlus />
                Load more instances
              </Button>
            )}
            {(nextCursor || loadedCursors.length > 0) && (
              <span role="status" className="text-sm text-muted-foreground">
                {nextCursor ? "Filter and sort: " : ""}
                {serversData.length} loaded instances
              </span>
            )}
            {isCurrentLoad && loadMore.isError && (
              <span role="alert" className="text-sm text-destructive">
                Could not load more instances. Retry or refresh the list.
              </span>
            )}
          </>
        }
        data={servers}
        getRowId={(server) => server.id}
        isRefetching={isRefetchingServers || isRefetchingImageDetails}
        refetch={refreshInstances}
        paginationResetKey={generation}
        columns={columns}
        resourceName="instance"
        emptyIcon={ServerIcon}
        forceVisibleColumnIds={
          tagFilter ? TAG_FILTER_VISIBLE_COLUMNS : undefined
        }
        onPageRowsChange={handlePageRowsChange}
        rowActions={[
          {
            label: "Start",
            icon: Play,
            onClick: (rows) => openAction("start", rows),
            isDisabled: (rows) =>
              rows.some(
                (server) => !canRunServerLifecycleAction(server, "start"),
              ),
          },
          {
            label: "Stop",
            icon: CircleStop,
            onClick: (rows) => openAction("stop", rows),
            isDisabled: (rows) =>
              rows.some(
                (server) => !canRunServerLifecycleAction(server, "stop"),
              ),
          },
          {
            label: "Pause",
            icon: Pause,
            onClick: (rows) => openAction("pause", rows),
            isDisabled: (rows) =>
              rows.some(
                (server) =>
                  acceptedPowerTargets.has(server.id) ||
                  !canRunServerLifecycleAction(server, "pause"),
              ),
          },
          {
            label: "Unpause",
            icon: Play,
            onClick: (rows) => openAction("unpause", rows),
            isDisabled: (rows) =>
              rows.some(
                (server) =>
                  acceptedPowerTargets.has(server.id) ||
                  !canRunServerLifecycleAction(server, "unpause"),
              ),
          },
          {
            label: "Reboot",
            icon: RotateCw,
            onClick: (rows) => openAction("soft-reboot", rows),
            isDisabled: (rows) =>
              rows.some(
                (server) => !canRunServerLifecycleAction(server, "soft-reboot"),
              ),
          },
          {
            label: "Force reboot",
            icon: Zap,
            onClick: (rows) => openAction("hard-reboot", rows),
            isDisabled: (rows) =>
              rows.some(
                (server) => !canRunServerLifecycleAction(server, "hard-reboot"),
              ),
          },
          {
            label: "Delete",
            icon: Trash2,
            variant: "destructive",
            onClick: (rows) => openAction("delete", rows),
            isDisabled: (rows) =>
              rows.some((server) => !canDeleteServer(server)),
          },
        ]}
      />
      <InstanceLifecycleDialog
        action={pendingAction}
        instances={actionTargets}
        onComplete={refreshAfterAction}
        onOpenChange={(open) => {
          if (!open) closeAction();
        }}
        projectId={projectId}
        regionId={regionId}
      />
    </>
  );
}
