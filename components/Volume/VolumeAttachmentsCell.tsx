import { ResourceLink } from "@/components/resources/ResourceLink";
import { volumeAttachmentsHref } from "@/lib/resource-detail-paths";
import {
  instanceVolumeAttachmentHref,
  type InstanceLinkScope,
} from "@/lib/openstack/nova-instance-navigation";
import type { Volume } from "@/types/openstack";

export function VolumeAttachmentsCell({ volume, scope }: {
  volume: Pick<Volume, "id"> & {
    attachments: Pick<Volume["attachments"][number], "attachment_id" | "server_id" | "device">[];
  };
  scope?: InstanceLinkScope;
}) {
  const attachments = volume.attachments ?? [];
  if (!attachments.length) {
    return <span className="text-muted-foreground">None reported</span>;
  }

  return (
    <>
      <ResourceLink
        href={volumeAttachmentsHref(volume.id, scope)}
        prefetch={false}
        className="tabular-nums in-data-[layout=compact]:hidden"
      >
        {attachments.length}
        <span className="sr-only">
          {attachments.length === 1
            ? " reported attachment"
            : " reported attachments"}
        </span>
      </ResourceLink>
      <ul className="hidden space-y-1.5 in-data-[layout=compact]:block">
        {attachments.map((attachment, index) => (
          <li
            key={attachment.attachment_id || index}
            className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5 text-xs"
          >
            {attachment.server_id ? (
              <ResourceLink
                href={instanceVolumeAttachmentHref(attachment.server_id, volume.id, scope)}
                prefetch={false}
                className="min-w-0 wrap-anywhere font-mono"
              >
                {attachment.server_id}
              </ResourceLink>
            ) : (
              <span className="text-muted-foreground">
                Instance not reported
              </span>
            )}
            {attachment.device && (
              <span className="min-w-0 wrap-anywhere font-mono text-muted-foreground">
                {attachment.device}
              </span>
            )}
          </li>
        ))}
      </ul>
    </>
  );
}
