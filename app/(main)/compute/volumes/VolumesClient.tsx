"use client";

import { useCallback, useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useVolumeAttachmentRefresh } from "@/hooks/useVolumeAttachmentRefresh";
import { DataTable, type DataTableRowAction } from "@/components/DataTable";
import type { CompactTableLayout } from "@/components/DataTable/CompactTable";
import { CursorPageNavigation } from "@/components/DataTable/CursorPageNavigation";
import { ResourceNameCell } from "@/components/DataTable/ResourceNameCell";
import { Button } from "@/components/ui/button";
import {
  Archive,
  Camera,
  ChevronsLeft,
  HardDrive,
  Link2,
  Link2Off,
  Pencil,
  Trash2,
} from "lucide-react";
import { useDialogFocusReturn } from "@/hooks/useDialogFocusReturn";
import { useFocusOnFragment } from "@/hooks/useFocusOnFragment";
import { useInventoryPageHistory } from "@/hooks/useInventoryPageHistory";
import type { ColumnDef } from "@tanstack/react-table";
import {
  VolumeMutationDialog,
  type VolumeMutationKind,
} from "@/components/Volume/VolumeMutationDialog";
import { VolumeAttachmentsCell } from "@/components/Volume/VolumeAttachmentsCell";
import { VolumeStatusBadge } from "@/components/Volume/VolumeStatusBadge";
import { listCinderVolumePage } from "@/lib/openstack/cinder-volume-inventory-actions";
import type { CinderVolumeFilters } from "@/lib/openstack/cinder-volume-filter";
import type { InstanceLinkScope } from "@/lib/openstack/nova-instance-navigation";
import {
  canAttachVolume,
  canDeleteVolume,
  canDetachVolume,
  canEditVolume,
  canSnapshotVolume,
  isAvailableDetachedVolume,
  isVolumeTransitioning,
} from "@/lib/openstack/storage-lifecycle";
import {
  resourceDetailHref,
  VOLUME_LIST_ID,
} from "@/lib/resource-detail-paths";

type Volume = Extract<
  Awaited<ReturnType<typeof listCinderVolumePage>>,
  { ok: true }
>["data"]["volumes"][number];

const COMPACT_VOLUME_LAYOUT: CompactTableLayout<Volume> = {
  primary: { id: "name", label: "Name", includeInDetails: true },
  secondary: { id: "status", label: "Status", widthClassName: "w-24" },
  getRowLabel: (volume) => volume.name || "Unnamed volume",
  fullWidthDetails: ["attachments", "description"],
};

function formatBooleanLike(value: unknown) {
  if (value === null || value === undefined || value === "") return "-";
  if (typeof value === "boolean") return value ? "Yes" : "No";

  const normalized = String(value).trim().toLowerCase();
  if (["true", "yes", "1"].includes(normalized)) return "Yes";
  if (["false", "no", "0"].includes(normalized)) return "No";
  return String(value);
}

const volumeColumns = (scope?: InstanceLinkScope): ColumnDef<Volume>[] => [
  {
    accessorKey: "name",
    header: "Name",
    cell: ({ row }) => (
      <ResourceNameCell
        href={resourceDetailHref("volume", row.original.id)}
        value={row.original.name || "Unnamed volume"}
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
      idResourceKind: "volume",
      fieldType: "string",
      visible: true,
    },
  },
  {
    accessorKey: "size",
    header: "Size",
    cell: ({ row }: { row: { original: Volume } }) =>
      row.original.size + " GiB",
    meta: {
      fieldType: "number",
      visible: true,
    },
  },
  {
    accessorKey: "status",
    header: "Status",
    cell: ({ row }) => <VolumeStatusBadge volume={row.original} />,
    meta: {
      fieldType: "string",
      visible: true,
    },
  },
  {
    id: "attachments",
    accessorFn: (volume) => volume.attachments?.length ?? 0,
    header: "Attachments",
    cell: ({ row }) => <VolumeAttachmentsCell volume={row.original} scope={scope} />,
    meta: { fieldType: "number", visible: true },
  },
  {
    accessorKey: "description",
    header: "Description",
    cell: ({ row }) => row.original.description || "-",
    meta: {
      fieldType: "string",
      visible: true,
    },
  },
  {
    accessorKey: "group",
    header: "Group",
    cell: ({ row }: { row: { original: Volume } }) =>
      row.original.group_id ? row.original.group_id : "-",
    meta: {
      fieldType: "string",
      visible: true,
    },
  },
  {
    accessorKey: "type",
    header: "Type",
    cell: ({ row }: { row: { original: Volume } }) => row.original.volume_type,
    meta: {
      fieldType: "string",
      visible: true,
    },
  },
  {
    accessorKey: "availability_zone",
    header: "Availability Zone",
    cell: ({ row }: { row: { original: Volume } }) =>
      row.original.availability_zone,
    meta: {
      fieldType: "string",
      visible: true,
    },
  },
  {
    accessorKey: "bootable",
    header: "Bootable",
    cell: ({ row }: { row: { original: Volume } }) =>
      formatBooleanLike(row.original.bootable),
    meta: {
      fieldType: "boolean",
      visible: true,
    },
  },
  {
    accessorKey: "encrypted",
    header: "Encrypted",
    cell: ({ row }: { row: { original: Volume } }) =>
      formatBooleanLike(row.original.encrypted),
    meta: {
      fieldType: "boolean",
      visible: true,
    },
  },
  {
    accessorKey: "multiattach",
    header: "Multiattach",
    cell: ({ row }: { row: { original: Volume } }) =>
      formatBooleanLike(row.original.multiattach),
    meta: {
      fieldType: "boolean",
      visible: true,
    },
  },
];

