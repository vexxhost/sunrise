"use client";

import { useMemo, type MouseEventHandler, type ReactNode } from "react";
import type { ColumnDef } from "@tanstack/react-table";
import { Network, Trash2, UserPlus, Users, Waypoints } from "lucide-react";
import type { CompactTableLayout } from "@/components/DataTable/CompactTable";
import { RelatedResourcesTable } from "@/components/DataTable/RelatedResourcesTable";
import { ResourceNameCell } from "@/components/DataTable/ResourceNameCell";
import { EditActionButton } from "@/components/resources/EditActionButton";
import { ProgressStatusBadge } from "@/components/resources/ProgressStatusBadge";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  canChangeOctaviaListener,
  formatOctaviaStatus,
  isOctaviaProvisioning,
  loadBalancerListenerPath,
  loadBalancerPoolPath,
  octaviaStatusVariant,
} from "@/lib/openstack/octavia";
import {
  canChangeOctaviaPoolMembers,
  describePoolPersistence,
  formatOctaviaMemberRole,
  formatPoolAlgorithm,
} from "@/lib/openstack/octavia-pool-settings";
import type {
  OctaviaListener,
  OctaviaMember,
  OctaviaPool,
} from "@/types/openstack";
import type { ListenerDialogAction } from "./ListenerMutationDialog";
import { MemberEndpoint } from "./MemberEndpoint";
import type { MemberDialogAction } from "./MemberMutationDialog";
import type { PoolDialogAction } from "./PoolMutationDialog";

type NamedResource = { id: string; name?: string | null };
type TopologyStatus = {
  operating_status: string;
  provisioning_status: string;
};

function topologyName(resource: NamedResource) {
  return resource.name?.trim() || resource.id;
}

function topologyLayout<T extends NamedResource>(
  label: string,
  fullWidthDetails: string[],
): CompactTableLayout<T> {
  return {
    primary: { id: "name", label, includeInDetails: true },
    secondary: {
      id: "operating_status",
      label: "Operating",
      widthClassName: "w-24",
    },
    getRowLabel: topologyName,
    fullWidthDetails,
  };
}

const listenerLayout = topologyLayout<OctaviaListener>("Name", [
  "default_pool",
  "actions",
]);
const poolLayout = topologyLayout<OctaviaPool>("Pool", [
  "listeners",
  "actions",
]);
const memberLayout = topologyLayout<OctaviaMember>("Member", [
  "pool",
  "address",
  "actions",
]);
const poolMemberLayout: CompactTableLayout<OctaviaMember> = {
  ...memberLayout,
  getRowAnchor: (member) => `member-${member.id}`,
};

function TopologyName({
  resource,
  href,
}: {
  resource: NamedResource;
  href?: string;
}) {
  const label = topologyName(resource);
  return (
    <>
      {href ? (
        <ResourceNameCell href={href} value={label} />
      ) : (
        <span
          className="block in-data-[compact-preview=true]:line-clamp-3"
          title={label}
        >
          {label}
        </span>
      )}
      {label !== resource.id && (
        <span className="block font-mono text-xs text-muted-foreground in-data-[compact-preview=true]:hidden">
          {resource.id}
        </span>
      )}
    </>
  );
}

const wrapStatus = "max-w-full whitespace-normal wrap-anywhere";

function TopologyBadge({ status }: { status: string }) {
  return (
    <Badge variant={octaviaStatusVariant(status)} className={wrapStatus}>
      {formatOctaviaStatus(status)}
    </Badge>
  );
}

function statusColumns<T extends TopologyStatus>(): ColumnDef<T>[] {
  return [
    {
      id: "operating_status",
      header: "Operating",
      cell: ({ row }) => (
        <TopologyBadge status={row.original.operating_status} />
      ),
    },
    {
      id: "provisioning_status",
      header: "Provisioning",
      cell: ({ row }) =>
        isOctaviaProvisioning(row.original) ? (
          <ProgressStatusBadge
            className={wrapStatus}
            label={formatOctaviaStatus(row.original.provisioning_status)}
          />
        ) : (
          <TopologyBadge status={row.original.provisioning_status} />
        ),
    },
  ];
}

function ActionButtons({ children }: { children: ReactNode }) {
  return <div className="flex flex-wrap gap-1">{children}</div>;
}

function RemoveButton({
  label,
  disabled,
  onClick,
  opensDialog,
  focusKey,
}: {
  label: string;
  disabled: boolean;
  onClick: MouseEventHandler<HTMLButtonElement>;
  opensDialog?: boolean;
  focusKey?: string;
}) {
  return (
    <Button
      type="button"
      size="icon-sm"
      variant="ghost"
      tone="danger"
      aria-label={label}
      aria-haspopup={opensDialog ? "dialog" : undefined}
      data-dialog-focus-key={focusKey}
      title={label}
      disabled={disabled}
      onClick={onClick}
    >
      <Trash2 className="size-4" />
    </Button>
  );
}

