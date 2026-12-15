import Link from "next/link";
import type { ComponentType, ReactNode } from "react";
import {
  ArrowRight,
  Camera,
  CircleCheck,
  CircleHelp,
  CircleX,
  Container,
  Cable,
  Database,
  GitBranch,
  Globe,
  HardDrive,
  ImageIcon,
  Plus,
  Route,
  Server,
  Shield,
  Vault,
  Package,
  ScrollText,
  Waypoints,
} from "lucide-react";
import { ProjectContextHeader } from "@/components/overview/ProjectContextHeader";
import { Badge } from "@/components/ui/badge";
import type { CloudContextSnapshot } from "@/lib/cloud-context-snapshot";
import type { ServiceDirectoryId } from "@/lib/openstack/service-directory";
import type { CreateAction } from "@/lib/create-actions";
import { cn } from "@/lib/utils";
import {
  resourceKindLabel,
  resourcePreferenceHref,
  type ResourceKind,
  type ResourcePreference,
} from "@/lib/resource-preferences";
import { quotaToneBarClasses } from "@/lib/ui-color-tokens";

type LandingIcon = ComponentType<{ className?: string }>;

export type ServiceLandingMetric = {
  label: string;
  value: string;
  detail: string;
  icon: LandingIcon;
  utilization?: {
    percentage: number;
    level: "normal" | "warning" | "critical";
  };
};

export type ServiceLandingResource = {
  name: string;
  description: string;
  icon: LandingIcon;
  href?: string;
  meta?: string;
  badge?: string;
  createAction?: CreateAction;
};

function metricGridColumns(count: number) {
  if (count === 2) return "sm:grid-cols-2";
  if (count === 3) return "md:grid-cols-3";
  if (count === 4) return "sm:grid-cols-2 xl:grid-cols-4";
  if (count === 5) return "sm:grid-cols-2 lg:grid-cols-6 xl:grid-cols-5";
  return count > 5 ? "sm:grid-cols-2 xl:grid-cols-4" : undefined;
}

function metricCellColumns(count: number, index: number) {
  if (count !== 5) return undefined;
  if (index < 3) return "lg:col-span-2 xl:col-span-1";
  if (index === 3) return "lg:col-span-3 xl:col-span-1";
  return "sm:col-span-2 lg:col-span-3 xl:col-span-1";
}

const recentResourceIcons: Record<ResourceKind, LandingIcon> = {
  instance: Server,
  volume: HardDrive,
  image: ImageIcon,
  cluster: Container,
  "load-balancer": Waypoints,
  network: GitBranch,
  router: Route,
  port: Cable,
  "floating-ip": Globe,
  "security-group": Shield,
  "dns-zone": Globe,
  bucket: Database,
  share: Database,
  "share-snapshot": Camera,
  secret: Vault,
  "secret-container": Package,
  "secret-order": ScrollText,
};

