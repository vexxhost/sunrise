import type { ColumnDef } from "@tanstack/react-table";
import { Activity, Plus, Trash2 } from "lucide-react";
import type { CompactTableLayout } from "@/components/DataTable/CompactTable";
import { RelatedResourcesTable } from "@/components/DataTable/RelatedResourcesTable";
import { ResourceNameCell } from "@/components/DataTable/ResourceNameCell";
import type { HealthMonitorDialogAction } from "@/components/LoadBalancer/HealthMonitorMutationDialog";
import { EditActionButton } from "@/components/resources/EditActionButton";
import { ProgressStatusBadge } from "@/components/resources/ProgressStatusBadge";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  formatOctaviaStatus,
  isOctaviaProvisioning,
  loadBalancerPoolPath,
  octaviaStatusVariant,
} from "@/lib/openstack/octavia";
import {
  canChangeHealthMonitor,
  healthMonitorTypeForPool,
  readHealthMonitorSettings,
} from "@/lib/openstack/octavia-health-monitor-settings";
import type { OctaviaHealthMonitor, OctaviaPool } from "@/types/openstack";

type MonitorRow = {
  id: string;
  pool: OctaviaPool;
  monitor?: OctaviaHealthMonitor;
};

const poolLabel = ({ pool }: MonitorRow) => pool.name?.trim() || pool.id;
const monitorLayout: CompactTableLayout<MonitorRow> = {
  primary: { id: "pool", label: "Pool", includeInDetails: true },
  secondary: { id: "operating", label: "Status", widthClassName: "w-28" },
  getRowLabel: poolLabel,
  fullWidthDetails: ["monitor", "check", "actions"],
};

function MonitorCheck({ monitor }: { monitor: OctaviaHealthMonitor }) {
  const http = monitor.type === "HTTP" || monitor.type === "HTTPS";
  return (
    <>
      {monitor.type}
      {http && monitor.url_path ? (
        <div className="text-muted-foreground">
          <span className="font-mono">
            {monitor.http_method} {monitor.url_path}
            {typeof monitor.http_version === "number"
              ? ` HTTP/${monitor.http_version.toFixed(1)}`
              : null}
          </span>
          {monitor.domain_name ? <div>Host: {monitor.domain_name}</div> : null}
          {monitor.expected_codes ? <div>{monitor.expected_codes}</div> : null}
        </div>
      ) : null}
    </>
  );
}

const statusClassName = "max-w-full whitespace-normal wrap-anywhere";

function MonitorActions({
  row,
  busy,
  onAction,
}: {
  row: MonitorRow;
  busy: boolean;
  onAction: (target: HealthMonitorDialogAction) => void;
}) {
  const { pool, monitor } = row;
  const type = healthMonitorTypeForPool(pool);
  if (!monitor) {
    return type && pool.healthmonitor_id == null ? (
      <Button
        type="button"
        variant="ghost"
        size="icon-sm"
        aria-label={`Add health monitor to ${poolLabel(row)}`}
        title="Add health monitor"
        disabled={busy || !canChangeHealthMonitor(pool)}
        onClick={() => onAction({ action: "create", pool, type })}
      >
        <Plus className="size-4" />
      </Button>
    ) : null;
  }
  if (monitor.type !== type) return null;
  const source = readHealthMonitorSettings(monitor);
  const name = monitor.name || monitor.id;
  return (
    <div className="flex flex-wrap gap-1">
      <EditActionButton
        type="button"
        compact
        label={`Edit health monitor ${name}`}
        disabled={busy || !source || !canChangeHealthMonitor(pool, monitor)}
        onClick={() =>
          source && onAction({ action: "edit", monitor, pool, source })
        }
      />
      <Button
        type="button"
        variant="ghost"
        tone="danger"
        size="icon-sm"
        aria-label={`Delete health monitor ${name}`}
        title="Delete health monitor"
        disabled={busy || !canChangeHealthMonitor(pool, monitor, true)}
        onClick={() => onAction({ action: "delete", monitor, pool })}
      >
        <Trash2 className="size-4" />
      </Button>
    </div>
  );
}

