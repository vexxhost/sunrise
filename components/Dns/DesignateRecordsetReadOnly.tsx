import { useCloudContext } from "@/components/cloud/CloudContext";
import { normalizeMutationProjectId } from "@/lib/mutations";
import type { DesignateRecordset } from "@/lib/openstack/designate-server";

function dnsName(value: string) {
  return value.toLowerCase().replace(/\.$/, "");
}

export function DesignateRecordsetReadOnly({
  recordset,
  activeProjectId,
  zoneName,
}: {
  recordset: Pick<
    DesignateRecordset,
    "name" | "type" | "project_id" | "managed"
  >;
  activeProjectId: string;
  zoneName: string;
}) {
  const { projects } = useCloudContext();
  const ownerId = normalizeMutationProjectId(recordset.project_id);
  const otherProject =
    !!ownerId && ownerId !== normalizeMutationProjectId(activeProjectId);
  const zoneManaged =
    recordset.type === "SOA" ||
    (recordset.type === "NS" && dnsName(recordset.name) === dnsName(zoneName));
  const owner =
    otherProject && !zoneManaged
      ? projects.find(
          (project) => normalizeMutationProjectId(project.id) === ownerId,
        )
      : undefined;

  return (
    <div className="whitespace-normal text-muted-foreground [overflow-wrap:anywhere]">
      <div>Read-only</div>
      {zoneManaged ? (
        <div>Zone-managed</div>
      ) : (
        <>
          {recordset.managed === true && <div>Managed recordset</div>}
          {otherProject && (
            <div title={recordset.project_id ?? undefined}>
              Owned by {owner?.name || "another project"}
            </div>
          )}
        </>
      )}
    </div>
  );
}
