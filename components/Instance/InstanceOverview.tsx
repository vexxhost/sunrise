import { useQuery } from "@tanstack/react-query";
import { formatDistanceToNow, parseISO } from "date-fns";
import bytes from "bytes";
import type { ReactNode } from "react";
import {
  CircleAlert,
  Cpu,
  HardDrive,
  MapPin,
  Network,
  type LucideIcon,
} from "lucide-react";

import SecurityGroupListByNames from "@/components/Instance/GroupList";
import { InstanceInfo } from "@/components/Instance/InstanceInfo";
import { ServerIPAddresses } from "@/components/Instance/IpAddressList";
import VolumeInfo from "@/components/Instance/VolumeInfo";
import { normalizeOpenStackTimestamp } from "@/lib/openstack/time";
import type { AddressItem, Server } from "@/types/openstack";
import type { ResolvedServerFlavor } from "@/lib/openstack/server-flavor";
import { ResourceLink } from "@/components/resources/ResourceLink";
import type { OpenStackFeatureSupport } from "@/lib/openstack/capabilities";
import { imageQueryOptions } from "@/hooks/queries/useImages";
import { useInstanceVolumeReads } from "@/hooks/queries/useInstanceVolumeReads";
import { resourceDetailHref } from "@/lib/resource-detail-paths";
import { cn } from "@/lib/utils";

interface InstanceOverviewProps {
  projectId?: string;
  regionId?: string;
  server: Server;
  flavor: ResolvedServerFlavor;
  attachmentPolicySupport: OpenStackFeatureSupport;
}

interface SummaryItemProps {
  icon: LucideIcon;
  label: string;
  value: ReactNode;
  detail: ReactNode;
}

function SummaryItem({ icon: Icon, label, value, detail }: SummaryItemProps) {
  return (
    <div className="min-w-0 bg-background p-4">
      <div className="flex items-center gap-2 text-xs font-medium text-muted-foreground">
        <Icon className="size-4" />
        {label}
      </div>
      <div className="mt-2 truncate text-base font-semibold">{value}</div>
      <p
        className={cn(
          "mt-1 text-xs text-muted-foreground",
          typeof detail === "string" ? "truncate" : "[overflow-wrap:anywhere]",
        )}
        title={typeof detail === "string" ? detail : undefined}
      >
        {detail}
      </p>
    </div>
  );
}

function flattenAddresses(server: Server): AddressItem[] {
  return Object.values(server.addresses).flat();
}

function primaryAddress(server: Server) {
  const addresses = flattenAddresses(server);
  return (
    addresses.find((address) => address["OS-EXT-IPS:type"] === "floating") ??
    addresses.find((address) => address.version === 4) ??
    addresses[0]
  );
}

function instanceAge(server: Server) {
  try {
    return formatDistanceToNow(
      parseISO(normalizeOpenStackTimestamp(server.created)),
    );
  } catch {
    return "Unknown age";
  }
}

function ServerFault({ server }: { server: Server }) {
  if (server.status.toUpperCase() !== "ERROR") return null;

  return (
    <section
      className="border-y border-destructive/40 bg-destructive/5 px-4 py-3"
      aria-labelledby="server-fault-title"
    >
      <div className="flex items-start gap-3">
        <CircleAlert className="mt-0.5 size-5 shrink-0 text-destructive" />
        <div className="min-w-0">
          <h2
            id="server-fault-title"
            className="text-sm font-semibold text-destructive"
          >
            Instance error
          </h2>
          <p className="mt-1 text-sm">
            {server.fault?.message ||
              "Nova reported an error without additional details."}
          </p>
          {server.fault?.details ? (
            <details className="mt-2 text-xs text-muted-foreground">
              <summary className="cursor-pointer font-medium text-foreground">
                Technical details
              </summary>
              <pre className="mt-2 max-h-48 overflow-auto whitespace-pre-wrap font-mono">
                {server.fault.details}
              </pre>
            </details>
          ) : null}
        </div>
      </div>
    </section>
  );
}

