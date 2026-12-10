import { ResourceLink } from "@/components/resources/ResourceLink";
import { NEUTRON_IPV6_PD_POOL_ID, type SubnetPoolChoice } from "@/lib/openstack/neutron-subnet-pool-model";
import { resourceDetailHref } from "@/lib/resource-detail-paths";

export function SubnetPoolReference({
  poolId,
  pool,
  loading,
}: {
  poolId: string | null | undefined;
  pool?: Pick<SubnetPoolChoice, "id" | "name">;
  loading: boolean;
}) {
  if (poolId === NEUTRON_IPV6_PD_POOL_ID) return <span>IPv6 prefix delegation</span>;
  if (poolId === null) return <span>No subnet pool</span>;
  if (!poolId) return <span>Subnet pool not reported</span>;

  return (
    <span className="flex min-w-0 items-baseline gap-1">
      <span className="shrink-0">Pool:</span>
      {pool?.id === poolId.toLowerCase() ? (
        <ResourceLink
          href={resourceDetailHref("subnet-pool", pool.id)}
          className="min-w-0 truncate text-primary"
          title={pool.name || pool.id}
          prefetch={false}
        >
          {pool.name || pool.id}
        </ResourceLink>
      ) : loading ? (
        <span className="truncate">Loading...</span>
      ) : (
        <code className="min-w-0 truncate" title={poolId}>{poolId}</code>
      )}
    </span>
  );
}
