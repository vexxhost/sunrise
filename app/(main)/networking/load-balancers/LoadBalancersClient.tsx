"use client";

import { useCallback, useMemo, useState } from "react";
import { useQueryClient, useSuspenseQuery } from "@tanstack/react-query";
import type { ColumnDef } from "@tanstack/react-table";
import { Pencil, Trash2, Waypoints } from "lucide-react";

import { LoadBalancerCreateAction } from "@/components/LoadBalancer/LoadBalancerCreateAction";
import {
  LoadBalancerMutationDialog,
  type LoadBalancerMutationKind,
} from "@/components/LoadBalancer/LoadBalancerMutationDialog";
import { OctaviaTagList } from "@/components/LoadBalancer/OctaviaTags";
import { DataTable } from "@/components/DataTable";
import type { CompactTableLayout } from "@/components/DataTable/CompactTable";
import { EditActionButton } from "@/components/resources/EditActionButton";
import { ProgressStatusBadge } from "@/components/resources/ProgressStatusBadge";
import { ResourceTagFilter } from "@/components/resources/ResourceTagFilter";
import { ResourceNameCell } from "@/components/DataTable/ResourceNameCell";
import {
  LOAD_BALANCER_LIST_ID,
  resourceDetailHref,
} from "@/lib/resource-detail-paths";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  loadBalancerDetailsQueryOptions,
  loadBalancersQueryOptions,
} from "@/hooks/queries/useLoadBalancers";
import { useDialogFocusReturn } from "@/hooks/useDialogFocusReturn";
import { useFocusOnFragment } from "@/hooks/useFocusOnFragment";
import {
  canDeleteLoadBalancer,
  canUpdateLoadBalancer,
  formatOctaviaStatus,
  isOctaviaProvisioning,
  octaviaStatusVariant,
} from "@/lib/openstack/octavia";
import type { OpenStackFeatureSupport } from "@/lib/openstack/capabilities";
import {
  loadBalancerMatchesTagFilter,
  octaviaTagFilterError,
  octaviaTagFilterShareUrl,
  type OctaviaTagFilter,
  withOctaviaTagFilter,
} from "@/lib/openstack/octavia-tag-filters";
import { formatOctaviaTag } from "@/lib/openstack/octavia-tags";
import type { OctaviaLoadBalancer } from "@/types/openstack";

const TAG_FILTER_VISIBLE_COLUMNS = ["tags"];

const loadBalancerLabel = (loadBalancer: OctaviaLoadBalancer) =>
  loadBalancer.name || "Unnamed load balancer";

const compactLoadBalancerLayout: CompactTableLayout<OctaviaLoadBalancer> = {
  primary: { id: "name", label: "Name", includeInDetails: true },
  secondary: {
    id: "operating_status",
    label: "Operating",
    widthClassName: "w-28",
  },
  getRowLabel: loadBalancerLabel,
  fullWidthDetails: ["vip_address", "tags", "actions"],
};

const statusClassName =
  "text-sm in-data-[layout=compact]:max-w-full in-data-[layout=compact]:whitespace-normal in-data-[layout=compact]:wrap-anywhere in-data-[layout=compact]:text-xs";

function ProvisioningBadge({
  loadBalancer,
}: {
  loadBalancer: OctaviaLoadBalancer;
}) {
  const status = loadBalancer.provisioning_status;
  const label = formatOctaviaStatus(status);
  return isOctaviaProvisioning(loadBalancer) ? (
    <ProgressStatusBadge className={statusClassName} label={label} />
  ) : (
    <Badge className={statusClassName} variant={octaviaStatusVariant(status)}>
      {label}
    </Badge>
  );
}