interface VolumesClientProps {
  regionId?: string;
  projectId?: string;
  filters: CinderVolumeFilters;
}

export function VolumesClient({ regionId, projectId, filters }: VolumesClientProps) {
  useVolumeAttachmentRefresh({ regionId, projectId }, { kind: "volumes" });
  const queryClient = useQueryClient();
  const columns = useMemo(
    () => volumeColumns(projectId && regionId ? { projectId, regionId } : undefined),
    [projectId, regionId],
  );
  const listRef = useFocusOnFragment<HTMLElement>(VOLUME_LIST_ID);
  const { triggerRef, onCloseAutoFocus } = useDialogFocusReturn(
    () => listRef.current,
  );
  const [history, setHistory] = useInventoryPageHistory(JSON.stringify(["volumes", regionId, projectId, filters]));
  const [action, setAction] = useState<VolumeMutationKind | null>(null);
  const [targets, setTargets] = useState<Volume[]>([]);
  const cursor = history.at(-1) ?? null;
  const enabled = Boolean(projectId && regionId);
  const query = useQuery({
    queryKey: [regionId, projectId, "volumes", "inventory", filters, cursor],
    queryFn: () => listCinderVolumePage({ regionId, projectId }, cursor, filters),
    refetchInterval: ({ state }) =>
      state.data?.ok && state.data.data.volumes.some(isVolumeTransitioning) ? 5_000 : false,
    enabled,
    retry: false,
  });
  const page = !query.isError && query.data?.ok ? query.data.data : null;
  const error = !enabled ? "Select a project and region to view volumes."
    : query.isError ? "Could not load volumes."
    : query.data && !query.data.ok ? query.data.error.message : null;
  const next = page?.nextCursor;
  const cyclic = Boolean(next && history.includes(next));
  const loading = enabled && query.isPending;
  const noMatches = cursor ? "No more volumes"
    : (filters.name || filters.status) ? "No volumes match these filters" : undefined;

  const openAction = useCallback(
    (
      nextAction: VolumeMutationKind,
      volumes: Volume[],
      trigger: HTMLButtonElement | null,
    ) => {
      triggerRef.current = trigger;
      setTargets(volumes);
      setAction(nextAction);
    },
    [triggerRef],
  );
  const closeAction = useCallback(() => {
    setAction(null);
    setTargets([]);
  }, []);
  const refreshAfterAction = useCallback(async () => {
    await queryClient.invalidateQueries({ queryKey: [regionId, projectId, "volumes"] });
    for (const volume of targets) {
      await queryClient.invalidateQueries({
        queryKey: [regionId, projectId, "volume", volume.id],
      });
    }
  }, [projectId, queryClient, regionId, targets]);

  const rowActions = useMemo<DataTableRowAction<Volume>[]>(
    () => [
      {
        label: "Edit",
        icon: Pencil,
        onClick: (rows, trigger) => openAction("edit", rows, trigger),
        requiresSingleSelection: true,
        getDisabledReason: ([volume]) =>
          canEditVolume(volume) ? undefined : "Wait for the current volume operation to finish.",
      },
      {
        label: "Attach to instance",
        icon: Link2,
        onClick: (rows, trigger) => openAction("attach", rows, trigger),
        requiresSingleSelection: true,
        getDisabledReason: ([volume]) =>
          canAttachVolume(volume) ? undefined : "The volume must be available or support multiple attachments while in use.",
      },
      {
        label: "Detach from instance",
        icon: Link2Off,
        onClick: (rows, trigger) => openAction("detach", rows, trigger),
        requiresSingleSelection: true,
        getDisabledReason: ([volume]) =>
          canDetachVolume(volume) ? undefined : "The volume must be in use with a reported instance attachment.",
      },
      {
        label: "Create snapshot",
        icon: Camera,
        onClick: (rows, trigger) => openAction("snapshot", rows, trigger),
        requiresSingleSelection: true,
        getDisabledReason: ([volume]) =>
          canSnapshotVolume(volume) ? undefined : "Only available or in-use volumes can be snapshotted.",
      },
      {
        label: "Create backup",
        icon: Archive,
        onClick: (rows, trigger) => openAction("backup", rows, trigger),
        requiresSingleSelection: true,
        getDisabledReason: ([volume]) =>
          isAvailableDetachedVolume(volume) ? undefined : "Only available, detached volumes can be backed up.",
      },
      {
        label: "Delete",
        icon: Trash2,
        variant: "destructive" as const,
        onClick: (rows, trigger) => openAction("delete", rows, trigger),
        getDisabledReason: (rows) => {
          const blocked = rows.find((volume) => !canDeleteVolume(volume));
          if (!blocked) return;
          const reason = blocked.attachments.length > 0
            ? "Detach this volume before deleting it."
            : blocked.group_id
              ? "Remove this volume from its group before deleting it."
              : "This volume's current status does not allow deletion.";
          return rows.length === 1 ? reason : `${blocked.name || "Unnamed volume"}: ${reason}`;
        },
      },
    ],
    [openAction],
  );

  return (
    <section
      ref={listRef}
      id={VOLUME_LIST_ID}
      tabIndex={-1}
      aria-label="Volumes list"
      className="scroll-mt-24 space-y-3"
    >
      <DataTable
        compactLayout={COMPACT_VOLUME_LAYOUT}
        data={page?.volumes ?? []}
        isRefetching={query.isFetching}
        refetch={enabled ? () => void query.refetch() : undefined}
        columns={columns}
        resourceName="volume"
        emptyIcon={HardDrive}
        rowActions={rowActions}
        getRowId={(volume) => volume.id}
        emptyMessage={error ? "Volumes unavailable"
          : loading ? "Loading volumes"
          : page?.volumes.length === 0 ? noMatches : undefined}
        emptyDetails={error ? { role: "alert", description: error }
          : loading ? { role: "status" } : undefined}
        selectionScope={cursor ?? ""}
        serverPageNavigation={next || cursor ? (
          <CursorPageNavigation
            label="Volume pages"
            resource="volume"
            pageNumber={history.length + 1}
            canNext={Boolean(next && !cyclic && !query.isFetching)}
            onPrevious={() => setHistory((previous) => previous.slice(0, -1))}
            onNext={() => {
              if (next)
                setHistory((previous) => previous.includes(next) ? previous : [...previous, next]);
            }}
          />
        ) : null}
        processServerPageLocally
      />
      {cyclic ? <p role="alert" className="text-sm text-muted-foreground">Could not continue this volume list.</p> : null}
      {(error || cyclic) && cursor ? (
        <Button type="button" variant="outline" size="sm" onClick={() => setHistory([])}>
          <ChevronsLeft aria-hidden />
          Return to first page
        </Button>
      ) : null}
      {action ? (
        <VolumeMutationDialog
          key={`${action}-${targets.map(({ id }) => id).join("-")}`}
          action={action}
          volumes={targets}
          projectId={projectId}
          regionId={regionId}
          onCloseAutoFocus={(event, deletionAccepted) => {
            if (deletionAccepted) triggerRef.current = null;
            onCloseAutoFocus(event);
          }}
          onComplete={refreshAfterAction}
          onOpenChange={closeAction}
        />
      ) : null}
    </section>
  );
}
