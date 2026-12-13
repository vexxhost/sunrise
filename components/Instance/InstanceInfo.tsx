import { Server } from "@/types/openstack";
import { DetailField, DetailSection } from "@/components/Instance/DetailFields";
import {
  formatServerPowerState,
  formatServerStatus,
  formatServerTaskState,
} from "@/lib/openstack/server-state";
import { ResourceLink } from "@/components/resources/ResourceLink";
import {
  ResourceDiagnostics,
  ResourceDiagnosticSection,
} from "@/components/resources/ResourceDetailSections";
import { InstanceResourceTag } from "@/components/Instance/InstanceResourceTag";
import { InstanceServerGroupMembership } from "@/components/Instance/InstanceServerGroupMembership";
import { InstanceConfigurationFields } from "@/components/Instance/InstanceConfigurationFields";

export function InstanceInfo({
  server,
  regionId,
  projectId,
}: {
  server: Server;
  regionId?: string;
  projectId?: string;
}) {
  return (
    <DetailSection title="Configuration">
      {server.locked && server.locked_reason ? (
        <DetailField label="Lock reason">{server.locked_reason}</DetailField>
      ) : null}
      <DetailField label="Availability zone">
        {server["OS-EXT-AZ:availability_zone"] || "Not reported"}
      </DetailField>
      {regionId && projectId ? (
        <InstanceConfigurationFields
          scope={{ regionId, projectId }}
          id={server.id}
        />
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
    </DetailSection>
  );
}

export function InstanceDiagnostics({ server }: { server: Server }) {
  const task = server["OS-EXT-STS:task_state"];
  const power = server["OS-EXT-STS:power_state"];
  return (
    <ResourceDiagnostics>
      <ResourceDiagnosticSection
        title="Identifiers"
        fields={[{ label: "Project ID", value: server.tenant_id, copy: true }]}
      />
      <ResourceDiagnosticSection
        title="Lifecycle and disk"
        fields={[
          { label: "Status", value: formatServerStatus(server.status) },
          {
            label: "Task state",
            value: task === undefined ? undefined : formatServerTaskState(task),
          },
          {
            label: "Power state",
            value: power == null ? undefined : formatServerPowerState(power),
          },
          { label: "Disk configuration", value: server["OS-DCF:diskConfig"] },
          {
            label: "Config drive",
            value:
              server.config_drive === "" ? "Disabled" : server.config_drive,
          },
        ]}
      />
      <ResourceDiagnosticSection
        title="Metadata"
        showEmptyValues
        fields={Object.entries(server.metadata ?? {}).map(([label, value]) => ({
          label,
          value,
        }))}
      />
    </ResourceDiagnostics>
  );
}
