import type { ReactNode } from "react";
import { ChevronDown, Server } from "lucide-react";
import { ProgressStatusBadge } from "@/components/resources/ProgressStatusBadge";
import { ResourceLink } from "@/components/resources/ResourceLink";
import { Badge } from "@/components/ui/badge";
import { CopyButton } from "@/components/ui/copy-button";
import { isVolumeTransitioning } from "@/lib/openstack/storage-lifecycle";
import { formatVolumeStatus } from "@/lib/openstack/storage-status";
import { formatUtcTimestamp } from "@/lib/openstack/time";
import { resourceDetailHref } from "@/lib/resource-detail-paths";
import type { Volume } from "@/types/openstack";
import { statuses as volumeStatusDescriptions } from "@/types/openstack/cinder";

function formatBooleanLike(value: unknown) {
  if (value === null || value === undefined || value === "") return "-";
  const normalized = String(value).trim().toLowerCase();
  if (["true", "yes", "1"].includes(normalized)) return "Yes";
  if (["false", "no", "0"].includes(normalized)) return "No";
  return String(value);
}

function volumeStatusVariant(status: string) {
  if (status.startsWith("error") || status === "deleting") return "destructive";
  if (status === "available") return "default";
  if (status === "in-use" || status === "reserved") return "secondary";
  return "outline";
}

function VolumeFact({
  label,
  children,
}: {
  label: string;
  children?: ReactNode;
}) {
  return (
    <div className="min-w-0">
      <dt className="text-xs font-medium text-muted-foreground">{label}</dt>
      <dd className="mt-1 text-sm wrap-anywhere">{children || "-"}</dd>
    </div>
  );
}

export function VolumeSummary({ volume }: { volume: Volume }) {
  const description = volumeStatusDescriptions[volume.status];
  return (
    <section aria-labelledby="volume-summary-heading" className="space-y-3">
      <h2 id="volume-summary-heading" className="text-sm font-semibold">
        Summary
      </h2>
      <div className="space-y-4 border-y px-1 py-4">
        <dl className="grid grid-cols-2 gap-4 sm:grid-cols-4">
          <VolumeFact label="Status">
            {isVolumeTransitioning(volume) ? (
              <ProgressStatusBadge
                label={formatVolumeStatus(volume.status)}
                className="max-w-full whitespace-normal text-left"
              />
            ) : (
              <Badge
                className="max-w-full whitespace-normal text-left"
                variant={volumeStatusVariant(volume.status)}
              >
                {formatVolumeStatus(volume.status)}
              </Badge>
            )}
          </VolumeFact>
          <VolumeFact label="Size">
            <span className="font-semibold tabular-nums">
              {volume.size} GiB
            </span>
          </VolumeFact>
          <VolumeFact label="Type">{volume.volume_type}</VolumeFact>
          <VolumeFact label="Availability zone">
            {volume.availability_zone}
          </VolumeFact>
        </dl>
        {description && (
          <p className="text-sm text-muted-foreground">{description}</p>
        )}
        <dl className="flex flex-wrap gap-x-8 gap-y-3">
          <VolumeFact label="Bootable">
            {formatBooleanLike(volume.bootable)}
          </VolumeFact>
          <VolumeFact label="Encrypted">
            {formatBooleanLike(volume.encrypted)}
          </VolumeFact>
          <VolumeFact label="Multiattach">
            {formatBooleanLike(volume.multiattach)}
          </VolumeFact>
        </dl>
      </div>
    </section>
  );
}

