import { ResourceStatusBadge } from "@/components/resources/ResourceStatusBadge";
import {
  formatManilaStatus,
  shareStatusVariant,
} from "@/lib/openstack/manila-lifecycle";

export function ShareStatusBadge({
  status,
  inProgress = false,
}: {
  status: string;
  inProgress?: boolean;
}) {
  return (
    <ResourceStatusBadge
      label={formatManilaStatus(status) || "Unknown"}
      inProgress={inProgress}
      variant={shareStatusVariant(status)}
    />
  );
}
