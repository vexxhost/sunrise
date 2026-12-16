import { quotaPercentage, type QuotaMetric } from "@/lib/openstack/quota";
import { quotaToneBarClasses } from "@/lib/ui-color-tokens";
import { cn } from "@/lib/utils";

const quotaNumber = new Intl.NumberFormat("en", { maximumFractionDigits: 1 });

export function formatQuotaValue(value: number, unit?: string) {
  const formatted = quotaNumber.format(value);
  return unit ? `${formatted} ${unit}` : formatted;
}

export function QuotaUsage({
  metric,
  className,
}: {
  metric: QuotaMetric;
  className?: string;
}) {
  const consumed = formatQuotaValue(metric.used + metric.reserved, metric.unit);
  const percentage = quotaPercentage(metric);
  const limit =
    metric.limit < 0
      ? "Unlimited"
      : metric.limit === 0
        ? "Disabled"
        : formatQuotaValue(metric.limit, metric.unit);

  return (
    <div className={cn("min-w-0 max-w-full", className)}>
      <div className="flex flex-wrap items-baseline gap-x-1 gap-y-0.5 text-xs wrap-anywhere tabular-nums">
        <span className="font-medium">{consumed}</span>
        {percentage !== null ? (
          <span className="text-muted-foreground">/</span>
        ) : null}
        <span
          className={cn(
            "text-muted-foreground",
            percentage === null && "basis-full",
          )}
        >
          {limit}
        </span>
      </div>
      {percentage !== null ? (
        <div
          className="mt-2 h-1.5 overflow-hidden rounded-full bg-muted"
          role="meter"
          aria-label={`${metric.label} effective quota usage`}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={Math.round(percentage)}
          aria-valuetext={`${consumed} of ${limit}`}
        >
          <div
            className={cn(
              "h-full rounded-full",
              quotaToneBarClasses[metric.level],
            )}
            style={{ width: `${percentage}%` }}
          />
        </div>
      ) : metric.limit < 0 ? (
        <div className="mt-2 h-1.5 rounded-full border-y border-dashed border-status-success-border bg-status-success-soft" />
      ) : null}
    </div>
  );
}