export function InstanceOverview({
  projectId,
  regionId,
  server,
  flavor: resolvedFlavor,
  attachmentPolicySupport,
}: InstanceOverviewProps) {
  const addresses = flattenAddresses(server);
  const address = primaryAddress(server);
  const storage = useInstanceVolumeReads(server, regionId, projectId);
  const volumeCount = storage.volumeReads.length;
  const flavor = server.flavor;
  const imageId = server.image ? server.image.id : undefined;
  const canReadImage = Boolean(imageId && regionId && projectId);
  const imageQuery = useQuery({
    ...imageQueryOptions(regionId, projectId, imageId ?? ""),
    enabled: canReadImage,
    retry: false,
  });
  const image =
    canReadImage && imageQuery.isSuccess && imageQuery.data?.id === imageId
      ? imageQuery.data
      : undefined;
  const bootImage = imageId
    ? {
        id: imageId,
        name: image ? image.name || "Unnamed image" : undefined,
        loading:
          canReadImage && imageQuery.isPending && !imageQuery.errorUpdatedAt,
        retrying: imageQuery.isFetching,
        onRetry: canReadImage ? () => void imageQuery.refetch() : undefined,
      }
    : undefined;
  let bootSource: ReactNode = volumeCount ? "Volume-backed" : "Unknown";
  const attachedVolumes = `${volumeCount} attached ${volumeCount === 1 ? "volume" : "volumes"}`;
  let bootDetail: ReactNode = attachedVolumes;
  if (bootImage) {
    bootDetail = `Image-backed · ${attachedVolumes}`;
    bootSource = bootImage.name ? (
      <ResourceLink
        href={resourceDetailHref("image", bootImage.id)}
        title={bootImage.name}
      >
        {bootImage.name}
      </ResourceLink>
    ) : bootImage.loading ? (
      "Loading image..."
    ) : (
      "Image unavailable"
    );
  } else {
    const source = storage.rootVolumeImage;
    if (source?.image_id) {
      const name = source.image_name || source.image_id;
      bootDetail = (
        <>
          Source image:{" "}
          <ResourceLink
            href={resourceDetailHref("image", source.image_id)}
            className="text-foreground"
            title={name}
          >
            {name}
          </ResourceLink>
        </>
      );
    } else if (source?.image_name) {
      bootDetail = `Source image: ${source.image_name}`;
    }
  }

  return (
    <div className="space-y-6">
      <ServerFault server={server} />

      <section aria-labelledby="instance-summary-title">
        <h2 id="instance-summary-title" className="sr-only">
          Instance at a glance
        </h2>
        <div className="grid grid-cols-2 gap-px overflow-hidden rounded-md border bg-border xl:grid-cols-4">
          <SummaryItem
            icon={Cpu}
            label="Compute"
            value={
              resolvedFlavor.id ? (
                <ResourceLink
                  href={`/compute/instance-flavors/${encodeURIComponent(resolvedFlavor.id)}`}
                >
                  {resolvedFlavor.name}
                </ResourceLink>
              ) : (
                resolvedFlavor.name
              )
            }
            detail={`${flavor.vcpus} vCPU · ${bytes(flavor.ram * 1024 * 1024, { unitSeparator: " " })} RAM`}
          />
          <SummaryItem
            icon={Network}
            label="Primary address"
            value={address?.addr || "No address"}
            detail={`${addresses.length} ${addresses.length === 1 ? "address" : "addresses"} attached`}
          />
          <SummaryItem
            icon={HardDrive}
            label="Boot source"
            value={bootSource}
            detail={bootDetail}
          />
          <SummaryItem
            icon={MapPin}
            label="Placement"
            value={server["OS-EXT-AZ:availability_zone"] || "Default zone"}
            detail={`Created ${instanceAge(server)} ago`}
          />
        </div>
      </section>

      <div className="grid gap-6 xl:grid-cols-2">
        <div className="space-y-6">
          <InstanceInfo
            server={server}
            regionId={regionId}
            projectId={projectId}
          />
          <ServerIPAddresses server={server} />
        </div>
        <div className="space-y-6">
          <VolumeInfo
            server={server}
            regionId={regionId}
            projectId={projectId}
            attachmentPolicySupport={attachmentPolicySupport}
            bootImage={bootImage}
            storage={storage}
          />
          <SecurityGroupListByNames
            server={server}
            regionId={regionId}
            projectId={projectId}
          />
        </div>
      </div>
    </div>
  );
}
