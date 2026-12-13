"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import {
  useMutation,
  useQueries,
  useQuery,
  useQueryClient,
  useSuspenseQuery,
} from "@tanstack/react-query";
import { DataTable } from "@/components/DataTable";
import { useTableUrlFilters } from "@/hooks/useTableUrlFilters";
import type { CompactTableLayout } from "@/components/DataTable/CompactTable";
import {
  InstanceLifecycleDialog,
  type InstanceMutationKind,
} from "@/components/Instance/InstanceLifecycleDialog";
import type { Flavor, Image, Server, Volume } from "@/types/openstack";
import {
  Archive,
  ArchiveRestore,
  CircleStop,
  ListPlus,
  Lock,
  LockOpen,
  Moon,
  Pause,
  Play,
  RotateCw,
  Server as ServerIcon,
  Trash2,
  Zap,
} from "lucide-react";
import {
  instanceListQueryOptions,
  flavorsQueryOptions,
} from "@/hooks/queries/useServers";
import { useServerStatusPolling } from "@/hooks/queries/useServerStatusPolling";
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
  isServerTransitioning,
  markServersDeleting,
  mergeServerUpdates,
  selectServerPollingTargets,
} from "@/lib/openstack/server-lifecycle";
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

const TAG_FILTER_VISIBLE_COLUMNS = ["tags"];
const EMPTY_FLAVORS: Flavor[] = [];
const EMPTY_IMAGES: Image[] = [];
const EMPTY_VOLUMES: Volume[] = [];
const LIFECYCLE_ACTIONS = [
  { action: "start", label: "Start", icon: Play },
  { action: "stop", label: "Stop", icon: CircleStop },
  { action: "pause", label: "Pause", icon: Pause },
  { action: "unpause", label: "Unpause", icon: Play },
  { action: "suspend", label: "Suspend", icon: Moon },
  { action: "resume", label: "Resume", icon: Play },
  { action: "shelve", label: "Shelve", icon: Archive },
  { action: "unshelve", label: "Unshelve", icon: ArchiveRestore },
  { action: "soft-reboot", label: "Reboot", icon: RotateCw },
  { action: "hard-reboot", label: "Force reboot", icon: Zap },
  { action: "lock", label: "Lock", icon: Lock },
  { action: "unlock", label: "Unlock", icon: LockOpen },
] as const;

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
      <div className="flex items-start gap-2 pb-1 in-data-[layout=compact]:flex-col in-data-[layout=compact]:gap-1" key={key}>
        <small className="shrink-0 font-bold in-data-[layout=compact]:max-w-full">{key}</small>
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

