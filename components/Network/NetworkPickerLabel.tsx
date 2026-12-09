import { useCloudContext } from "@/components/cloud/CloudContext";
import { SelectItem } from "@/components/ui/select";
import { normalizeMutationProjectId } from "@/lib/mutations";
import { resourcePickerOwnerLabel } from "@/lib/resource-picker-identity";
import type { Network } from "@/types/openstack";

type PickerNetwork = Pick<Network, "id" | "name"> &
  Partial<Pick<Network, "project_id" | "tenant_id">>;

export function NetworkPickerLabel({
  network,
  fullId = false,
}: {
  network: PickerNetwork;
  fullId?: boolean;
}) {
  const { projects } = useCloudContext();
  const projectId = network.project_id?.trim();
  const tenantId = network.tenant_id?.trim();
  const ownerId =
    projectId &&
    tenantId &&
    normalizeMutationProjectId(projectId) !==
      normalizeMutationProjectId(tenantId)
      ? undefined
      : projectId || tenantId;
  const name = network.name?.trim() || "Unnamed network";
  const owner = resourcePickerOwnerLabel(ownerId, projects);

  return (
    <span
      className="block min-w-0 text-left"
      title={`${name}\n${owner}\n${network.id}`}
    >
      {fullId ? (
        <>
          <span className="block [overflow-wrap:anywhere]">{name}</span>
          <span className="flex flex-wrap gap-x-2 text-xs font-normal text-muted-foreground [overflow-wrap:anywhere]">
            <span>{owner}</span>
            <span className="font-mono">{network.id}</span>
          </span>
        </>
      ) : (
        <>
          <span className="flex items-baseline gap-2">
            <span className="min-w-0 truncate">{name}</span>
            <span className="shrink-0 font-mono text-xs font-normal text-muted-foreground">
              <span aria-hidden="true">{network.id.slice(0, 8)}</span>
              <span className="sr-only">{network.id}</span>
            </span>
          </span>
          <span className="block truncate text-xs font-normal text-muted-foreground">
            {owner}
          </span>
        </>
      )}
    </span>
  );
}

export function NetworkPickerSelectItem({
  network,
  value = network.id,
}: {
  network: PickerNetwork;
  value?: string;
}) {
  return (
    <SelectItem className="[&>span:last-child]:min-w-0" value={value}>
      <NetworkPickerLabel network={network} />
    </SelectItem>
  );
}
