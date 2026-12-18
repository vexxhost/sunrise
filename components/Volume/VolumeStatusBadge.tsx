import { ResourceStatusBadge } from "@/components/resources/ResourceStatusBadge";
import { isVolumeTransitioning } from "@/lib/openstack/storage-lifecycle";
import { formatVolumeStatus } from "@/lib/openstack/storage-status";
import type { Volume } from "@/types/openstack";

function volumeStatusVariant(status: string) {
  if (status.startsWith("error") || status === "deleting") return "destructive";
  if (status === "available") return "default";
  if (status === "in-use" || status === "reserved") return "secondary";
  return "outline";
}

export function VolumeStatusBadge({ volume }: { volume: Pick<Volume, "status"> }) {
  return (
    <ResourceStatusBadge
      label={formatVolumeStatus(volume.status)}
      variant={volumeStatusVariant(volume.status)}
      inProgress={isVolumeTransitioning(volume)}
    />
  );
}
