import { queryOptions } from "@tanstack/react-query";
import type { DesignateScope } from "@/lib/openstack/designate-server";
import type { FloatingIpInstanceBinding } from "@/lib/openstack/floating-ip-dns";
import { getFloatingIpReverseDnsAction } from "@/lib/openstack/floating-ip-dns-actions";

export type FloatingIpReverseDnsTarget = {
  floatingIpId: string;
  address: string;
  instance?: FloatingIpInstanceBinding;
};

export function floatingIpReverseDnsKey(
  scope: DesignateScope,
  { floatingIpId, address }: FloatingIpReverseDnsTarget,
) {
  return [
    scope.regionId,
    scope.projectId,
    "floating-ip-dns",
    "reverse-dns",
    floatingIpId,
    address,
  ] as const;
}

export function floatingIpReverseDnsQueryOptions(
  scope: DesignateScope,
  target: FloatingIpReverseDnsTarget,
) {
  return queryOptions({
    queryKey: [
      ...floatingIpReverseDnsKey(scope, target),
      target.instance ?? null,
    ],
    queryFn: () =>
      getFloatingIpReverseDnsAction(scope, {
        floatingIpId: target.floatingIpId,
        expectedAddress: target.address,
        instance: target.instance,
      }),
    retry: false,
  });
}
