"use client";

import { useState, useTransition } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { CopyPlus, HardDrive, Plus } from "lucide-react";

import { MutationAlert } from "@/components/mutations/MutationAlert";
import { useOperations } from "@/components/operations/OperationsProvider";
import { QuotaImpactPreview } from "@/components/quotas/QuotaImpactPreview";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import {
  volumeAvailabilityZonesQueryOptions,
  volumeTypesQueryOptions,
} from "@/hooks/queries/useVolumes";
import {
  projectQuotaQueryOptions,
  quotaQueryUnavailableMessage,
} from "@/hooks/queries/useQuotas";
import { createVolumeAction } from "@/lib/openstack/cinder-actions";
import { useClearCreateActionIntent } from "@/hooks/useClearCreateActionIntent";
import { useDialogFocusReturn } from "@/hooks/useDialogFocusReturn";
import { VOLUME_LIST_ID } from "@/lib/resource-detail-paths";
import { normalizeMutationProjectId } from "@/lib/mutations";
import {
  cinderVolumeSize,
  MAX_CINDER_VOLUME_SIZE_GIB,
} from "@/lib/openstack/cinder-volume-extend-receipt";
import { volumeMetadataSchema } from "@/lib/openstack/cinder-volume-metadata";
import { isAvailableDetachedVolume } from "@/lib/openstack/storage-lifecycle";
import type { Snapshot, Volume } from "@/types/openstack";
import {
  VolumeMetadataFields,
  type VolumeMetadataIssue,
  type VolumeMetadataRow,
} from "./VolumeMetadataFields";
import {
  cinderVolumeQuotaImpacts,
  quotaImpactIssues,
  quotaUnavailableReason,
} from "@/lib/openstack/quota-impact";

type VolumeFormSource =
  | {
      kind: "snapshot";
      resource: Pick<
        Snapshot,
        | "id"
        | "name"
        | "size"
        | "status"
        | "os-extended-snapshot-attributes:project_id"
      >;
    }
  | {
      kind: "volume";
      resource: Pick<
        Volume,
        | "id"
        | "name"
        | "size"
        | "status"
        | "attachments"
        | "os-vol-tenant-attr:tenant_id"
      >;
    };

interface VolumeActionsProps {
  focusAfterCloseId?: string;
  initiallyOpen?: boolean;
  projectId?: string;
  regionId?: string;
  source?: VolumeFormSource;
}

const INITIAL_FORM = {
  name: "",
  description: "",
  size: "1",
  volumeType: "default",
  availabilityZone: "default",
};

