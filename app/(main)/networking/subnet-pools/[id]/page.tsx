import { GitBranch } from "lucide-react";
import { notFound, unstable_rethrow } from "next/navigation";
import { NeutronProjectSharing } from "@/components/Network/NeutronProjectSharing";
import { SubnetPoolAddPrefixesAction } from "@/components/Network/SubnetPoolAddPrefixesAction";
import { SubnetPoolAllocations } from "@/components/Network/SubnetPoolAllocations";
import { SubnetPoolDefaultAction } from "@/components/Network/SubnetPoolDefaultAction";
import { SubnetPoolDeleteAction } from "@/components/Network/SubnetPoolDeleteAction";
import { SubnetPoolEditAction } from "@/components/Network/SubnetPoolEditAction";
import { SubnetPoolRemovePrefixAction } from "@/components/Network/SubnetPoolRemovePrefixAction";
import { SubnetPoolScopeAction } from "@/components/Network/SubnetPoolScopeAction";
import { MutationAlert } from "@/components/mutations/MutationAlert";
import { ResourceLink } from "@/components/resources/ResourceLink";
import { Badge } from "@/components/ui/badge";
import { CopyButton } from "@/components/ui/copy-button";
import { extensionSupport } from "@/lib/openstack/capabilities";
import { discoverNetworkCapabilities, NEUTRON_ADDRESS_SCOPE_EXTENSION, NEUTRON_DEFAULT_SUBNET_POOLS_EXTENSION, NEUTRON_SUBNET_ALLOCATION_EXTENSION, NEUTRON_SUBNET_POOL_PREFIX_OPS_EXTENSION } from "@/lib/openstack/capabilities-server";
import { hasNeutronAdministratorRole, hasNeutronNetworkSharingRole, neutronResourceOwnedByProject } from "@/lib/openstack/neutron-access";
import { neutronSubnetPoolRbacSupported } from "@/lib/openstack/neutron-ipam-rbac-support";
import { listAddressScopeChoices } from "@/lib/openstack/neutron-policy-resource-choices";
import { getProjectSubnetPool } from "@/lib/openstack/neutron-subnet-pool-actions";
import { subnetPoolQuotaLabel, type SubnetPoolChoice } from "@/lib/openstack/neutron-subnet-pool-model";
import { OpenStackRequestError } from "@/lib/openstack/request";
import { resourceDetailHref } from "@/lib/resource-detail-paths";
import { getSession } from "@/lib/session";

