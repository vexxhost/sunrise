import type { CompactTableLayout } from "@/components/DataTable/CompactTable";
import { Badge } from "@/components/ui/badge";

type NetworkIdentity = { id: string; name: string };

export function networkTableName(network: NetworkIdentity) {
  return network.name.trim() || network.id;
}

export const COMPACT_NETWORK_LAYOUT: CompactTableLayout<NetworkIdentity> = {
  primary: { id: "name", label: "Name", includeInDetails: true },
  secondary: { id: "status", label: "Status", widthClassName: "w-24" },
  getRowLabel: networkTableName,
};

export function NetworkTableStatus({ status }: { status: string }) {
  return (
    <Badge
      variant={status === "ACTIVE" ? "secondary" : "outline"}
      className="in-data-[layout=compact]:max-w-full in-data-[layout=compact]:whitespace-normal in-data-[layout=compact]:wrap-anywhere"
    >
      {status}
    </Badge>
  );
}
