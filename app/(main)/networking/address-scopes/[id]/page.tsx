import { Waypoints } from "lucide-react";
import { notFound, unstable_rethrow } from "next/navigation";
import { AddressScopeActions } from "@/components/Network/AddressScopeActions";
import { AddressScopeNetworks } from "@/components/Network/AddressScopeNetworks";
import { NeutronProjectSharing } from "@/components/Network/NeutronProjectSharing";
import { MutationAlert } from "@/components/mutations/MutationAlert";
import { ResourceLink } from "@/components/resources/ResourceLink";
import { Badge } from "@/components/ui/badge";
import { CopyButton } from "@/components/ui/copy-button";
import { extensionSupport } from "@/lib/openstack/capabilities";
import { discoverNetworkCapabilities, NEUTRON_ADDRESS_SCOPE_EXTENSION, NEUTRON_SUBNET_ALLOCATION_EXTENSION } from "@/lib/openstack/capabilities-server";
import { hasNeutronNetworkSharingRole, neutronResourceOwnedByProject } from "@/lib/openstack/neutron-access";
import { addressScopeIdSchema, type AddressScopeChoice } from "@/lib/openstack/neutron-address-scope-model";
import { neutronAddressScopeRbacSupported } from "@/lib/openstack/neutron-ipam-rbac-support";
import { listAddressScopeChoices, listSubnetPoolChoices } from "@/lib/openstack/neutron-policy-resource-choices";
import { OpenStackRequestError } from "@/lib/openstack/request";
import { resourceDetailHref } from "@/lib/resource-detail-paths";
import { getSession } from "@/lib/session";

export default async function AddressScopePage({ params }: { params: Promise<{ id: string }> }) {
  const [{ id: rawId }, { projectId, regionId, keystoneProjectRoles }] = await Promise.all([params, getSession()]);
  if (!projectId || !regionId) return null;
  const id = addressScopeIdSchema.safeParse(rawId);
  if (!id.success) notFound();
  const scope = { projectId, regionId };
  const capabilities = await discoverNetworkCapabilities(regionId);
  const support = extensionSupport(capabilities, NEUTRON_ADDRESS_SCOPE_EXTENSION, "Address scopes");
  if (support.status !== "supported") return <MutationAlert title="Address scopes are unavailable" variant="info">{support.message}</MutationAlert>;

  let resource: AddressScopeChoice | undefined;
  try {
    [resource] = await listAddressScopeChoices(scope, id.data);
  } catch (error) {
    unstable_rethrow(error);
    if (error instanceof OpenStackRequestError && error.status === 404) notFound();
    return <MutationAlert title="Could not load address scope">Neutron did not return this scope for the active project.</MutationAlert>;
  }
  if (resource?.id !== id.data) notFound();
  const owned = neutronResourceOwnedByProject(resource, projectId);
  const canManage = owned && hasNeutronNetworkSharingRole(keystoneProjectRoles);
  const poolSupport = extensionSupport(capabilities, NEUTRON_SUBNET_ALLOCATION_EXTENSION, "Subnet pools");
  const pools = poolSupport.status === "supported"
    ? await listSubnetPoolChoices(scope, undefined, resource.id).catch((error: unknown) => {
        unstable_rethrow(error);
        return null;
      })
    : null;
  const rows: Array<[string, React.ReactNode]> = [
    ["ID", <span key="id" className="inline-flex max-w-full items-center gap-2">
      <code className="min-w-0 [overflow-wrap:anywhere]">{resource.id}</code><CopyButton value={resource.id} label="Copy address scope ID" />
    </span>],
    ["Project ID", resource.project_id ?? resource.tenant_id ?? "Not reported"],
    ["IP version", `IPv${resource.ip_version}`],
  ];

  return (
    <div className="space-y-6">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <Waypoints className="size-5 shrink-0 text-muted-foreground" />
          <h1 className="min-w-0 text-xl font-semibold [overflow-wrap:anywhere]">{resource.name || resource.id}</h1>
          {!owned ? <Badge variant="outline">Read-only</Badge> : null}
        </div>
        {canManage ? <AddressScopeActions key={`${regionId}:${projectId}:${resource.id}`} scope={scope} resource={resource} /> : null}
      </header>
      <section className="space-y-3">
        <h2 className="text-sm font-semibold">Scope details</h2>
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
        <h2 className="text-sm font-semibold">Associated subnet pools</h2>
        {poolSupport.status !== "supported" ? <MutationAlert variant="info">{poolSupport.message}</MutationAlert>
          : pools === null ? <MutationAlert>Could not load associated subnet pools from Neutron.</MutationAlert>
          : pools.length ? <ul className="divide-y rounded-md border">
              {pools.map((pool) => <li key={pool.id} className="flex flex-wrap items-center gap-2 px-3 py-2 text-sm">
                <ResourceLink href={resourceDetailHref("subnet-pool", pool.id)} prefetch={false} className="min-w-0 [overflow-wrap:anywhere]">{pool.name || pool.id}</ResourceLink>
                {!neutronResourceOwnedByProject(pool, projectId) ? <Badge variant="outline">Shared</Badge> : null}
              </li>)}
            </ul> : <p className="text-sm text-muted-foreground">No associated subnet pools are visible to this project.</p>}
      </section>
      <AddressScopeNetworks key={`${regionId}:${projectId}:${resource.id}:networks`} scope={scope} scopeId={resource.id} />
      {owned && neutronAddressScopeRbacSupported(capabilities)
        ? <NeutronProjectSharing scope={scope} resource="address_scope" resourceId={resource.id} resourceName={resource.name} canManage={canManage} /> : null}
    </div>
  );
}