const COMPACT_INSTANCE_LAYOUT: CompactTableLayout<ServerTableRow> = {
  primary: { id: "name", label: "Name" },
  secondary: { id: "status", label: "Status" },
  getRowLabel: (server) => server.name || "Unnamed instance",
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
  const [visiblePageIds, setVisiblePageIds] = useState<string[]>([]);
  const [pendingAction, setPendingAction] =
    useState<InstanceMutationKind | null>(null);
  const [actionTargets, setActionTargets] = useState<Server[]>([]);
  const [pendingDeletionIds, setPendingDeletionIds] = useState(
    () => new Set(initialPendingDeletionIds),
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

  const transitioningIds = useMemo(() => {
    const inventory = new Map(serversData.map((server) => [server.id, server]));
    const visible = visiblePageIds.flatMap((id) => inventory.get(id) ?? []);
    return selectServerPollingTargets(
      serversData,
      visible,
      pendingDeletionIds,
    ).map(({ id }) => id);
  }, [pendingDeletionIds, serversData, visiblePageIds]);
  const {
    acceptedTargets,
    hasErrors: serverPollingFailed,
    updates: polledServers,
    trackAcceptedAction,
  } = useServerStatusPolling(regionId, projectId, transitioningIds);

  useEffect(() => {
    if (serverPollingFailed) {
      void queryClient.invalidateQueries({ queryKey: listOptions.queryKey });
    }
    if (polledServers.size) {
      queryClient.setQueryData<NovaServerCollection>(
        listOptions.queryKey,
        (current) => {
          if (!current) return current;
          const updated = mergeServerUpdates(current.servers, polledServers);
          if (updated === current.servers) return current;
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
  }, [
    listOptions.queryKey,
    polledServers,
    queryClient,
    serverPollingFailed,
    tagFilter,
  ]);

  const handlePageRowsChange = useCallback((rows: ServerTableRow[]) => {
    const ids = rows.map(({ id }) => id);
    // The table can recreate its row model on navigation without changing membership.
    setVisiblePageIds((current) =>
      current.length === ids.length &&
      current.every((id, index) => id === ids[index])
        ? current
        : ids,
    );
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

      trackAcceptedAction(
        action,
        acceptedInstances.map(({ id }) => id),
      );

      await queryClient.invalidateQueries({ queryKey: listOptions.queryKey });
      await Promise.all(
        acceptedInstances.map((server) =>
          queryClient.invalidateQueries({
            queryKey: [regionId, projectId, "server", server.id],
          }),
        ),
      );
    },
    [
      listOptions.queryKey,
      projectId,
      queryClient,
      regionId,
      trackAcceptedAction,
    ],
  );

  const volumes = useQuery(volumesQueryOptions(regionId, projectId));
  const images = useQuery(imagesQueryOptions(regionId, projectId));
  const flavors = useQuery(flavorsQueryOptions(regionId, projectId));
  const volumesData = volumes.data ?? EMPTY_VOLUMES;
  const imagesData = images.data ?? EMPTY_IMAGES;
  const flavorsData = flavors.data ?? EMPTY_FLAVORS;
  const volumeMetadataPending = !!regionId && volumes.isPending;
  const flavorMetadataPending = !!regionId && flavors.isPending;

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
    () => {
      // Avoid fanning out detail requests while the catalog can still supply them.
      if (images.isPending) return [];
      return getServerImageLookupTargets(
        imageIdsByServer,
        imagesById,
        new Set(visiblePageIds),
      );
    },
    [imageIdsByServer, imagesById, images.isPending, visiblePageIds],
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
      volumes.refetch({ cancelRefetch: false }),
      images.refetch({ cancelRefetch: false }),
      flavors.refetch({ cancelRefetch: false }),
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
                    ? volumeMetadataPending
                      ? "Loading image..."
                      : "Unknown"
                    : "-"
                  : imageUnavailable
                    ? "Image unavailable"
                    : "Loading image..."}
              </span>
            );
          }
          const content = (
            <div
              className="flex w-64 max-w-64 min-w-0 flex-col gap-0.5 in-data-[layout=compact]:max-w-full"
              title={`${imageName}\n${row.original.imageOsLabel}`}
            >
              <FadedTableText
                value={imageName}
                className="in-data-[layout=compact]:hidden"
              />
              <span className="hidden wrap-anywhere in-data-[layout=compact]:block">
                {imageName}
              </span>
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
          filterValue: (row) =>
            Object.values(row.addresses ?? {})
              .flat()
              .map(({ addr }) => addr),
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
          ) : flavorMetadataPending && flavor.name === "Unavailable" ? (
            <span className="text-muted-foreground">Loading flavor...</span>
          ) : flavor.name;
        },
        meta: {
          fieldType: "string",
          filterValue: (row) => resolveServerFlavor(row, flavorsData).name,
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
            <div className="flex items-start gap-2 in-data-[layout=compact]:flex-col in-data-[layout=compact]:gap-1">
              <div className="grid w-fit justify-items-center gap-1 in-data-[layout=compact]:max-w-full">
                {transitioning ? (
                  <ProgressStatusBadge
                    label={formatServerActivity(status, taskState)}
                    title={`Nova status: ${statusLabel}`}
                    className="in-data-[layout=compact]:max-w-full in-data-[layout=compact]:whitespace-normal"
                  />
                ) : (
                  <Badge
                    className="text-xs in-data-[layout=compact]:max-w-full in-data-[layout=compact]:whitespace-normal"
                    variant={serverStatusBadgeVariant(status)}
                  >
                    <span className="font-bold">{statusLabel}</span>
                  </Badge>
                )}
                {transitioning || powerLabel !== statusLabel ? (
                  <p className="whitespace-nowrap text-center text-xs text-muted-foreground in-data-[layout=compact]:whitespace-normal">
                    {transitioning && powerLabel !== statusLabel
                      ? `${statusLabel} · ${powerLabel}`
                      : powerLabel}
                  </p>
                ) : null}
              </div>
              {row.original.locked ? (
                <Badge
                  variant="outline"
                  title={row.original.locked_reason || undefined}
                >
                  <Lock />
                  Locked
                </Badge>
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
    [flavorMetadataPending, flavorsData, volumeMetadataPending],
  );
  const filterState = useTableUrlFilters(columns);

  return (
    <>
      <DataTable
        filterState={filterState}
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
        isRefetching={
          isRefetchingServers ||
          isRefetchingImageDetails ||
          volumes.isRefetching ||
          images.isRefetching ||
          flavors.isRefetching
        }
        refetch={refreshInstances}
        paginationResetKey={generation}
        columns={columns}
        compactLayout={COMPACT_INSTANCE_LAYOUT}
        resourceName="instance"
        emptyIcon={ServerIcon}
        forceVisibleColumnIds={
          tagFilter ? TAG_FILTER_VISIBLE_COLUMNS : undefined
        }
        onPageRowsChange={handlePageRowsChange}
        rowActions={[
          ...LIFECYCLE_ACTIONS.map(({ action, label, icon }) => ({
            label,
            icon,
            onClick: (rows: Server[]) => openAction(action, rows),
            isDisabled: (rows: Server[]) =>
              rows.some(
                (server) =>
                  acceptedTargets.has(server.id) ||
                  !canRunServerLifecycleAction(server, action),
              ),
          })),
          {
            label: "Delete",
            icon: Trash2,
            variant: "destructive",
            onClick: (rows) => openAction("delete", rows),
            isDisabled: (rows) =>
              rows.some(
                (server) =>
                  acceptedTargets.has(server.id) || !canDeleteServer(server),
              ),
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
