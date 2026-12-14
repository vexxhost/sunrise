"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import {
  useMutation,
  useQueries,
  useQueryClient,
  useSuspenseQuery,
} from "@tanstack/react-query";
import { DataTable, type DataTableRowAction } from "@/components/DataTable";
import type { CompactTableLayout } from "@/components/DataTable/CompactTable";
import { useTableUrlFilters } from "@/hooks/useTableUrlFilters";
import { useVisibleTableRowIds } from "@/hooks/useVisibleTableRowIds";
import { useDialogFocusReturn } from "@/hooks/useDialogFocusReturn";
import { useFocusOnFragment } from "@/hooks/useFocusOnFragment";
import { ImageNameLabel } from "@/components/Image/ImageNameLabel";
import { ImageIcon, ListPlus, Pencil, Trash2 } from "lucide-react";
import {
  imageCatalogQueryOptions,
  imageQueryOptions,
} from "@/hooks/queries/useImages";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import type { Image } from "@/types/openstack/glance";
import { ColumnDef } from "@tanstack/react-table";
import { titleCase } from "title-case";
import bytes from "bytes";
import { imageOperatingSystemMetadata } from "@/lib/openstack/image-metadata";
import { IMAGE_LIST_ID } from "@/lib/resource-detail-paths";
import {
  ImageMutationDialog,
  type ImageMutationKind,
} from "@/components/Image/ImageMutationDialog";
import { ProgressStatusBadge } from "@/components/resources/ProgressStatusBadge";
import {
  canDeleteImage,
  canEditImage,
  isImageTransitioning,
  isProjectOwnedImage,
  mergeImageUpdates,
} from "@/lib/openstack/image-lifecycle";
import { ResourceLink } from "@/components/resources/ResourceLink";
import { ImageTagFilterControl } from "@/components/Image/ImageTagFilter";
import { ImageOwnershipFilter } from "@/components/Image/ImageOwnershipFilter";
import { ImageResourceTagList } from "@/components/Image/ImageResourceTag";
import type { GlanceTagFilter } from "@/lib/openstack/glance-tag-filters";
import { collectTransitionUpdates } from "@/lib/openstack/transition-poll";
import { listGlanceImageCatalogPage } from "@/lib/openstack/glance-image-catalog-actions";
import {
  appendGlanceImageCatalogPage,
  type GlanceImageCatalog,
} from "@/lib/openstack/glance-image-catalog";

const ACTIVE_IMAGE_REFETCH_INTERVAL_MS = 5000;
const TAG_FILTER_VISIBLE_COLUMNS = ["tags"];
const COMPACT_IMAGE_LAYOUT: CompactTableLayout<Image> = {
  primary: { id: "name", label: "Name", includeInDetails: true },
  secondary: { id: "status", label: "Status", widthClassName: "w-24" },
  getRowLabel: (image) => image.name || "Unnamed image",
};
const IMAGE_COMPACT_BADGE =
  "in-data-[layout=compact]:max-w-full in-data-[layout=compact]:whitespace-normal in-data-[layout=compact]:wrap-anywhere";

function formatImageStatus(status: Image["status"]) {
  return titleCase(status.replace(/_/g, " "));
}

