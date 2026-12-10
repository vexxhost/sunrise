import type { ReactNode } from "react";
import { ResourceLink } from "@/components/resources/ResourceLink";
import type { AddressScopeChoice } from "@/lib/openstack/neutron-address-scope-model";
import { resourceDetailHref } from "@/lib/resource-detail-paths";
import type { Network } from "@/types/openstack";

export function networkAddressScopeRows({
  network,
  supported,
  scopes,
  loading,
  families = [4, 6],
}: {
  network: Pick<Network, "ipv4_address_scope" | "ipv6_address_scope">;
  supported: boolean;
  scopes: readonly AddressScopeChoice[] | undefined;
  loading: boolean;
  families?: readonly (4 | 6)[];
}): Array<[string, ReactNode]> {
  return families.flatMap((ipVersion) => {
    const scopeId = network[`ipv${ipVersion}_address_scope`];
    if (!supported && !scopeId) return [];

    let value: ReactNode = scopeId === null ? "Unscoped" : "Not reported";
    if (scopeId) {
      const scope = supported ? scopes?.find(({ id, ip_version }) => id === scopeId.toLowerCase() && ip_version === ipVersion) : undefined;
      value = scope ? (
        <ResourceLink href={resourceDetailHref("address-scope", scope.id)} prefetch={false}
          className="text-primary [overflow-wrap:anywhere]">
          {scope.name || scope.id}
        </ResourceLink>
      ) : loading ? (
        <span className="text-muted-foreground">Loading...</span>
      ) : (
        <code className="[overflow-wrap:anywhere]">{scopeId}</code>
      );
    }

    return [[`IPv${ipVersion} address scope`, value]];
  });
}
