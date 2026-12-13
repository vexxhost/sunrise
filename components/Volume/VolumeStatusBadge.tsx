import { ProgressStatusBadge } from "@/components/resources/ProgressStatusBadge";
import { Badge } from "@/components/ui/badge";
import { isVolumeTransitioning } from "@/lib/openstack/storage-lifecycle";
import { formatVolumeStatus } from "@/lib/openstack/storage-status";
import type { Volume } from "@/types/openstack";

function volumeStatusVariant(status: string) {
  if (status.startsWith("error") || status === "deleting") return "destructive";
  if (status === "available") return "default";
  if (status === "in-use" || status === "reserved") return "secondary";
  return "outline";
}

export function VolumeStatusBadge({ volume }: { volume: Volume }) {
  const label = formatVolumeStatus(volume.status);
  const className = "max-w-full whitespace-normal text-left wrap-anywhere";

  if (isVolumeTransitioning(volume)) {
    return <ProgressStatusBadge label={label} className={className} />;
  }
  return (
    <Badge className={className} variant={volumeStatusVariant(volume.status)}>
      {label}
    </Badge>
  );
}
