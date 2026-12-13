import { useQuery } from "@tanstack/react-query";
import bytes from "bytes";
import type { ReactNode } from "react";

import SecurityGroupListByNames from "@/components/Instance/GroupList";
import { InstanceFault } from "@/components/Instance/InstanceFault";
import {
  InstanceDiagnostics,
  InstanceInfo,
} from "@/components/Instance/InstanceInfo";
import { ServerIPAddresses } from "@/components/Instance/IpAddressList";
import VolumeInfo from "@/components/Instance/VolumeInfo";
import {
  formatUtcTimestamp,
  normalizeOpenStackTimestamp,
} from "@/lib/openstack/time";
import type { AddressItem, Server } from "@/types/openstack";
import type { ResolvedServerFlavor } from "@/lib/openstack/server-flavor";
import { ResourceLink } from "@/components/resources/ResourceLink";
import {
  ResourceDetailFact,
  ResourceDetailSummary,
} from "@/components/resources/ResourceDetailSections";
import type { OpenStackFeatureSupport } from "@/lib/openstack/capabilities";
import { imageQueryOptions } from "@/hooks/queries/useImages";
import { useInstanceVolumeReads } from "@/hooks/queries/useInstanceVolumeReads";
import { resourceDetailHref } from "@/lib/resource-detail-paths";

interface InstanceOverviewProps {
  projectId?: string;
  regionId?: string;
  server: Server;
  flavor: ResolvedServerFlavor;
  attachmentPolicySupport: OpenStackFeatureSupport;
}

function primaryAddress(addresses: AddressItem[]) {
  return (
    addresses.find((address) => address["OS-EXT-IPS:type"] === "floating") ??
    addresses.find((address) => address.version === 4) ??
    addresses[0]
  );
}

export function InstanceOverview({
  projectId,
  regionId,
  server,
  flavor: resolvedFlavor,
  attachmentPolicySupport,
}: InstanceOverviewProps) {
  const addresses = Object.values(server.addresses).flat();
  const address = primaryAddress(addresses);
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
      <InstanceFault server={server} />

      <ResourceDetailSummary>
        <dl className="grid grid-cols-2 gap-4 lg:grid-cols-4">
          <ResourceDetailFact
            label="Flavor"
            detail={
              flavor
                ? `${flavor.vcpus} vCPU · ${bytes(flavor.ram * 1024 * 1024, { unitSeparator: " " })} RAM`
                : undefined
            }
          >
            {resolvedFlavor.id ? (
              <ResourceLink
                href={`/compute/instance-flavors/${encodeURIComponent(resolvedFlavor.id)}`}
              >
                {resolvedFlavor.name}
              </ResourceLink>
            ) : (
              resolvedFlavor.name
            )}
          </ResourceDetailFact>
          <ResourceDetailFact
            label="Primary address"
            detail={
              address
                ? `${addresses.length} ${addresses.length === 1 ? "address" : "addresses"}`
                : undefined
            }
          >
            {address ? (
              <span className="font-mono text-xs">{address.addr}</span>
            ) : (
              "No address"
            )}
          </ResourceDetailFact>
          <ResourceDetailFact label="Boot source" detail={bootDetail}>
            {bootSource}
          </ResourceDetailFact>
          <ResourceDetailFact
            label="Availability zone"
            detail={
              server.created ? (
                <time dateTime={normalizeOpenStackTimestamp(server.created)}>
                  Created {formatUtcTimestamp(server.created)}
                </time>
              ) : undefined
            }
          >
            {server["OS-EXT-AZ:availability_zone"] || "Not reported"}
          </ResourceDetailFact>
        </dl>
      </ResourceDetailSummary>

      <div className="grid gap-6 xl:grid-cols-2">
        <div className="min-w-0 space-y-6">
          <VolumeInfo
            server={server}
            regionId={regionId}
            projectId={projectId}
            attachmentPolicySupport={attachmentPolicySupport}
            bootImage={bootImage}
            storage={storage}
          />
          <InstanceInfo
            server={server}
            regionId={regionId}
            projectId={projectId}
          />
        </div>
        <div className="min-w-0 space-y-6">
          <ServerIPAddresses server={server} />
          <SecurityGroupListByNames
            server={server}
            regionId={regionId}
            projectId={projectId}
          />
        </div>
      </div>
      <InstanceDiagnostics server={server} />
    </div>
  );
}
