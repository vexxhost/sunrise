"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useRef, useState, useTransition } from "react";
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
import { canAcceptVolumeAttachment } from "@/lib/openstack/volume-attach-eligibility";
import { InstanceIdentityDialog } from "@/components/Instance/InstanceIdentityDialog";
import { InstanceMetadataDialog } from "@/components/Instance/InstanceMetadataDialog";
import { instanceConfigurationQueryOptions } from "@/components/Instance/InstanceConfigurationFields";
import { InstanceResizeDialog } from "@/components/Instance/InstanceResizeDialog";
import { InstanceSnapshotDialog } from "@/components/Instance/InstanceSnapshotDialog";
import { InstanceSecurityGroupsDialog } from "@/components/Instance/InstanceSecurityGroupsDialog";
import { InstanceTagsDialog } from "@/components/Instance/InstanceTagsDialog";
import { MutationAlert } from "@/components/mutations/MutationAlert";
import { MutationConfirmationDialog } from "@/components/mutations/MutationConfirmationDialog";
import { useOperations } from "@/components/operations/OperationsProvider";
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
import { serverQueryOptions } from "@/hooks/queries/useServers";
import { useDialogFocusReturn } from "@/hooks/useDialogFocusReturn";
import { Label } from "@/components/ui/label";
import { InstanceKeyPairPicker } from "@/components/Instance/InstanceKeyPairPicker";
import { getGlanceImageChoice } from "@/lib/openstack/glance-image-picker-actions";
import { novaActivityKeys } from "@/lib/openstack/nova-activity";
import type { GlanceImageChoice } from "@/lib/openstack/glance-image-picker";
import {
  novaBootVolumeImageBlocker,
  novaDiskImageBlocker,
} from "@/lib/openstack/nova-image-source";
import {
  couldBeUnconfirmedNovaWrite,
  unconfirmedNovaRebuildMessage,
} from "@/lib/openstack/nova-mutation-outcome";
import {
  INSTANCE_LIST_ID,
  resourceDetailHref,
} from "@/lib/resource-detail-paths";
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
  const { registerOperation } = useOperations();
  const refreshRef = useRef<HTMLButtonElement>(null);
  const { triggerRef: actionsRef, onCloseAutoFocus } = useDialogFocusReturn(
    () => refreshRef.current,
  );
  const {
    triggerRef: resizeDecisionRef,
    onCloseAutoFocus: onResizeDecisionCloseAutoFocus,
  } = useDialogFocusReturn(() => actionsRef.current ?? refreshRef.current);
  const {
    triggerRef: lifecycleTriggerRef,
    onCloseAutoFocus: onLifecycleCloseAutoFocus,
    skipFocusReturn: skipLifecycleFocusReturn,
  } = useDialogFocusReturn(() => actionsRef.current ?? refreshRef.current);
  const [lifecycleAction, setLifecycleAction] =
    useState<InstanceMutationKind | null>(null);
  const [rebuildOpen, setRebuildOpen] = useState(false);
  const [metadataOpen, setMetadataOpen] = useState(false);
  const [identityOpen, setIdentityOpen] = useState(false);
  const [identityReloadReason, setIdentityReloadReason] = useState<string>();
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
  const [keyName, setKeyName] = useState<string | null | undefined>();
  const [preserveEphemeral, setPreserveEphemeral] = useState(false);
  const [rebuildConfirmation, setRebuildConfirmation] = useState("");
  const rebuildInFlight = useRef(false);
  const rebuildTitleRef = useRef<HTMLHeadingElement>(null);
  const [rebuildUnconfirmed, setRebuildUnconfirmed] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();
  const [resizeDecisionError, setResizeDecisionError] = useState<string | null>(
    null,
  );
  const [resizeDecisionPending, startResizeDecision] = useTransition();

  useEffect(() => {
    if (rebuildOpen && rebuildUnconfirmed && !isPending) {
      rebuildTitleRef.current?.focus({ preventScroll: true });
    }
  }, [rebuildOpen, rebuildUnconfirmed, isPending]);

  const originalImageId =
    typeof server.image === "object" ? server.image?.id : undefined;
  const rebuildTarget = useQuery({
    queryKey: [regionId, projectId, "nova-rebuild-target", server.id],
    queryFn: () =>
      getNovaRebuildTargetAction(
        { regionId, projectId: projectId! },
        server.id,
      ),
    enabled:
      rebuildOpen && !rebuildUnconfirmed && Boolean(regionId && projectId),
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
      !rebuildUnconfirmed &&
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
    !rebuildUnconfirmed &&
    !rebuildTarget.isFetching &&
    !targetError &&
    imageRef &&
    !volumeImageError &&
    (!bootVolume || rebuildConfirmation === target.instanceName),
  );
  const resetRebuildDraft = () => {
    setReplacementImage(null);
    setKeyName(undefined);
    setPreserveEphemeral(false);
    setRebuildConfirmation("");
  };
  const closeRebuildDialog = () => {
    if (isPending || rebuildInFlight.current) return;
    resetRebuildDraft();
    if (!rebuildUnconfirmed) setError(null);
    setRebuildOpen(false);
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
        queryKey: novaActivityKeys(regionId, projectId, server.id).all,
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
    if (resizeDecisionPending || !resizeDecision || !projectId || !regionId)
      return;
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
      resizeDecisionRef.current = null;
      setResizeDecision(null);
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
      skipLifecycleFocusReturn();
      router.replace(
        `/compute/instances?deleting=${encodeURIComponent(server.id)}#${INSTANCE_LIST_ID}`,
      );
      return;
    }

    onLifecycleActionAccepted(
      action,
      acceptedInstances.map(({ id }) => id),
    );
    await refresh();
    if (acceptedInstances.length) lifecycleTriggerRef.current = null;
  };

  const openLifecycleAction = (
    action: InstanceMutationKind,
    trigger = actionsRef.current,
  ) => {
    lifecycleTriggerRef.current = trigger;
    setLifecycleAction(action);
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

  const rebuild = () => {
    if (
      !projectId ||
      !regionId ||
      !imageRef ||
      !canSubmitRebuild ||
      isPending ||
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
            keyName,
            preserveEphemeral,
            bootVolume: bootVolume
              ? { id: bootVolume.id, confirmation: rebuildConfirmation }
              : undefined,
          },
        );
        if (!result.ok) {
          setRebuildUnconfirmed(
            !result.error.retryable &&
              couldBeUnconfirmedNovaWrite(result.error),
          );
          setError(result.error.message);
          return;
        }
        if (result.requestId && result.scope.regionId) {
          registerOperation({
            kind: "instance-rebuild",
            resourceId: result.data.id,
            name: server.name || server.id,
            imageId: imageRef,
            bootVolumeId: bootVolume?.id,
            requestId: result.requestId,
            scope: {
              projectId: result.scope.projectId,
              regionId: result.scope.regionId,
            },
          });
        }
        try {
          await Promise.all([
            refresh(),
            bootVolume
              ? queryClient.invalidateQueries({
                  queryKey: [regionId, projectId, "volume", bootVolume.id],
                })
              : undefined,
          ]);
        } catch {
          // Nova accepted the rebuild; the next read can refresh the display.
        }
        resetRebuildDraft();
        setRebuildOpen(false);
      } catch {
        setRebuildUnconfirmed(true);
        setError(unconfirmedNovaRebuildMessage);
      } finally {
        rebuildInFlight.current = false;
      }
    });
  };

  const configurationUnavailable =
    isServerTransitioning(server) || server.status === "RESCUE";
  const onIdentitySaved = ({ hostname, ...identity }: InstanceIdentity) => {
    queryClient.setQueryData<Server>(
      [regionId, projectId, "server", server.id],
      (current) => current && { ...current, ...identity },
    );
    if (hostname !== undefined && projectId) {
      void queryClient.invalidateQueries({
        queryKey: instanceConfigurationQueryOptions(
          { regionId, projectId },
          server.id,
        ).queryKey,
        exact: true,
      });
    }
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
            ref={refreshRef}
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
              key={primaryAction.kind}
              type="button"
              variant="outline"
              aria-haspopup="dialog"
              onClick={(event) =>
                openLifecycleAction(primaryAction.kind, event.currentTarget)
              }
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
              aria-haspopup="dialog"
              onClick={(event) => {
                resizeDecisionRef.current = event.currentTarget;
                setResizeDecision("confirm");
              }}
              size="lg"
            >
              <Check className="size-4" />
              Confirm resize
            </Button>
            <Button
              type="button"
              variant="outline"
              aria-haspopup="dialog"
              onClick={(event) => {
                resizeDecisionRef.current = event.currentTarget;
                setResizeDecision("revert");
              }}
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
              ref={actionsRef}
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
              onClick={() => openLifecycleAction("pause")}
            >
              <Pause className="size-4" />
              Pause
            </DropdownMenuItem>
            <DropdownMenuItem
              disabled={
                lifecycleReadbackPending ||
                !canRunServerLifecycleAction(server, "suspend")
              }
              onClick={() => openLifecycleAction("suspend")}
            >
              <Moon className="size-4" />
              Suspend
            </DropdownMenuItem>
            <DropdownMenuItem
              disabled={
                lifecycleReadbackPending ||
                !canRunServerLifecycleAction(server, "shelve")
              }
              onClick={() => openLifecycleAction("shelve")}
            >
              <Archive className="size-4" />
              Shelve
            </DropdownMenuItem>
            <DropdownMenuItem
              disabled={
                lifecycleReadbackPending ||
                !canRunServerLifecycleAction(server, "soft-reboot")
              }
              onClick={() => openLifecycleAction("soft-reboot")}
            >
              <RotateCw className="size-4" />
              Reboot
            </DropdownMenuItem>
            <DropdownMenuItem
              disabled={
                lifecycleReadbackPending ||
                !canRunServerLifecycleAction(server, "hard-reboot")
              }
              onClick={() => openLifecycleAction("hard-reboot")}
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
              onClick={() => openLifecycleAction(lockAction)}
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
              disabled={!canAcceptVolumeAttachment(server) || !regionId || !projectId}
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
              onClick={() => setRebuildOpen(true)}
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
              disabled={configurationUnavailable || !regionId || !projectId}
              onClick={() => setMetadataOpen(true)}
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
              onClick={() => openLifecycleAction("delete")}
            >
              <Trash2 className="size-4" />
              Delete
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>

      {lifecycleAction ? (
        <InstanceLifecycleDialog
          action={lifecycleAction}
          instances={[server]}
          onComplete={completeLifecycleAction}
          onClose={() => setLifecycleAction(null)}
          onCloseAutoFocus={onLifecycleCloseAutoFocus}
          projectId={projectId}
          regionId={regionId}
        />
      ) : null}

      <InstanceResizeDialog
        open={resizeOpen}
        onCloseAutoFocus={onCloseAutoFocus}
        onOpenChange={setResizeOpen}
        onComplete={refresh}
        projectId={projectId}
        regionId={regionId}
        server={server}
      />

      <InstanceAttachVolumeDialog
        open={attachVolumeOpen}
        onCloseAutoFocus={onCloseAutoFocus}
        onOpenChange={setAttachVolumeOpen}
        projectId={projectId}
        regionId={regionId}
        server={server}
      />

      <InstanceSecurityGroupsDialog
        open={securityGroupsOpen}
        onCloseAutoFocus={onCloseAutoFocus}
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
          reloadReason={identityReloadReason}
          onClose={() => setIdentityOpen(false)}
          onCloseAutoFocus={onCloseAutoFocus}
          onReloadRequired={setIdentityReloadReason}
          onReload={async () => {
            const latest = await queryClient.fetchQuery({
              ...serverQueryOptions(regionId, projectId, server.id),
              staleTime: 0,
              retry: false,
            });
            await queryClient.invalidateQueries({
              queryKey: instanceConfigurationQueryOptions({ regionId, projectId }, server.id).queryKey,
              exact: true,
            });
            setIdentityReloadReason(undefined);
            onIdentitySaved({
              name: latest.name,
              description: latest.description ?? null,
            });
          }}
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
          onCloseAutoFocus={onCloseAutoFocus}
          onOpenChange={setSnapshotOpen}
          onRequested={() => {
            for (const key of [
              [regionId, projectId, "server", server.id],
              novaActivityKeys(regionId, projectId, server.id).all,
            ]) {
              void queryClient.invalidateQueries({ queryKey: key });
            }
          }}
        />
      ) : null}

      {tagsOpen ? (
        <InstanceTagsDialog
          open
          onCloseAutoFocus={onCloseAutoFocus}
          onOpenChange={setTagsOpen}
          onComplete={refresh}
          projectId={projectId}
          regionId={regionId}
          server={server}
        />
      ) : null}

      <MutationConfirmationDialog
        open={resizeDecision !== null}
        onCloseAutoFocus={onResizeDecisionCloseAutoFocus}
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

      {metadataOpen && projectId && regionId ? (
        <InstanceMetadataDialog
          onClose={() => setMetadataOpen(false)}
          onCloseAutoFocus={onCloseAutoFocus}
          onComplete={refresh}
          projectId={projectId}
          regionId={regionId}
          server={server}
        />
      ) : null}

      <Dialog
        open={rebuildOpen}
        onOpenChange={(open) => !open && closeRebuildDialog()}
      >
        <DialogContent
          className="max-h-[calc(100dvh-2rem)] grid-cols-[minmax(0,1fr)] overflow-y-auto sm:max-w-2xl"
          onCloseAutoFocus={onCloseAutoFocus}
          showCloseButton={!isPending}
        >
          <DialogHeader>
            <DialogTitle ref={rebuildTitleRef} tabIndex={-1}>
              {rebuildUnconfirmed
                ? "Rebuild request unconfirmed"
                : "Rebuild instance"}
            </DialogTitle>
            <DialogDescription>
              Rebuild replaces the contents of the root disk.
            </DialogDescription>
          </DialogHeader>
          {!rebuildUnconfirmed && rebuildTarget.isFetching ? (
            <p role="status" className="text-sm text-muted-foreground">
              Verifying the rebuild target...
            </p>
          ) : null}
          {!rebuildUnconfirmed && targetError ? (
            <div className="space-y-2">
              <MutationAlert>{targetError}</MutationAlert>
              {rebuildTarget.isError ||
              (rebuildTarget.data &&
                !rebuildTarget.data.ok &&
                rebuildTarget.data.error.retryable) ? (
                <Button
                  type="button"
                  variant="outline"
                  disabled={isPending}
                  loading={rebuildTarget.isFetching}
                  onClick={() => void rebuildTarget.refetch()}
                >
                  <RefreshCw className="size-4" /> Check again
                </Button>
              ) : null}
            </div>
          ) : null}
          {!rebuildUnconfirmed && target ? (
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
                <InstanceKeyPairPicker
                  id="rebuild-key"
                  regionId={regionId}
                  projectId={projectId}
                  value={keyName}
                  onChange={setKeyName}
                  rebuild
                  disabled={isPending}
                />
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
                      disabled={isPending}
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
              type="button"
              variant="outline"
              onClick={closeRebuildDialog}
              disabled={isPending}
            >
              {rebuildUnconfirmed ? "Done" : "Cancel"}
            </Button>
            {rebuildUnconfirmed ? (
              <Link
                className={buttonVariants()}
                href={`/compute/instances/${encodeURIComponent(server.id)}/action-log`}
                onNavigate={closeRebuildDialog}
              >
                View activity
              </Link>
            ) : (
              <Button
                type="button"
                variant="destructive"
                onClick={rebuild}
                disabled={!canSubmitRebuild}
                loading={isPending}
              >
                <RefreshCw className="size-4" />
                {isPending ? "Rebuilding" : "Rebuild instance"}
              </Button>
            )}
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
