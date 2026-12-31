import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
import {
  Breadcrumb,
  BreadcrumbItem,
  BreadcrumbLink,
  BreadcrumbList,
  BreadcrumbPage,
  BreadcrumbSeparator,
} from "@/components/ui/breadcrumb";
import { Fragment, Suspense } from "react";
import { cn } from "@/lib/utils";

const serviceNames: Record<string, string> = {
  compute: "Compute",
  kubernetes: "Kubernetes",
  "object-storage": "Object Storage",
  identity: "Identity",
  "application-credentials": "Application Credentials",
  buckets: "Buckets",
  roles: "Roles",
  orchestration: "Orchestration",
  dns: "DNS",
  zones: "Zones",
  "shared-zones": "Shared Zones",
  transfers: "Transfers",
  recordsets: "Recordsets",
  imports: "Imports",
  "shared-file-systems": "Shared File System",
  "key-manager": "Key Manager",
  secrets: "Secrets",
  containers: "Containers",
  orders: "Orders",
  "secret-stores": "Access and Storage",
  shares: "Shares",
  "recycle-bin": "Recycle bin",
  "share-networks": "Share Networks",
  "security-services": "Security Services",
  "user-messages": "User Messages",
  clusters: "Clusters",
  templates: "Templates",
  topology: "Topology",
  instances: "Instances",
  "server-groups": "Server Groups",
  instance: "Instance",
  "instance-flavors": "Instance Flavors",
  usage: "Usage",
  networks: "Networks",
  resources: "Networks",
  routers: "Routers",
  ports: "Ports",
  "floating-ips": "Floating IPs",
  "load-balancers": "Load Balancers",
  listeners: "Listeners",
  pools: "Pools",
  volumes: "Volumes",
  messages: "Messages",
  snapshots: "Snapshots",
  images: "Images",
  "incoming-shares": "Incoming Shares",
  "key-pairs": "Key Pairs",
  "security-groups": "Security Groups",
  "address-groups": "Address Groups",
  "address-scopes": "Address Scopes",
  "qos-policies": "QoS Policies",
  "subnet-pools": "Subnet Pools",
  "rbac-policies": "RBAC Policies",
  overview: "Overview",
  "node-groups": "Node Groups",
  storage: "Storage",
  security: "Security",
  "add-ons": "Add-ons",
  components: "Components",
  networking: "Networking",
  authority: "Authority",
  template: "Template",
  labels: "Labels",
  notifications: "Notifications",
};

export function Breadcrumbs({
  singleLine = false,
}: { singleLine?: boolean } = {}) {
  const pathname = usePathname();
  const segments = pathname.split("/").filter(Boolean);

  if (segments.length === 0) {
    return null;
  }

  return (
    <Breadcrumb className={singleLine ? "min-w-0" : undefined}>
      <BreadcrumbList className={singleLine ? "flex-nowrap" : undefined}>
        <BreadcrumbItem>
          <BreadcrumbLink asChild>
            <Link href="/">Home</Link>
          </BreadcrumbLink>
        </BreadcrumbItem>
        {segments.map((segment, index) => {
          const instanceDetail =
            index === 2 &&
            segments[0] === "compute" &&
            segments[1] === "instances";
          const loadBalancerSection =
            index === 3 &&
            (segment === "listeners" || segment === "pools") &&
            segments[0] === "networking" &&
            segments[1] === "load-balancers";
          const href = loadBalancerSection
            ? `/${segments.slice(0, index).join("/")}#${segment}`
            : "/" + segments.slice(0, index + 1).join("/");
          const isLast = index === segments.length - 1;
          const label =
            segment === "shared" &&
            segments[0] === "networking" &&
            segments[1] === "networks"
              ? "Shared networks"
              : serviceNames[segment] || segment;
          const longIdentifier = label === segment && segment.length > 16;

          return (
            <Fragment key={segment + index}>
              <BreadcrumbSeparator
                className={singleLine ? "shrink-0" : undefined}
              />
              <BreadcrumbItem
                className={cn(
                  singleLine && "min-w-0",
                  singleLine && longIdentifier && "shrink-[12]",
                )}
              >
                {isLast ? (
                  <BreadcrumbPage
                    className={singleLine ? "truncate" : undefined}
                    title={label}
                  >
                    {label}
                  </BreadcrumbPage>
                ) : instanceDetail ? (
                  <Suspense
                    fallback={
                      <span className={singleLine ? "truncate" : undefined}>
                        {label}
                      </span>
                    }
                  >
                    <InstanceBreadcrumbLink
                      href={href}
                      label={label}
                      singleLine={singleLine}
                    />
                  </Suspense>
                ) : (
                  <BreadcrumbLink
                    asChild
                    className={singleLine ? "truncate" : undefined}
                    title={label}
                  >
                    <Link href={href}>{label}</Link>
                  </BreadcrumbLink>
                )}
              </BreadcrumbItem>
            </Fragment>
          );
        })}
      </BreadcrumbList>
    </Breadcrumb>
  );
}

function InstanceBreadcrumbLink({
  href,
  label,
  singleLine,
}: {
  href: string;
  label: string;
  singleLine: boolean;
}) {
  const search = useSearchParams();
  const scope = new URLSearchParams();
  // Keep even malformed scope parameters so navigation cannot bypass recovery.
  for (const key of ["project", "region"]) {
    for (const value of search.getAll(key)) scope.append(key, value);
  }
  return (
    <BreadcrumbLink
      asChild
      className={singleLine ? "truncate" : undefined}
      title={label}
    >
      <Link href={scope.size ? `${href}?${scope}` : href} prefetch={false}>
        {label}
      </Link>
    </BreadcrumbLink>
  );
}
