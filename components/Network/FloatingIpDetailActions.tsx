"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link2, Trash2 } from "lucide-react";
import { MutationAlert } from "@/components/mutations/MutationAlert";
import { MutationConfirmationDialog } from "@/components/mutations/MutationConfirmationDialog";
import { EditActionButton } from "@/components/resources/EditActionButton";
import {
  changedQosPolicyIdFromSelection,
  QosPolicySelect,
  qosPolicySelection,
} from "@/components/Network/QosPolicySelect";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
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
  changeFloatingIpDetails,
  type FloatingIpDetailChange,
} from "@/lib/openstack/neutron-floating-ip-detail-actions";
import {
  floatingIpPortSelectionValue,
  parseFloatingIpPortSelection,
} from "@/lib/openstack/neutron-floating-ip";
import {
  floatingIpQueryOptions,
  qosPoliciesQueryOptions,
} from "@/hooks/queries/useNetworks";
import { useFloatingIpTargets } from "@/hooks/queries/useFloatingIpTargets";
import { useDialogFocusReturn } from "@/hooks/useDialogFocusReturn";
import type { FloatingIp } from "@/types/openstack";
import type { OpenStackFeatureSupport } from "@/lib/openstack/capabilities";
import { FloatingIpReleasePtrWarning } from "@/components/Network/FloatingIpReleasePtrWarning";
import { FloatingIpTargetStatus } from "./FloatingIpTargetStatus";

