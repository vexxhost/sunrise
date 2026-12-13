import { ResourceLink } from "@/components/resources/ResourceLink";
import { resourceDetailHref } from "@/lib/resource-detail-paths";

export function SnapshotSourceVolumeLink({
  volumeId,
}: {
  volumeId?: string | null;
}) {
  if (!volumeId)
    return <span className="text-muted-foreground">Not reported</span>;

  return (
    <ResourceLink
      href={resourceDetailHref("volume", volumeId)}
      prefetch={false}
      className="wrap-anywhere font-mono text-xs"
    >
      {volumeId}
    </ResourceLink>
  );
}
