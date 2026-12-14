"use client";

import { useId, useRef, useState, useTransition } from "react";
import { useQuery } from "@tanstack/react-query";
import { RefreshCw, Share2, Unlink2 } from "lucide-react";
import { useCloudContext } from "@/components/cloud/CloudContext";
import { MutationAlert } from "@/components/mutations/MutationAlert";
import { MutationConfirmationDialog } from "@/components/mutations/MutationConfirmationDialog";
import { Button } from "@/components/ui/button";
import { CopyButton } from "@/components/ui/copy-button";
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
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { useDialogFocusReturn } from "@/hooks/useDialogFocusReturn";
import { normalizeMutationProjectId } from "@/lib/mutations";
import {
  listDesignateZoneSharesAction,
  mutateDesignateZoneShareAction,
} from "@/lib/openstack/designate-actions";
import type { DesignateScope } from "@/lib/openstack/designate-server";
import {
  zoneShareProjectId,
  type ZoneShareMutation,
} from "@/lib/openstack/designate-share-input";
import type { DesignateZoneShare } from "@/lib/openstack/designate-share-server";
import { canChangePrimaryZone } from "@/lib/openstack/designate-zone-input";
import { formatUtcTimestamp } from "@/lib/openstack/time";

const customProject = "custom";

export function DesignateZoneShares({
  scope,
  zone,
}: {
  scope: DesignateScope;
  zone: {
    id: string;
    name: string;
    status: string;
    action: string;
    type: string;
  };
}) {
  const { projects } = useCloudContext();
  const projectField = useId();
  const customField = useId();
  const heading = useRef<HTMLHeadingElement>(null);
  const shareButton = useRef<HTMLButtonElement>(null);
  const { triggerRef, onCloseAutoFocus } = useDialogFocusReturn(() =>
    shareButton.current && !shareButton.current.disabled
      ? shareButton.current
      : heading.current,
  );
  const [dialog, setDialog] = useState<"share" | DesignateZoneShare | null>(
    null,
  );
  const [selection, setSelection] = useState("");
  const [projectId, setProjectId] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [pending, start] = useTransition();
  const inFlight = useRef(false);
  const query = useQuery({
    queryKey: [
      scope.regionId,
      scope.projectId,
      "designate",
      "zones",
      zone.id,
      "shares",
    ],
    queryFn: () => listDesignateZoneSharesAction(scope, zone.id),
    retry: false,
  });
  const currentProjectId = normalizeMutationProjectId(scope.projectId);
  const projectName = (id: string) =>
    projects.find(
      (project) =>
        normalizeMutationProjectId(project.id) ===
        normalizeMutationProjectId(id),
    )?.name;
  const existingTargets = new Set(
    query.data?.map(({ target_project_id }) =>
      normalizeMutationProjectId(target_project_id),
    ),
  );
  const candidateProjects = projects.filter(({ id }) => {
    const target = zoneShareProjectId.safeParse(id).data;
    return (
      target &&
      target !== currentProjectId &&
      (id === selection || !existingTargets.has(target))
    );
  });
  const enteredId =
    selection === customProject || !candidateProjects.length
      ? projectId
      : selection;
  const targetId = zoneShareProjectId.safeParse(enteredId).data;
  const targetError =
    targetId === currentProjectId
      ? "Select a project other than the zone owner."
      : targetId && existingTargets.has(targetId)
        ? "This zone is already shared with that project."
        : enteredId && !targetId
          ? "Enter a valid Keystone project ID."
          : "";
  const showFormError = dialog === "share" && !pending;
  const formError = showFormError ? error || targetError : "";
  const zoneReady = canChangePrimaryZone(zone, "update");
  const canShare = query.isSuccess && zoneReady;

  function open(
    next: "share" | DesignateZoneShare,
    trigger: HTMLButtonElement,
  ) {
    if (inFlight.current) return;
    triggerRef.current = trigger;
    setError("");
    setNotice("");
    setSelection("");
    setProjectId("");
    setDialog(next);
  }

  function close(next: boolean) {
    if (!next && !pending && !inFlight.current) setDialog(null);
  }

  function run(change: ZoneShareMutation) {
    if (inFlight.current) return;
    inFlight.current = true;
    setError("");
    start(async () => {
      let successMessage: string | undefined;
      try {
        const result = await mutateDesignateZoneShareAction(
          scope,
          zone.id,
          change,
        );
        if (result.ok) {
          if (change.operation === "revoke") triggerRef.current = null;
          successMessage = result.message;
        } else {
          setError(result.error.message);
        }
      } catch {
        setError(
          "Could not confirm the zone share change. Check the list before trying again.",
        );
      } finally {
        await query.refetch();
        inFlight.current = false;
      }
      if (successMessage) {
        start(() => {
          setDialog(null);
          setNotice(successMessage);
        });
      }
    });
  }

  return (
    <section className="space-y-3" aria-label="Zone shares">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 ref={heading} tabIndex={-1} className="text-sm font-semibold">
          Zone shares
        </h2>
        <div className="flex items-center gap-2">
          <Button
            type="button"
            variant="outline"
            size="icon"
            aria-label="Refresh zone shares"
            title="Refresh zone shares"
            loading={query.isFetching}
            onClick={() => void query.refetch()}
          >
            <RefreshCw />
          </Button>
          <Button
            ref={shareButton}
            type="button"
            variant="outline"
            aria-haspopup="dialog"
            disabled={!canShare || pending}
            title={
              !zoneReady ? "Only active primary zones can be shared" : undefined
            }
            onClick={(event) => open("share", event.currentTarget)}
          >
            <Share2 /> Share zone
          </Button>
        </div>
      </div>
      {notice && <MutationAlert variant="success">{notice}</MutationAlert>}
      {query.isError ? (
        <MutationAlert>Could not load shares for this DNS zone.</MutationAlert>
      ) : query.isPending ? (
        <p className="text-sm text-muted-foreground" role="status">
          Loading zone shares...
        </p>
      ) : query.data.length === 0 ? (
        <p className="text-sm text-muted-foreground">
          Not shared with any project.
        </p>
      ) : (
        <div className="rounded-md border">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Target project</TableHead>
                <TableHead>Shared on</TableHead>
                <TableHead className="text-right">Actions</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {query.data.map((share) => (
                <TableRow key={share.id}>
                  <TableCell className="whitespace-normal">
                    {projectName(share.target_project_id) && (
                      <div className="font-medium [overflow-wrap:anywhere]">
                        {projectName(share.target_project_id)}
                      </div>
                    )}
                    <div className="flex items-center gap-1">
                      <code className="min-w-0 [overflow-wrap:anywhere]">
                        {share.target_project_id}
                      </code>
                      <CopyButton
                        label="Copy target project ID"
                        value={share.target_project_id}
                      />
                    </div>
                  </TableCell>
                  <TableCell>{formatUtcTimestamp(share.created_at)}</TableCell>
                  <TableCell className="text-right">
                    <Button
                      type="button"
                      size="icon-sm"
                      variant="ghost"
                      tone="danger"
                      aria-label={`Revoke share for ${projectName(share.target_project_id) ?? share.target_project_id}`}
                      aria-haspopup="dialog"
                      title="Revoke zone share"
                      disabled={pending}
                      onClick={(event) => open(share, event.currentTarget)}
                    >
                      <Unlink2 />
                    </Button>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      )}
      <Dialog open={dialog === "share"} onOpenChange={close}>
        <DialogContent
          className="grid-cols-1"
          onCloseAutoFocus={onCloseAutoFocus}
          showCloseButton={!pending}
        >
          <form
            className="min-w-0 space-y-4"
            onSubmit={(event) => {
              event.preventDefault();
              if (canShare && targetId && !targetError)
                run({ operation: "share", targetProjectId: targetId });
            }}
          >
            <DialogHeader>
              <DialogTitle>Share DNS zone</DialogTitle>
              <DialogDescription className="[overflow-wrap:anywhere]">
                <strong className="block">{zone.name}</strong>
                <span className="mt-1 block">
                  The target project can create and manage its own recordsets.
                  Usage counts against the zone owner&apos;s quota.
                </span>
              </DialogDescription>
            </DialogHeader>
            {candidateProjects.length > 0 && (
              <div className="space-y-1.5">
                <Label htmlFor={projectField}>Target project</Label>
                <Select
                  value={selection}
                  onValueChange={setSelection}
                  disabled={pending}
                >
                  <SelectTrigger id={projectField} className="w-full">
                    <SelectValue placeholder="Select a project" />
                  </SelectTrigger>
                  <SelectContent>
                    {candidateProjects.map((project) => (
                      <SelectItem
                        key={project.id}
                        value={project.id}
                        disabled={existingTargets.has(
                          normalizeMutationProjectId(project.id),
                        )}
                      >
                        {project.name} · {project.id.slice(0, 8)}
                      </SelectItem>
                    ))}
                    <SelectItem value={customProject}>
                      Enter project ID
                    </SelectItem>
                  </SelectContent>
                </Select>
              </div>
            )}
            {(selection === customProject || !candidateProjects.length) && (
              <div className="space-y-1.5">
                <Label htmlFor={customField}>Target project ID</Label>
                <Input
                  id={customField}
                  className="font-mono"
                  value={projectId}
                  onChange={(event) => setProjectId(event.target.value)}
                  disabled={pending}
                  autoComplete="off"
                  spellCheck={false}
                  aria-invalid={showFormError && Boolean(targetError)}
                />
              </div>
            )}
            {formError && <MutationAlert>{formError}</MutationAlert>}
            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                disabled={pending}
                onClick={() => close(false)}
              >
                Cancel
              </Button>
              <Button
                type="submit"
                disabled={!canShare || !targetId || !!targetError}
                loading={pending}
              >
                <Share2 /> Share zone
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
      {dialog && dialog !== "share" && (
        <MutationConfirmationDialog
          open
          onOpenChange={close}
          onCloseAutoFocus={onCloseAutoFocus}
          title="Revoke zone share?"
          description={
            <span className="[overflow-wrap:anywhere]">
              Remove access to <strong>{zone.name}</strong> from{" "}
              <strong>
                {projectName(dialog.target_project_id) ??
                  dialog.target_project_id}
              </strong>
              . Designate blocks revocation while this project owns recordsets
              or child zones here.
            </span>
          }
          confirmLabel="Revoke share"
          confirmDisabled={
            !query.isSuccess || !query.data.some(({ id }) => id === dialog.id)
          }
          onConfirm={() => run({ operation: "revoke", shareId: dialog.id })}
          pending={pending}
          pendingLabel="Revoking share"
          error={error}
          variant="destructive"
        />
      )}
    </section>
  );
}
