import { ProgressStatusBadge } from "@/components/resources/ProgressStatusBadge";
import { Badge } from "@/components/ui/badge";
import { isSnapshotTransitioning } from "@/lib/openstack/storage-lifecycle";
import { formatSnapshotStatus } from "@/lib/openstack/storage-status";
import type { Snapshot } from "@/types/openstack";

export function SnapshotStatusBadge({ snapshot }: { snapshot: Pick<Snapshot, "status"> }) {
  const label = formatSnapshotStatus(snapshot.status);
  const className = "max-w-full whitespace-normal text-left wrap-anywhere";

  if (isSnapshotTransitioning(snapshot)) {
    return <ProgressStatusBadge label={label} className={className} />;
  }
  const status = snapshot.status.toLowerCase();
  const isError = status === "error" || status.startsWith("error_");
  return (
    <Badge
      className={className}
      variant={
        isError
          ? "destructive"
          : status === "available"
            ? "secondary"
            : "outline"
      }
    >
      {label}
    </Badge>
  );
}
