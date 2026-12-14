"use client";

import { useId, useRef, useState, useTransition } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, RefreshCw, Share2, Unlink2, X } from "lucide-react";

import { useCloudContext } from "@/components/cloud/CloudContext";
import { DetailSection } from "@/components/Instance/DetailFields";
import { MutationConfirmationDialog } from "@/components/mutations/MutationConfirmationDialog";
import { Button } from "@/components/ui/button";
import { CopyButton } from "@/components/ui/copy-button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { useDialogFocusReturn } from "@/hooks/useDialogFocusReturn";
import { normalizeMutationProjectId } from "@/lib/mutations";
import {
  glanceIncomingSharesKey,
  glanceMemberProjectId,
  type GlanceImageSharingChange,
} from "@/lib/openstack/glance-image-sharing";
import {
  changeGlanceImageSharing,
  getGlanceImageSharing,
} from "@/lib/openstack/glance-image-sharing-actions";
import { ImageSharingStatusBadge } from "./ImageSharingStatusBadge";

const customProject = "custom";

type SharingDialog =
  | { kind: "grant" }
  | { kind: "revoke"; projectId: string }
  | { kind: "respond"; status: "accepted" | "rejected" };

export function ImageSharing({
  getFocusFallback,
  imageId,
  isOwner,
  projectId,
  regionId,
}: {
  getFocusFallback: () => HTMLElement | null;
  imageId: string;
  isOwner: boolean;
  projectId: string;
  regionId: string;
}) {
  const { projects } = useCloudContext();
  const queryClient = useQueryClient();
  const fieldId = useId();
  const headingRef = useRef<HTMLHeadingElement>(null);
  const { triggerRef, onCloseAutoFocus } = useDialogFocusReturn(
    () => headingRef.current ?? getFocusFallback(),
  );
  const scope = { projectId, regionId };
  const query = useQuery({
    queryKey: [regionId, projectId, "image-sharing", imageId],
    queryFn: () => getGlanceImageSharing(scope, imageId),
    retry: false,
  });
  const [dialog, setDialog] = useState<SharingDialog | null>(null);
  const [selection, setSelection] = useState("");
  const [customId, setCustomId] = useState("");
  const [error, setError] = useState("");
  const [pending, startTransition] = useTransition();
  const inFlight = useRef(false);

  const sharing = query.data;
  const owner = sharing?.kind === "owner" ? sharing : null;
  const recipient = sharing?.kind === "recipient" ? sharing.member : null;
  if (!isOwner && !recipient && !dialog) return null;

  const projectKey = normalizeMutationProjectId(projectId);
  const granted = new Set(
    owner?.members.map((member) => normalizeMutationProjectId(member.projectId)),
  );
  const projectName = (id: string) =>
    projects.find(({ id: candidate }) =>
      normalizeMutationProjectId(candidate) === normalizeMutationProjectId(id),
    )?.name ?? id;
  const candidates = projects.filter(({ id }) => {
    const key = normalizeMutationProjectId(id);
    return glanceMemberProjectId.safeParse(id).success &&
      key !== projectKey && !granted.has(key);
  });
  const custom = selection === customProject || candidates.length === 0;
  const input = custom ? customId : selection;
  const target = glanceMemberProjectId.safeParse(input);
  const targetKey = target.success ? normalizeMutationProjectId(target.data) : "";
  const inputError =
    input && !target.success
      ? "Enter a valid Keystone project ID."
      : targetKey === projectKey
        ? "Choose a project other than the image owner."
        : granted.has(targetKey)
          ? "This image is already shared with that project."
          : "";

  function show(next: SharingDialog | null) {
    setDialog(next);
    setSelection("");
    setCustomId("");
    setError("");
  }

  function open(next: SharingDialog, trigger: HTMLButtonElement) {
    triggerRef.current = trigger;
    show(next);
  }

  function submit() {
    if (
      !dialog ||
      inFlight.current ||
      (dialog.kind === "respond" && !recipient)
    ) return;
    let change: GlanceImageSharingChange;
    if (dialog.kind === "grant") {
      if (!target.success || inputError) return;
      change = { kind: "grant", projectId: target.data };
    } else {
      change = dialog;
    }
    inFlight.current = true;
    setError("");
    startTransition(async () => {
      try {
        const result = await changeGlanceImageSharing(scope, imageId, change);
        if (!result.ok) {
          setError(result.error.message);
          await Promise.all([
            query.refetch(),
            queryClient.invalidateQueries({ queryKey: glanceIncomingSharesKey(regionId, projectId) }),
          ]);
          return;
        }
        if (dialog.kind !== "grant") triggerRef.current = null;
        await Promise.all([
          query.refetch(),
          queryClient.invalidateQueries({ queryKey: [regionId, projectId, "images"] }),
          queryClient.invalidateQueries({ queryKey: glanceIncomingSharesKey(regionId, projectId) }),
        ]);
        startTransition(() => show(null));
      } catch {
        setError("Could not confirm the sharing change. Check the current membership before retrying.");
        await query.refetch();
      } finally {
        inFlight.current = false;
      }
    });
  }

  const command = dialog?.kind === "grant"
    ? "Share image"
    : dialog?.kind === "revoke"
      ? "Revoke image sharing"
      : dialog?.status === "accepted" ? "Accept image" : "Decline image";
  const description = dialog?.kind === "grant"
    ? "Grant the selected project access to this image."
    : dialog?.kind === "revoke"
      ? `Remove access for ${projectName(dialog.projectId)}. Existing instances and volumes will not be deleted.`
      : dialog?.status === "accepted"
        ? "Add this shared image to the project's default image list."
        : "Hide this image from the project's default image list. The owner's grant stays in place.";

  return (
    <DetailSection
      title={isOwner ? "Image sharing" : "Shared with this project"}
      headingRef={headingRef}
      actions={
        isOwner ? (
          <div className="flex items-center gap-2">
            <Button
              type="button"
              size="icon-sm"
              variant="outline"
              title="Refresh image sharing"
              aria-label="Refresh image sharing"
              loading={query.isFetching}
              onClick={() => void query.refetch()}
            >
              <RefreshCw />
            </Button>
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={!owner || query.isError || pending}
              aria-haspopup="dialog"
              onClick={(event) => open({ kind: "grant" }, event.currentTarget)}
            >
              <Share2 />
              Share image
            </Button>
          </div>
        ) : null
      }
    >
      {recipient ? (
        <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2">
          <ImageSharingStatusBadge status={recipient.status} />
          <div className="flex flex-wrap gap-2">
            {recipient.status !== "accepted" ? (
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={query.isError || pending}
                aria-haspopup="dialog"
                onClick={(event) =>
                  open(
                    { kind: "respond", status: "accepted" },
                    event.currentTarget,
                  )
                }
              >
                <Check />
                Accept image
              </Button>
            ) : null}
            {recipient.status !== "rejected" ? (
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={query.isError || pending}
                aria-haspopup="dialog"
                onClick={(event) =>
                  open(
                    { kind: "respond", status: "rejected" },
                    event.currentTarget,
                  )
                }
              >
                <X />
                Decline image
              </Button>
            ) : null}
          </div>
        </div>
      ) : owner?.members.length ? (
        <ul className="divide-y">
          {owner.members.map((member) => {
            const name = projectName(member.projectId);
            return (
              <li
                key={member.projectId}
                className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-sm sm:flex-nowrap"
              >
                <div className="min-w-0">
                  {name !== member.projectId ? (
                    <p className="font-medium [overflow-wrap:anywhere]">{name}</p>
                  ) : null}
                  <div className="flex items-center gap-1">
                    <code className="min-w-0 text-xs text-muted-foreground [overflow-wrap:anywhere]">
                      {member.projectId}
                    </code>
                    <CopyButton value={member.projectId} label="Copy project ID" />
                  </div>
                </div>
                <div className="flex shrink-0 items-center gap-2">
                  <ImageSharingStatusBadge status={member.status} />
                  <Button
                    type="button"
                    size="icon-sm"
                    variant="ghost"
                    tone="danger"
                    title="Revoke image sharing"
                    aria-haspopup="dialog"
                    aria-label={`Revoke image sharing for ${name}`}
                    disabled={query.isError || pending}
                    onClick={(event) =>
                      open(
                        { kind: "revoke", projectId: member.projectId },
                        event.currentTarget,
                      )
                    }
                  >
                    <Unlink2 />
                  </Button>
                </div>
              </li>
            );
          })}
        </ul>
      ) : (
        <p className="px-3 py-2 text-sm text-muted-foreground" role="status">
          {query.isPending
            ? "Loading image sharing."
            : !owner || query.isError
              ? "Image sharing is unavailable."
              : "Not shared with any project."}
        </p>
      )}
      {dialog ? (
        <MutationConfirmationDialog
          title={command}
          confirmLabel={command}
          confirmDisabled={
            (dialog.kind === "grant" && (!target.success || !!inputError)) ||
            (dialog.kind === "respond" && !recipient)
          }
          description={description}
          open
          pending={pending}
          onCloseAutoFocus={onCloseAutoFocus}
          error={error || (dialog.kind === "grant" ? inputError : "")}
          variant={dialog.kind === "revoke" ? "destructive" : "default"}
          onConfirm={submit}
          onOpenChange={(next) => !next && !inFlight.current && show(null)}
        >
          {dialog.kind === "grant" ? (
            <div className="space-y-3">
              {candidates.length ? (
                <div className="space-y-1.5">
                  <Label htmlFor={`${fieldId}-project`}>Target project</Label>
                  <Select value={selection} onValueChange={setSelection} disabled={pending}>
                    <SelectTrigger id={`${fieldId}-project`} className="w-full">
                      <SelectValue placeholder="Select a project" />
                    </SelectTrigger>
                    <SelectContent>
                      {candidates.map(({ id, name }) => (
                        <SelectItem key={id} value={id}>
                          {name} ({id.slice(0, 8)})
                        </SelectItem>
                      ))}
                      <SelectItem value={customProject}>Enter project ID</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
              ) : null}
              {custom ? (
                <div className="space-y-1.5">
                  <Label htmlFor={`${fieldId}-id`}>Target project ID</Label>
                  <Input
                    id={`${fieldId}-id`}
                    className="font-mono"
                    value={customId}
                    disabled={pending}
                    autoComplete="off"
                    spellCheck={false}
                    aria-invalid={Boolean(inputError)}
                    onChange={(event) => setCustomId(event.target.value)}
                  />
                </div>
              ) : null}
            </div>
          ) : null}
        </MutationConfirmationDialog>
      ) : null}
    </DetailSection>
  );
}
