"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useMemo, useRef, useState, useTransition } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Archive,
  ArchiveRestore,
  Camera,
  Check,
  CircleStop,
  HardDrive,
  Lock,
  LockOpen,
  Moon,
  MoreHorizontal,
  Monitor,
  Pause,
  Pencil,
  Play,
  RefreshCw,
  RotateCw,
  Scaling,
  ShieldCheck,
  Tags,
  Trash2,
  Undo2,
  Zap,
} from "lucide-react";

import {
  InstanceLifecycleDialog,
  type InstanceMutationKind,
} from "@/components/Instance/InstanceLifecycleDialog";
import { GlanceImagePicker } from "@/components/Image/GlanceImagePicker";
import { InstanceAttachVolumeDialog } from "@/components/Instance/InstanceAttachVolumeDialog";
import { InstanceIdentityDialog } from "@/components/Instance/InstanceIdentityDialog";
import { InstanceResizeDialog } from "@/components/Instance/InstanceResizeDialog";
import { InstanceSnapshotDialog } from "@/components/Instance/InstanceSnapshotDialog";
import { InstanceSecurityGroupsDialog } from "@/components/Instance/InstanceSecurityGroupsDialog";
import { InstanceTagsDialog } from "@/components/Instance/InstanceTagsDialog";
import { MutationAlert } from "@/components/mutations/MutationAlert";
import { MutationConfirmationDialog } from "@/components/mutations/MutationConfirmationDialog";
import { ResourceLink } from "@/components/resources/ResourceLink";
import { Button, buttonVariants } from "@/components/ui/button";
import { ButtonGroup } from "@/components/ui/button-group";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { getGlanceImageChoice } from "@/lib/openstack/glance-image-picker-actions";
import type { GlanceImageChoice } from "@/lib/openstack/glance-image-picker";
import {
  novaBootVolumeImageBlocker,
  novaDiskImageBlocker,
} from "@/lib/openstack/nova-image-source";
import { resourceDetailHref } from "@/lib/resource-detail-paths";
import { keypairsQueryOptions } from "@/hooks/queries/useServers";
import { getAppQueryClient } from "@/components/Providers/Client";
import {
  globalSearchIndexKey,
  type GlobalSearchIndex,
} from "@/lib/global-search";
import type { InstanceIdentity } from "@/lib/openstack/nova-instance-identity";
import {
  confirmResizeServerAction,
  getNovaRebuildTargetAction,
  rebuildServerAction,
  replaceServerMetadataAction,
  revertResizeServerAction,
} from "@/lib/openstack/nova-actions";
import {
  canDeleteServer,
  canModifyServerAttachments,
  canRebuildServer,
  canResizeServer,
  canResolveServerResize,
  canRunServerLifecycleAction,
  isServerTransitioning,
  markServersTaskStateIfStatus,
  markServerTaskStateIfStatus,
  markServersDeleting,
} from "@/lib/openstack/server-lifecycle";
import type { Server } from "@/types/openstack";

type MetadataEntry = { id: number; key: string; value: string };

interface InstanceDetailActionsProps {
  projectId?: string;
  regionId?: string;
  server: Server;
  lifecycleReadbackPending: boolean;
  onLifecycleActionAccepted: (
    action: InstanceMutationKind,
    ids: readonly string[],
  ) => void;
}

