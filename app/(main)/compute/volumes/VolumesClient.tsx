"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import {
  useQueries,
  useQueryClient,
  useSuspenseQuery,
} from "@tanstack/react-query";
import { DataTable, type DataTableRowAction } from "@/components/DataTable";
import type { CompactTableLayout } from "@/components/DataTable/CompactTable";
import { ResourceNameCell } from "@/components/DataTable/ResourceNameCell";
import {
  Camera,
  HardDrive,
  Link2,
  Link2Off,
  Pencil,
  Trash2,
} from "lucide-react";
import {
  volumeQueryOptions,
  volumesQueryOptions,
} from "@/hooks/queries/useVolumes";
import { useDialogFocusReturn } from "@/hooks/useDialogFocusReturn";
import { useFocusOnFragment } from "@/hooks/useFocusOnFragment";
import type { Volume } from "@/types/openstack";
import type { ColumnDef } from "@tanstack/react-table";
import {
  VolumeMutationDialog,
  type VolumeMutationKind,
} from "@/components/Volume/VolumeMutationDialog";
import { VolumeAttachmentsCell } from "@/components/Volume/VolumeAttachmentsCell";
import { VolumeStatusBadge } from "@/components/Volume/VolumeStatusBadge";
import {
  canAttachVolume,
  canDeleteVolume,
  canDetachVolume,
  canEditVolume,
  canSnapshotVolume,
  isVolumeTransitioning,
  mergeVolumeUpdates,
} from "@/lib/openstack/storage-lifecycle";
import { collectTransitionUpdates } from "@/lib/openstack/transition-poll";
import {
  resourceDetailHref,
  VOLUME_LIST_ID,
} from "@/lib/resource-detail-paths";

const TRANSITION_REFETCH_INTERVAL_MS = 5_000;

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

const columns: ColumnDef<Volume>[] = [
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
    cell: ({ row }) => <VolumeAttachmentsCell volume={row.original} />,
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
}

export function VolumesClient({ regionId, projectId }: VolumesClientProps) {
  const queryClient = useQueryClient();
  const listRef = useFocusOnFragment<HTMLElement>(VOLUME_LIST_ID);
  const { triggerRef, onCloseAutoFocus } = useDialogFocusReturn(
    () => listRef.current,
  );
  const listOptions = useMemo(
    () => volumesQueryOptions(regionId, projectId),
    [projectId, regionId],
  );
  const { data, isRefetching, refetch } = useSuspenseQuery(listOptions);
  const [visibleVolumes, setVisibleVolumes] = useState<Volume[]>([]);
  const [action, setAction] = useState<VolumeMutationKind | null>(null);
  const [targets, setTargets] = useState<Volume[]>([]);
  const transitioningVolumes = useMemo(
    () => visibleVolumes.filter(isVolumeTransitioning),
    [visibleVolumes],
  );
  const transitionUpdates = useQueries({
    queries: transitioningVolumes.map((volume) => ({
      ...volumeQueryOptions(regionId, projectId, volume.id),
      refetchInterval: TRANSITION_REFETCH_INTERVAL_MS,
      refetchOnReconnect: false,
      refetchOnWindowFocus: false,
    })),
    combine: collectTransitionUpdates<Volume>,
  });

  useEffect(() => {
    if (transitionUpdates.hasErrors) {
      void queryClient.invalidateQueries({ queryKey: listOptions.queryKey });
    }
    if (transitionUpdates.updates.size) {
      queryClient.setQueryData<Volume[]>(listOptions.queryKey, (current) =>
        current
          ? mergeVolumeUpdates(current, transitionUpdates.updates)
          : current,
      );
    }
  }, [listOptions.queryKey, queryClient, transitionUpdates]);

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
    await queryClient.invalidateQueries({ queryKey: listOptions.queryKey });
    for (const volume of targets) {
      await queryClient.invalidateQueries({
        queryKey: [regionId, projectId, "volume", volume.id],
      });
    }
  }, [listOptions.queryKey, projectId, queryClient, regionId, targets]);

  const rowActions = useMemo<DataTableRowAction<Volume>[]>(
    () => [
      {
        label: "Edit",
        icon: Pencil,
        onClick: (rows, trigger) => openAction("edit", rows, trigger),
        isDisabled: (rows: Volume[]) =>
          rows.length !== 1 || !canEditVolume(rows[0]),
      },
      {
        label: "Attach to instance",
        icon: Link2,
        onClick: (rows, trigger) => openAction("attach", rows, trigger),
        isDisabled: (rows: Volume[]) =>
          rows.length !== 1 || !canAttachVolume(rows[0]),
      },
      {
        label: "Detach from instance",
        icon: Link2Off,
        onClick: (rows, trigger) => openAction("detach", rows, trigger),
        isDisabled: (rows: Volume[]) =>
          rows.length !== 1 || !canDetachVolume(rows[0]),
      },
      {
        label: "Create snapshot",
        icon: Camera,
        onClick: (rows, trigger) => openAction("snapshot", rows, trigger),
        isDisabled: (rows: Volume[]) =>
          rows.length !== 1 || !canSnapshotVolume(rows[0]),
      },
      {
        label: "Delete",
        icon: Trash2,
        variant: "destructive" as const,
        onClick: (rows, trigger) => openAction("delete", rows, trigger),
        isDisabled: (rows: Volume[]) =>
          rows.length === 0 || rows.some((volume) => !canDeleteVolume(volume)),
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
      className="scroll-mt-24"
    >
      <DataTable
        compactLayout={COMPACT_VOLUME_LAYOUT}
        data={data}
        isRefetching={isRefetching}
        refetch={refetch}
        columns={columns}
        resourceName="volume"
        emptyIcon={HardDrive}
        rowActions={rowActions}
        getRowId={(volume) => volume.id}
        onPageRowsChange={setVisibleVolumes}
      />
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
