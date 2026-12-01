import { unstable_rethrow } from "next/navigation";
import { DetailField, DetailSection } from "@/components/Instance/DetailFields";
import { MutationAlert } from "@/components/mutations/MutationAlert";
import {
  getDesignateProjectLimits,
  type DesignateProjectLimits as ProjectLimits,
  type DesignateScope,
} from "@/lib/openstack/designate-server";

function quota(value: number | null | undefined) {
  if (value == null) return "Not reported";
  return value < 0 ? "Unlimited" : value;
}

function constraint(value: number | null | undefined, unit: string) {
  return value == null ? "Not reported" : `${value} ${unit}`;
}

export async function DesignateProjectLimits({
  scope,
}: {
  scope: DesignateScope;
}) {
  let limits: ProjectLimits;
  try {
    limits = await getDesignateProjectLimits(scope);
  } catch (error) {
    unstable_rethrow(error);
    return (
      <DetailSection title="Project limits">
        <div className="p-3">
          <MutationAlert variant="warning">
            Could not load DNS project limits.
          </MutationAlert>
        </div>
      </DetailSection>
    );
  }

  return (
    <div className="grid gap-6 lg:grid-cols-2">
      <DetailSection title="Project limits">
        <DetailField label="Zones per project">
          {quota(limits.max_zones)}
        </DetailField>
        <DetailField label="Recordsets per zone">
          {quota(limits.max_zone_recordsets)}
        </DetailField>
        <DetailField label="Records per zone">
          {quota(limits.max_zone_records)}
        </DetailField>
        <DetailField label="Records per recordset">
          {quota(limits.max_recordset_records)}
        </DetailField>
      </DetailSection>
      <DetailSection title="DNS constraints">
        <DetailField label="Minimum TTL">
          {limits.min_ttl === null
            ? "Not configured"
            : constraint(limits.min_ttl, "seconds")}
        </DetailField>
        <DetailField label="Zone name limit">
          {constraint(limits.max_zone_name_length, "characters")}
        </DetailField>
        <DetailField label="Recordset name limit">
          {constraint(limits.max_recordset_name_length, "characters")}
        </DetailField>
      </DetailSection>
    </div>
  );
}
