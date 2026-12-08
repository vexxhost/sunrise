import { formatDistanceToNow, parseISO } from "date-fns";
import { Server } from "@/types/openstack";
import { DetailField, DetailSection } from "@/components/Instance/DetailFields";
import {
  formatServerPowerState,
  formatServerStatus,
  formatServerTaskState,
} from "@/lib/openstack/server-state";
import { normalizeOpenStackTimestamp } from "@/lib/openstack/time";
import { ResourceLink } from "@/components/resources/ResourceLink";
import { InstanceResourceTag } from "@/components/Instance/InstanceResourceTag";
import { InstanceServerGroupMembership } from "@/components/Instance/InstanceServerGroupMembership";
import { InstancePinnedAvailabilityZone } from "@/components/Instance/InstancePinnedAvailabilityZone";

export function InstanceInfo({
  server,
  regionId,
  projectId,
}: {
  server: Server;
  regionId?: string;
  projectId?: string;
}) {
  const metadata = Object.entries(server.metadata ?? {});

  return (
    <>
      <DetailSection title="Configuration">
        {server.description ? (
          <DetailField label="Description">{server.description}</DetailField>
        ) : null}
        {server.locked && server.locked_reason ? (
          <DetailField label="Lock reason">{server.locked_reason}</DetailField>
        ) : null}
        <DetailField label="Availability zone">
          {server["OS-EXT-AZ:availability_zone"] || "Not reported"}
        </DetailField>
        {regionId && projectId ? (
          <DetailField label="Pinned availability zone">
            <InstancePinnedAvailabilityZone
              scope={{ regionId, projectId }}
              id={server.id}
            />
          </DetailField>
        ) : null}
        <DetailField label="Server groups">
          <InstanceServerGroupMembership
            ids={server.server_groups}
            regionId={regionId}
            projectId={projectId}
          />
        </DetailField>
        <DetailField label="Key pair">
          {server.key_name ? (
            <ResourceLink
              href={`/compute/key-pairs/${encodeURIComponent(server.key_name)}`}
            >
              {server.key_name}
            </ResourceLink>
          ) : (
            "No key pair"
          )}
        </DetailField>
        <DetailField label="Tags">
          {server.tags?.length ? (
            <span className="flex flex-wrap gap-1">
              {server.tags.map((tag) => (
                <InstanceResourceTag key={tag} tag={tag} />
              ))}
            </span>
          ) : (
            "-"
          )}
        </DetailField>
        <DetailField label="Created">{server.created}</DetailField>
        <DetailField label="Age">
          {formatDistanceToNow(
            parseISO(normalizeOpenStackTimestamp(server.created)),
          )}
        </DetailField>
      </DetailSection>
      <details className="group">
        <summary className="cursor-pointer text-sm font-semibold text-muted-foreground hover:text-foreground">
          Identifiers and advanced details
        </summary>
        <div className="mt-3 overflow-hidden rounded-md border">
          <DetailField label="Instance ID" className="font-mono text-xs">
            {server.id}
          </DetailField>
          <DetailField label="Project ID" className="font-mono text-xs">
            {server.tenant_id}
          </DetailField>
          <DetailField label="Status">
            {formatServerStatus(server.status)}
          </DetailField>
          <DetailField label="Task State">
            {formatServerTaskState(server["OS-EXT-STS:task_state"])}
          </DetailField>
          <DetailField label="Power State">
            {formatServerPowerState(server["OS-EXT-STS:power_state"])}
          </DetailField>
          <DetailField label="Disk configuration">
            {server["OS-DCF:diskConfig"]}
          </DetailField>
          <DetailField label="Config drive">
            {server.config_drive || "Disabled"}
          </DetailField>
        </div>
      </details>
      <DetailSection title="Metadata">
        {metadata.length ? (
          metadata.map(([key, value]) => (
            <DetailField key={key} label={key}>
              {value}
            </DetailField>
          ))
        ) : (
          <DetailField label="Metadata">No metadata configured</DetailField>
        )}
      </DetailSection>
    </>
  );
}