const baseColumns: ColumnDef<OctaviaLoadBalancer>[] = [
  {
    accessorKey: "name",
    header: "Name",
    cell: ({ row }) => (
      <ResourceNameCell
        href={resourceDetailHref("load-balancer", row.original.id)}
        value={loadBalancerLabel(row.original)}
      />
    ),
    meta: { fieldType: "string", visible: true },
  },
  {
    accessorKey: "id",
    header: "ID",
    meta: {
      fieldType: "string",
      visible: true,
      idResourceKind: "load-balancer",
    },
  },
  {
    accessorKey: "vip_address",
    header: "VIP Address",
    cell: ({ row }) => row.original.vip_address || "-",
    meta: { fieldType: "string", visible: true },
  },
  {
    accessorKey: "operating_status",
    header: "Operating Status",
    cell: ({ row }) => {
      const loadBalancer = row.original;
      const operating = loadBalancer.operating_status;
      const showProvisioning =
        isOctaviaProvisioning(loadBalancer) ||
        loadBalancer.provisioning_status?.toUpperCase() === "ERROR";
      return (
        <div className="flex flex-col items-start gap-1">
          <Badge
            className={statusClassName}
            variant={octaviaStatusVariant(operating)}
          >
            {formatOctaviaStatus(operating)}
          </Badge>
          {showProvisioning && (
            <div className="hidden max-w-full space-y-0.5 in-data-[layout=compact]:block">
              <span className="block text-xs text-muted-foreground">
                Provisioning
              </span>
              <ProvisioningBadge loadBalancer={loadBalancer} />
            </div>
          )}
        </div>
      );
    },
    meta: { fieldType: "string", visible: true },
  },
  {
    accessorKey: "provisioning_status",
    header: "Provisioning Status",
    cell: ({ row }) => <ProvisioningBadge loadBalancer={row.original} />,
    meta: { fieldType: "string", visible: true },
  },
  {
    accessorKey: "availability_zone",
    header: "Availability Zone",
    cell: ({ row }) => row.original.availability_zone || "-",
    meta: { fieldType: "string", visible: true },
  },
  {
    accessorKey: "provider",
    header: "Provider",
    cell: ({ row }) => row.original.provider || "-",
    meta: { fieldType: "string", visible: false },
  },
  {
    accessorKey: "admin_state_up",
    header: "Admin State",
    cell: ({ row }) => (row.original.admin_state_up ? "Up" : "Down"),
    meta: { fieldType: "boolean", visible: false },
  },
  {
    accessorKey: "created_at",
    header: "Age",
    meta: { fieldType: "date", dateDisplay: "age", visible: true },
  },
];

