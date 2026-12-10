import { networkAddressScopeRows } from "@/components/Network/NetworkAddressScopeRows";
import type { AddressScopeChoice } from "@/lib/openstack/neutron-address-scope-model";
import type { NetworkAddressScopeReference } from "@/lib/openstack/neutron-address-scope-actions";

export function AttachedNetworkAddressScopes({
  network,
  families,
  supported,
  loadingNetwork,
  networkUnavailable,
  scopes,
  loadingScopes,
}: {
  network: NetworkAddressScopeReference | undefined;
  families: readonly (4 | 6)[];
  supported: boolean;
  loadingNetwork: boolean;
  networkUnavailable: boolean;
  scopes: readonly AddressScopeChoice[] | undefined;
  loadingScopes: boolean;
}) {
  if (!supported || !families.length) return null;
  if (loadingNetwork) return <p className="text-xs text-muted-foreground">Loading network address scopes...</p>;
  if (networkUnavailable) return <p className="text-xs text-muted-foreground">Network address scopes unavailable</p>;

  const rows = networkAddressScopeRows({
    network: network ?? {}, supported, families, scopes, loading: loadingScopes,
  });
  return (
    <dl aria-label="Network address scopes" className="space-y-0.5 text-xs">
      {rows.map(([label, value]) => (
        <div key={label} className="flex flex-wrap gap-x-1.5">
          <dt className="text-muted-foreground">{label}:</dt>
          <dd className="min-w-0 max-w-full [overflow-wrap:anywhere]">{value}</dd>
        </div>
      ))}
    </dl>
  );
}
