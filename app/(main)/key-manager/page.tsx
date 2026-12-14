import {
  DatabaseZap,
  Package,
  ScrollText,
  ShieldCheck,
  Vault,
} from "lucide-react";

import { CreateResourceMenu } from "@/components/resources/CreateResourceMenu";
import {
  ServiceLandingPage,
  ServiceLandingSection,
  ServiceRecentResources,
  ServiceResourceGrid,
  type ServiceLandingMetric,
} from "@/components/service-landing/ServiceLanding";
import { loadCloudContext } from "@/lib/cloud-context";
import { createActionsForService } from "@/lib/create-actions";
import {
  getBarbicanQuotaSummary,
  listSecretStores,
} from "@/lib/openstack/barbican-server";

export const dynamic = "force-dynamic";

function quotaDetail(limit: number | undefined, label: string) {
  if (limit === undefined) return `${label} quota is unavailable`;
  if (limit < 0) return `${label} quota is unlimited`;
  if (limit === 0) return `${label} creation is disabled`;
  return `${limit} allowed in the active project`;
}

export default async function KeyManagerPage() {
  const [{ snapshot }, quotas, stores] = await Promise.all([
    loadCloudContext(),
    getBarbicanQuotaSummary(),
    listSecretStores(),
  ]);
  const resources = [
    ...snapshot.personalResources.pinned,
    ...snapshot.personalResources.recent,
  ];
  const actions = createActionsForService(
    snapshot.createActions,
    "key-manager",
  );
  const limits =
    quotas.limits.status === "available" ? quotas.limits.value : undefined;
  const usageLabel = (count: number | null) =>
    count === null ? "Usage unavailable" : `${count} visible`;
  const metrics: ServiceLandingMetric[] = [
    {
      icon: Vault,
      label: "Secrets",
      value: String(quotas.usage.secrets ?? "-"),
      detail: quotaDetail(limits?.secrets, "Secret"),
    },
    {
      icon: Package,
      label: "Containers",
      value: String(quotas.usage.containers ?? "-"),
      detail: quotaDetail(limits?.containers, "Container"),
    },
    {
      icon: ScrollText,
      label: "Orders",
      value: String(quotas.usage.orders ?? "-"),
      detail: quotaDetail(limits?.orders, "Order"),
    },
    {
      icon: DatabaseZap,
      label: "Secret stores",
      value: stores.status === "available" ? String(stores.value.length) : "-",
      detail:
        stores.status === "available"
          ? "Backends visible to the active project"
          : stores.status === "forbidden"
            ? "Store discovery requires additional permission"
            : stores.status === "unsupported"
              ? "Multiple-store support is unavailable"
              : "Store discovery is temporarily unavailable",
    },
  ];

  return (
    <ServiceLandingPage
      title="Key Manager"
      description="Store secrets, generate keys, control project access, and inspect Barbican backends without exposing protected payloads in the console."
      context={snapshot}
      serviceId="key-manager"
      actions={<CreateResourceMenu actions={actions} />}
      metrics={metrics}
    >
      <ServiceLandingSection
        title="Quick access"
        description="Manage protected material and the resources that organize or generate it."
      >
        <ServiceResourceGrid
          resources={[
            {
              name: "Secrets",
              href: "/key-manager/secrets",
              icon: Vault,
              description:
                "Store encrypted values and manage metadata, consumers, and read access.",
              meta: usageLabel(quotas.usage.secrets),
              badge: limits?.secrets === 0 ? "Disabled" : "Encrypted",
              createAction: actions.find(({ id }) => id === "secret"),
            },
            {
              name: "Containers",
              href: "/key-manager/containers",
              icon: Package,
              description:
                "Group related secrets into generic, RSA, or certificate containers.",
              meta: usageLabel(quotas.usage.containers),
              badge: "Project scoped",
              createAction: actions.find(({ id }) => id === "secret-container"),
            },
            {
              name: "Key orders",
              href: "/key-manager/orders",
              icon: ScrollText,
              description:
                "Generate symmetric or asymmetric key material through Barbican.",
              meta: usageLabel(quotas.usage.orders),
              badge: "Generated securely",
              createAction: actions.find(({ id }) => id === "secret-order"),
            },
            {
              name: "Access and storage",
              href: "/key-manager/secret-stores",
              icon: ShieldCheck,
              description:
                "Inspect configured secret backends and effective project quota limits.",
              meta: "Policy aware",
              badge: "Read only",
            },
          ]}
        />
      </ServiceLandingSection>

      <ServiceRecentResources
        resources={resources}
        kinds={["secret", "secret-container", "secret-order"]}
        emptyMessage="No pinned or recently viewed Key Manager resources in this project."
      />
    </ServiceLandingPage>
  );
}