export function LoadBalancersClient({
  availabilityZoneSupport,
  projectId,
  regionId,
  tagFilter,
  tagFilterError,
  tagSupport,
}: {
  availabilityZoneSupport: OpenStackFeatureSupport;
  projectId: string;
  regionId: string;
  tagFilter?: OctaviaTagFilter;
  tagFilterError?: string;
  tagSupport: OpenStackFeatureSupport;
}) {
  const queryClient = useQueryClient();
  const listRef = useFocusOnFragment<HTMLElement>(LOAD_BALANCER_LIST_ID);
  const { triggerRef, onCloseAutoFocus } = useDialogFocusReturn(
    () => listRef.current,
  );
  const query = useMemo(
    () => loadBalancersQueryOptions(regionId, projectId),
    [projectId, regionId],
  );
  const { data, isRefetching, refetch } = useSuspenseQuery({
    ...query,
    refetchInterval: ({ state }) =>
      state.data?.some(isOctaviaProvisioning) ? 5_000 : false,
    refetchOnReconnect: false,
    refetchOnWindowFocus: false,
  });
  const tagFilteringUnavailable =
    tagSupport.status === "unsupported" ||
    data.some(({ tags }) => !Array.isArray(tags));
  const filterError =
    tagFilter && tagFilteringUnavailable
      ? "This cloud did not provide load balancer tags. The tag filter was not applied."
      : tagFilterError;
  const activeTagFilter = tagFilteringUnavailable ? undefined : tagFilter;
  const displayedLoadBalancers = useMemo(
    () =>
      activeTagFilter
        ? data.filter((loadBalancer) =>
            loadBalancerMatchesTagFilter(loadBalancer, activeTagFilter),
          )
        : data,
    [activeTagFilter, data],
  );
  const [action, setAction] = useState<LoadBalancerMutationKind | null>(null);
  const [target, setTarget] = useState<OctaviaLoadBalancer | null>(null);
  const [blocks, setBlocks] = useState<Record<string, string | undefined>>({});
  const actionKey = `${action}:${target?.id}`;
  const openAction = useCallback(
    (
      nextAction: LoadBalancerMutationKind,
      loadBalancers: OctaviaLoadBalancer[],
      trigger: HTMLButtonElement | null,
    ) => {
      triggerRef.current = trigger;
      setTarget(loadBalancers[0] ?? null);
      setAction(nextAction);
    },
    [triggerRef],
  );
  const closeAction = useCallback(() => {
    setAction(null);
    setTarget(null);
  }, []);
  const columns = useMemo<ColumnDef<OctaviaLoadBalancer>[]>(
    () => [
      ...baseColumns,
      ...(tagSupport.status !== "unsupported"
        ? [
            {
              id: "tags",
              accessorFn: (loadBalancer: OctaviaLoadBalancer) =>
                (loadBalancer.tags ?? []).join("\n"),
              header: "Tags",
              cell: ({ row }: { row: { original: OctaviaLoadBalancer } }) => (
                <OctaviaTagList
                  compact
                  filteringUnavailable={tagFilteringUnavailable}
                  tags={row.original.tags}
                />
              ),
              meta: { fieldType: "string" as const, visible: false },
            },
          ]
        : []),
      {
        id: "actions",
        header: "Actions",
        enableHiding: false,
        enableSorting: false,
        cell: ({ row }) => (
          <div className="flex items-center gap-1">
            <EditActionButton
              compact
              aria-haspopup="dialog"
              disabled={!canUpdateLoadBalancer(row.original)}
              label={`Edit ${row.original.name || row.original.id}`}
              onClick={(event) =>
                openAction("edit", [row.original], event.currentTarget)
              }
            />
            <Button
              aria-label={`Delete ${row.original.name || row.original.id}`}
              aria-haspopup="dialog"
              disabled={isOctaviaProvisioning(row.original)}
              onClick={(event) =>
                openAction("delete", [row.original], event.currentTarget)
              }
              size="icon-sm"
              title={`Delete ${row.original.name || row.original.id}`}
              tone="danger"
              variant="ghost"
            >
              <Trash2 className="size-4" />
            </Button>
          </div>
        ),
        meta: { fieldType: "string", visible: true },
      },
    ],
    [openAction, tagFilteringUnavailable, tagSupport.status],
  );
  const rowActions = useMemo(
    () => [
      {
        label: "Edit",
        icon: Pencil,
        onClick: (
          rows: OctaviaLoadBalancer[],
          trigger: HTMLButtonElement | null,
        ) => openAction("edit", rows, trigger),
        isDisabled: (rows: OctaviaLoadBalancer[]) =>
          rows.length !== 1 || !canUpdateLoadBalancer(rows[0]),
      },
      {
        label: "Delete",
        icon: Trash2,
        variant: "destructive" as const,
        onClick: (
          rows: OctaviaLoadBalancer[],
          trigger: HTMLButtonElement | null,
        ) => openAction("delete", rows, trigger),
        isDisabled: (rows: OctaviaLoadBalancer[]) =>
          rows.length !== 1 || !canDeleteLoadBalancer(rows[0]),
      },
    ],
    [openAction],
  );
  const refreshAfterAction = useCallback(
    async (deleted: boolean) => {
      if (deleted) triggerRef.current = null;
      await queryClient.invalidateQueries(
        { queryKey: query.queryKey },
        { throwOnError: !deleted },
      );
      if (target) {
        await queryClient.invalidateQueries({
          queryKey: loadBalancerDetailsQueryOptions(
            regionId,
            projectId,
            target.id,
          ).queryKey,
          refetchType: deleted ? "none" : "active",
        });
      }
    },
    [projectId, query.queryKey, queryClient, regionId, target, triggerRef],
  );

  return (
    <section
      ref={listRef}
      id={LOAD_BALANCER_LIST_ID}
      tabIndex={-1}
      aria-label="Load balancers list"
      className="scroll-mt-24"
    >
      <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
        <p className="max-w-3xl text-sm text-muted-foreground">
          Octavia virtual IPs and their listener, pool, member, and health
          topology.
        </p>
        <LoadBalancerCreateAction
          availabilityZoneSupport={availabilityZoneSupport}
          projectId={projectId}
          regionId={regionId}
          tagSupport={tagSupport}
        />
      </div>
      {filterError ? (
        <p className="mb-3 text-sm text-destructive" role="alert">
          {filterError}
        </p>
      ) : null}
      <DataTable
        additionalFilters={
          <ResourceTagFilter
            filter={activeTagFilter}
            formatTag={formatOctaviaTag}
            initialError={filterError}
            shareUrl={octaviaTagFilterShareUrl}
            unavailable={tagFilteringUnavailable}
            validate={octaviaTagFilterError}
            withFilter={withOctaviaTagFilter}
          />
        }
        columns={columns}
        compactLayout={compactLoadBalancerLayout}
        data={displayedLoadBalancers}
        emptyIcon={Waypoints}
        forceVisibleColumnIds={
          activeTagFilter ? TAG_FILTER_VISIBLE_COLUMNS : undefined
        }
        getRowId={(loadBalancer) => loadBalancer.id}
        isRefetching={isRefetching}
        refetch={refetch}
        resourceName="load balancer"
        rowActions={rowActions}
      />
      {action && target ? (
        <LoadBalancerMutationDialog
          action={action}
          blockReason={blocks[actionKey]}
          key={actionKey}
          loadBalancer={data.find(({ id }) => id === target.id) ?? target}
          onBlockChange={(reason) =>
            setBlocks((current) => ({ ...current, [actionKey]: reason }))
          }
          onCloseAutoFocus={onCloseAutoFocus}
          onComplete={refreshAfterAction}
          onOpenChange={closeAction}
          scope={{ projectId, regionId }}
          tagSupport={tagSupport}
        />
      ) : null}
    </section>
  );
}
