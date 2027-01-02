import { ResourceLinkUnavailable } from "@/components/resources/ResourceLinkUnavailable";
import { volumeListHref } from "@/lib/resource-detail-paths";

export function VolumeLinkUnavailable({
  message = "This volume is not available in the active project.",
}: {
  message?: string;
}) {
  return (
    <ResourceLinkUnavailable
      title="Volume unavailable"
      message={message}
      backHref={volumeListHref()}
      backLabel="Back to volumes"
    />
  );
}