export function InstanceDetailActions({
  projectId,
  regionId,
  server,
  lifecycleReadbackPending,
  onLifecycleActionAccepted,
}: InstanceDetailActionsProps) {
  const router = useRouter();
  const queryClient = useQueryClient();
  const [lifecycleAction, setLifecycleAction] =
    useState<InstanceMutationKind | null>(null);
  const [rebuildOpen, setRebuildOpen] = useState(false);
  const [metadataOpen, setMetadataOpen] = useState(false);
  const [identityOpen, setIdentityOpen] = useState(false);
  const [snapshotOpen, setSnapshotOpen] = useState(false);
  const [resizeOpen, setResizeOpen] = useState(false);
  const [attachVolumeOpen, setAttachVolumeOpen] = useState(false);
  const [securityGroupsOpen, setSecurityGroupsOpen] = useState(false);
  const [tagsOpen, setTagsOpen] = useState(false);
  const [resizeDecision, setResizeDecision] = useState<
    "confirm" | "revert" | null
  >(null);
  const [replacementImage, setReplacementImage] =
    useState<GlanceImageChoice | null>(null);
  const [keyName, setKeyName] = useState("preserve");
  const [preserveEphemeral, setPreserveEphemeral] = useState(false);
  const [rebuildConfirmation, setRebuildConfirmation] = useState("");
  const rebuildInFlight = useRef(false);
  const [metadata, setMetadata] = useState<MetadataEntry[]>([]);
  const [nextMetadataId, setNextMetadataId] = useState(1);
  const [error, setError] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();
  const [resizeDecisionError, setResizeDecisionError] = useState<string | null>(
    null,
  );
  const [resizeDecisionPending, startResizeDecision] = useTransition();

  const originalImageId =
    typeof server.image === "object" ? server.image?.id : undefined;
  const rebuildTarget = useQuery({
    queryKey: [regionId, projectId, "nova-rebuild-target", server.id],
    queryFn: () =>
      getNovaRebuildTargetAction(
        { regionId, projectId: projectId! },
        server.id,
      ),
    enabled: rebuildOpen && Boolean(regionId && projectId),
    retry: false,
    staleTime: 0,
    refetchOnWindowFocus: false,
  });
  const target = rebuildTarget.data?.ok ? rebuildTarget.data.data : null;
  const bootVolume = target?.bootVolume;
  const targetError = rebuildTarget.isError
    ? "Could not verify the rebuild target."
    : rebuildTarget.data && !rebuildTarget.data.ok
      ? rebuildTarget.data.error.message
      : null;
  const originalImage = useQuery({
    queryKey: [regionId, projectId, "glance-image-choice", originalImageId],
    queryFn: () =>
      getGlanceImageChoice(
        { regionId: regionId!, projectId: projectId! },
        originalImageId!,
      ),
    enabled:
      rebuildOpen &&
      Boolean(regionId && projectId && originalImageId) &&
      !replacementImage,
    retry: false,
  });
  const rebuildImage =
    replacementImage ??
    (originalImage.isError ? null : (originalImage.data ?? null));
  const imageRef = novaDiskImageBlocker(rebuildImage?.source)
    ? undefined
    : rebuildImage?.id;
  const volumeImageError =
    bootVolume && rebuildImage && imageRef
      ? novaBootVolumeImageBlocker(rebuildImage, bootVolume.size)
      : null;
  const canSubmitRebuild = Boolean(
    target &&
    !rebuildTarget.isFetching &&
    !targetError &&
    imageRef &&
    !volumeImageError &&
    (!bootVolume || rebuildConfirmation === target.instanceName),
  );
  const { data: keypairs = [] } = useQuery({
    ...keypairsQueryOptions(regionId, projectId),
    enabled: rebuildOpen && Boolean(regionId),
  });

  const openRebuildDialog = () => {
    setReplacementImage(null);
    setKeyName("preserve");
    setPreserveEphemeral(false);
    setRebuildConfirmation("");
    setError(null);
    setRebuildOpen(true);
  };

  const openMetadataDialog = () => {
    const entries = Object.entries(server.metadata ?? {}).map(
      ([key, value], index) => ({
        id: index + 1,
        key,
        value,
      }),
    );
    setMetadata(entries);
    setNextMetadataId(entries.length + 1);
    setError(null);
    setMetadataOpen(true);
  };

  const refresh = async () => {
    await Promise.all([
      queryClient.invalidateQueries({
        queryKey: [regionId, projectId, "server", server.id],
      }),
      queryClient.invalidateQueries({
        queryKey: [regionId, projectId, "servers"],
      }),
      queryClient.invalidateQueries({
        queryKey: ["global-search-index", regionId, projectId],
      }),
      queryClient.invalidateQueries({
        queryKey: [regionId, projectId, "server-actions", server.id],
      }),
      queryClient.invalidateQueries({
        queryKey: [regionId, projectId, "server-interfaces", server.id],
      }),
      queryClient.invalidateQueries({
        queryKey: [regionId, projectId, "volumes"],
      }),
      queryClient.invalidateQueries({
        queryKey: [regionId, projectId, "ports"],
      }),
      queryClient.invalidateQueries({
        queryKey: [regionId, projectId, "port"],
      }),
    ]);
  };

  const resolveResize = () => {
    if (!resizeDecision || !projectId || !regionId) return;
    startResizeDecision(async () => {
      setResizeDecisionError(null);
      const result =
        resizeDecision === "confirm"
          ? await confirmResizeServerAction({ projectId, regionId }, server.id)
          : await revertResizeServerAction({ projectId, regionId }, server.id);
      if (!result.ok) {
        setResizeDecisionError(result.error.message);
        return;
      }
      const completedDecision = resizeDecision;
      setResizeDecision(null);
      await refresh();
      const expectedStatuses = new Set(["VERIFY_RESIZE"]);
      const taskState =
        completedDecision === "confirm"
          ? "resize_confirming"
          : "resize_reverting";
      queryClient.setQueryData<Server>(
        [regionId, projectId, "server", server.id],
        (current) =>
          current
            ? markServerTaskStateIfStatus(current, expectedStatuses, taskState)
            : current,
      );
      queryClient.setQueryData<Server[]>(
        [regionId, projectId, "servers"],
        (current) =>
          current
            ? markServersTaskStateIfStatus(
                current,
                new Set([server.id]),
                expectedStatuses,
                taskState,
              )
            : current,
      );
    });
  };

  const completeLifecycleAction = async (
    action: InstanceMutationKind,
    acceptedInstances: Server[],
  ) => {
    if (
      action === "delete" &&
      acceptedInstances.some(({ id }) => id === server.id)
    ) {
      const deletingIds = new Set([server.id]);
      queryClient.setQueryData<Server[]>(
        [regionId, projectId, "servers"],
        (current) =>
          current ? markServersDeleting(current, deletingIds) : current,
      );
      router.replace(
        `/compute/instances?deleting=${encodeURIComponent(server.id)}`,
      );
      return;
    }

    onLifecycleActionAccepted(
      action,
      acceptedInstances.map(({ id }) => id),
    );
    await refresh();
  };

  const primaryAction = useMemo(() => {
    if (lifecycleReadbackPending) return null;
    if (canRunServerLifecycleAction(server, "unshelve")) {
      return {
        kind: "unshelve" as const,
        label: "Unshelve",
        icon: ArchiveRestore,
      };
    }
    if (canRunServerLifecycleAction(server, "resume")) {
      return { kind: "resume" as const, label: "Resume", icon: Play };
    }
    if (canRunServerLifecycleAction(server, "unpause")) {
      return { kind: "unpause" as const, label: "Unpause", icon: Play };
    }
    if (canRunServerLifecycleAction(server, "start")) {
      return { kind: "start" as const, label: "Start", icon: Play };
    }
    if (canRunServerLifecycleAction(server, "stop")) {
      return { kind: "stop" as const, label: "Stop", icon: CircleStop };
    }
    return null;
  }, [lifecycleReadbackPending, server]);

  const saveMetadata = () => {
    if (!projectId || !regionId) return;
    const duplicateKeys = metadata
      .map(({ key }) => key.trim())
      .filter((key, index, values) => key && values.indexOf(key) !== index);
    if (duplicateKeys.length) {
      setError(`Metadata key ${duplicateKeys[0]} is duplicated.`);
      return;
    }

    startTransition(async () => {
      setError(null);
      const result = await replaceServerMetadataAction(
        { projectId, regionId },
        server.id,
        Object.fromEntries(
          metadata
            .map(({ key, value }) => [key.trim(), value] as const)
            .filter(([key]) => key),
        ),
      );
      if (!result.ok) {
        setError(result.error.message);
        return;
      }
      setMetadataOpen(false);
      void refresh();
    });
  };

  const rebuild = () => {
    if (
      !projectId ||
      !regionId ||
      !imageRef ||
      !canSubmitRebuild ||
      rebuildInFlight.current
    )
      return;
    rebuildInFlight.current = true;
    startTransition(async () => {
      try {
        setError(null);
        const result = await rebuildServerAction(
          { projectId, regionId },
          server.id,
          {
            imageRef,
            keyName:
              keyName === "preserve"
                ? undefined
                : keyName === "none"
                  ? null
                  : keyName,
            preserveEphemeral,
            bootVolume: bootVolume
              ? { id: bootVolume.id, confirmation: rebuildConfirmation }
              : undefined,
          },
        );
        if (!result.ok) {
          setError(result.error.message);
          return;
        }
        setRebuildOpen(false);
        if (bootVolume)
          void queryClient.invalidateQueries({
            queryKey: [regionId, projectId, "volume", bootVolume.id],
          });
        void refresh();
      } catch {
        setError(
          "The rebuild request could not be confirmed. Check instance Activity before trying again.",
        );
      } finally {
        rebuildInFlight.current = false;
      }
    });
  };

  const configurationUnavailable =
    isServerTransitioning(server) || server.status === "RESCUE";
  const onIdentitySaved = (identity: InstanceIdentity) => {
    queryClient.setQueryData<Server>(
      [regionId, projectId, "server", server.id],
      (current) => current && { ...current, ...identity },
    );
    const appQueryClient = getAppQueryClient();
    const key = globalSearchIndexKey(regionId, projectId);
    appQueryClient.setQueryData<GlobalSearchIndex>(
      key,
      (index) =>
        index && {
          ...index,
          resources: index.resources.map((resource) =>
            resource.kind === "instance" && resource.id === server.id
              ? { ...resource, name: identity.name }
              : resource,
          ),
        },
    );
    void appQueryClient.invalidateQueries({ queryKey: key, exact: true });
    setIdentityOpen(false);
  };
  const resizeAwaitingDecision = canResolveServerResize(server);
  const attachmentChangesAvailable = canModifyServerAttachments(server);
  const PrimaryIcon = primaryAction?.icon;
  const lockAction = server.locked ? "unlock" : "lock";
  const LockIcon = server.locked ? LockOpen : Lock;

  return (
    <>
      <div className="flex flex-wrap items-center gap-2">
        <Link
          className={buttonVariants({ size: "lg" })}
          href={`/compute/instances/${encodeURIComponent(server.id)}/console`}
        >
          <Monitor className="size-4" />
          Connect
        </Link>
        <ButtonGroup>
          <Button
            type="button"
            variant="outline"
            className="size-10 sm:w-auto sm:px-4"
            aria-label="Refresh instance"
            onClick={() => void refresh()}
          >
            <RefreshCw className="size-4" />
            <span className="sr-only sm:not-sr-only">Refresh</span>
          </Button>
          {primaryAction && PrimaryIcon ? (
            <Button
              type="button"
              variant="outline"
              onClick={() => setLifecycleAction(primaryAction.kind)}
              size="lg"
            >
              <PrimaryIcon className="size-4" />
              {primaryAction.label}
            </Button>
          ) : null}
        </ButtonGroup>

        {resizeAwaitingDecision ? (
          <ButtonGroup>
            <Button
              type="button"
              onClick={() => setResizeDecision("confirm")}
              size="lg"
            >
              <Check className="size-4" />
              Confirm resize
            </Button>
            <Button
              type="button"
              variant="outline"
              onClick={() => setResizeDecision("revert")}
              size="lg"
            >
              <Undo2 className="size-4" />
              Revert
            </Button>
          </ButtonGroup>
        ) : null}

        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              variant="outline"
              size="icon-lg"
              aria-label="Instance actions"
            >
              <MoreHorizontal className="size-4" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-52">
            <DropdownMenuLabel className="text-xs text-muted-foreground">
              Power
            </DropdownMenuLabel>
            <DropdownMenuItem
              disabled={
                lifecycleReadbackPending ||
                !canRunServerLifecycleAction(server, "pause")
              }
              onClick={() => setLifecycleAction("pause")}
            >
              <Pause className="size-4" />
              Pause
            </DropdownMenuItem>
            <DropdownMenuItem
              disabled={
                lifecycleReadbackPending ||
                !canRunServerLifecycleAction(server, "suspend")
              }
              onClick={() => setLifecycleAction("suspend")}
            >
              <Moon className="size-4" />
              Suspend
            </DropdownMenuItem>
            <DropdownMenuItem
              disabled={
                lifecycleReadbackPending ||
                !canRunServerLifecycleAction(server, "shelve")
              }
              onClick={() => setLifecycleAction("shelve")}
            >
              <Archive className="size-4" />
              Shelve
            </DropdownMenuItem>
            <DropdownMenuItem
              disabled={
                lifecycleReadbackPending ||
                !canRunServerLifecycleAction(server, "soft-reboot")
              }
              onClick={() => setLifecycleAction("soft-reboot")}
            >
              <RotateCw className="size-4" />
              Reboot
            </DropdownMenuItem>
            <DropdownMenuItem
              disabled={
                lifecycleReadbackPending ||
                !canRunServerLifecycleAction(server, "hard-reboot")
              }
              onClick={() => setLifecycleAction("hard-reboot")}
            >
              <Zap className="size-4" />
              Force reboot
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuLabel className="text-xs text-muted-foreground">
              Configuration
            </DropdownMenuLabel>
            <DropdownMenuItem
              disabled={
                lifecycleReadbackPending ||
                !canRunServerLifecycleAction(server, lockAction)
              }
              onClick={() => setLifecycleAction(lockAction)}
            >
              <LockIcon className="size-4" />
              {server.locked ? "Unlock" : "Lock"}
            </DropdownMenuItem>
            <DropdownMenuItem
              disabled={configurationUnavailable || !regionId || !projectId}
              onClick={() => setIdentityOpen(true)}
            >
              <Pencil className="size-4" />
              Edit details
            </DropdownMenuItem>
            <DropdownMenuItem
              disabled={!canResizeServer(server)}
              onClick={() => setResizeOpen(true)}
            >
              <Scaling className="size-4" />
              Resize
            </DropdownMenuItem>
            <DropdownMenuItem
              disabled={!attachmentChangesAvailable}
              onClick={() => setAttachVolumeOpen(true)}
            >
              <HardDrive className="size-4" />
              Attach volume
            </DropdownMenuItem>
            <DropdownMenuItem
              disabled={!attachmentChangesAvailable || !regionId || !projectId}
              onClick={() => setSecurityGroupsOpen(true)}
            >
              <ShieldCheck className="size-4" />
              Manage security groups
            </DropdownMenuItem>
            <DropdownMenuItem
              disabled={!canRebuildServer(server)}
              onClick={openRebuildDialog}
            >
              <RefreshCw className="size-4" />
              Rebuild
            </DropdownMenuItem>
            <DropdownMenuItem
              disabled={!regionId || !projectId}
              onClick={() => setSnapshotOpen(true)}
            >
              <Camera className="size-4" />
              Create snapshot
            </DropdownMenuItem>
            <DropdownMenuItem
              disabled={configurationUnavailable}
              onClick={openMetadataDialog}
            >
              <Pencil className="size-4" />
              Edit metadata
            </DropdownMenuItem>
            <DropdownMenuItem
              disabled={!projectId || !regionId}
              onClick={() => setTagsOpen(true)}
            >
              <Tags className="size-4" />
              Edit tags
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuLabel className="text-xs text-muted-foreground">
              Danger zone
            </DropdownMenuLabel>
            <DropdownMenuItem
              variant="destructive"
              disabled={lifecycleReadbackPending || !canDeleteServer(server)}
              onClick={() => setLifecycleAction("delete")}
            >
              <Trash2 className="size-4" />
              Delete
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>

      <InstanceLifecycleDialog
        action={lifecycleAction}
        instances={[server]}
        onComplete={completeLifecycleAction}
        onOpenChange={(open) => {
          if (!open) setLifecycleAction(null);
        }}
        projectId={projectId}
        regionId={regionId}
      />

      <InstanceResizeDialog
        open={resizeOpen}
        onOpenChange={setResizeOpen}
        onComplete={refresh}
        projectId={projectId}
        regionId={regionId}
        server={server}
      />

      <InstanceAttachVolumeDialog
        open={attachVolumeOpen}
        onOpenChange={setAttachVolumeOpen}
        onComplete={refresh}
        projectId={projectId}
        regionId={regionId}
        server={server}
      />

      <InstanceSecurityGroupsDialog
        open={securityGroupsOpen}
        onOpenChange={setSecurityGroupsOpen}
        onComplete={refresh}
        projectId={projectId}
        regionId={regionId}
        server={server}
      />

      {identityOpen && regionId && projectId ? (
        <InstanceIdentityDialog
          key={`${regionId}:${projectId}:${server.id}`}
          server={server}
          projectId={projectId}
          regionId={regionId}
          onClose={() => setIdentityOpen(false)}
          onSaved={onIdentitySaved}
        />
      ) : null}

      {regionId && projectId ? (
        <InstanceSnapshotDialog
          key={`snapshot:${regionId}:${projectId}:${server.id}`}
          server={server}
          projectId={projectId}
          regionId={regionId}
          open={snapshotOpen}
          onOpenChange={setSnapshotOpen}
          onRequested={() => {
            for (const key of [
              [regionId, projectId, "server", server.id],
              [regionId, projectId, "server-actions", server.id],
            ]) {
              void queryClient.invalidateQueries({ queryKey: key });
            }
          }}
        />
      ) : null}

      {tagsOpen ? (
        <InstanceTagsDialog
          open
          onOpenChange={setTagsOpen}
          onComplete={refresh}
          projectId={projectId}
          regionId={regionId}
          server={server}
        />
      ) : null}

      <MutationConfirmationDialog
        open={resizeDecision !== null}
        onOpenChange={(open) => {
          if (!open) {
            setResizeDecision(null);
            setResizeDecisionError(null);
          }
        }}
        title={
          resizeDecision === "confirm" ? "Confirm resize?" : "Revert resize?"
        }
        description={
          resizeDecision === "confirm"
            ? "Accept the new flavor and permanently remove Nova's saved copy of the original instance."
            : "Discard the resized instance and restore the original flavor and instance copy."
        }
        confirmLabel={
          resizeDecision === "confirm" ? "Confirm resize" : "Revert resize"
        }
        pendingLabel={resizeDecision === "confirm" ? "Confirming" : "Reverting"}
        pending={resizeDecisionPending}
        error={resizeDecisionError}
        variant={resizeDecision === "revert" ? "destructive" : "default"}
        onConfirm={resolveResize}
      />

      <Dialog open={metadataOpen} onOpenChange={setMetadataOpen}>
        <DialogContent className="max-w-2xl">
          <DialogHeader>
            <DialogTitle>Edit metadata</DialogTitle>
            <DialogDescription>
              Replace the metadata exposed to the instance metadata service.
            </DialogDescription>
          </DialogHeader>
          <div className="max-h-[50vh] space-y-2 overflow-y-auto pr-1">
            {metadata.map((entry) => (
              <div
                key={entry.id}
                className="grid grid-cols-[1fr_1fr_auto] gap-2"
              >
                <Input
                  aria-label="Metadata key"
                  maxLength={255}
                  placeholder="Key"
                  value={entry.key}
                  onChange={(event) =>
                    setMetadata((current) =>
                      current.map((item) =>
                        item.id === entry.id
                          ? { ...item, key: event.target.value }
                          : item,
                      ),
                    )
                  }
                />
                <Input
                  aria-label="Metadata value"
                  maxLength={255}
                  placeholder="Value"
                  value={entry.value}
                  onChange={(event) =>
                    setMetadata((current) =>
                      current.map((item) =>
                        item.id === entry.id
                          ? { ...item, value: event.target.value }
                          : item,
                      ),
                    )
                  }
                />
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  aria-label="Remove metadata"
                  onClick={() =>
                    setMetadata((current) =>
                      current.filter((item) => item.id !== entry.id),
                    )
                  }
                >
                  <Trash2 className="size-4" />
                </Button>
              </div>
            ))}
            <Button
              type="button"
              variant="outline"
              onClick={() => {
                setMetadata((current) => [
                  ...current,
                  { id: nextMetadataId, key: "", value: "" },
                ]);
                setNextMetadataId((value) => value + 1);
              }}
            >
              Add metadata
            </Button>
          </div>
          {error ? <MutationAlert>{error}</MutationAlert> : null}
          <DialogFooter>
            <Button
              variant="outline"
              onClick={() => setMetadataOpen(false)}
              disabled={isPending}
            >
              Cancel
            </Button>
            <Button onClick={saveMetadata} disabled={isPending}>
              {isPending ? "Saving" : "Save metadata"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog
        open={rebuildOpen}
        onOpenChange={(open) => {
          if (!rebuildInFlight.current) setRebuildOpen(open);
        }}
      >
        <DialogContent
          className="max-h-[calc(100dvh-2rem)] grid-cols-[minmax(0,1fr)] overflow-y-auto sm:max-w-2xl"
          showCloseButton={!isPending}
        >
          <DialogHeader>
            <DialogTitle>Rebuild instance</DialogTitle>
            <DialogDescription>
              Rebuild replaces the contents of the root disk.
            </DialogDescription>
          </DialogHeader>
          {rebuildTarget.isFetching ? (
            <p role="status" className="text-sm text-muted-foreground">
              Verifying the rebuild target...
            </p>
          ) : null}
          {targetError ? (
            <div className="space-y-2">
              <MutationAlert>{targetError}</MutationAlert>
              {rebuildTarget.isError ||
              (rebuildTarget.data &&
                !rebuildTarget.data.ok &&
                rebuildTarget.data.error.retryable) ? (
                <Button
                  type="button"
                  variant="outline"
                  loading={rebuildTarget.isFetching}
                  onClick={() => void rebuildTarget.refetch()}
                >
                  <RefreshCw className="size-4" /> Check again
                </Button>
              ) : null}
            </div>
          ) : null}
          {target ? (
            <>
              <MutationAlert
                variant="warning"
                title={
                  bootVolume
                    ? "Boot volume will be erased"
                    : "Root disk will be erased"
                }
              >
                {bootVolume ? (
                  <>
                    <ResourceLink
                      href={resourceDetailHref("volume", bootVolume.id)}
                      className="wrap-anywhere underline underline-offset-4"
                    >
                      {bootVolume.name || bootVolume.id}
                    </ResourceLink>
                    {` (${bootVolume.size} GiB) will keep its ID, but all data on it will be replaced. The instance stays stopped after rebuild.`}
                  </>
                ) : (
                  "All data on the root disk will be lost."
                )}
              </MutationAlert>
              <div className="space-y-4">
                <div className="space-y-1.5">
                  <Label htmlFor="rebuild-image">Image</Label>
                  <GlanceImagePicker
                    disabled={isPending}
                    id="rebuild-image"
                    projectId={projectId}
                    regionId={regionId}
                    onSelect={setReplacementImage}
                    placeholder={
                      originalImageId
                        ? originalImage.isPending
                          ? "Loading original image..."
                          : "Original image unavailable"
                        : "Choose an image"
                    }
                    value={rebuildImage}
                  />
                  {volumeImageError ? (
                    <p className="text-sm text-destructive">
                      {volumeImageError}
                    </p>
                  ) : null}
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="rebuild-key">Key pair</Label>
                  <Select
                    value={keyName}
                    onValueChange={setKeyName}
                    disabled={isPending}
                  >
                    <SelectTrigger id="rebuild-key">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="preserve">
                        Keep current key pair
                      </SelectItem>
                      <SelectItem value="none">Remove key pair</SelectItem>
                      {keypairs.map((keypair) => (
                        <SelectItem key={keypair.name} value={keypair.name}>
                          {keypair.name}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
                {bootVolume ? (
                  <div className="space-y-1.5">
                    <Label htmlFor="rebuild-confirm-name">
                      Confirm instance name
                    </Label>
                    <Input
                      id="rebuild-confirm-name"
                      aria-describedby="rebuild-confirm-hint"
                      autoComplete="off"
                      disabled={isPending}
                      value={rebuildConfirmation}
                      onChange={(event) =>
                        setRebuildConfirmation(event.target.value)
                      }
                    />
                    <p
                      id="rebuild-confirm-hint"
                      className="text-sm wrap-anywhere text-muted-foreground"
                    >
                      Type <strong>{target.instanceName}</strong> to confirm.
                    </p>
                  </div>
                ) : (
                  <label className="flex cursor-pointer items-center gap-2 text-sm">
                    <Checkbox
                      checked={preserveEphemeral}
                      onCheckedChange={(value) =>
                        setPreserveEphemeral(Boolean(value))
                      }
                    />
                    Preserve ephemeral storage when the hypervisor supports it
                  </label>
                )}
              </div>
            </>
          ) : null}
          {error ? <MutationAlert>{error}</MutationAlert> : null}
          <DialogFooter>
            <Button
              variant="outline"
              onClick={() => setRebuildOpen(false)}
              disabled={isPending}
            >
              Cancel
            </Button>
            <Button
              variant="destructive"
              onClick={rebuild}
              disabled={!canSubmitRebuild}
              loading={isPending}
            >
              <RefreshCw className="size-4" />
              {isPending ? "Rebuilding" : "Rebuild instance"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