export default async function SubnetPoolPage({ params }: { params: Promise<{ id: string }> }) {
  const [{ id }, { projectId, regionId, keystoneProjectRoles }] = await Promise.all([params, getSession()]);
  if (!projectId || !regionId) return null;
  const scope = { projectId, regionId };
  const capabilities = await discoverNetworkCapabilities(regionId);
  const support = extensionSupport(capabilities, NEUTRON_SUBNET_ALLOCATION_EXTENSION, "Subnet pools");
  if (support.status !== "supported") return <MutationAlert title="Subnet pools are unavailable" variant="info">{support.message}</MutationAlert>;

  let pool: SubnetPoolChoice;
  try {
    pool = await getProjectSubnetPool(scope, id);
  } catch (error) {
    unstable_rethrow(error);
    if (error instanceof OpenStackRequestError && error.status === 404) notFound();
    return <MutationAlert title="Could not load subnet pool">Neutron did not return this pool for the active project.</MutationAlert>;
  }
  const owned = neutronResourceOwnedByProject(pool, projectId);
  const canManage = owned && hasNeutronNetworkSharingRole(keystoneProjectRoles);
  const canManageDefault = owned && pool.is_default !== undefined && hasNeutronAdministratorRole(keystoneProjectRoles) &&
    extensionSupport(capabilities, NEUTRON_DEFAULT_SUBNET_POOLS_EXTENSION, "Default subnet pools").status === "supported";
  const canAddPrefixes = canManage && extensionSupport(capabilities, NEUTRON_SUBNET_POOL_PREFIX_OPS_EXTENSION, "Adding subnet pool prefixes").status === "supported";
  const scopeSupported = extensionSupport(capabilities, NEUTRON_ADDRESS_SCOPE_EXTENSION, "Address scopes").status === "supported";
  const [sharingSupported, addressScope] = await Promise.all([
    owned && neutronSubnetPoolRbacSupported(scope, capabilities),
    pool.address_scope_id && scopeSupported
      ? listAddressScopeChoices(scope, pool.address_scope_id).then(([choice]) => choice).catch((error: unknown) => {
          unstable_rethrow(error);
          return undefined;
        })
      : undefined,
  ]);
  const rows: Array<[string, React.ReactNode]> = [
    ["ID", <ValueWithCopy key="pool" value={pool.id} label="Copy subnet pool ID" />],
    ["Project ID", pool.project_id ?? pool.tenant_id ?? "Not reported"],
    ["IP version", `IPv${pool.ip_version}`],
    ["Default pool", <div key="default" className="flex flex-wrap items-center justify-between gap-2">
      <span>{pool.is_default === undefined ? "Not reported" : pool.is_default ? "Yes" : "No"}</span>
      {canManageDefault ? <SubnetPoolDefaultAction key={`${regionId}:${projectId}:${pool.id}`} scope={scope} pool={pool} /> : null}
    </div>],
    ["Address scope", <div key="scope" className="flex flex-wrap items-center justify-between gap-2">
      {pool.address_scope_id ? (
        <div className="min-w-0 space-y-1">
          {addressScope ? <ResourceLink href={resourceDetailHref("address-scope", addressScope.id)} prefetch={false} className="block [overflow-wrap:anywhere]">
            {addressScope.name || "Unnamed address scope"}
          </ResourceLink> : null}
          <ValueWithCopy value={pool.address_scope_id} label="Copy address scope ID" />
        </div>
      ) : <span>{pool.address_scope_id === null ? "None" : "Not reported"}</span>}
      {canManage && scopeSupported ? <SubnetPoolScopeAction key={`${regionId}:${projectId}:${pool.id}`} scope={scope} pool={pool} /> : null}
    </div>],
    ["Minimum prefix length", `/${pool.min_prefixlen}`],
    ["Default prefix length", `/${pool.default_prefixlen}`],
    ["Maximum prefix length", `/${pool.max_prefixlen}`],
    ["Default prefix quota", subnetPoolQuotaLabel(pool.default_quota, pool.ip_version)],
  ];

  return (
    <div className="space-y-6">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <GitBranch className="size-5 shrink-0 text-muted-foreground" />
            <h1 className="min-w-0 text-xl font-semibold [overflow-wrap:anywhere]">{pool.name || pool.id}</h1>
            {!owned ? <Badge variant="outline">Read-only</Badge> : null}
          </div>
          {pool.description ? <p className="mt-1 text-sm text-muted-foreground [overflow-wrap:anywhere]">{pool.description}</p> : null}
        </div>
        {canManage ? <div key={`${regionId}:${projectId}:${pool.id}`} className="flex flex-wrap gap-2">
          <SubnetPoolEditAction scope={scope} pool={pool} canAddPrefixes={canAddPrefixes} />
          <SubnetPoolDeleteAction scope={scope} pool={pool} />
        </div> : null}
      </header>
      <section className="space-y-3">
        <h2 className="text-sm font-semibold">Pool details</h2>
        <dl className="divide-y rounded-md border">
          {rows.map(([label, value]) => (
            <div key={label} className="grid gap-1 px-3 py-2.5 text-sm sm:grid-cols-[12rem_minmax(0,1fr)]">
              <dt className="text-muted-foreground">{label}</dt>
              <dd className="min-w-0 [overflow-wrap:anywhere]">{value}</dd>
            </div>
          ))}
        </dl>
      </section>
      <section className="space-y-3">
        <header className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-sm font-semibold">Pool prefixes</h2>
          {canAddPrefixes ? (
            <div className="flex flex-wrap gap-2">
              <SubnetPoolAddPrefixesAction key={`${regionId}:${projectId}:${pool.id}:add`} scope={scope} poolId={pool.id} ipVersion={pool.ip_version} />
              {pool.shared === false && pool.prefixes?.length ? <SubnetPoolRemovePrefixAction key={`${regionId}:${projectId}:${pool.id}:remove`} scope={scope} pool={pool} /> : null}
            </div>
          ) : null}
        </header>
        {pool.prefixes?.length ? (
          <ul className="divide-y rounded-md border">
            {pool.prefixes.map((prefix) => <li className="px-3 py-1.5" key={prefix}><ValueWithCopy value={prefix} label={`Copy prefix ${prefix}`} /></li>)}
          </ul>
        ) : <p className="text-sm text-muted-foreground">{pool.prefixes ? "No prefixes configured." : "Neutron did not report prefixes."}</p>}
      </section>
      <SubnetPoolAllocations key={`${regionId}:${projectId}:${pool.id}:allocations`} scope={scope} poolId={pool.id} />
      {sharingSupported ? <NeutronProjectSharing scope={scope} resource="subnetpool" resourceId={pool.id} resourceName={pool.name} canManage={canManage}
        grantHint={pool.address_scope_id ? "The selected project must already have access to this pool's address scope." : undefined} /> : null}
    </div>
  );
}

function ValueWithCopy({ value, label }: { value: string; label: string }) {
  return (
    <span className="inline-flex max-w-full items-center gap-2 text-sm">
      <code className="min-w-0 [overflow-wrap:anywhere]">{value}</code>
      <CopyButton value={value} label={label} />
    </span>
  );
}