export function FloatingIpDetailActions({
  checkReleasePtr,
  dnsReleaseWarning,
  floatingIp,
  onCheckDnsBeforeRelease,
  portForwardingCount,
  projectId,
  qosSupport,
  regionId,
  revisionChecksAvailable,
}: {
  checkReleasePtr: boolean;
  dnsReleaseWarning?: string;
  floatingIp: FloatingIp;
  onCheckDnsBeforeRelease?: () => void;
  portForwardingCount: number | null;
  projectId: string;
  qosSupport: OpenStackFeatureSupport;
  regionId: string;
  revisionChecksAvailable: boolean;
}) {
  const router = useRouter();
  const queryClient = useQueryClient();
  const { triggerRef, onCloseAutoFocus, skipFocusReturn } =
    useDialogFocusReturn();
  const [dialog, setDialog] = useState<"associate" | "delete" | "edit" | null>(
    null,
  );
  const [reviewedRevision, setReviewedRevision] = useState<number>();
  const [description, setDescription] = useState(floatingIp.description);
  const currentSelection = floatingIp.port_id
    ? floatingIp.fixed_ip_address
      ? floatingIpPortSelectionValue(
          floatingIp.port_id,
          floatingIp.fixed_ip_address,
        )
      : ""
    : "none";
  const [portSelection, setPortSelection] = useState(currentSelection);
  const [qosPolicySelectionValue, setQosPolicySelectionValue] = useState(
    qosPolicySelection(floatingIp.qos_policy_id),
  );
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const revision = floatingIp.revision_number;
  const canManage =
    revisionChecksAvailable &&
    revision !== undefined &&
    Number.isSafeInteger(revision) &&
    revision >= 0;
  const revisionChanged = dialog !== null && reviewedRevision !== revision;
  const dialogError =
    error ??
    (revisionChanged
      ? "This floating IP changed. Close this dialog and review the current details before trying again."
      : null);
  const forwardingRulesUnknown = portForwardingCount === null;
  const hasForwardingRules = (portForwardingCount ?? 0) > 0;
  const qosAvailable = qosSupport.status !== "unsupported";
  const targets = useFloatingIpTargets({
    regionId,
    projectId,
    enabled:
      dialog === "associate" && !forwardingRulesUnknown && !hasForwardingRules,
    includeInstanceNames: true,
  });
  const qosPolicies = useQuery({
    ...qosPoliciesQueryOptions(regionId, projectId),
    enabled: dialog === "edit" && qosAvailable,
  });
  const missingTarget =
    Boolean(portSelection) &&
    portSelection !== "none" &&
    !targets.options.some(({ value }) => value === portSelection);
  const canUpdateAssociation =
    targets.ready &&
    Boolean(portSelection) &&
    !missingTarget &&
    !revisionChanged;
  const refresh = async () => {
    await queryClient.invalidateQueries({ queryKey: [regionId, projectId] });
    router.refresh();
  };
  const open = (
    next: NonNullable<typeof dialog>,
    trigger: HTMLButtonElement,
  ) => {
    if (!canManage) return;
    triggerRef.current = trigger;
    if (next === "delete") onCheckDnsBeforeRelease?.();
    setError(null);
    setReviewedRevision(revision);
    setDescription(floatingIp.description);
    setPortSelection(currentSelection);
    setQosPolicySelectionValue(qosPolicySelection(floatingIp.qos_policy_id));
    setDialog(next);
  };
  const close = (isOpen: boolean) => {
    if (!pending && !isOpen) setDialog(null);
  };
  const submit = (change: FloatingIpDetailChange) => {
    if (pending || !canManage || revisionChanged) return;
    setError(null);
    startTransition(async () => {
      const result = await changeFloatingIpDetails(
        { projectId, regionId },
        floatingIp.id,
        change,
      );
      if (!result.ok) {
        setError(result.error.message);
        if (result.error.code === "conflict" || result.error.status === 412) {
          await queryClient.invalidateQueries({
            queryKey: floatingIpQueryOptions(regionId, projectId, floatingIp.id)
              .queryKey,
          });
        }
        return;
      }
      if (change.kind === "release") skipFocusReturn();
      setDialog(null);
      if (change.kind === "release") {
        router.replace("/networking/floating-ips");
      } else {
        await refresh();
      }
    });
  };
  if (!canManage && !dialog) {
    return (
      <MutationAlert variant="info">
        Revision checks are unavailable. This floating IP is read-only.
      </MutationAlert>
    );
  }
  return (
    <>
      <div className="flex items-center gap-2">
        <Button
          onClick={(event) => open("associate", event.currentTarget)}
          disabled={forwardingRulesUnknown || hasForwardingRules}
          title={
            hasForwardingRules
              ? "Delete port forwarding rules before associating this address"
              : forwardingRulesUnknown
                ? "Wait until port forwarding rules have been checked"
                : undefined
          }
        >
          <Link2 className="size-4" />
          {floatingIp.port_id ? "Change association" : "Associate"}
        </Button>
        <EditActionButton
          label="Edit floating IP"
          onClick={(event) => open("edit", event.currentTarget)}
        />
        <Button
          variant="outline"
          onClick={(event) => open("delete", event.currentTarget)}
          tone="danger"
          disabled={forwardingRulesUnknown || hasForwardingRules}
          title={
            hasForwardingRules
              ? "Delete port forwarding rules before releasing this address"
              : forwardingRulesUnknown
                ? "Wait until port forwarding rules have been checked"
                : undefined
          }
        >
          <Trash2 className="size-4" />
          Release
        </Button>
      </div>
      <Dialog open={dialog === "associate"} onOpenChange={close}>
        <DialogContent
          className="max-w-xl"
          onCloseAutoFocus={onCloseAutoFocus}
          showCloseButton={!pending}
        >
          <form
            className="space-y-5"
            onSubmit={(event) => {
              event.preventDefault();
              if (!canUpdateAssociation || reviewedRevision === undefined)
                return;
              const target = parseFloatingIpPortSelection(portSelection);
              if (!target && portSelection !== "none") return;
              submit({
                kind: "association",
                revision: reviewedRevision,
                target,
              });
            }}
          >
            <DialogHeader>
              <DialogTitle>Floating IP association</DialogTitle>
              <DialogDescription>
                Map this public address to a fixed address on a project port.
              </DialogDescription>
            </DialogHeader>
            <div className="space-y-1.5">
              <Label htmlFor="associate-port">Port</Label>
              <Select
                value={portSelection}
                disabled={pending || !targets.ready}
                onValueChange={setPortSelection}
              >
                <SelectTrigger id="associate-port">
                  <SelectValue placeholder="Select a port address" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="none">Not associated</SelectItem>
                  {missingTarget ? (
                    <SelectItem value={portSelection} disabled>
                      {portSelection === currentSelection
                        ? "Current port unavailable"
                        : "Selected port unavailable"}
                    </SelectItem>
                  ) : null}
                  {targets.options.map((option) => (
                    <SelectItem
                      key={option.value}
                      value={option.value}
                      textValue={option.label}
                    >
                      <span
                        className="block max-w-[min(36rem,calc(100vw-7rem))] truncate"
                        title={option.label}
                      >
                        {option.label}
                      </span>
                    </SelectItem>
                  ))}
                  {targets.ready && targets.options.length === 0 ? (
                    <SelectItem value="unavailable" disabled>
                      No eligible internal ports
                    </SelectItem>
                  ) : null}
                </SelectContent>
              </Select>
            </div>
            <FloatingIpTargetStatus targets={targets} />
            {dialogError ? <MutationAlert>{dialogError}</MutationAlert> : null}
            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                disabled={pending}
                onClick={() => setDialog(null)}
              >
                Cancel
              </Button>
              <Button
                type="submit"
                loading={pending}
                disabled={!canManage || !canUpdateAssociation}
              >
                {pending ? "Updating" : "Update association"}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
      <Dialog open={dialog === "edit"} onOpenChange={close}>
        <DialogContent
          className="max-w-xl"
          onCloseAutoFocus={onCloseAutoFocus}
          showCloseButton={!pending}
        >
          <form
            className="space-y-5"
            onSubmit={(event) => {
              event.preventDefault();
              if (reviewedRevision === undefined) return;
              submit({
                kind: "metadata",
                revision: reviewedRevision,
                description,
                qosPolicyId: qosAvailable
                  ? changedQosPolicyIdFromSelection(
                      qosPolicySelectionValue,
                      floatingIp.qos_policy_id,
                    )
                  : undefined,
              });
            }}
          >
            <DialogHeader>
              <DialogTitle>Edit floating IP</DialogTitle>
              <DialogDescription>
                Add a project-facing description for this address.
              </DialogDescription>
            </DialogHeader>
            <div className="space-y-1.5">
              <Label htmlFor="floating-ip-description">Description</Label>
              <Textarea
                id="floating-ip-description"
                value={description}
                disabled={pending}
                onChange={(event) => setDescription(event.target.value)}
              />
            </div>
            {qosAvailable ? (
              <QosPolicySelect
                description="A direct policy overrides any policy inherited from the external network."
                disabled={pending}
                emptyLabel="Use external network policy"
                error={qosPolicies.isError}
                id="edit-floating-qos-policy"
                loading={qosPolicies.isLoading}
                onValueChange={setQosPolicySelectionValue}
                policies={qosPolicies.data ?? []}
                value={qosPolicySelectionValue}
              />
            ) : (
              <MutationAlert variant="info" title="QoS policies unavailable">
                {qosSupport.message}
              </MutationAlert>
            )}
            {dialogError ? <MutationAlert>{dialogError}</MutationAlert> : null}
            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                disabled={pending}
                onClick={() => setDialog(null)}
              >
                Cancel
              </Button>
              <Button
                type="submit"
                loading={pending}
                disabled={!canManage || revisionChanged}
              >
                {pending ? "Saving" : "Save changes"}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
      <MutationConfirmationDialog
        open={dialog === "delete"}
        onOpenChange={close}
        onCloseAutoFocus={onCloseAutoFocus}
        title="Release floating IP?"
        description="The address returns to the external network pool and may be allocated to another project."
        confirmLabel="Release address"
        pendingLabel="Releasing"
        pending={pending}
        error={dialogError}
        confirmDisabled={
          !canManage ||
          revisionChanged ||
          forwardingRulesUnknown ||
          hasForwardingRules
        }
        variant="destructive"
        onConfirm={() => {
          if (
            reviewedRevision === undefined ||
            forwardingRulesUnknown ||
            hasForwardingRules
          )
            return;
          submit({ kind: "release", revision: reviewedRevision });
        }}
      >
        <div className="rounded-md border px-3 py-2 font-mono text-sm">
          {floatingIp.floating_ip_address}
        </div>
        {dnsReleaseWarning ? (
          <MutationAlert variant="info" title="DNS records">
            {dnsReleaseWarning}
          </MutationAlert>
        ) : null}
        {dialog === "delete" && checkReleasePtr ? (
          <FloatingIpReleasePtrWarning
            scope={{ projectId, regionId }}
            target={{
              floatingIpId: floatingIp.id,
              address: floatingIp.floating_ip_address,
            }}
          />
        ) : null}
      </MutationConfirmationDialog>
    </>
  );
}