export function ServiceLandingPage({
  title,
  description,
  context,
  serviceId,
  actions,
  metrics,
  children,
}: {
  title: string;
  description: string;
  context: CloudContextSnapshot;
  serviceId: ServiceDirectoryId;
  actions?: ReactNode;
  metrics: ServiceLandingMetric[];
  children: ReactNode;
}) {
  return (
    <div className="max-w-screen-xl space-y-8">
      <ProjectContextHeader
        title={title}
        description={description}
        context={context}
        serviceId={serviceId}
        actions={actions}
      />

      <section
        aria-label={`${title} summary`}
        className={cn(
          "grid gap-px overflow-hidden rounded-md border bg-border",
          metricGridColumns(metrics.length),
        )}
      >
        {metrics.map((metric, index) => {
          const Icon = metric.icon;
          const utilizationColor = metric.utilization
            ? quotaToneBarClasses[metric.utilization.level]
            : null;
          return (
            <div
              key={metric.label}
              className={cn(
                "min-w-0 bg-surface p-4",
                metricCellColumns(metrics.length, index),
              )}
            >
              <div className="flex items-center gap-2 text-sm text-muted-foreground">
                <Icon className="size-4 shrink-0" aria-hidden="true" />
                <span className="truncate">{metric.label}</span>
              </div>
              <div className="mt-3 text-2xl font-semibold tabular-nums">
                {metric.value}
              </div>
              <p
                className="mt-1 break-words text-xs leading-5 text-muted-foreground"
                title={metric.detail}
              >
                {metric.detail}
              </p>
              {metric.utilization ? (
                <div
                  className="mt-3 h-1.5 overflow-hidden rounded-full bg-muted"
                  role="progressbar"
                  aria-label={`${metric.label} quota utilization`}
                  aria-valuemin={0}
                  aria-valuemax={100}
                  aria-valuenow={Math.round(metric.utilization.percentage)}
                >
                  <div
                    className={cn(
                      "h-full rounded-full transition-[width]",
                      utilizationColor,
                    )}
                    style={{ width: `${metric.utilization.percentage}%` }}
                  />
                </div>
              ) : null}
            </div>
          );
        })}
      </section>

      {children}
    </div>
  );
}

export function ServiceLandingSection({
  title,
  description,
  action,
  children,
}: {
  title: string;
  description?: string;
  action?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className="space-y-3">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 className="text-base font-semibold">{title}</h2>
          {description ? (
            <p className="mt-1 text-sm text-muted-foreground">{description}</p>
          ) : null}
        </div>
        {action ? <div className="shrink-0">{action}</div> : null}
      </div>
      {children}
    </section>
  );
}

export function ServiceAvailabilityPage({
  title,
  description,
  context,
  serviceId,
  resourceLabel,
}: {
  title: string;
  description: string;
  context: CloudContextSnapshot;
  serviceId: ServiceDirectoryId;
  resourceLabel: string;
}) {
  const service = context.services.find((item) => item.id === serviceId);
  const status = service?.status ?? "unknown";
  const StatusIcon =
    status === "available"
      ? CircleCheck
      : status === "unavailable"
        ? CircleX
        : CircleHelp;

  return (
    <div className="max-w-screen-xl space-y-8">
      <ProjectContextHeader
        title={title}
        description={description}
        context={context}
        serviceId={serviceId}
      />
      <section
        className="border-y py-6"
        aria-labelledby={`${serviceId}-status`}
      >
        <div className="flex items-start gap-3">
          <StatusIcon
            className={cn(
              "mt-0.5 size-5 shrink-0",
              status === "available" && "text-status-success",
              status === "unavailable" && "text-status-danger",
              status === "unknown" && "text-muted-foreground",
            )}
            aria-hidden="true"
          />
          <div>
            <h2 id={`${serviceId}-status`} className="font-medium">
              {status === "available"
                ? `${resourceLabel} service is available`
                : status === "unavailable"
                  ? `${resourceLabel} service is unavailable`
                  : `${resourceLabel} availability is unknown`}
            </h2>
            <p className="mt-1 max-w-3xl text-sm text-muted-foreground">
              {service?.message ?? context.catalog.message}
              {status === "available"
                ? ` ${resourceLabel} resource management is planned for a future Sunrise release.`
                : null}
            </p>
          </div>
        </div>
      </section>
    </div>
  );
}

