import Link from "next/link";
import { formatDistanceToNow } from "date-fns";
import {
  Activity,
  ChevronDown,
  ChevronRight,
  CircleAlert,
  CircleCheck,
  CircleHelp,
  KeyRound,
  TriangleAlert,
} from "lucide-react";
import { cn } from "@/lib/utils";
import type {
  OperationalCategory,
  OperationalFeed,
  OperationalSignal,
  OperationalSourceStatus,
} from "@/lib/openstack/operational";
import type { OverviewService } from "@/lib/openstack/overview";
import {
  formatUtcTimestamp,
  normalizeOpenStackTimestamp,
} from "@/lib/openstack/time";

const signalIcons = {
  quota: Activity,
  resource: CircleAlert,
  operation: TriangleAlert,
  credential: KeyRound,
  service: CircleAlert,
} satisfies Record<OperationalCategory, typeof Activity>;

const coverageLabels: Record<OperationalSourceStatus, string> = {
  available: "Available",
  forbidden: "Permission required",
  unavailable: "Unavailable",
  error: "Incomplete",
};

function HealthSignal({ signal }: { signal: OperationalSignal }) {
  const Icon = signalIcons[signal.category];
  const date =
    signal.timestamp && new Date(normalizeOpenStackTimestamp(signal.timestamp));
  const dateTime =
    date && Number.isFinite(date.getTime()) ? date.toISOString() : undefined;

  return (
    <li>
      <Link
        href={signal.href}
        className="group flex items-start gap-3 px-2 py-3 transition-colors hover:bg-muted/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
      >
        <span
          className={cn(
            "flex size-8 shrink-0 items-center justify-center rounded-md",
            signal.severity === "critical"
              ? "bg-status-danger-soft text-status-danger"
              : "bg-status-warning-soft text-status-warning",
          )}
        >
          <Icon className="size-4" aria-hidden="true" />
        </span>
        <span className="min-w-0 flex-1">
          <span className="block text-sm font-medium wrap-anywhere group-hover:underline">
            {signal.title}
          </span>
          <span className="mt-0.5 block text-sm text-muted-foreground wrap-anywhere">
            {signal.detail}
          </span>
          <span className="mt-1 flex flex-wrap gap-x-3 gap-y-1 text-xs text-muted-foreground">
            <span>{signal.service}</span>
            <span>
              {signal.severity === "critical" ? "Critical" : "Warning"}
            </span>
            {dateTime && date && (
              <time dateTime={dateTime} title={formatUtcTimestamp(dateTime)}>
                {signal.timestampKind === "expires" ? "Expires " : ""}
                {formatDistanceToNow(date, { addSuffix: true })}
              </time>
            )}
          </span>
        </span>
        <ChevronRight
          className="mt-2 size-4 shrink-0 text-muted-foreground"
          aria-hidden="true"
        />
      </Link>
    </li>
  );
}

export function ProjectHealth({
  feed,
  quotaServices,
}: {
  feed: OperationalFeed;
  quotaServices: OverviewService[];
}) {
  const coverage = [
    { label: "Resource checks", checks: feed.sources },
    { label: "Quota checks", checks: quotaServices },
  ].filter(({ checks }) => checks.length > 0);
  const checks = coverage.flatMap(({ checks }) => checks);
  const available = checks.filter(
    ({ status }) => status === "available",
  ).length;
  const complete = available > 0 && available === checks.length;
  const EmptyIcon = complete ? CircleCheck : CircleHelp;
  const critical = feed.signals.filter(
    ({ severity }) => severity === "critical",
  ).length;
  const warnings = feed.signals.length - critical;
  const preview = feed.signals.slice(0, 4);
  const remaining = feed.signals.slice(4);

  return (
    <section
      aria-labelledby="project-health-heading"
      className="min-w-0 space-y-3"
    >
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <h2 id="project-health-heading" className="text-sm font-semibold">
          Project health
        </h2>
        {feed.signals.length > 0 && (
          <div className="flex flex-wrap gap-x-3 text-xs font-medium">
            {critical > 0 && (
              <span className="text-status-danger">{critical} critical</span>
            )}
            {warnings > 0 && (
              <span className="text-status-warning">
                {warnings} {warnings === 1 ? "warning" : "warnings"}
              </span>
            )}
          </div>
        )}
      </div>

      <div className="border-y">
        {preview.length ? (
          <ul className="divide-y">
            {preview.map((signal) => (
              <HealthSignal key={signal.id} signal={signal} />
            ))}
          </ul>
        ) : (
          <div className="flex min-h-14 items-center gap-3 px-2 py-3 text-sm font-medium">
            <EmptyIcon
              aria-hidden="true"
              className={cn(
                "size-5 shrink-0",
                complete ? "text-status-success" : "text-muted-foreground",
              )}
            />
            {complete
              ? "No issues detected"
              : available > 0
                ? "No issues detected in available checks"
                : "No checks available"}
          </div>
        )}

        {remaining.length > 0 && (
          <details className="group border-t">
            <summary className="flex min-h-10 cursor-pointer list-none items-center gap-2 px-2 text-sm font-medium hover:bg-muted/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring [&::-webkit-details-marker]:hidden">
              <ChevronDown
                aria-hidden="true"
                className="size-4 shrink-0 group-open:rotate-180"
              />
              {remaining.length} more{" "}
              {remaining.length === 1 ? "issue" : "issues"}
            </summary>
            <ul className="divide-y border-t">
              {remaining.map((signal) => (
                <HealthSignal key={signal.id} signal={signal} />
              ))}
            </ul>
          </details>
        )}

        {checks.length > 0 && (
          <details className="group border-t">
            <summary className="flex min-h-10 cursor-pointer list-none flex-wrap items-center gap-x-2 gap-y-1 px-2 py-2 text-sm hover:bg-muted/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring [&::-webkit-details-marker]:hidden">
              <ChevronDown
                aria-hidden="true"
                className="size-4 shrink-0 group-open:rotate-180"
              />
              <span className="font-medium">Check coverage</span>
              <span className="ml-auto text-xs text-muted-foreground tabular-nums">
                {available} of {checks.length} available
              </span>
            </summary>
            <div className="grid gap-5 border-t px-3 py-3 sm:grid-cols-2">
              {coverage.map(({ label, checks }) => (
                <div key={label} className="min-w-0">
                  <h3 className="text-xs font-semibold">{label}</h3>
                  <dl className="mt-1 divide-y">
                    {checks.map((check) => (
                      <div
                        key={check.id}
                        className="grid grid-cols-[minmax(0,1fr)_auto] items-baseline gap-x-3 py-1.5 text-xs"
                      >
                        <dt className="wrap-anywhere">{check.label}</dt>
                        <dd className="text-right text-muted-foreground">
                          {coverageLabels[check.status]}
                        </dd>
                        {check.message && (
                          <dd className="col-span-2 mt-0.5 text-muted-foreground wrap-anywhere">
                            {check.message}
                          </dd>
                        )}
                      </div>
                    ))}
                  </dl>
                </div>
              ))}
            </div>
          </details>
        )}
      </div>
    </section>
  );
}
