import { ResourceStatusBadge } from "@/components/resources/ResourceStatusBadge";
import { isSnapshotTransitioning } from "@/lib/openstack/storage-lifecycle";
import { formatSnapshotStatus } from "@/lib/openstack/storage-status";
import type { Snapshot } from "@/types/openstack";

export function SnapshotStatusBadge({ snapshot }: { snapshot: Pick<Snapshot, "status"> }) {
  const status = snapshot.status.toLowerCase();
  const isError = status === "error" || status.startsWith("error_");
  return (
    <ResourceStatusBadge
      label={formatSnapshotStatus(status)}
      inProgress={isSnapshotTransitioning(snapshot)}
      variant={
        isError
          ? "destructive"
          : status === "available"
            ? "secondary"
            : "outline"
      }
    />
  );
}
