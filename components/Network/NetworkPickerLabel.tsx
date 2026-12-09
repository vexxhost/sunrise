import { useCloudContext } from "@/components/cloud/CloudContext";
import { SelectItem } from "@/components/ui/select";
import { normalizeMutationProjectId } from "@/lib/mutations";
import { resourcePickerOwnerLabel } from "@/lib/resource-picker-identity";
import type { Network } from "@/types/openstack";

type PickerNetwork = Pick<Network, "id"> & {
  name: string | null;
  project_id?: string | null;
  tenant_id?: string | null;
};

export function NetworkPickerLabel({
  network,
  fullId = false,
  unnamed = "Unnamed network",
  detail,
}: {
  network: PickerNetwork;
  fullId?: boolean;
  unnamed?: string;
  detail?: string;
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
  const name = network.name?.trim() || unnamed;
  const owner = resourcePickerOwnerLabel(ownerId, projects);
  const metadata = detail ? `${owner} · ${detail}` : owner;

  return (
    <span
      className="block min-w-0 text-left"
      title={`${name}\n${metadata}\n${network.id}`}
    >
      {fullId ? (
        <>
          <span className="block [overflow-wrap:anywhere]">{name}</span>
          <span className="flex flex-wrap gap-x-2 text-xs font-normal text-muted-foreground [overflow-wrap:anywhere]">
            <span>{metadata}</span>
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
            {metadata}
          </span>
        </>
      )}
    </span>
  );
}

export function NetworkPickerSelectItem({
  network,
  value = network.id,
  unnamed,
  detail,
}: {
  network: PickerNetwork;
  value?: string;
  unnamed?: string;
  detail?: string;
}) {
  return (
    <SelectItem className="[&>span:last-child]:min-w-0" value={value}>
      <NetworkPickerLabel network={network} unnamed={unnamed} detail={detail} />
    </SelectItem>
  );
}
