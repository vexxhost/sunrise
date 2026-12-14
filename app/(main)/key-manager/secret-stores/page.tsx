import { DatabaseZap, KeyRound } from "lucide-react";

import { DetailSection } from "@/components/Instance/DetailFields";
import { BarbicanStatus } from "@/components/KeyManager/BarbicanStatus";
import { MutationAlert } from "@/components/mutations/MutationAlert";
import { Badge } from "@/components/ui/badge";
import { CopyButton } from "@/components/ui/copy-button";
import {
  getBarbicanQuotaSummary,
  listSecretStores,
  listTransportKeys,
} from "@/lib/openstack/barbican-server";
import type {
  BarbicanQuotaName,
  BarbicanQuotaSummary,
} from "@/types/openstack";

export const dynamic = "force-dynamic";

const countFormat = new Intl.NumberFormat("en");
const quotaLabels = {
  secrets: "Secrets",
  containers: "Containers",
  orders: "Orders",
  consumers: "Consumers",
  cas: "Certificate authorities",
} satisfies Record<BarbicanQuotaName, string>;
const quotaNames = Object.keys(quotaLabels) as BarbicanQuotaName[];

function quotaValue(value: number | undefined) {
  if (value === undefined) return "Limit unavailable";
  if (value < 0) return "Unlimited";
  if (value === 0) return "Disabled";
  return `${countFormat.format(value)} allowed`;
}

const quotaStatusMessage = {
  forbidden: "You do not have permission to view quota limits.",
  unsupported: "This Barbican deployment does not expose quota limits.",
  unavailable: "Quota limits are temporarily unavailable.",
};

const storeStatusMessage = {
  forbidden: "You do not have permission to list secret stores.",
  unsupported: "This Barbican deployment does not expose secret stores.",
  unavailable: "Secret stores are temporarily unavailable.",
};

const transportStatusMessage = {
  forbidden: "You do not have permission to list transport keys.",
  unsupported: "This Barbican deployment does not expose transport keys.",
  unavailable: "Transport keys are temporarily unavailable.",
};

function SectionNotice({ children }: { children: string }) {
  return (
    <div className="p-3">
      <MutationAlert variant="warning">{children}</MutationAlert>
    </div>
  );
}

function EffectiveQuotas({ summary }: { summary: BarbicanQuotaSummary }) {
  const { limits, usage } = summary;
  return (
    <DetailSection title="Effective quotas">
      {limits.status !== "available" ? (
        <SectionNotice>{quotaStatusMessage[limits.status]}</SectionNotice>
      ) : null}
      <div className="@container/barbican-quota">
        <dl className="grid grid-cols-2 gap-px bg-border @min-[52rem]/barbican-quota:grid-cols-5">
          {quotaNames.map((name) => {
            const count = usage[name];
            return (
              <div
                key={name}
                className="min-w-0 bg-background px-3 py-3 last:col-span-full @min-[52rem]/barbican-quota:last:col-span-1"
              >
                <dt className="text-xs font-medium text-muted-foreground">
                  {quotaLabels[name]}
                </dt>
                <dd className="mt-1 wrap-anywhere tabular-nums">
                  <div className="text-sm font-semibold">
                    {quotaValue(
                      limits.status === "available"
                        ? limits.value[name]
                        : undefined,
                    )}
                  </div>
                  <div className="mt-1 text-xs text-muted-foreground">
                    {count === null
                      ? "Usage unavailable"
                      : `${countFormat.format(count)} used`}
                  </div>
                </dd>
              </div>
            );
          })}
        </dl>
      </div>
    </DetailSection>
  );
}

function ReferenceField({
  label,
  value,
  copyLabel,
}: {
  label: string;
  value: string;
  copyLabel: string;
}) {
  return (
    <div className="min-w-0">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="flex min-w-0 items-start gap-1">
        <span className="min-w-0 pt-1.5 font-mono text-xs wrap-anywhere">
          {value}
        </span>
        <CopyButton
          className="shrink-0"
          size="icon-sm"
          value={value}
          label={copyLabel}
        />
      </dd>
    </div>
  );
}