export function VolumeActions({
  focusAfterCloseId = VOLUME_LIST_ID,
  initiallyOpen = false,
  projectId,
  regionId,
  source,
}: VolumeActionsProps) {
  const queryClient = useQueryClient();
  const { registerOperation } = useOperations();
  const clearCreateActionIntent = useClearCreateActionIntent();
  const { triggerRef, onCloseAutoFocus } = useDialogFocusReturn(() =>
    document.getElementById(focusAfterCloseId),
  );
  const cloning = source?.kind === "volume";
  const command = cloning ? "Clone volume" : "Create volume";
  const minimumSize = source?.resource.size ?? 1;
  const sourceOwner =
    source?.kind === "volume"
      ? source.resource["os-vol-tenant-attr:tenant_id"]
      : source?.resource["os-extended-snapshot-attributes:project_id"];
  const activeProject = normalizeMutationProjectId(projectId);
  const sourceReady =
    !source ||
    ((source.kind === "volume"
      ? isAvailableDetachedVolume(source.resource)
      : source.resource.status === "available") &&
      cinderVolumeSize.safeParse(minimumSize).success &&
      Boolean(activeProject) &&
      normalizeMutationProjectId(sourceOwner) === activeProject);
  const [open, setOpen] = useState(initiallyOpen);
  const [form, setForm] = useState(() => ({
    ...INITIAL_FORM,
    size: String(minimumSize),
  }));
  const [metadata, setMetadata] = useState<VolumeMetadataRow[]>([]);
  const [metadataIssue, setMetadataIssue] =
    useState<VolumeMetadataIssue | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();
  const types = useQuery({
    ...volumeTypesQueryOptions(regionId, projectId),
    enabled: open && !source && Boolean(regionId),
  });
  const zones = useQuery({
    ...volumeAvailabilityZonesQueryOptions(regionId, projectId),
    enabled: open && !source && Boolean(regionId),
  });
  const quota = useQuery({
    ...projectQuotaQueryOptions(regionId, projectId, "storage"),
    enabled: open && Boolean(regionId && projectId),
  });
  const size = Number(form.size);
  const sizeValid =
    cinderVolumeSize.safeParse(size).success && size >= minimumSize;
  const selectedType = source
    ? undefined
    : types.data?.find(({ id }) => id === form.volumeType);
  const quotaMetrics =
    quota.data?.status === "available" ? quota.data.metrics : [];
  const quotaImpacts = cinderVolumeQuotaImpacts(
    quotaMetrics,
    size,
    selectedType?.name,
  );
  const quotaIssues = quotaImpactIssues(quotaImpacts);
  const quotaUnavailableMessage = quotaQueryUnavailableMessage(
    quota,
    "Block Storage quotas are unavailable. Cinder will validate the request when it is submitted.",
  );
  const typeQuotaReasons = new Map(
    (types.data ?? []).map((type) => {
      const reason = quotaUnavailableReason(
        cinderVolumeQuotaImpacts(quotaMetrics, size, type.name),
      );
      return [type.id, reason ? `Insufficient ${reason} quota` : null];
    }),
  );

  const setDialogOpen = (nextOpen: boolean) => {
    setOpen(nextOpen);
    if (!nextOpen && !source) clearCreateActionIntent();
    setError(null);
    if (nextOpen) {
      setForm({ ...INITIAL_FORM, size: String(minimumSize) });
      setMetadata([]);
      setMetadataIssue(null);
    }
  };

  const handleSubmit = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (
      isPending ||
      !projectId ||
      !regionId ||
      !sourceReady ||
      !sizeValid ||
      quotaIssues.length
    )
      return;
    const parsedMetadata = volumeMetadataSchema.safeParse(metadata);
    if (!parsedMetadata.success) {
      const {
        message,
        path: [index, field],
      } = parsedMetadata.error.issues[0];
      if (typeof index === "number" && (field === "key" || field === "value")) {
        setMetadataIssue({ index, field, message });
        event.currentTarget
          .querySelector<HTMLInputElement>(
            `[data-volume-metadata-${field}="${index}"]`,
          )
          ?.focus();
      } else {
        setMetadataIssue({ message });
      }
      return;
    }

    startTransition(async () => {
      setError(null);
      const result = await createVolumeAction(
        { projectId, regionId },
        {
          name: form.name,
          description: form.description || undefined,
          size: form.size,
          volumeType:
            source || form.volumeType === "default"
              ? undefined
              : form.volumeType,
          availabilityZone:
            source || form.availabilityZone === "default"
              ? undefined
              : form.availabilityZone,
          metadata: parsedMetadata.data.length
            ? parsedMetadata.data
            : undefined,
          snapshotId:
            source?.kind === "snapshot" ? source.resource.id : undefined,
          sourceVolumeId:
            source?.kind === "volume" ? source.resource.id : undefined,
        },
      );

      if (!result.ok) {
        setError(result.error.message);
        return;
      }

      if (result.data.volumeId && result.scope.regionId) {
        registerOperation({
          kind: "volume-create",
          scope: {
            regionId: result.scope.regionId,
            projectId: result.scope.projectId,
          },
          resourceId: result.data.volumeId,
          name: form.name.trim(),
          requestId: result.requestId,
        });
      }

      startTransition(() => setDialogOpen(false));
      void queryClient.invalidateQueries({
        queryKey: [regionId, projectId, "volumes"],
      });
      void queryClient.invalidateQueries({
        queryKey: [regionId, projectId, "project-quotas", "storage"],
      });
    });
  };

  return (
    <>
      <Button
        disabled={!projectId || !regionId || !sourceReady}
        variant={source ? "outline" : "default"}
        aria-haspopup="dialog"
        aria-label={cloning ? command : undefined}
        title={cloning ? command : undefined}
        className={cloning ? "sm:w-auto sm:px-4" : undefined}
        onClick={(event) => {
          triggerRef.current = event.currentTarget;
          setDialogOpen(true);
        }}
        size={cloning ? "icon-lg" : "lg"}
      >
        {cloning ? (
          <CopyPlus className="size-4" />
        ) : source ? (
          <HardDrive className="size-4" />
        ) : (
          <Plus className="size-4" />
        )}
        {cloning ? <span className="hidden sm:inline">Clone</span> : command}
      </Button>

      <Dialog
        open={open}
        onOpenChange={(open) => !isPending && setDialogOpen(open)}
      >
        <DialogContent
          className="max-h-[calc(100dvh-2rem)] max-w-3xl overflow-y-auto"
          onCloseAutoFocus={onCloseAutoFocus}
          showCloseButton={!isPending}
        >
          <form className="space-y-5" onSubmit={handleSubmit}>
            <DialogHeader>
              <DialogTitle className="flex items-center gap-2">
                <HardDrive className="size-5" />
                {source?.kind === "snapshot"
                  ? "Create volume from snapshot"
                  : command}
              </DialogTitle>
              <DialogDescription>
                {source
                  ? "Cinder creates a separate volume and selects its type and availability zone."
                  : "Provision project block storage. Cinder selects the default type and availability zone unless you override them."}
              </DialogDescription>
            </DialogHeader>

            <div className="grid gap-4 md:grid-cols-2">
              {source ? (
                <dl className="min-w-0 space-y-1 md:col-span-2">
                  <dt className="text-sm font-medium">Source {source.kind}</dt>
                  <dd className="text-sm text-muted-foreground wrap-anywhere">
                    {source.resource.name || source.resource.id} (
                    {source.resource.size} GiB)
                  </dd>
                </dl>
              ) : null}
              <div className="space-y-1.5 md:col-span-2">
                <Label htmlFor="volume-name">Name</Label>
                <Input
                  id="volume-name"
                  autoFocus
                  maxLength={255}
                  value={form.name}
                  onChange={(event) =>
                    setForm((current) => ({
                      ...current,
                      name: event.target.value,
                    }))
                  }
                  disabled={isPending}
                  required
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="volume-size">Capacity (GiB)</Label>
                <Input
                  id="volume-size"
                  aria-describedby={source ? "volume-size-minimum" : undefined}
                  aria-invalid={
                    Boolean(source && form.size && size < minimumSize) ||
                    undefined
                  }
                  type="number"
                  min={minimumSize}
                  max={MAX_CINDER_VOLUME_SIZE_GIB}
                  step={1}
                  value={form.size}
                  onChange={(event) =>
                    setForm((current) => ({
                      ...current,
                      size: event.target.value,
                    }))
                  }
                  disabled={isPending}
                  required
                />
                {source ? (
                  <p
                    id="volume-size-minimum"
                    className="text-xs text-muted-foreground"
                  >
                    Minimum {minimumSize} GiB
                  </p>
                ) : null}
              </div>
              {!source ? (
                <div className="space-y-1.5">
                  <Label htmlFor="volume-type">Type</Label>
                  <Select
                    value={form.volumeType}
                    onValueChange={(volumeType) =>
                      setForm((current) => ({ ...current, volumeType }))
                    }
                    disabled={isPending || types.isLoading}
                  >
                    <SelectTrigger id="volume-type">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="default">Project default</SelectItem>
                      {(types.data ?? []).map((type) => {
                        const reason = typeQuotaReasons.get(type.id);
                        return (
                          <SelectItem
                            key={type.id}
                            value={type.id}
                            textValue={type.name}
                            disabled={Boolean(reason)}
                            className="py-2"
                          >
                            <span className="flex min-w-0 flex-col">
                              <span className="truncate">{type.name}</span>
                              {reason ? (
                                <span className="truncate text-xs text-status-danger">
                                  {reason}
                                </span>
                              ) : null}
                            </span>
                          </SelectItem>
                        );
                      })}
                    </SelectContent>
                  </Select>
                </div>
              ) : null}
              {!source ? (
                <div className="space-y-1.5 md:col-span-2">
                  <Label htmlFor="volume-zone">Availability zone</Label>
                  <Select
                    value={form.availabilityZone}
                    onValueChange={(availabilityZone) =>
                      setForm((current) => ({ ...current, availabilityZone }))
                    }
                    disabled={isPending || zones.isLoading}
                  >
                    <SelectTrigger id="volume-zone">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="default">Scheduler default</SelectItem>
                      {(zones.data ?? []).map((zone) => (
                        <SelectItem key={zone.zoneName} value={zone.zoneName}>
                          {zone.zoneName}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              ) : null}
              <div className="space-y-1.5 md:col-span-2">
                <Label htmlFor="volume-description">Description</Label>
                <Textarea
                  id="volume-description"
                  maxLength={255}
                  value={form.description}
                  onChange={(event) =>
                    setForm((current) => ({
                      ...current,
                      description: event.target.value,
                    }))
                  }
                  disabled={isPending}
                />
              </div>
            </div>

            <VolumeMetadataFields
              rows={metadata}
              onChange={(rows) => {
                setMetadata(rows);
                setMetadataIssue(null);
              }}
              issue={metadataIssue}
              disabled={isPending}
            />

            <QuotaImpactPreview
              impacts={quotaImpacts}
              loading={quota.isLoading}
              unavailableMessage={quotaUnavailableMessage}
              description={
                source
                  ? "Cinder also checks quotas for the inherited volume type."
                  : "The request must fit aggregate Block Storage quotas and any limits configured for the selected volume type."
              }
            />

            {error ? <MutationAlert>{error}</MutationAlert> : null}

            {!sourceReady ? (
              <MutationAlert>
                The source {source?.kind} is not available for volume creation.
              </MutationAlert>
            ) : null}

            {quotaIssues.length ? (
              <MutationAlert>{quotaIssues.join(" ")}</MutationAlert>
            ) : null}

            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                onClick={() => setDialogOpen(false)}
                disabled={isPending}
              >
                Cancel
              </Button>
              <Button
                type="submit"
                loading={isPending}
                disabled={
                  !form.name.trim() ||
                  !sourceReady ||
                  !sizeValid ||
                  quotaIssues.length > 0
                }
              >
                {isPending ? (cloning ? "Cloning" : "Creating") : command}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </>
  );
}