export function ListenerTopologyTable({
  listeners,
  poolById,
  loadBalancerId,
  busy,
  onAction,
}: {
  listeners: OctaviaListener[];
  poolById: ReadonlyMap<string, OctaviaPool>;
  loadBalancerId: string;
  busy: boolean;
  onAction: (action: ListenerDialogAction, trigger: HTMLButtonElement) => void;
}) {
  const columns = useMemo<ColumnDef<OctaviaListener>[]>(
    () => [
      {
        id: "name",
        header: "Name",
        cell: ({ row: { original: listener } }) => (
          <TopologyName
            resource={listener}
            href={loadBalancerListenerPath(loadBalancerId, listener.id)}
          />
        ),
      },
      { accessorKey: "protocol", header: "Protocol" },
      { accessorKey: "protocol_port", header: "Port" },
      {
        id: "default_pool",
        header: "Default pool",
        cell: ({ row }) => {
          const id = row.original.default_pool_id;
          if (!id) return "-";
          const pool = poolById.get(id);
          return pool ? (
            <ResourceNameCell
              href={loadBalancerPoolPath(loadBalancerId, id)}
              value={topologyName(pool)}
            />
          ) : (
            id
          );
        },
      },
      ...statusColumns<OctaviaListener>(),
      {
        id: "actions",
        header: "Actions",
        cell: ({ row: { original: listener } }) => {
          const disabled = busy || !canChangeOctaviaListener(listener);
          const name = topologyName(listener);
          return (
            <ActionButtons>
              <EditActionButton
                type="button"
                compact
                aria-haspopup="dialog"
                label={`Edit listener ${name}`}
                disabled={disabled}
                onClick={(event) =>
                  onAction({ action: "edit", listener }, event.currentTarget)
                }
              />
              <RemoveButton
                label={`Delete listener ${name}`}
                opensDialog
                disabled={disabled}
                onClick={(event) =>
                  onAction({ action: "delete", listener }, event.currentTarget)
                }
              />
            </ActionButtons>
          );
        },
      },
    ],
    [busy, loadBalancerId, onAction, poolById],
  );
  return (
    <RelatedResourcesTable
      data={listeners}
      emptyIcon={Network}
      emptyMessage="No listeners are configured."
      layout={listenerLayout}
      resourceName="listener"
      columns={columns}
    />
  );
}

export function PoolTopologyTable({
  pools,
  listeners,
  members,
  loadBalancerId,
  busy,
  supportsChanges,
  onPoolAction,
  onMemberAction,
}: {
  pools: OctaviaPool[];
  listeners: OctaviaListener[];
  members: OctaviaMember[];
  loadBalancerId: string;
  busy: boolean;
  supportsChanges: boolean;
  onPoolAction: (action: PoolDialogAction, trigger: HTMLButtonElement) => void;
  onMemberAction: (
    action: MemberDialogAction,
    trigger: HTMLButtonElement,
  ) => void;
}) {
  const columns = useMemo<ColumnDef<OctaviaPool>[]>(() => {
    const listenerById = new Map(
      listeners.map((listener) => [listener.id, listener]),
    );
    const memberCount = new Map<string, number>();
    for (const { pool_id: id } of members) {
      memberCount.set(id, (memberCount.get(id) ?? 0) + 1);
    }
    const columns: ColumnDef<OctaviaPool>[] = [
      {
        id: "name",
        header: "Pool",
        cell: ({ row: { original: pool } }) => (
          <TopologyName
            resource={pool}
            href={loadBalancerPoolPath(loadBalancerId, pool.id)}
          />
        ),
      },
      { accessorKey: "protocol", header: "Protocol" },
      {
        id: "algorithm",
        header: "Algorithm",
        cell: ({ row }) => formatPoolAlgorithm(row.original.lb_algorithm),
      },
      {
        id: "persistence",
        header: "Session persistence",
        cell: ({ row }) =>
          describePoolPersistence(row.original.session_persistence),
      },
      {
        id: "listeners",
        header: "Listener",
        cell: ({ row: { original: pool } }) =>
          pool.listeners?.length ? (
            <div className="space-y-1">
              {pool.listeners.map(({ id }) => {
                const listener = listenerById.get(id);
                return listener ? (
                  <ResourceNameCell
                    key={id}
                    href={loadBalancerListenerPath(loadBalancerId, id)}
                    value={topologyName(listener)}
                  />
                ) : (
                  <span key={id} className="block">
                    {id}
                  </span>
                );
              })}
            </div>
          ) : (
            "-"
          ),
      },
      {
        id: "members",
        header: "Members",
        cell: ({ row }) => memberCount.get(row.original.id) ?? 0,
      },
      ...statusColumns<OctaviaPool>(),
    ];
    if (supportsChanges) {
      columns.push({
        id: "actions",
        header: "Actions",
        cell: ({ row: { original: pool } }) => {
          const disabled = busy || !canChangeOctaviaListener(pool);
          const name = topologyName(pool);
          return (
            <ActionButtons>
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                aria-label={`Add member to ${name}`}
                aria-haspopup="dialog"
                data-dialog-focus-key={`octavia-add-member:${pool.id}`}
                title="Add pool member"
                disabled={busy || !canChangeOctaviaPoolMembers(pool)}
                onClick={(event) =>
                  onMemberAction(
                    { action: "create", pool },
                    event.currentTarget,
                  )
                }
              >
                <UserPlus className="size-4" />
              </Button>
              <EditActionButton
                type="button"
                compact
                label={`Edit pool ${name}`}
                aria-haspopup="dialog"
                disabled={disabled}
                onClick={(event) =>
                  onPoolAction({ action: "edit", pool }, event.currentTarget)
                }
              />
              <RemoveButton
                label={`Delete pool ${name}`}
                opensDialog
                disabled={disabled}
                onClick={(event) =>
                  onPoolAction({ action: "delete", pool }, event.currentTarget)
                }
              />
            </ActionButtons>
          );
        },
      });
    }
    return columns;
  }, [
    busy,
    listeners,
    loadBalancerId,
    members,
    onMemberAction,
    onPoolAction,
    supportsChanges,
  ]);
  return (
    <RelatedResourcesTable
      columns={columns}
      data={pools}
      emptyIcon={Waypoints}
      emptyMessage="No pools are configured."
      layout={poolLayout}
      resourceName="pool"
    />
  );
}

