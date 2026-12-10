import { NetworkPickerLabel } from "@/components/Network/NetworkPickerLabel";
import type { Subnet } from "@/types/openstack";

type VipSubnetIdentity = Pick<Subnet, "id" | "name" | "cidr" | "network_id"> &
  Partial<Pick<Subnet, "project_id" | "tenant_id">>;

export function VipSubnetLabel({ subnet, networkName }: { subnet: VipSubnetIdentity; networkName?: string }) {
  const networkLabel = networkName?.trim() || subnet.network_id;

  return (
    <span className="block min-w-0 text-left">
      <NetworkPickerLabel network={subnet} unnamed="Unnamed subnet" />
      <span className="flex min-w-0 items-baseline gap-2 text-xs font-normal text-muted-foreground">
        <code className="min-w-0 truncate" title={subnet.cidr}>{subnet.cidr}</code>
        <span className="min-w-0 flex-1 truncate" title={`Network: ${networkLabel}\n${subnet.network_id}`}>
          Network: {networkLabel}
        </span>
      </span>
    </span>
  );
}
