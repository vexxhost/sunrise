import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { ResourceDiagnostics } from "@/components/resources/ResourceDetailSections";
import { getNovaBootImageProperties } from "@/lib/openstack/nova-boot-image-properties-actions";
import {
  bootImagePropertyLabels,
  readBootImageProperties,
  type BootImageProperties as PropertyValues,
  type BootImageProperty,
} from "@/lib/openstack/boot-image-properties";
import type { Image, VolumeImageMetadata } from "@/types/openstack";

export function BootImageProperties({
  serverId,
  serverUpdated,
  novaImageId,
  rootImage,
  currentImage,
  currentImageLoading,
  regionId,
  projectId,
}: {
  serverId: string;
  serverUpdated: string;
  novaImageId?: string;
  rootImage?: VolumeImageMetadata;
  currentImage?: Image;
  currentImageLoading?: boolean;
  regionId?: string;
  projectId?: string;
}) {
  const [open, setOpen] = useState(false);
  const nova = useQuery({
    queryKey: [
      regionId,
      projectId,
      "server",
      serverId,
      "boot-image-properties",
      novaImageId,
      serverUpdated,
    ],
    queryFn: () =>
      getNovaBootImageProperties(
        { regionId, projectId: projectId! },
        { serverId, imageId: novaImageId! },
      ),
    enabled: Boolean(open && novaImageId && regionId && projectId),
    retry: false,
  });
  const fromRoot = !novaImageId;
  const stored = fromRoot
    ? readBootImageProperties(rootImage)
    : nova.isSuccess
      ? nova.data
      : null;
  if (fromRoot && (!stored || Object.keys(stored).length === 0)) return null;

  return (
    <ResourceDiagnostics label="Boot image properties" onOpenChange={setOpen}>
      {open &&
        (stored && Object.keys(stored).length > 0 ? (
          <BootImageComparison
            stored={stored}
            source={fromRoot ? "Stored on root volume" : "Stored by Nova"}
            current={
              currentImage ? readBootImageProperties(currentImage) : undefined
            }
            currentImageLoading={currentImageLoading}
          />
        ) : (
          <p role="status" className="px-1 text-sm text-muted-foreground">
            {nova.isFetching
              ? "Loading stored image properties..."
              : stored
                ? "No boot image properties recorded."
                : "Stored image properties unavailable."}
          </p>
        ))}
    </ResourceDiagnostics>
  );
}

function BootImageComparison({
  source,
  stored,
  current,
  currentImageLoading,
}: {
  source: string;
  stored: PropertyValues;
  current?: PropertyValues;
  currentImageLoading?: boolean;
}) {
  return (
    <div className="space-y-2">
      {!current ? (
        <p role="status" className="px-1 text-xs text-muted-foreground">
          {currentImageLoading
            ? "Loading current image..."
            : "Current image unavailable."}
        </p>
      ) : null}
      <table className="w-full table-fixed text-left text-sm wrap-anywhere">
        <thead className="text-xs text-muted-foreground">
          <tr className="border-b">
            <th scope="col" className="px-1 pb-2 font-medium">
              Property
            </th>
            <th scope="col" className="px-1 pb-2 font-medium">
              {source}
            </th>
            {current ? (
              <th scope="col" className="px-1 pb-2 font-medium">
                Current image
              </th>
            ) : null}
          </tr>
        </thead>
        <tbody className="divide-y">
          {(Object.keys(bootImagePropertyLabels) as BootImageProperty[]).map(
            (key) => {
              const value = stored[key];
              if (!value) return null;
              return (
                <tr key={key}>
                  <th
                    scope="row"
                    className="px-1 py-2 font-normal text-muted-foreground"
                  >
                    {bootImagePropertyLabels[key]}
                  </th>
                  <td className="px-1 py-2">{value}</td>
                  {current ? (
                    <td className="px-1 py-2">
                      {current[key] ?? "Not reported"}
                    </td>
                  ) : null}
                </tr>
              );
            },
          )}
        </tbody>
      </table>
    </div>
  );
}
