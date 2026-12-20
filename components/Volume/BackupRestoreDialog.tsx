"use client";

import { useId, useRef, useState, useTransition, type FormEvent } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { MutationAlert } from "@/components/mutations/MutationAlert";
import { useOperations } from "@/components/operations/OperationsProvider";
import { QuotaImpactPreview } from "@/components/quotas/QuotaImpactPreview";
import { ResourceLink } from "@/components/resources/ResourceLink";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { projectQuotaQueryOptions, quotaQueryUnavailableMessage } from "@/hooks/queries/useQuotas";
import { couldBeUnconfirmedOpenStackWrite } from "@/lib/mutations";
import type { OperationScope } from "@/lib/operation-messages";
import { restoreCinderBackupToNewVolume } from "@/lib/openstack/cinder-backup-restore-actions";
import type { CinderBackupInventoryPage } from "@/lib/openstack/cinder-backup-filter";
import { MAX_CINDER_RESOURCE_NAME } from "@/lib/openstack/cinder-resource-name";
import { cinderVolumeQuotaImpacts, quotaImpactIssues } from "@/lib/openstack/quota-impact";
import { volumeInventoryHref } from "@/lib/resource-detail-paths";

export function BackupRestoreDialog({ backup, inventory, scope, onClose, onCloseAutoFocus }: {
  backup: { id: string; name: string; size: number };
  inventory: CinderBackupInventoryPage;
  scope: OperationScope;
  onClose: () => void;
  onCloseAutoFocus: (event: Event) => void;
}) {
  const { regionId, projectId } = scope;
  const queryClient = useQueryClient();
  const { registerOperation } = useOperations();
  const nameId = useId();
  const suffix = "-restored";
  const [name, setName] = useState(`${backup.name.slice(0, MAX_CINDER_RESOURCE_NAME - suffix.length)}${suffix}`);
  const [error, setError] = useState<string | null>(null);
  const [checkVolumes, setCheckVolumes] = useState(false);
  const [pending, startTransition] = useTransition();
  const submitting = useRef(false);
  const quota = useQuery(projectQuotaQueryOptions(regionId, projectId, "storage"));
  const quotaImpacts = cinderVolumeQuotaImpacts(quota.data?.status === "available" ? quota.data.metrics : [], backup.size);
  const quotaIssues = quotaImpactIssues(quotaImpacts);
  const disabled = pending || checkVolumes || !name.trim() || quotaIssues.length > 0;

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitting.current || disabled) return;
    submitting.current = true;
    startTransition(async () => {
      setError(null);
      const result = await restoreCinderBackupToNewVolume(scope, {
        backupId: backup.id, size: backup.size, name, inventory,
      }).catch(() => null);
      if (!result || (result.ok && !result.scope.regionId)) {
        setCheckVolumes(true);
        setError("Could not confirm submission. Check Volumes before trying again.");
        return;
      }
      if (!result.ok) {
        const ambiguous = couldBeUnconfirmedOpenStackWrite(result.error);
        const needsCheck = ambiguous || ("destinationMayExist" in result && result.destinationMayExist);
        setCheckVolumes(needsCheck);
        setError(ambiguous ? "Could not confirm submission. Check Volumes before trying again." : result.error.message);
        submitting.current = needsCheck;
        return;
      }
      const registeredRegion = result.scope.regionId ?? regionId;
      registerOperation({
        kind: "volume-backup-restore", resourceId: result.data.id, name: result.data.name,
        requestId: result.requestId, scope: { projectId: result.scope.projectId, regionId: registeredRegion },
      });
      for (const key of [["volume-backups"], ["volumes"], ["project-quotas", "storage"]])
        void queryClient.invalidateQueries({ queryKey: [regionId, projectId, ...key] });
      startTransition(onClose);
    });
  }

  return (
    <Dialog open onOpenChange={(open) => !open && !pending && onClose()}>
      <DialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-xl"
        onCloseAutoFocus={onCloseAutoFocus} showCloseButton={!pending}>
        <form className="space-y-5" onSubmit={submit}>
          <DialogHeader>
            <DialogTitle>Restore to new volume</DialogTitle>
            <DialogDescription>Restore this backup to a separate volume. No existing volume will be overwritten.</DialogDescription>
          </DialogHeader>
          <p className="text-sm text-muted-foreground wrap-anywhere">Backup: {backup.name} ({backup.size} GiB)</p>
          <div className="space-y-1.5">
            <Label htmlFor={nameId}>New volume name</Label>
            <Input id={nameId} value={name} onChange={(event) => setName(event.target.value)}
              required autoFocus maxLength={MAX_CINDER_RESOURCE_NAME} disabled={pending || checkVolumes} />
          </div>
          <QuotaImpactPreview impacts={quotaImpacts} loading={quota.isLoading} unavailableMessage={quotaQueryUnavailableMessage(
            quota, "Volume quotas are unavailable. Cinder will validate the request when it is submitted.",
          )} />
          {quotaIssues.length > 0 ? <MutationAlert>{quotaIssues.join(" ")}</MutationAlert> : null}
          {error ? <MutationAlert>{error}</MutationAlert> : null}
          {checkVolumes ? <ResourceLink href={volumeInventoryHref(null, name.trim())}>View volumes</ResourceLink> : null}
          <DialogFooter>
            <Button type="button" variant="outline" disabled={pending} onClick={onClose}>{checkVolumes ? "Close" : "Cancel"}</Button>
            <Button type="submit" loading={pending} disabled={disabled}>Restore backup</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