export function VolumeRelatedResources({ volume }: { volume: Volume }) {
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

  return (
    <div className="grid min-w-0 items-start gap-6 lg:grid-cols-2">
      <section
        aria-labelledby="volume-attachments-heading"
        className="min-w-0 space-y-3"
      >
        <h2 id="volume-attachments-heading" className="text-sm font-semibold">
          Attachments
        </h2>
        {volume.attachments.length > 0 ? (
          <ul className="divide-y border-y">
            {volume.attachments.map((attachment, index) => (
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
                      Instance
                    </dt>
                    <dd className="mt-1 text-sm wrap-anywhere">
                      {attachment.server_id ? (
                        <ResourceLink
                          href={resourceDetailHref(
                            "instance",
                            attachment.server_id,
                          )}
                          className="font-mono text-xs"
                        >
                          {attachment.server_id}
                        </ResourceLink>
                      ) : (
                        "Not reported"
                      )}
                    </dd>
                  </div>
                  <VolumeFact label="Device">
                    <span className="font-mono text-xs">
                      {attachment.device || "-"}
                    </span>
                  </VolumeFact>
                  <VolumeFact label="Attached">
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
                  </VolumeFact>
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
                  <VolumeFact key={source.kind} label={source.label}>
                    <ResourceLink
                      href={resourceDetailHref(source.kind, source.id)}
                    >
                      {"name" in source && source.name ? (
                        source.name
                      ) : (
                        <span className="font-mono text-xs">{source.id}</span>
                      )}
                    </ResourceLink>
                  </VolumeFact>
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

type DiagnosticField = {
  label: string;
  value: unknown;
  copy?: boolean;
};

function DiagnosticSection({
  title,
  fields,
}: {
  title: string;
  fields: DiagnosticField[];
}) {
  const visible = fields.filter(
    ({ value }) => value !== null && value !== undefined && value !== "",
  );
  if (!visible.length) return null;

  return (
    <section className="min-w-0 space-y-2">
      <h3 className="text-sm font-semibold">{title}</h3>
      <dl className="divide-y border-y">
        {visible.map(({ label, value, copy }) => (
          <div
            className="grid gap-1 px-2 py-2 text-sm sm:grid-cols-[minmax(0,12rem)_minmax(0,1fr)] sm:gap-4"
            key={label}
          >
            <dt className="text-muted-foreground wrap-anywhere">{label}</dt>
            <dd className="min-w-0 wrap-anywhere">
              {typeof value === "object" ? (
                <pre className="whitespace-pre-wrap wrap-anywhere text-xs">
                  {JSON.stringify(value, null, 2)}
                </pre>
              ) : copy && typeof value === "string" ? (
                <span className="flex min-w-0 items-center gap-1.5">
                  <span className="min-w-0 font-mono text-xs wrap-anywhere">
                    {value}
                  </span>
                  <CopyButton
                    size="icon-xs"
                    value={value}
                    label={`Copy ${label[0].toLowerCase()}${label.slice(1)}`}
                    className="shrink-0"
                  />
                </span>
              ) : typeof value === "boolean" ? (
                formatBooleanLike(value)
              ) : (
                String(value)
              )}
            </dd>
          </div>
        ))}
      </dl>
    </section>
  );
}

function metadataFields(metadata?: object) {
  return Object.entries(metadata ?? {})
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([label, value]) => ({ label, value }));
}

export function VolumeDiagnostics({ volume }: { volume: Volume }) {
  return (
    <details className="group border-y">
      <summary className="flex min-h-11 cursor-pointer list-none items-center gap-2 px-1 py-2 text-sm font-semibold hover:bg-muted/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring [&::-webkit-details-marker]:hidden">
        <ChevronDown
          aria-hidden="true"
          className="size-4 shrink-0 group-open:rotate-180"
        />
        Diagnostics
      </summary>
      <div className="min-w-0 space-y-5 border-t py-4">
        <DiagnosticSection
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
        <DiagnosticSection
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
          <DiagnosticSection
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
        <DiagnosticSection
          title="Metadata"
          fields={metadataFields(volume.metadata)}
        />
        <DiagnosticSection
          title="Image metadata"
          fields={metadataFields(volume.volume_image_metadata)}
        />
      </div>
    </details>
  );
}