export default async function SecretStoresPage() {
  const [stores, quotaSummary, transportKeys] = await Promise.all([
    listSecretStores(),
    getBarbicanQuotaSummary(),
    listTransportKeys(),
  ]);

  return (
    <div className="min-w-0 max-w-screen-xl space-y-6">
      <h1 className="text-2xl font-semibold">Access and Storage</h1>
      <EffectiveQuotas summary={quotaSummary} />
      <DetailSection title="Secret stores">
        {stores.status !== "available" ? (
          <SectionNotice>{storeStatusMessage[stores.status]}</SectionNotice>
        ) : stores.value.length === 0 ? (
          <p className="px-3 py-6 text-sm text-muted-foreground">
            No secret stores were returned.
          </p>
        ) : (
          <div className="divide-y">
            {stores.value.map((store) => (
              <article key={store.id} className="min-w-0 space-y-3 px-3 py-4">
                <div className="flex min-w-0 items-start gap-3">
                  <span className="flex size-9 shrink-0 items-center justify-center rounded-md border bg-muted/30">
                    <DatabaseZap
                      className="size-4 text-muted-foreground"
                      aria-hidden="true"
                    />
                  </span>
                  <div className="flex min-w-0 flex-wrap items-center gap-2">
                    <h3 className="min-w-0 text-sm font-medium wrap-anywhere">
                      {store.name}
                    </h3>
                    <BarbicanStatus status={store.status} />
                    {store.global_default ? (
                      <Badge variant="outline">Global default</Badge>
                    ) : null}
                  </div>
                </div>
                <dl className="grid min-w-0 gap-3 sm:grid-cols-2">
                  <ReferenceField
                    label="ID"
                    value={store.id}
                    copyLabel="Copy secret store ID"
                  />
                  <ReferenceField
                    label="Reference"
                    value={store.secret_store_ref}
                    copyLabel="Copy secret store reference"
                  />
                  <div className="min-w-0 wrap-anywhere">
                    <dt className="text-xs text-muted-foreground">
                      Store plugin
                    </dt>
                    <dd className="mt-1 text-sm">
                      {store.secret_store_plugin || "Not reported"}
                    </dd>
                  </div>
                  <div className="min-w-0 wrap-anywhere">
                    <dt className="text-xs text-muted-foreground">
                      Crypto plugin
                    </dt>
                    <dd className="mt-1 text-sm">
                      {store.crypto_plugin || "Not reported"}
                    </dd>
                  </div>
                </dl>
              </article>
            ))}
          </div>
        )}
      </DetailSection>
      <DetailSection title="Transport keys">
        {transportKeys.status !== "available" ? (
          <SectionNotice>
            {transportStatusMessage[transportKeys.status]}
          </SectionNotice>
        ) : transportKeys.value.items.length === 0 ? (
          <p className="px-3 py-6 text-sm text-muted-foreground">
            No transport keys were returned by Barbican.
          </p>
        ) : (
          <div className="divide-y">
            {transportKeys.value.total > transportKeys.value.items.length ? (
              <p className="px-3 py-2 text-xs text-muted-foreground">
                Showing {countFormat.format(transportKeys.value.items.length)}{" "}
                of {countFormat.format(transportKeys.value.total)} transport
                keys
              </p>
            ) : null}
            {transportKeys.value.items.map((key) => (
              <div
                key={key.id}
                className="flex min-w-0 items-start gap-3 px-3 py-4"
              >
                <span className="flex size-9 shrink-0 items-center justify-center rounded-md border bg-muted/30">
                  <KeyRound
                    className="size-4 text-muted-foreground"
                    aria-hidden="true"
                  />
                </span>
                <dl className="grid min-w-0 flex-1 gap-3 sm:grid-cols-2">
                  <ReferenceField
                    label="ID"
                    value={key.id}
                    copyLabel="Copy transport key ID"
                  />
                  <ReferenceField
                    label="Reference"
                    value={key.transport_key_ref}
                    copyLabel="Copy transport key reference"
                  />
                </dl>
              </div>
            ))}
          </div>
        )}
      </DetailSection>
    </div>
  );
}
