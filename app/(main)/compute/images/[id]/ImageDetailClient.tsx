"use client";

import { useCallback, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { useQueryClient, useSuspenseQuery } from "@tanstack/react-query";
import { Download, Trash2 } from "lucide-react";
import bytes from "bytes";
import { imageQueryOptions } from "@/hooks/queries/useImages";
import { useDialogFocusReturn } from "@/hooks/useDialogFocusReturn";
import type { Image } from "@/types/openstack";
import { DetailField, DetailSection } from "@/components/Instance/DetailFields";
import { EditActionButton } from "@/components/resources/EditActionButton";
import { RecentResourceTracker } from "@/components/resources/RecentResourceTracker";
import { ResourceLink } from "@/components/resources/ResourceLink";
import { MutationAlert } from "@/components/mutations/MutationAlert";
import { ProgressStatusBadge } from "@/components/resources/ProgressStatusBadge";
import { ImageImportActivity } from "@/components/Image/ImageImportActivity";
import { ImageResourceTag } from "@/components/Image/ImageResourceTag";
import { ImageSharing } from "@/components/Image/ImageSharing";
import { Badge } from "@/components/ui/badge";
import { imageOperatingSystem } from "@/lib/openstack/image-metadata";
import { canDownloadImage, glanceImageDownloadHref } from "@/lib/openstack/glance-image-download";
import { novaImageSource, soleNovaBootSnapshotId } from "@/lib/openstack/nova-image-source";
import { imageListHref, resourceDetailHref } from "@/lib/resource-detail-paths";
import { Button, buttonVariants } from "@/components/ui/button";
import {
  ImageMutationDialog,
  type ImageMutationKind,
} from "@/components/Image/ImageMutationDialog";
import {
  canDeleteImage,
  canEditImage,
  isImageTransitioning,
  isProjectOwnedImage,
} from "@/lib/openstack/image-lifecycle";

interface ImageDetailClientProps {
  imageId: string;
  regionId?: string;
  projectId?: string;
}

const CORE_IMAGE_FIELDS = new Set([
  "id",
  "name",
  "owner",
  "status",
  "visibility",
  "container_format",
  "disk_format",
  "size",
  "virtual_size",
  "min_disk",
  "min_ram",
  "checksum",
  "os_hash_algo",
  "os_hash_value",
  "created_at",
  "updated_at",
  "protected",
  "os_hidden",
  "tags",
  "locations",
  "direct_url",
  "file",
  "schema",
  "self",
]);

function formatBytes(value: number | null | undefined) {
  if (value === null || value === undefined) return null;
  return `${bytes(value, { unitSeparator: " " })} (${value} bytes)`;
}

function renderValue(value: unknown) {
  if (value === null || value === undefined || value === "") return "-";
  if (typeof value === "boolean") return value ? "Yes" : "No";
  if (typeof value === "string" || typeof value === "number") return String(value);
  if (Array.isArray(value)) {
    if (value.length === 0) return "-";
    return value.every((item) => typeof item === "string")
      ? value.join(", ")
      : JSON.stringify(value, null, 2);
  }

  return JSON.stringify(value, null, 2);
}

export function ImageDetailClient({
  imageId,
  regionId,
  projectId,
}: ImageDetailClientProps) {
  const queryClient = useQueryClient();
  const router = useRouter();
  const headingRef = useRef<HTMLHeadingElement>(null);
  const { triggerRef, onCloseAutoFocus, skipFocusReturn } = useDialogFocusReturn(
    () => headingRef.current,
  );
  const query = useMemo(
    () => imageQueryOptions(regionId, projectId, imageId),
    [imageId, projectId, regionId],
  );
  const { data: image } = useSuspenseQuery({
    ...query,
    refetchInterval: ({ state }) =>
      state.data && isImageTransitioning(state.data) ? 5_000 : false,
    refetchOnReconnect: false,
    refetchOnWindowFocus: false,
  });
  const [action, setAction] = useState<ImageMutationKind | null>(null);
  const refreshAfterAction = useCallback(async () => {
    if (action !== "delete") {
      await queryClient.invalidateQueries({ queryKey: query.queryKey });
    }
    await queryClient.invalidateQueries({
      queryKey: [regionId, projectId, "images"],
    });
  }, [action, projectId, query.queryKey, queryClient, regionId]);
  function navigateAfterDelete() {
    skipFocusReturn();
    router.replace(imageListHref());
  }

  const customProperties = useMemo(() => {
    return Object.entries(image)
      .filter(([key]) => !CORE_IMAGE_FIELDS.has(key))
      .sort(([left], [right]) => left.localeCompare(right));
  }, [image]);
  const source = novaImageSource(image);
  const bootSnapshotId = source === "volume-snapshot" ? soleNovaBootSnapshotId(image.block_device_mapping) : null;

  return (
    <div className="max-w-screen-xl space-y-4">
      <RecentResourceTracker
        kind="image"
        id={image.id}
        name={image.name || "Unnamed image"}
      />
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div className="min-w-0 space-y-1">
          <h1
            ref={headingRef}
            tabIndex={-1}
            className="truncate text-2xl font-semibold tracking-tight"
          >
            {image.name || "Unnamed image"}
          </h1>
          <p className="truncate font-mono text-sm text-muted-foreground">{image.id}</p>
        </div>
        <div className="flex gap-2">
          {projectId && regionId && canDownloadImage(image) ? (
            <a
              href={glanceImageDownloadHref(image.id, projectId, regionId)}
              className={buttonVariants({ variant: "outline", size: "icon-lg" })}
              aria-label="Download image"
              title="Download image"
              target="_blank"
              rel="noopener noreferrer"
            >
              <Download />
            </a>
          ) : null}
          <EditActionButton
            className="h-10"
            label="Edit image"
            aria-haspopup="dialog"
            disabled={!canEditImage(image, projectId)}
            onClick={(event) => {
              triggerRef.current = event.currentTarget;
              setAction("edit");
            }}
          />
          <Button
            variant="outline"
            size="icon-lg"
            aria-label="Delete image"
            aria-haspopup="dialog"
            title="Delete image"
            disabled={!canDeleteImage(image, projectId)}
            onClick={(event) => {
              triggerRef.current = event.currentTarget;
              setAction("delete");
            }}
            tone="danger"
          >
            <Trash2 className="size-4" />
          </Button>
        </div>
      </div>

      {source === "volume-snapshot" ? (
        <MutationAlert variant="info" title="Volume-backed instance snapshot">
          <p>This Glance record references Cinder volume snapshots and does not provide a standalone boot disk.</p>
          <ResourceLink
            href={bootSnapshotId ? resourceDetailHref("instance-snapshot", bootSnapshotId) : "/compute/snapshots"}
            className="mt-1 underline underline-offset-4"
          >
            {bootSnapshotId ? "View boot volume snapshot" : "View volume snapshots"}
          </ResourceLink>
        </MutationAlert>
      ) : null}

      <div className="space-y-6 rounded-md border bg-card p-4 text-card-foreground">
        <DetailSection title="Image">
          <DetailField label="Name">{image.name}</DetailField>
          <DetailField label="ID" className="font-mono text-xs">
            {image.id}
          </DetailField>
          <DetailField label="Status">
            {isImageTransitioning(image) ? (
              <ProgressStatusBadge label={image.status.replace(/_/g, " ")} />
            ) : (
              <Badge variant={image.status === "active" ? "default" : "secondary"}>
                {image.status}
              </Badge>
            )}
          </DetailField>
          <DetailField label="Visibility">{image.visibility}</DetailField>
          {source === "disk-snapshot" ? <DetailField label="Source">Instance snapshot</DetailField> : null}
          <DetailField label="Operating System">{imageOperatingSystem(image)}</DetailField>
          <DetailField label="Owner" className="font-mono text-xs">
            {image.owner}
          </DetailField>
          <DetailField label="Protected">{renderValue(image.protected)}</DetailField>
          <DetailField label="Hidden">{renderValue(image.os_hidden)}</DetailField>
          <DetailField label="Tags">
            {image.tags.length ? (
              <span className="flex flex-wrap gap-1">
                {image.tags.map((tag) => (
                  <ImageResourceTag key={tag} tag={tag} />
                ))}
              </span>
            ) : (
              "-"
            )}
          </DetailField>
          <DetailField label="Created">{image.created_at}</DetailField>
          <DetailField label="Updated">{image.updated_at}</DetailField>
        </DetailSection>

        {regionId && projectId && image.visibility === "shared" ? (
          <ImageSharing
            getFocusFallback={() => headingRef.current}
            key={`${regionId}:${projectId}:${image.id}`}
            imageId={image.id}
            isOwner={isProjectOwnedImage(image, projectId)}
            projectId={projectId}
            regionId={regionId}
          />
        ) : null}

        {regionId && projectId && isProjectOwnedImage(image, projectId) ? (
          <ImageImportActivity
            key={image.id}
            imageId={image.id}
            importing={image.status === "importing"}
            projectId={projectId}
            regionId={regionId}
          />
        ) : null}

        <DetailSection title="Format And Size">
          <DetailField label="Disk Format">{image.disk_format}</DetailField>
          <DetailField label="Container Format">{image.container_format}</DetailField>
          <DetailField label="Size">{formatBytes(image.size)}</DetailField>
          <DetailField label="Virtual Size">{formatBytes(image.virtual_size)}</DetailField>
          <DetailField label="Minimum Disk">{image.min_disk} GB</DetailField>
          <DetailField label="Minimum Memory">{image.min_ram} MB</DetailField>
        </DetailSection>

        <DetailSection title="Integrity">
          <DetailField label="Checksum" className="font-mono text-xs">
            {image.checksum}
          </DetailField>
          <DetailField label="Hash Algorithm" className="font-mono text-xs">
            {image.os_hash_algo}
          </DetailField>
          <DetailField label="Hash Value" className="font-mono text-xs">
            {image.os_hash_value}
          </DetailField>
        </DetailSection>

        <DetailSection title="Locations">
          <DetailField label="File" className="font-mono text-xs">
            {image.file}
          </DetailField>
          <DetailField label="Self" className="font-mono text-xs">
            {image.self}
          </DetailField>
          <DetailField label="Direct URL" className="font-mono text-xs">
            {image.direct_url}
          </DetailField>
          <DetailField label="Schema" className="font-mono text-xs">
            {image.schema}
          </DetailField>
        </DetailSection>

        <DetailSection title="Properties">
          {customProperties.length > 0 ? (
            customProperties.map(([key, value]) => (
              <DetailField key={key} label={key} className="font-mono text-xs">
                {renderValue(value)}
              </DetailField>
            ))
          ) : (
            <DetailField label="Custom properties">-</DetailField>
          )}
        </DetailSection>
      </div>
      {action ? (
        <ImageMutationDialog
          key={`${action}-${image.id}`}
          action={action}
          images={[image]}
          onCloseAutoFocus={onCloseAutoFocus}
          projectId={projectId}
          regionId={regionId}
          onComplete={refreshAfterAction}
          onDeleteSuccess={navigateAfterDelete}
          onOpenChange={() => setAction(null)}
        />
      ) : null}
    </div>
  );
}
