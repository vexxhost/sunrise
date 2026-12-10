import { Gauge } from "lucide-react";
import { notFound, unstable_rethrow } from "next/navigation";
import { NeutronProjectSharing } from "@/components/Network/NeutronProjectSharing";
import { QosPolicyDeleteAction, QosPolicyEditAction } from "@/components/Network/QosPolicyActions";
import { QosPolicyRules } from "@/components/Network/QosPolicyRules";
import { QosPolicyUsage } from "@/components/Network/QosPolicyUsage";
import { MutationAlert } from "@/components/mutations/MutationAlert";
import { Badge } from "@/components/ui/badge";
import { CopyButton } from "@/components/ui/copy-button";
import { discoverNetworkCapabilities, NEUTRON_QOS_EXTENSION } from "@/lib/openstack/capabilities-server";
import { extensionSupport } from "@/lib/openstack/capabilities";
import {
  hasNeutronNetworkSharingRole, hasNeutronQosManagementRole, neutronResourceOwnedByProject,
} from "@/lib/openstack/neutron-access";
import { getProjectQosPolicy, type QosPolicyDetails } from "@/lib/openstack/neutron-qos-policy-actions";
import { discoverQosRuleOptions } from "@/lib/openstack/neutron-qos-rule-capabilities";
import { neutronQosRbacSupported } from "@/lib/openstack/neutron-qos-rbac-support";
import { OpenStackRequestError } from "@/lib/openstack/request";
import { getSession } from "@/lib/session";

export default async function QosPolicyPage({ params }: { params: Promise<{ id: string }> }) {
  const [{ id }, { projectId, regionId, keystoneProjectRoles }] = await Promise.all([params, getSession()]);
  if (!projectId || !regionId) return null;
  const scope = { projectId, regionId };
  const capabilities = await discoverNetworkCapabilities(regionId);
  const support = extensionSupport(capabilities, NEUTRON_QOS_EXTENSION, "QoS policies");
  if (support.status === "unsupported")
    return <MutationAlert title="QoS policies are unavailable" variant="info">{support.message}</MutationAlert>;

  let policy: QosPolicyDetails;
  try {
    policy = await getProjectQosPolicy(scope, id);
  } catch (error) {
    unstable_rethrow(error);
    if (error instanceof OpenStackRequestError && error.status === 404) notFound();
    return <MutationAlert title="Could not load QoS policy">Neutron did not return this policy for the active project.</MutationAlert>;
  }

  const owned = neutronResourceOwnedByProject(policy, projectId);
  const canManagePolicy = owned && support.status === "supported" &&
    hasNeutronQosManagementRole(keystoneProjectRoles);
  const ruleOptions = canManagePolicy && policy.rules
    ? await discoverQosRuleOptions(regionId, capabilities).catch((error: unknown) => {
        unstable_rethrow(error);
        return null;
      })
    : [];
  return (
    <div className="space-y-6">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <Gauge className="size-5 shrink-0 text-muted-foreground" />
            <h1 className="min-w-0 text-xl font-semibold [overflow-wrap:anywhere]">{policy.name || policy.id}</h1>
            {!owned ? <Badge variant="outline">Read-only</Badge> : null}
          </div>
          {policy.description ? <p className="mt-1 text-sm text-muted-foreground [overflow-wrap:anywhere]">{policy.description}</p> : null}
        </div>
        {canManagePolicy ? (
          <div className="flex shrink-0 flex-wrap gap-2">
            <QosPolicyEditAction key={`${regionId}:${projectId}:${id}:edit`} scope={scope} policy={{
              id: policy.id, name: policy.name, description: policy.description, revision_number: policy.revision_number,
            }} />
            {!policy.is_default ? (
              <QosPolicyDeleteAction key={`${regionId}:${projectId}:${id}:delete`} scope={scope} policy={policy} />
            ) : null}
          </div>
        ) : null}
      </header>
      <section className="space-y-3">
        <h2 className="text-sm font-semibold">Policy details</h2>
        <dl className="divide-y rounded-md border">
          {[
            ["ID", <span key="id" className="inline-flex max-w-full items-center gap-2">
              <code className="min-w-0 [overflow-wrap:anywhere]">{policy.id}</code>
              <CopyButton value={policy.id} label="Copy policy ID" />
            </span>],
            ["Project ID", policy.project_id ?? policy.tenant_id ?? "Not reported"],
            ["Project default", policy.is_default === undefined ? "Not reported" : policy.is_default ? "Yes" : "No"],
          ].map(([label, value]) => (
            <div key={String(label)} className="grid gap-1 px-3 py-2.5 text-sm sm:grid-cols-[12rem_minmax(0,1fr)]">
              <dt className="text-muted-foreground">{label}</dt>
              <dd className="min-w-0 [overflow-wrap:anywhere]">{value}</dd>
            </div>
          ))}
        </dl>
      </section>
      <QosPolicyRules
        key={`${regionId}:${projectId}:${id}:rules`}
        canManage={canManagePolicy}
        options={ruleOptions}
        policyId={policy.id}
        rules={policy.rules}
        scope={scope}
      />
      {support.status === "supported" ? (
        <QosPolicyUsage
          key={`${regionId}:${projectId}:${id}:usage`}
          policyId={policy.id}
          scope={scope}
        />
      ) : null}
      {owned && neutronQosRbacSupported(capabilities) ? (
        <NeutronProjectSharing
          key={`${regionId}:${projectId}:${id}:sharing`}
          canManage={hasNeutronNetworkSharingRole(keystoneProjectRoles)}
          resource="qos_policy"
          resourceId={policy.id}
          resourceName={policy.name}
          scope={scope}
        />
      ) : null}
    </div>
  );
}
