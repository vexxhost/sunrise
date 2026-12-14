import type { ColumnDef } from "@tanstack/react-table";
import { ListTree } from "lucide-react";
import type { CompactTableLayout } from "@/components/DataTable/CompactTable";
import { RelatedResourcesTable } from "@/components/DataTable/RelatedResourcesTable";
import { ResourceNameCell } from "@/components/DataTable/ResourceNameCell";
import { ProgressStatusBadge } from "@/components/resources/ProgressStatusBadge";
import { Badge } from "@/components/ui/badge";
import {
  formatOctaviaStatus,
  isOctaviaProvisioning,
  loadBalancerListenerPath,
  octaviaStatusVariant,
} from "@/lib/openstack/octavia";
import type { OctaviaPoolRedirectPolicy } from "@/types/openstack";

const policyName = (policy: OctaviaPoolRedirectPolicy) =>
  policy.name?.trim() || policy.id;

const redirectLayout: CompactTableLayout<OctaviaPoolRedirectPolicy> = {
  primary: { id: "policy", label: "Policy", includeInDetails: true },
  secondary: { id: "position", label: "Position", widthClassName: "w-20" },
  fullWidthDetails: ["listener"],
  getRowLabel: policyName,
};

const wrapStatus = "max-w-full whitespace-normal wrap-anywhere";

export function PoolRedirectsTable({
  loadBalancerId,
  policies,
}: {
  loadBalancerId: string;
  policies: OctaviaPoolRedirectPolicy[];
}) {
  const columns: ColumnDef<OctaviaPoolRedirectPolicy>[] = [
    {
      id: "policy",
      header: "Policy",
      cell: ({ row: { original: policy } }) => {
        const label = policyName(policy);
        const listener = policy.listener;
        if (!listener) {
          return (
            <span
              className="block in-data-[compact-preview=true]:line-clamp-3"
              title={label}
            >
              {label}
            </span>
          );
        }
        const listenerPath = loadBalancerListenerPath(
          loadBalancerId,
          listener.id,
        );
        return (
          <>
            <ResourceNameCell
              href={`${listenerPath}#l7-policy-${encodeURIComponent(policy.id)}`}
              value={label}
            />
            <span className="hidden text-xs text-muted-foreground in-data-[compact-preview=true]:line-clamp-1">
              {listener.name || listener.id}
            </span>
          </>
        );
      },
    },
    {
      id: "listener",
      header: "Listener",
      cell: ({ row: { original: policy } }) =>
        policy.listener ? (
          <ResourceNameCell
            href={`${loadBalancerListenerPath(loadBalancerId, policy.listener.id)}#l7-policies`}
            value={policy.listener.name || policy.listener.id}
          />
        ) : (
          policy.listener_id || "Unavailable"
        ),
    },
    {
      id: "position",
      header: "Position",
      cell: ({ row }) => row.original.position ?? "-",
    },
    {
      id: "state",
      header: "State",
      cell: ({ row: { original: policy } }) =>
        policy.admin_state_up === true
          ? "Enabled"
          : policy.admin_state_up === false
            ? "Disabled"
            : "Unknown",
    },
    {
      id: "provisioning",
      header: "Provisioning",
      cell: ({ row: { original: policy } }) => {
        const label = formatOctaviaStatus(policy.provisioning_status);
        return isOctaviaProvisioning(policy) ? (
          <ProgressStatusBadge className={wrapStatus} label={label} />
        ) : (
          <Badge
            className={wrapStatus}
            variant={octaviaStatusVariant(policy.provisioning_status)}
          >
            {label}
          </Badge>
        );
      },
    },
  ];
  return (
    <RelatedResourcesTable
      columns={columns}
      data={policies.toSorted(
        (a, b) =>
          (a.listener_id || "").localeCompare(b.listener_id || "") ||
          (a.position ?? Infinity) - (b.position ?? Infinity) ||
          a.id.localeCompare(b.id),
      )}
      emptyIcon={ListTree}
      emptyMessage="No L7 policies target this pool."
      layout={redirectLayout}
      resourceName="L7 redirect"
    />
  );
}