export function MemberTopologyTable({
  members,
  scope,
  loadBalancerId,
  busy,
  supportsChanges,
  onAction,
}: {
  members: OctaviaMember[];
  scope:
    | {
        pool: OctaviaPool;
        backupMembersSupported: boolean;
        focusedMemberId?: string;
      }
    | {
        poolById: ReadonlyMap<string, OctaviaPool>;
        backupPoolIds: ReadonlySet<string>;
      };
  loadBalancerId: string;
  busy: boolean;
  supportsChanges: boolean;
  onAction: (action: MemberDialogAction, trigger: HTMLButtonElement) => void;
}) {
  const poolScoped = "pool" in scope;
  const hasBackupColumn = poolScoped
    ? scope.backupMembersSupported
    : scope.backupPoolIds.size > 0;
  const columns = useMemo<ColumnDef<OctaviaMember>[]>(() => {
    const columns: ColumnDef<OctaviaMember>[] = [
      {
        id: "name",
        header: "Member",
        cell: ({ row }) => <TopologyName resource={row.original} />,
      },
      ...(!poolScoped
        ? [
            {
              id: "pool",
              header: "Pool",
              cell: ({ row }) => {
                const id = row.original.pool_id;
                const pool = scope.poolById.get(id);
                return pool ? (
                  <ResourceNameCell
                    href={loadBalancerPoolPath(loadBalancerId, id)}
                    value={topologyName(pool)}
                  />
                ) : (
                  id
                );
              },
            } satisfies ColumnDef<OctaviaMember>,
          ]
        : []),
      {
        id: "address",
        header: "Address",
        cell: ({ row }) => <MemberEndpoint member={row.original} />,
      },
      {
        id: "weight",
        header: "Weight",
        cell: ({ row }) => row.original.weight ?? "-",
      },
      ...(hasBackupColumn
        ? [
            {
              id: "role",
              header: "Role",
              cell: ({ row }) =>
                formatOctaviaMemberRole(
                  poolScoped || scope.backupPoolIds.has(row.original.pool_id)
                    ? row.original.backup
                    : undefined,
                ),
            } satisfies ColumnDef<OctaviaMember>,
          ]
        : []),
      {
        id: "admin_state",
        header: "Admin state",
        cell: ({ row }) => (row.original.admin_state_up ? "Up" : "Down"),
      },
      ...statusColumns<OctaviaMember>(),
    ];
    if (supportsChanges) {
      columns.push({
        id: "actions",
        header: "Actions",
        cell: ({ row: { original: member } }) => {
          const pool = poolScoped
            ? scope.pool
            : scope.poolById.get(member.pool_id);
          const disabled =
            busy ||
            !pool ||
            !canChangeOctaviaPoolMembers(pool) ||
            !canChangeOctaviaListener(member);
          const name = topologyName(member);
          return (
            <ActionButtons>
              <EditActionButton
                type="button"
                compact
                label={`Edit member ${name}`}
                aria-haspopup="dialog"
              data-dialog-focus-key={`octavia-edit-member:${member.id}`}
                disabled={disabled}
                onClick={(event) =>
                  pool &&
                  onAction(
                    { action: "edit", member, pool },
                    event.currentTarget,
                  )
                }
              />
              <RemoveButton
                label={`Remove member ${name}`}
                opensDialog
              focusKey={`octavia-delete-member:${member.id}`}
                disabled={disabled}
                onClick={(event) =>
                  pool &&
                  onAction(
                    { action: "delete", member, pool },
                    event.currentTarget,
                  )
                }
              />
            </ActionButtons>
          );
        },
      });
    }
    return columns;
  }, [
    busy,
    hasBackupColumn,
    loadBalancerId,
    onAction,
    poolScoped,
    scope,
    supportsChanges,
  ]);
  return (
    <RelatedResourcesTable
      columns={columns}
      data={members}
      emptyIcon={Users}
      emptyMessage="No pool members are configured."
      layout={
        poolScoped
          ? { ...poolMemberLayout, defaultExpandedRowId: scope.focusedMemberId }
          : memberLayout
      }
      resourceName="pool member"
    />
  );
}
