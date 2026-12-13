import Link from "next/link";
import type { ComponentType } from "react";
import {
  ChevronRight,
  CircleAlert,
  Container,
  Database,
  FolderTree,
  Globe2,
  HardDrive,
  ImageIcon,
  KeyRound,
  Layers,
  Network,
  Server,
  Waypoints,
  Vault,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { PersonalResources } from "@/components/overview/PersonalResources";
import { ProjectHealth } from "@/components/overview/ProjectHealth";
import { RecentOperations } from "@/components/overview/RecentOperations";
import { cn } from "@/lib/utils";
import type { OperationalFeed } from "@/lib/openstack/operational";
import type { OverviewService } from "@/lib/openstack/overview";
import { quotaPercentage, type QuotaMetric } from "@/lib/openstack/quota";
import type {
  NavigationDestination,
  NavigationDestinationId,
} from "@/lib/navigation-destinations";
import type {
  ServiceDirectoryId,
  ServiceDirectoryItem,
} from "@/lib/openstack/service-directory";
import type { ResourcePreference } from "@/lib/resource-preferences";
import {
  quotaToneBarClasses,
  serviceAccentClasses,
  type ServiceAccent,
} from "@/lib/ui-color-tokens";

const quickAccess = [
  {
    label: "Instances",
    destination: "compute.instances",
    href: "/compute/instances",
    icon: Server,
    accent: "compute",
  },
  {
    label: "Volumes",
    destination: "compute.volumes",
    href: "/compute/volumes",
    icon: HardDrive,
    accent: "storage",
  },
  {
    label: "Networks",
    destination: "networking.networks",
    href: "/networking/networks",
    icon: Network,
    accent: "network",
  },
  {
    label: "Images",
    destination: "compute.images",
    href: "/compute/images",
    icon: ImageIcon,
    accent: "image",
  },
  {
    label: "Kubernetes",
    destination: "kubernetes.clusters",
    href: "/kubernetes",
    icon: Container,
    accent: "kubernetes",
  },
  {
    label: "Buckets",
    destination: "object-storage.buckets",
    href: "/object-storage/buckets",
    icon: Database,
    accent: "object-storage",
  },
] satisfies Array<{
  label: string;
  destination: NavigationDestinationId;
  href: string;
  icon: ComponentType<{ className?: string }>;
  accent: ServiceAccent;
}>;

export function quickAccessForDestinations(
  navigationDestinations: NavigationDestination[],
) {
  const destinationStatus = new Map(
    navigationDestinations.map((destination) => [
      destination.id,
      destination.status,
    ]),
  );
  return quickAccess.filter(({ destination }) => {
    const status = destinationStatus.get(destination);
    return status === "available" || status === "unknown";
  });
}

const serviceIcons: Record<
  OverviewService["id"],
  ComponentType<{ className?: string }>
> = {
  compute: Server,
  storage: HardDrive,
  network: Network,
  "shared-file-system": FolderTree,
  "container-infra": Container,
  "load-balancing": Waypoints,
  "key-manager": Vault,
};

const serviceDirectoryIcons: Record<
  ServiceDirectoryId,
  ComponentType<{ className?: string }>
> = {
  compute: Server,
  networking: Network,
  kubernetes: Container,
  "object-storage": Database,
  identity: KeyRound,
  orchestration: Layers,
  dns: Globe2,
  "shared-file-system": FolderTree,
  "key-manager": Vault,
};

function formatValue(value: number, unit?: string) {
  const formatted = new Intl.NumberFormat("en", {
    maximumFractionDigits: Number.isInteger(value) ? 0 : 1,
  }).format(value);
  return unit ? `${formatted} ${unit}` : formatted;
}

function QuotaBar({ metric }: { metric: QuotaMetric }) {
  const percentage = quotaPercentage(metric);
  const limitLabel =
    metric.limit < 0 ? "Unlimited" : formatValue(metric.limit, metric.unit);
  const color = quotaToneBarClasses[metric.level];

  return (
    <Link
      href={metric.href}
      className="group block rounded-md px-2 py-2.5 transition-colors hover:bg-muted/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
    >
      <div className="flex items-baseline justify-between gap-3 text-sm">
        <span className="min-w-0 truncate text-muted-foreground group-hover:text-foreground">
          {metric.label}
        </span>
        <span className="shrink-0 font-medium tabular-nums">
          {formatValue(metric.used, metric.unit)}
          <span className="font-normal text-muted-foreground">
            {" "}
            / {limitLabel}
          </span>
        </span>
      </div>
      <div
        className={cn(
          "mt-2 h-1.5 overflow-hidden rounded-full bg-muted",
          metric.level === "unlimited" &&
            "border-y border-dashed border-status-success-border bg-status-success-soft",
        )}
        role={percentage === null ? undefined : "progressbar"}
        aria-label={`${metric.label} quota usage`}
        aria-valuemin={percentage === null ? undefined : 0}
        aria-valuemax={percentage === null ? undefined : 100}
        aria-valuenow={percentage === null ? undefined : Math.round(percentage)}
      >
        <div
          className={cn("h-full rounded-full transition-[width]", color)}
          style={{ width: `${percentage ?? 0}%` }}
        />
      </div>
      {metric.reserved > 0 ? (
        <div className="mt-1.5 text-xs text-muted-foreground">
          {formatValue(metric.reserved, metric.unit)} reserved
        </div>
      ) : null}
    </Link>
  );
}

function ResourceGroup({ service }: { service: OverviewService }) {
  const Icon = serviceIcons[service.id];

  return (
    <div className="grid gap-4 border-b px-4 py-5 last:border-b-0 sm:grid-cols-[180px_minmax(0,1fr)_auto] sm:items-center">
      <div className="flex items-center gap-3">
        <div className="flex size-9 items-center justify-center rounded-md bg-muted text-muted-foreground">
          <Icon className="size-4" />
        </div>
        <div>
          <div className="text-sm font-medium">{service.label}</div>
          <div className="text-xs text-muted-foreground">
            {service.status === "available" ? "Current usage" : service.message}
          </div>
        </div>
      </div>
      {service.status === "available" ? (
        <div
          className={cn(
            "grid gap-x-6 gap-y-3",
            service.metrics.length === 1
              ? "grid-cols-1"
              : service.metrics.length === 2
                ? "grid-cols-2"
                : "grid-cols-2 sm:grid-cols-3",
          )}
        >
          {service.metrics.slice(0, 3).map((metric) => (
            <div key={metric.id} className="min-w-0">
              <div className="truncate text-xs text-muted-foreground">
                {metric.label}
              </div>
              <div className="mt-1 text-lg font-semibold tabular-nums">
                {formatValue(metric.used, metric.unit)}
              </div>
            </div>
          ))}
        </div>
      ) : (
        <div className="text-sm text-muted-foreground">Usage unavailable</div>
      )}
      <Link
        href={service.href}
        className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground"
      >
        View
        <ChevronRight className="size-4" />
      </Link>
    </div>
  );
}

export function OverviewDashboard({
  services,
  operationalFeed,
  serviceDirectory,
  navigationDestinations,
  pinnedResources,
  recentResources,
}: {
  services: OverviewService[];
  operationalFeed: OperationalFeed;
  serviceDirectory: ServiceDirectoryItem[];
  navigationDestinations: NavigationDestination[];
  pinnedResources: ResourcePreference[];
  recentResources: ResourcePreference[];
}) {
  const unavailable = services.filter(
    (service) => service.status !== "available",
  );
  const availableDirectoryServices = serviceDirectory.filter(
    (service) => service.status === "available",
  ).length;
  const directoryStatusUnknown = serviceDirectory.some(
    (service) => service.status === "unknown",
  );
  const visibleQuickAccess = quickAccessForDestinations(navigationDestinations);

  return (
    <div className="space-y-8">
      <div className="grid items-start gap-8 xl:grid-cols-[minmax(0,1.3fr)_minmax(0,1fr)]">
        <ProjectHealth feed={operationalFeed} quotaServices={services} />
        <RecentOperations />
      </div>

      {visibleQuickAccess.length > 0 && (
        <section aria-labelledby="quick-access-heading" className="space-y-3">
          <h2 id="quick-access-heading" className="text-sm font-semibold">
            Quick access
          </h2>
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 xl:grid-cols-6">
            {visibleQuickAccess.map(({ label, href, icon: Icon, accent }) => (
              <Link
                key={href}
                href={href}
                className="flex min-h-12 min-w-0 items-center gap-2.5 rounded-md border bg-surface px-2.5 py-2 transition-colors hover:bg-muted/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <span
                  className={cn(
                    "flex size-7 shrink-0 items-center justify-center rounded-md",
                    serviceAccentClasses[accent],
                  )}
                >
                  <Icon className="size-4" aria-hidden="true" />
                </span>
                <span className="min-w-0 text-sm font-medium wrap-anywhere">
                  {label}
                </span>
              </Link>
            ))}
          </div>
        </section>
      )}

      <PersonalResources
        initialPinned={pinnedResources}
        initialRecent={recentResources}
      />

      <div className="grid gap-10 xl:grid-cols-[minmax(0,0.9fr)_minmax(0,1.1fr)]">
        <section
          aria-labelledby="resources-heading"
          className="min-w-0 space-y-3"
        >
          <div>
            <h2 id="resources-heading" className="text-sm font-semibold">
              Resource overview
            </h2>
            <p className="mt-1 text-sm text-muted-foreground">
              Usage reported by OpenStack services
            </p>
          </div>
          <div className="overflow-hidden rounded-md border bg-surface">
            {services.map((service) => (
              <ResourceGroup key={service.id} service={service} />
            ))}
          </div>
        </section>

        <section
          aria-labelledby="capacity-heading"
          className="min-w-0 space-y-3"
        >
          <div className="flex items-end justify-between gap-4">
            <div>
              <h2 id="capacity-heading" className="text-sm font-semibold">
                Capacity
              </h2>
              <p className="mt-1 text-sm text-muted-foreground">
                Project quota consumption
              </p>
            </div>
            <div className="flex items-center gap-2">
              {unavailable.length > 0 ? (
                <Badge variant="outline">
                  {unavailable.length} unavailable
                </Badge>
              ) : null}
              <Link
                href="/quotas"
                className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground"
              >
                View all quotas
                <ChevronRight className="size-4" />
              </Link>
            </div>
          </div>
          <div className="grid gap-2 lg:grid-cols-2 xl:grid-cols-1 2xl:grid-cols-2">
            {services.map((service) => (
              <div
                key={service.id}
                className="min-w-0 rounded-md border bg-surface p-3"
              >
                <div className="flex h-8 items-center justify-between px-2">
                  <h3 className="text-xs font-semibold uppercase text-muted-foreground">
                    {service.label}
                  </h3>
                  {service.status !== "available" ? (
                    <CircleAlert className="size-4 text-muted-foreground" />
                  ) : null}
                </div>
                {service.status === "available" ? (
                  <div>
                    {service.metrics.slice(0, 3).map((metric) => (
                      <QuotaBar key={metric.id} metric={metric} />
                    ))}
                    {service.metrics.length > 3 ? (
                      <Link
                        href="/quotas"
                        className="mx-2 mt-1 inline-flex text-xs text-muted-foreground hover:text-foreground"
                      >
                        {service.metrics.length - 3} more quotas
                      </Link>
                    ) : null}
                  </div>
                ) : (
                  <div className="px-2 py-4 text-sm text-muted-foreground">
                    {service.message}
                  </div>
                )}
              </div>
            ))}
          </div>
        </section>
      </div>

      <section aria-labelledby="services-heading" className="space-y-3 pb-4">
        <div className="flex items-center justify-between gap-3">
          <h2 id="services-heading" className="text-sm font-semibold">
            Services
          </h2>
          <Badge variant="outline" className="font-normal">
            {directoryStatusUnknown
              ? "Catalog status unknown"
              : `${availableDirectoryServices} of ${serviceDirectory.length} available`}
          </Badge>
        </div>
        <div className="grid border-y sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-6">
          {serviceDirectory.map((service, index) => {
            const Icon = serviceDirectoryIcons[service.id];
            const className = cn(
              "flex items-center gap-3 border-b px-3 py-4 text-sm transition-colors hover:bg-muted/50 sm:border-r",
              index >= serviceDirectory.length - 2 && "sm:border-b-0",
              index % 2 === 1 && "sm:border-r-0",
              index >= 3 ? "lg:border-b-0" : "lg:border-b",
              index % 3 === 2 ? "lg:border-r-0" : "lg:border-r",
              "xl:border-b-0 xl:border-r",
              index === serviceDirectory.length - 1 && "xl:border-r-0",
              service.status === "unavailable" &&
                "cursor-not-allowed bg-muted/20 text-muted-foreground hover:bg-muted/20",
            );
            const content = (
              <>
                <Icon className="size-4 shrink-0 text-muted-foreground" />
                <span className="min-w-0 flex-1 truncate font-medium">
                  {service.label}
                </span>
                {service.status === "available" ? (
                  <ChevronRight className="size-4 shrink-0 text-muted-foreground" />
                ) : (
                  <Badge variant="outline" className="shrink-0 font-normal">
                    {service.status === "unavailable"
                      ? "Unavailable"
                      : "Unknown"}
                  </Badge>
                )}
              </>
            );

            return service.status === "unavailable" ? (
              <div
                key={service.id}
                aria-disabled="true"
                title={service.message}
                className={className}
              >
                {content}
              </div>
            ) : (
              <Link
                key={service.id}
                href={service.href}
                title={service.message}
                className={className}
              >
                {content}
              </Link>
            );
          })}
        </div>
      </section>
    </div>
  );
}
