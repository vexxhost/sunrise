import { ArrowRight } from "lucide-react";
import { formatQuotaValue, QuotaUsage } from "@/components/quotas/QuotaUsage";
import { ResourceLink } from "@/components/resources/ResourceLink";
import type { QuotaMetric } from "@/lib/openstack/quota";

const backupQuotaFields = [
  { id: "backups", label: "Volume backups" },
  { id: "backup_gigabytes", label: "Backup storage" },
] as const;

export function BackupQuotas({
  metrics,
  state,
}: {
  metrics: readonly QuotaMetric[];
  state: "loading" | "available" | "unavailable";
}) {
  return (
    <section
      aria-labelledby="backup-quota-heading"
      className="space-y-2 border-y py-3"
    >
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <h2 id="backup-quota-heading" className="text-sm font-semibold">
          Backup quotas
        </h2>
        <ResourceLink
          href="/quotas"
          className="inline-flex items-center gap-1 text-xs text-muted-foreground"
        >
          Project quotas <ArrowRight className="size-3" aria-hidden />
        </ResourceLink>
      </div>
      <dl
        className="grid max-w-xl grid-cols-2 gap-4"
        aria-busy={state === "loading"}
      >
        {backupQuotaFields.map(({ id, label }) => {
          const metric =
            state === "available"
              ? metrics.find((item) => item.id === id)
              : undefined;
          return (
            <div key={id} className="min-w-0 space-y-1">
              <dt className="text-xs font-medium text-muted-foreground">
                {label}
              </dt>
              <dd className="min-h-12 space-y-1.5">
                {metric ? (
                  <>
                    <QuotaUsage metric={metric} />
                    <div className="flex flex-wrap gap-x-2 gap-y-0.5 text-xs text-muted-foreground tabular-nums">
                      <span>
                        {formatQuotaValue(metric.used, metric.unit)} used
                      </span>
                      <span>
                        {formatQuotaValue(metric.reserved, metric.unit)}{" "}
                        reserved
                      </span>
                    </div>
                  </>
                ) : (
                  <p className="text-xs text-muted-foreground">
                    {state === "loading"
                      ? "Loading"
                      : state === "unavailable"
                        ? "Unavailable"
                        : "Not reported"}
                  </p>
                )}
              </dd>
            </div>
          );
        })}
      </dl>
    </section>
  );
}
