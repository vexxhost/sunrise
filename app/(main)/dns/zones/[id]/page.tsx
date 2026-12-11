import { notFound, unstable_rethrow } from "next/navigation";
import { z } from "zod";
import { DesignateStatus } from "@/components/Dns/DesignateStatus";
import {
  DesignateSecondaryZoneRefresh,
  DesignateZoneDetailActions,
} from "@/components/Dns/DesignateZoneActions";
import { DesignateZoneExportAction } from "@/components/Dns/DesignateZoneExportAction";
import { DesignateZoneTransferOffer } from "@/components/Dns/DesignateZoneTransfers";
import { DesignateZoneShares } from "@/components/Dns/DesignateZoneShares";
import {
  DesignateRecordsetsTable,
  DesignateZoneNameservers,
} from "@/components/Dns/DesignateTables";
import { DetailField, DetailSection } from "@/components/Instance/DetailFields";
import { MutationAlert } from "@/components/mutations/MutationAlert";
import { RecentResourceTracker } from "@/components/resources/RecentResourceTracker";
import { ResourceLink } from "@/components/resources/ResourceLink";
import { CopyButton } from "@/components/ui/copy-button";
import { getServicePolicy } from "@/lib/deployment-config";
import { getDesignateZone } from "@/lib/openstack/designate-server";
import { isOpenStackNotFoundError } from "@/lib/openstack/request";
import { formatUtcTimestamp } from "@/lib/openstack/time";
import { recoverMissingResource } from "@/lib/resource-recovery-server";
import { isServiceEnabled } from "@/lib/service-policy";
import { getSession } from "@/lib/session";

function CopyableId({
  value,
  label,
}: {
  value?: string | null;
  label: string;
}) {
  if (!value) return "-";
  return (
    <div className="flex items-start gap-1">
      <code className="min-w-0 [overflow-wrap:anywhere]">{value}</code>
      <CopyButton className="-my-1 shrink-0" label={label} value={value} />
    </div>
  );
}

export default async function DesignateZonePage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ recordset?: string | string[]; export?: string | string[] }>;
}) {
  const [{ id }, { regionId, projectId }, { recordset, export: exportParam }] = await Promise.all([
    params,
    getSession(),
    searchParams,
  ]);
  if (
    !regionId ||
    !projectId ||
    !isServiceEnabled(getServicePolicy(), "dns", regionId)
  )
    notFound();

  let zone;
  try {
    zone = await getDesignateZone({ regionId, projectId }, id);
  } catch (error) {
    unstable_rethrow(error);
    if (isOpenStackNotFoundError(error))
      return recoverMissingResource({ kind: "dns-zone", id });
    return (
      <div className="space-y-4">
        <h1 className="text-2xl font-semibold">DNS Zone</h1>
        <MutationAlert>Could not load this DNS zone.</MutationAlert>
        <ResourceLink href="/dns/zones">Back to DNS zones</ResourceLink>
      </div>
    );
  }

  const attributes = Object.entries(zone.attributes ?? {});
  const primaryServers = zone.masters ?? [];
  const zoneKey = `${regionId}:${projectId}:${zone.id}`;
  const focusId = z.uuid().toLowerCase().safeParse(recordset).data;
  const exportId = z.uuid().toLowerCase().safeParse(exportParam).data;

  return (
    <div className="space-y-6">
      <RecentResourceTracker kind="dns-zone" id={zone.id} name={zone.name} />
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex min-w-0 flex-wrap items-center gap-3">
          <h1 className="min-w-0 break-words text-2xl font-semibold [overflow-wrap:anywhere]">
            {zone.name}
          </h1>
          <CopyButton label="Copy zone name" value={zone.name} />
          <DesignateStatus status={zone.status} />
        </div>
        <div className="flex flex-wrap gap-2">
          <DesignateZoneTransferOffer
            key={`offer:${zoneKey}`}
            scope={{ regionId, projectId }}
            zone={zone}
          />
          <DesignateZoneExportAction
            key={`export:${zoneKey}:${exportId ?? ""}`}
            initialExportId={exportId}
            scope={{ regionId, projectId }}
            zone={zone}
          />
          <DesignateZoneDetailActions
            key={`manage:${zoneKey}`}
            scope={{ regionId, projectId }}
            zone={zone}
          />
        </div>
      </header>
      <div className="grid gap-6 xl:grid-cols-2">
        <div className="min-w-0 space-y-6">
          <DetailSection title="Zone properties">
            <DetailField label="Type">{zone.type}</DetailField>
            <DetailField label="SOA email">{zone.email || "-"}</DetailField>
            <DetailField label="Description">
              {zone.description || "-"}
            </DetailField>
            <DetailField label="Default TTL (seconds)">{zone.ttl}</DetailField>
            <DetailField label="SOA serial">{zone.serial}</DetailField>
            <DetailField label="Action">
              {zone.action === "NONE" ? "None" : zone.action}
            </DetailField>
          </DetailSection>
          {(zone.type === "SECONDARY" || primaryServers.length > 0) && (
            <DetailSection title="Zone transfers">
              <DetailField label="Primary servers">
                {primaryServers.length ? (
                  <ul className="space-y-1 font-mono">
                    {primaryServers.map((server) => (
                      <li key={server}>{server}</li>
                    ))}
                  </ul>
                ) : null}
              </DetailField>
              <DetailField label="Last transferred">
                {zone.transferred_at
                  ? formatUtcTimestamp(zone.transferred_at)
                  : "Not yet transferred"}
              </DetailField>
              {zone.type === "SECONDARY" && (
                <DetailField label="Transfer check">
                  <DesignateSecondaryZoneRefresh
                    key={zoneKey}
                    scope={{ regionId, projectId }}
                    zone={zone}
                    hasPrimaryServers={primaryServers.length > 0}
                    transferredAt={zone.transferred_at}
                  />
                </DetailField>
              )}
            </DetailSection>
          )}
          {attributes.length > 0 && (
            <DetailSection title="Zone attributes">
              {attributes.map(([key, value]) => (
                <DetailField key={key} label={key}>
                  {String(value)}
                </DetailField>
              ))}
            </DetailSection>
          )}
        </div>
        <div className="min-w-0 space-y-6">
          <DesignateZoneNameservers
            regionId={regionId}
            projectId={projectId}
            zoneId={zone.id}
          />
          <DetailSection title="Metadata">
            <DetailField label="Zone ID">
              <CopyableId label="Copy zone ID" value={zone.id} />
            </DetailField>
            <DetailField label="Project ID">
              <CopyableId label="Copy project ID" value={zone.project_id} />
            </DetailField>
            <DetailField label="Pool ID">
              <CopyableId label="Copy pool ID" value={zone.pool_id} />
            </DetailField>
            <DetailField label="Version">{zone.version}</DetailField>
            {zone.shared != null && (
              <DetailField label="Shared">
                {zone.shared ? "Yes" : "No"}
              </DetailField>
            )}
            <DetailField label="Created">
              {formatUtcTimestamp(zone.created_at)}
            </DetailField>
            <DetailField label="Updated">
              {formatUtcTimestamp(zone.updated_at)}
            </DetailField>
          </DetailSection>
        </div>
      </div>
      <DesignateRecordsetsTable
        regionId={regionId}
        projectId={projectId}
        zone={zone}
        focusId={focusId}
      />
      {zone.shared != null && (
        <DesignateZoneShares
          key={zoneKey}
          scope={{ regionId, projectId }}
          zone={zone}
        />
      )}
    </div>
  );
}
