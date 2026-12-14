import { ResourceLink } from "@/components/resources/ResourceLink";
import {
  NEUTRON_IPV6_PD_POOL_ID,
  type SubnetPoolChoice,
} from "@/lib/openstack/neutron-subnet-pool-model";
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
  if (poolId === NEUTRON_IPV6_PD_POOL_ID)
    return <span>IPv6 prefix delegation</span>;
  if (poolId === null) return <span>No subnet pool</span>;
  if (!poolId) return <span>Subnet pool not reported</span>;

  if (pool?.id === poolId.toLowerCase()) {
    return (
      <ResourceLink
        href={resourceDetailHref("subnet-pool", pool.id)}
        className="line-clamp-2 wrap-anywhere text-primary in-data-[layout=compact]:line-clamp-none"
        title={pool.name || pool.id}
        prefetch={false}
      >
        {pool.name || pool.id}
      </ResourceLink>
    );
  }
  return loading ? (
    <span>Loading...</span>
  ) : (
    <code className="wrap-anywhere">{poolId}</code>
  );
}
