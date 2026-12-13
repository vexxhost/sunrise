import { ProgressStatusBadge } from "@/components/resources/ProgressStatusBadge";
import { Badge } from "@/components/ui/badge";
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
  const label = formatManilaStatus(status) || "Unknown";
  const className = "max-w-full whitespace-normal text-left wrap-anywhere";

  if (inProgress) {
    return <ProgressStatusBadge label={label} className={className} />;
  }
  return (
    <Badge variant={shareStatusVariant(status)} className={className}>
      {label}
    </Badge>
  );
}
