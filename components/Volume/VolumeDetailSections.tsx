import { Server } from "lucide-react";
import type { ReactNode } from "react";
import {
  ResourceDetailFact,
  ResourceDetailSummary,
  ResourceDiagnostics,
  ResourceDiagnosticSection,
} from "@/components/resources/ResourceDetailSections";
import { ResourceLink } from "@/components/resources/ResourceLink";
import { formatUtcTimestamp } from "@/lib/openstack/time";
import {
  resourceDetailHref,
  VOLUME_ATTACHMENTS_HEADING_ID,
  volumeBackupsHref,
  volumeTransfersHref,
} from "@/lib/resource-detail-paths";
import { useFocusOnFragment } from "@/hooks/useFocusOnFragment";
import {
  instanceVolumeAttachmentHref,
  type InstanceLinkScope,
} from "@/lib/openstack/nova-instance-navigation";
import type { Volume } from "@/types/openstack";
import { statuses as volumeStatusDescriptions } from "@/types/openstack/cinder";
import { CinderStatusWithMessages } from "./CinderStatusWithMessages";
import { VolumeStatusBadge } from "./VolumeStatusBadge";

function formatBooleanLike(value: unknown) {
  if (value === null || value === undefined || value === "") return "-";
  const normalized = String(value).trim().toLowerCase();
  if (["true", "yes", "1"].includes(normalized)) return "Yes";
  if (["false", "no", "0"].includes(normalized)) return "No";
  return String(value);
}

export function VolumeSummary({
  volume,
  bootableAction,
  typeAction,
  showBackups,
  showMessages,
  showTransfers,
}: {
  volume: Volume;
  bootableAction?: ReactNode;
  typeAction?: ReactNode;
  showBackups?: boolean;
  showMessages?: boolean;
  showTransfers?: boolean;
}) {
  const description = volumeStatusDescriptions[volume.status];
  return (
    <ResourceDetailSummary>
      <dl className="grid grid-cols-2 gap-4 sm:grid-cols-4">
        <ResourceDetailFact label="Status">
          <CinderStatusWithMessages resourceId={showMessages ? volume.id : undefined}>
            <VolumeStatusBadge volume={volume} />
          </CinderStatusWithMessages>
        </ResourceDetailFact>
        <ResourceDetailFact label="Size">
          <span className="font-semibold tabular-nums">{volume.size} GiB</span>
        </ResourceDetailFact>
        <ResourceDetailFact label="Type">
          <span className="-my-1 inline-flex min-h-8 max-w-full items-center gap-1">
            <span className="min-w-0 wrap-anywhere">{volume.volume_type || "-"}</span>
            {typeAction}
          </span>
        </ResourceDetailFact>
        <ResourceDetailFact label="Availability zone">
          {volume.availability_zone}
        </ResourceDetailFact>
      </dl>
      {description && (
        <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1 text-sm">
          <p className="text-muted-foreground">{description}</p>
          {showTransfers ? (
            <ResourceLink href={volumeTransfersHref()}>View transfers</ResourceLink>
          ) : null}
        </div>
      )}
      <dl className="flex flex-wrap gap-x-8 gap-y-3">
        <ResourceDetailFact label="Bootable">
          <span className="-my-1 inline-flex min-h-8 items-center gap-1">
            {formatBooleanLike(volume.bootable)}
            {bootableAction}
          </span>
        </ResourceDetailFact>
        <ResourceDetailFact label="Encrypted">
          {formatBooleanLike(volume.encrypted)}
        </ResourceDetailFact>
        <ResourceDetailFact label="Multiattach">
          {formatBooleanLike(volume.multiattach)}
        </ResourceDetailFact>
        {showBackups ? (
          <ResourceDetailFact label="Backups">
            <ResourceLink href={volumeBackupsHref(volume.id)}>
              View backups
            </ResourceLink>
          </ResourceDetailFact>
        ) : null}
      </dl>
    </ResourceDetailSummary>
  );
}