export function ServiceResourceGrid({
  resources,
}: {
  resources: ServiceLandingResource[];
}) {
  return (
    <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
      {resources.map((resource) => {
        const Icon = resource.icon;
        const content = (
          <>
            <div className="flex min-w-0 items-start gap-3">
              <span className="flex size-9 shrink-0 items-center justify-center rounded-md border bg-muted/30 text-muted-foreground">
                <Icon className="size-4" aria-hidden="true" />
              </span>
              <span className="min-w-0 flex-1">
                <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
                  <span className="min-w-0 wrap-anywhere font-medium">
                    {resource.name}
                  </span>
                  {resource.badge ? (
                    <Badge
                      variant="outline"
                      className="shrink-0 text-muted-foreground"
                    >
                      {resource.badge}
                    </Badge>
                  ) : null}
                </span>
                <span className="mt-1 block text-sm leading-5 text-muted-foreground">
                  {resource.description}
                </span>
              </span>
              {resource.href ? (
                <ArrowRight
                  className="mt-1 size-4 shrink-0 text-muted-foreground transition-transform group-hover:translate-x-0.5 group-hover:text-foreground"
                  aria-hidden="true"
                />
              ) : null}
            </div>
            {resource.meta ? (
              <span className="mt-4 block text-xs text-muted-foreground">
                {resource.meta}
              </span>
            ) : null}
          </>
        );

        if (!resource.href)
          return (
            <div
              key={resource.name}
              className="min-h-28 rounded-md border border-dashed p-4 opacity-70"
              aria-disabled="true"
            >
              {content}
            </div>
          );

        const createAvailable =
          resource.createAction?.capability.status === "available";

        return (
          <div
            key={resource.name}
            className="overflow-hidden rounded-md border"
          >
            <Link
              href={resource.href}
              className="group block min-h-28 p-4 transition-colors hover:bg-muted/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
            >
              {content}
            </Link>
            {resource.createAction ? (
              <div className="border-t px-3 py-2">
                {createAvailable ? (
                  <Link
                    href={resource.createAction.href}
                    className="inline-flex min-h-8 items-center gap-1.5 rounded-sm px-2 text-xs font-medium text-primary transition-colors hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    <Plus className="size-3.5" aria-hidden="true" />
                    {resource.createAction.label}
                  </Link>
                ) : (
                  <span
                    className="inline-flex min-h-8 cursor-not-allowed items-center gap-1.5 px-2 text-xs text-muted-foreground"
                    title={resource.createAction.capability.message}
                    aria-disabled="true"
                  >
                    <Plus className="size-3.5" aria-hidden="true" />
                    {resource.createAction.label}
                    <span className="sr-only">
                      {resource.createAction.capability.message}
                    </span>
                  </span>
                )}
              </div>
            ) : null}
          </div>
        );
      })}
    </div>
  );
}

export function ServiceRecentResources({
  resources,
  kinds,
  emptyMessage,
}: {
  resources: ResourcePreference[];
  kinds: ResourceKind[];
  emptyMessage: string;
}) {
  const allowedKinds = new Set(kinds);
  const visibleResources = resources
    .filter((resource) => allowedKinds.has(resource.kind))
    .slice(0, 5);

  return (
    <ServiceLandingSection
      title="Your resources"
      description="Pinned and recently viewed resources in this project and region."
    >
      <div className="overflow-hidden rounded-md border">
        {visibleResources.length ? (
          <ul className="divide-y">
            {visibleResources.map((resource) => {
              const Icon = recentResourceIcons[resource.kind];
              return (
                <li key={`${resource.kind}:${resource.id}`}>
                  <Link
                    href={resourcePreferenceHref(resource)}
                    className="group flex min-h-14 items-center gap-3 px-4 py-3 transition-colors hover:bg-muted/40"
                  >
                    <Icon
                      className="size-4 shrink-0 text-muted-foreground"
                      aria-hidden="true"
                    />
                    <span className="min-w-0 flex-1 truncate font-medium">
                      {resource.name}
                    </span>
                    <span className="shrink-0 text-xs text-muted-foreground">
                      {resourceKindLabel(resource.kind)}
                    </span>
                    <ArrowRight
                      className="size-4 shrink-0 text-muted-foreground transition-transform group-hover:translate-x-0.5 group-hover:text-foreground"
                      aria-hidden="true"
                    />
                  </Link>
                </li>
              );
            })}
          </ul>
        ) : (
          <p className="px-4 py-8 text-center text-sm text-muted-foreground">
            {emptyMessage}
          </p>
        )}
      </div>
    </ServiceLandingSection>
  );
}