const imageColumns = (projectId?: string): ColumnDef<Image>[] => [
  {
    accessorKey: "name",
    header: "Name",
    cell: ({ row }: { row: { original: Image } }) => {
      const imageOs = imageOperatingSystemMetadata(row.original);

      return (
        <ResourceLink
          href={`/compute/images/${encodeURIComponent(row.original.id)}`}
          className="block w-fit max-w-full"
        >
          <ImageNameLabel
            className="w-60 sm:w-[26rem]"
            name={row.original.name || "Unnamed image"}
            osLabel={imageOs?.label ?? "VM"}
            osSlug={imageOs?.slug ?? "vm"}
            osText={imageOs?.known ? imageOs.version : imageOs?.label}
          />
        </ResourceLink>
      );
    },
    meta: {
      fieldType: "string",
      visible: true,
    },
  },
  {
    accessorKey: "id",
    header: "ID",
    meta: {
      idResourceKind: "image",
      fieldType: "string",
      monospace: true,
      visible: true,
    },
  },
  {
    accessorKey: "status",
    header: "Status",
    cell: ({ row }: { row: { original: Image } }) => {
      const status = formatImageStatus(row.original.status);
      const active = isImageTransitioning(row.original);
      let variant: "default" | "secondary" | "destructive" | "outline";

      // Determine the badge variant based on the status value
      switch (row.original.status) {
        case "active":
          variant = "default";
          break;
        case "queued":
        case "saving":
        case "uploading":
        case "importing":
          variant = "secondary";
          break;
        case "killed":
        case "deleted":
        case "pending_delete":
          variant = "destructive";
          break;
        case "deactivated":
        default:
          variant = "outline";
          break;
      }

      return active ? (
        <ProgressStatusBadge label={status} className={IMAGE_COMPACT_BADGE} />
      ) : (
        <Badge variant={variant} className={IMAGE_COMPACT_BADGE}>
          {status}
        </Badge>
      );
    },
    meta: {
      fieldType: "string",
      visible: true,
    },
  },
  {
    accessorKey: "visibility",
    header: "Visibility",
    cell: ({ row }: { row: { original: Image } }) => {
      const visibility = titleCase(row.original.visibility);
      let variant: "default" | "secondary" | "destructive" | "outline";

      switch (row.original.visibility) {
        case "public":
          variant = "default";
          break;
        case "community":
          variant = "secondary";
          break;
        case "shared":
        case "private":
        default:
          variant = "outline";
          break;
      }

      return (
        <div className="flex flex-col items-start gap-0.5">
          <Badge variant={variant}>{visibility}</Badge>
          {projectId && row.original.owner ? (
            <span className="text-xs text-muted-foreground" title={row.original.owner}>
              {isProjectOwnedImage(row.original, projectId) ? "This project" : "Other project"}
            </span>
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
    accessorKey: "size",
    header: "Size",
    cell: ({ row }: { row: { original: Image } }) => {
      if (row.original.size === null || row.original.size === undefined) {
        return "-";
      }
      return bytes(row.original.size, { unitSeparator: " " });
    },
    meta: {
      fieldType: "number",
      visible: true,
    },
  },
  {
    accessorKey: "virtual_size",
    header: "Virtual Size",
    cell: ({ row }: { row: { original: Image } }) => {
      if (
        row.original.virtual_size === null ||
        row.original.virtual_size === undefined
      ) {
        return "-";
      }
      return bytes(row.original.virtual_size, { unitSeparator: " " });
    },
    meta: {
      fieldType: "number",
      visible: false,
    },
  },
  {
    accessorKey: "disk_format",
    header: "Disk Format",
    cell: ({ row }: { row: { original: Image } }) =>
      row.original.disk_format || "-",
    meta: {
      fieldType: "string",
      monospace: true,
      visible: true,
    },
  },
  {
    accessorKey: "container_format",
    header: "Container Format",
    cell: ({ row }: { row: { original: Image } }) =>
      row.original.container_format || "-",
    meta: {
      fieldType: "string",
      monospace: true,
      visible: false,
    },
  },
  {
    accessorKey: "min_disk",
    header: "Minimum Disk Space",
    cell: ({ row }: { row: { original: Image } }) => {
      return row.original.min_disk > 0 ? `${row.original.min_disk} GB` : "-";
    },
    meta: {
      fieldType: "number",
      visible: false,
    },
  },
  {
    accessorKey: "min_ram",
    header: "Minimum Memory",
    cell: ({ row }: { row: { original: Image } }) => {
      return row.original.min_ram > 0 ? `${row.original.min_ram} MB` : "-";
    },
    meta: {
      fieldType: "number",
      visible: false,
    },
  },
  {
    accessorKey: "checksum",
    header: "Checksum",
    cell: ({ row }: { row: { original: Image } }) =>
      row.original.checksum || "-",
    meta: {
      fieldType: "string",
      monospace: true,
      visible: false,
    },
  },
  {
    accessorKey: "os_hash_algo",
    header: "Hash Algorithm",
    cell: ({ row }: { row: { original: Image } }) =>
      row.original.os_hash_algo || "-",
    meta: {
      fieldType: "string",
      monospace: true,
      visible: false,
    },
  },
  {
    accessorKey: "os_hash_value",
    header: "Hash Value",
    cell: ({ row }: { row: { original: Image } }) =>
      row.original.os_hash_value || "-",
    meta: {
      fieldType: "string",
      monospace: true,
      visible: false,
    },
  },
  {
    accessorKey: "protected",
    header: "Protected",
    cell: ({ row }: { row: { original: Image } }) =>
      row.original.protected ? "Yes" : "No",
    meta: {
      fieldType: "boolean",
      visible: false,
    },
  },
  {
    accessorKey: "os_hidden",
    header: "Hidden",
    cell: ({ row }: { row: { original: Image } }) =>
      row.original.os_hidden ? "Yes" : "No",
    meta: {
      fieldType: "boolean",
      visible: false,
    },
  },
  {
    accessorKey: "owner",
    header: "Owner",
    cell: ({ row }: { row: { original: Image } }) => row.original.owner || "-",
    meta: {
      fieldType: "string",
      monospace: true,
      visible: false,
    },
  },
  {
    accessorKey: "direct_url",
    header: "Direct URL",
    cell: ({ row }: { row: { original: Image } }) =>
      row.original.direct_url || "-",
    meta: {
      fieldType: "string",
      monospace: true,
      visible: false,
    },
  },
  {
    accessorKey: "created_at",
    header: "Age",
    meta: {
      fieldType: "date",
      dateDisplay: "age",
      visible: true,
    },
  },
  {
    accessorKey: "updated_at",
    header: "Updated At",
    meta: {
      fieldType: "date",
      visible: false,
    },
  },
  {
    accessorKey: "tags",
    header: "Tags",
    cell: ({ row }: { row: { original: Image } }) => {
      const tags = row.original.tags;
      if (!tags || tags.length === 0) {
        return "-";
      }
      return <ImageResourceTagList tags={tags} />;
    },
    meta: {
      fieldType: "string",
      visible: false,
    },
  },
];

interface ImagesClientProps {
  regionId?: string;
  projectId?: string;
  tagFilter?: GlanceTagFilter;
  tagFilterError?: string;
  ownedByProject?: boolean;
}

export function ImagesClient({
  regionId,
  projectId,
  tagFilter,
  tagFilterError,
  ownedByProject = false,
}: ImagesClientProps) {
  const queryClient = useQueryClient();
  const listRef = useFocusOnFragment<HTMLElement>(IMAGE_LIST_ID);
  const { triggerRef, onCloseAutoFocus } = useDialogFocusReturn(
    () => listRef.current,
  );
  const columns = useMemo(() => imageColumns(projectId), [projectId]);
  const filterState = useTableUrlFilters(columns);
  const catalogFilters = useMemo(
    () => ({ tagFilter, ownedByProject }),
    [tagFilter, ownedByProject],
  );
  const ownerProjectId = ownedByProject ? projectId : undefined;
  const imageListOptions = useMemo(
    () => imageCatalogQueryOptions(regionId, projectId, catalogFilters),
    [projectId, regionId, catalogFilters],
  );
  const {
    data: catalog,
    isRefetching,
    refetch,
  } = useSuspenseQuery({
    ...imageListOptions,
    refetchOnReconnect: false,
    refetchOnWindowFocus: false,
  });
  const { images, generation, nextMarker, loadedMarkers } = catalog;
  const loadMore = useMutation({
    mutationFn: async (request: {
      marker: string;
      generation: string;
      loadedMarkers: string[];
    }) => {
      if (!regionId || !projectId)
        throw new Error("Select a project and region.");
      const page = await listGlanceImageCatalogPage(
        { regionId, projectId },
        catalogFilters,
        request.marker,
      );
      if (page.nextMarker && request.loadedMarkers.includes(page.nextMarker)) {
        throw new Error("Repeated Glance image pagination marker.");
      }
      return page;
    },
    onSuccess: (page, request) => {
      queryClient.setQueryData<GlanceImageCatalog>(
        imageListOptions.queryKey,
        (current) => appendGlanceImageCatalogPage(current, request, page),
      );
    },
  });
  const isCurrentLoad =
    loadMore.variables?.generation === generation &&
    loadMore.variables.marker === nextMarker;
  const [visiblePageIds, handlePageRowsChange] = useVisibleTableRowIds();
  const [pendingAction, setPendingAction] = useState<ImageMutationKind | null>(
    null,
  );
  const [actionTargets, setActionTargets] = useState<Image[]>([]);
  const activeVisibleImages = useMemo(() => {
    const visible = new Set(visiblePageIds);
    return images.filter(
      (image) => visible.has(image.id) && isImageTransitioning(image),
    );
  }, [images, visiblePageIds]);
  const activeVisibleImageUpdates = useQueries({
    queries: activeVisibleImages.map((image) => ({
      ...imageQueryOptions(regionId, projectId, image.id),
      refetchInterval: ACTIVE_IMAGE_REFETCH_INTERVAL_MS,
      refetchOnReconnect: false,
      refetchOnWindowFocus: false,
    })),
    combine: collectTransitionUpdates<Image>,
  });

  const openAction = useCallback(
    (
      action: ImageMutationKind,
      images: Image[],
      trigger: HTMLButtonElement | null,
    ) => {
      triggerRef.current = trigger;
      setPendingAction(action);
      setActionTargets(images);
    },
    [triggerRef],
  );

  const closeAction = useCallback(() => {
    setPendingAction(null);
    setActionTargets([]);
  }, []);

  const refreshAfterAction = useCallback(
    async (deletedCount = 0) => {
      if (deletedCount > 0) triggerRef.current = null;
      await queryClient.invalidateQueries({
        queryKey: [regionId, projectId, "images"],
      });
      for (const image of actionTargets) {
        await queryClient.invalidateQueries({
          queryKey: [regionId, projectId, "image", image.id],
        });
      }
    },
    [actionTargets, projectId, queryClient, regionId, triggerRef],
  );

  const rowActions = useMemo<DataTableRowAction<Image>[]>(
    () => [
      {
        label: "Edit",
        icon: Pencil,
        onClick: (rows, trigger) => openAction("edit", rows, trigger),
        isDisabled: (rows: Image[]) =>
          rows.length !== 1 || !canEditImage(rows[0], projectId),
      },
      {
        label: "Delete",
        icon: Trash2,
        variant: "destructive" as const,
        onClick: (rows, trigger) => openAction("delete", rows, trigger),
        isDisabled: (rows: Image[]) =>
          rows.length === 0 ||
          rows.some((image) => !canDeleteImage(image, projectId)),
      },
    ],
    [openAction, projectId],
  );

  useEffect(() => {
    if (activeVisibleImageUpdates.hasErrors) {
      void queryClient.invalidateQueries({
        queryKey: imageListOptions.queryKey,
      });
    }
    if (activeVisibleImageUpdates.updates.size) {
      queryClient.setQueryData<GlanceImageCatalog>(
        imageListOptions.queryKey,
        (existing) => {
          if (!existing) return existing;
          const images = mergeImageUpdates(
            existing.images,
            activeVisibleImageUpdates.updates,
            tagFilter,
            ownerProjectId,
          );
          return images === existing.images
            ? existing
            : { ...existing, images };
        },
      );
    }
  }, [
    activeVisibleImageUpdates,
    imageListOptions.queryKey,
    queryClient,
    ownerProjectId,
    tagFilter,
  ]);

  return (
    <section
      ref={listRef}
      id={IMAGE_LIST_ID}
      tabIndex={-1}
      aria-label="Images list"
      className="scroll-mt-24"
    >
      <DataTable
        compactLayout={COMPACT_IMAGE_LAYOUT}
        filterState={filterState}
        additionalFilters={
          <>
            <ImageTagFilterControl
              filter={tagFilter}
              initialError={tagFilterError}
            />
            {projectId && regionId ? (
              <ImageOwnershipFilter active={ownedByProject} />
            ) : null}
            {nextMarker ? (
              <Button
                size="lg"
                variant="outline"
                loading={isCurrentLoad && loadMore.isPending}
                disabled={isRefetching}
                onClick={() =>
                  loadMore.mutate({
                    marker: nextMarker,
                    generation,
                    loadedMarkers,
                  })
                }
              >
                <ListPlus />
                Load more images
              </Button>
            ) : null}
            {nextMarker || loadedMarkers.length > 0 ? (
              <span role="status" className="text-sm text-muted-foreground">
                {nextMarker ? "Filter and sort: " : ""}
                {images.length} loaded images
              </span>
            ) : null}
            {isCurrentLoad && loadMore.isError ? (
              <span role="alert" className="text-sm text-destructive">
                Could not load more images. Retry or refresh the list.
              </span>
            ) : null}
          </>
        }
        data={images}
        forceVisibleColumnIds={
          tagFilter ? TAG_FILTER_VISIBLE_COLUMNS : undefined
        }
        isRefetching={isRefetching}
        refetch={refetch}
        paginationResetKey={generation}
        columns={columns}
        resourceName="image"
        emptyIcon={ImageIcon}
        rowActions={rowActions}
        getRowId={(image) => image.id}
        onPageRowsChange={handlePageRowsChange}
      />
      {pendingAction ? (
        <ImageMutationDialog
          key={`${pendingAction}-${actionTargets.map(({ id }) => id).join("-")}`}
          action={pendingAction}
          images={actionTargets}
          onCloseAutoFocus={onCloseAutoFocus}
          projectId={projectId}
          regionId={regionId}
          onComplete={refreshAfterAction}
          onOpenChange={closeAction}
        />
      ) : null}
    </section>
  );
}