export function VolumeRelatedResources({
  volume,
  scope,
  selectedInstanceId,
}: {
  volume: Volume;
  scope?: InstanceLinkScope;
  selectedInstanceId?: string;
}) {
  const attachmentsHeading =
    useFocusOnFragment<HTMLHeadingElement>(VOLUME_ATTACHMENTS_HEADING_ID);
  const image = volume.volume_image_metadata;
  const sources = [
    { label: "Snapshot", kind: "instance-snapshot", id: volume.snapshot_id },
    { label: "Source volume", kind: "volume", id: volume.source_volid },
    {
      label: "Image",
      kind: "image",
      id: image?.image_id,
      name: image?.image_name,
    },
  ] as const;
  const hasSource = sources.some(({ id }) => Boolean(id));
  const selectedAttachment = selectedInstanceId
    ? volume.attachments.find(({ server_id }) => server_id?.toLowerCase() === selectedInstanceId)
    : undefined;
  const attachments = selectedAttachment
    ? [selectedAttachment, ...volume.attachments.filter((entry) => entry !== selectedAttachment)]
    : volume.attachments;

  return (
    <div className="grid min-w-0 items-start gap-6 lg:grid-cols-2">
      <section
        aria-labelledby={VOLUME_ATTACHMENTS_HEADING_ID}
        className="min-w-0 space-y-3"
      >
        <h2
          ref={attachmentsHeading}
          id={VOLUME_ATTACHMENTS_HEADING_ID}
          tabIndex={-1}
          className="scroll-mt-24 text-sm font-semibold"
        >
          Attachments
        </h2>
        {selectedInstanceId && !selectedAttachment ? (
          <p className="text-sm text-muted-foreground">
            This instance is no longer listed among the volume&apos;s attachments.
          </p>
        ) : null}
        {attachments.length > 0 ? (
          <ul className="divide-y border-y">
            {attachments.map((attachment, index) => (
              <li
                key={attachment.attachment_id || index}
                className="flex items-start gap-3 px-1 py-3"
              >
                <Server
                  aria-hidden="true"
                  className="mt-1 size-4 shrink-0 text-muted-foreground"
                />
                <dl className="grid min-w-0 flex-1 grid-cols-2 gap-3">
                  <div className="col-span-2 min-w-0">
                    <dt className="text-xs font-medium text-muted-foreground">
                      {attachment === selectedAttachment ? "Selected instance" : "Instance"}
                    </dt>
                    <dd className="mt-1 text-sm wrap-anywhere">
                      {attachment.server_id ? (
                        <ResourceLink
                          href={instanceVolumeAttachmentHref(
                            attachment.server_id,
                            volume.id,
                            scope,
                          )}
                          prefetch={false}
                          className="font-mono text-xs"
                        >
                          {attachment.server_id}
                        </ResourceLink>
                      ) : (
                        "Not reported"
                      )}
                    </dd>
                  </div>
                  <ResourceDetailFact label="Device">
                    <span className="font-mono text-xs">
                      {attachment.device || "-"}
                    </span>
                  </ResourceDetailFact>
                  <ResourceDetailFact label="Attached">
                    {attachment.attached_at ? (
                      <time
                        className="text-xs"
                        dateTime={attachment.attached_at}
                      >
                        {formatUtcTimestamp(attachment.attached_at)}
                      </time>
                    ) : (
                      "-"
                    )}
                  </ResourceDetailFact>
                </dl>
              </li>
            ))}
          </ul>
        ) : (
          <p className="border-y px-1 py-3 text-sm text-muted-foreground">
            Not attached
          </p>
        )}
      </section>
      <section
        aria-labelledby="volume-source-heading"
        className="min-w-0 space-y-3"
      >
        <h2 id="volume-source-heading" className="text-sm font-semibold">
          Source
        </h2>
        {hasSource ? (
          <dl className="space-y-3 border-y px-1 py-3">
            {sources.map(
              (source) =>
                source.id && (
                  <ResourceDetailFact key={source.kind} label={source.label}>
                    <ResourceLink
                      href={resourceDetailHref(source.kind, source.id)}
                    >
                      {"name" in source && source.name ? (
                        source.name
                      ) : (
                        <span className="font-mono text-xs">{source.id}</span>
                      )}
                    </ResourceLink>
                  </ResourceDetailFact>
                ),
            )}
          </dl>
        ) : (
          <p className="border-y px-1 py-3 text-sm text-muted-foreground">
            No source reported
          </p>
        )}
      </section>
    </div>
  );
}

function metadataFields(metadata?: object) {
  return Object.entries(metadata ?? {})
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([label, value]) => ({ label, value }));
}

export function VolumeDiagnostics({
  volume,
  metadataAction,
}: {
  volume: Volume;
  metadataAction?: ReactNode;
}) {
  return (
    <ResourceDiagnostics>
      <ResourceDiagnosticSection
        title="Identifiers"
        fields={[
          {
            label: "Project ID",
            value: volume["os-vol-tenant-attr:tenant_id"],
            copy: true,
          },
          { label: "User ID", value: volume.user_id, copy: true },
          { label: "Type ID", value: volume.volume_type_id, copy: true },
          {
            label: "Encryption key ID",
            value: volume.encryption_key_id,
            copy: true,
          },
          { label: "Group ID", value: volume.group_id, copy: true },
          {
            label: "Consistency group ID",
            value: volume.consistencygroup_id,
            copy: true,
          },
          { label: "Provider ID", value: volume.provider_id, copy: true },
          { label: "Service UUID", value: volume.service_uuid, copy: true },
          {
            label: "Image ID",
            value: volume.volume_image_metadata?.image_id,
            copy: true,
          },
        ]}
      />
      <ResourceDiagnosticSection
        title="Backend and lifecycle"
        fields={[
          { label: "Host", value: volume["os-vol-host-attr:host"] },
          { label: "Cluster name", value: volume.cluster_name },
          { label: "Migration status", value: volume.migration_status },
          {
            label: "Migration state",
            value: volume["os-vol-mig-status-attr:migstat"],
          },
          {
            label: "Migration name ID",
            value: volume["os-vol-mig-status-attr:name_id"],
            copy: true,
          },
          { label: "Replication status", value: volume.replication_status },
          { label: "Shared targets", value: volume.shared_targets },
          { label: "Consumes quota", value: volume.consumes_quota },
          {
            label: "Created",
            value: volume.created_at && formatUtcTimestamp(volume.created_at),
          },
          {
            label: "Updated",
            value: volume.updated_at && formatUtcTimestamp(volume.updated_at),
          },
        ]}
      />
      {volume.attachments.map((attachment, index) => (
        <ResourceDiagnosticSection
          key={attachment.attachment_id || index}
          title={`Attachment ${index + 1} details`}
          fields={[
            {
              label: "Attachment ID",
              value: attachment.attachment_id,
              copy: true,
            },
            { label: "Host", value: attachment.host_name },
          ]}
        />
      ))}
      <ResourceDiagnosticSection
        title="Metadata"
        fields={metadataFields(volume.metadata)}
        action={metadataAction}
        emptyMessage={metadataAction ? "No metadata" : undefined}
        showEmptyValues
      />
      <ResourceDiagnosticSection
        title="Image metadata"
        fields={metadataFields(volume.volume_image_metadata)}
      />
    </ResourceDiagnostics>
  );
}
