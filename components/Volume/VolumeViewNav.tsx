import { ResourceViewNav } from "@/components/resources/ResourceViewNav";
import {
  cinderMessageListHref,
  volumeTransfersHref,
} from "@/lib/resource-detail-paths";

const views = [
  { view: "volumes", label: "Volumes", href: "/compute/volumes" },
  { view: "transfers", label: "Transfers", href: volumeTransfersHref() },
  { view: "messages", label: "Messages", href: cinderMessageListHref() },
] as const;

export function VolumeViewNav({
  current,
}: {
  current: (typeof views)[number]["view"];
}) {
  return (
    <ResourceViewNav
      label="Volume views"
      current={current}
      views={views}
      prefetch={false}
    />
  );
}