export function HealthMonitorTable({
  loadBalancerId,
  pools,
  monitors,
  supportsChanges,
  busy,
  onAction,
}: {
  loadBalancerId: string;
  pools: OctaviaPool[];
  monitors: OctaviaHealthMonitor[];
  supportsChanges: boolean;
  busy: boolean;
  onAction: (target: HealthMonitorDialogAction) => void;
}) {
  const byId = new Map(monitors.map((monitor) => [monitor.id, monitor]));
  const rows = pools.map((pool) => ({
    id: pool.id,
    pool,
    monitor: pool.healthmonitor_id
      ? byId.get(pool.healthmonitor_id)
      : undefined,
  }));
  const columns: ColumnDef<MonitorRow>[] = [
    {
      id: "pool",
      header: "Pool",
      cell: ({ row }) => (
        <ResourceNameCell
          href={loadBalancerPoolPath(loadBalancerId, row.original.id)}
          value={poolLabel(row.original)}
        />
      ),
    },
    {
      id: "monitor",
      header: "Monitor",
      cell: ({
        row: {
          original: { monitor },
        },
      }) => monitor?.name || monitor?.id || "-",
    },
    {
      id: "check",
      header: "Check",
      cell: ({
        row: {
          original: { monitor },
        },
      }) => (monitor ? <MonitorCheck monitor={monitor} /> : "-"),
    },
    {
      id: "timing",
      header: "Interval / Timeout",
      cell: ({
        row: {
          original: { monitor },
        },
      }) => (monitor ? `${monitor.delay}s / ${monitor.timeout}s` : "-"),
    },
    {
      id: "retries",
      header: "Success / Failure",
      cell: ({
        row: {
          original: { monitor },
        },
      }) =>
        monitor
          ? `${monitor.max_retries} / ${monitor.max_retries_down ?? "-"}`
          : "-",
    },
    {
      id: "admin_state",
      header: "Admin state",
      cell: ({
        row: {
          original: { monitor },
        },
      }) => (monitor ? (monitor.admin_state_up ? "Up" : "Down") : "-"),
    },
    {
      id: "operating",
      header: "Operating",
      cell: ({
        row: {
          original: { pool, monitor },
        },
      }) =>
        monitor ? (
          <Badge
            className={statusClassName}
            variant={octaviaStatusVariant(monitor.operating_status)}
          >
            {formatOctaviaStatus(monitor.operating_status)}
          </Badge>
        ) : (
          <span className="text-xs text-muted-foreground">
            {pool.healthmonitor_id ? "Unavailable" : "Not configured"}
          </span>
        ),
    },
    {
      id: "provisioning",
      header: "Provisioning",
      cell: ({
        row: {
          original: { monitor },
        },
      }) => {
        if (!monitor) return "-";
        const status = monitor.provisioning_status;
        const label = formatOctaviaStatus(status);
        return isOctaviaProvisioning(monitor) ? (
          <ProgressStatusBadge className={statusClassName} label={label} />
        ) : (
          <Badge
            className={statusClassName}
            variant={octaviaStatusVariant(status)}
          >
            {label}
          </Badge>
        );
      },
    },
  ];
  if (supportsChanges) {
    columns.push({
      id: "actions",
      header: "Actions",
      cell: ({ row }) => (
        <MonitorActions row={row.original} busy={busy} onAction={onAction} />
      ),
    });
  }
  return (
    <div className="space-y-3">
      <div className="flex items-center gap-2">
        <Activity className="size-4 text-muted-foreground" />
        <h2 className="text-sm font-semibold">Health monitors</h2>
        <Badge variant="outline">{monitors.length}</Badge>
      </div>
      <RelatedResourcesTable
        columns={columns}
        data={rows}
        emptyIcon={Activity}
        emptyMessage="No pools are configured."
        layout={monitorLayout}
        resourceName="health monitor"
      />
    </div>
  );
}
