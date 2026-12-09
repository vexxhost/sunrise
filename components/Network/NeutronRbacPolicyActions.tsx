"use client";

import { useRef, useState, useTransition } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Ellipsis, Pencil, Unlink2 } from "lucide-react";

import { useCloudContext } from "@/components/cloud/CloudContext";
import { MutationConfirmationDialog } from "@/components/mutations/MutationConfirmationDialog";
import {
  manualNetworkGrantTarget,
  NetworkGrantTargetPicker,
} from "@/components/Network/NetworkGrantTargetPicker";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  invalidateAddressGroupRbacQueries,
  invalidateNetworkRbacQueries,
  invalidateSecurityGroupRbacQueries,
} from "@/hooks/queries/useNetworks";
import { normalizeMutationProjectId } from "@/lib/mutations";
import {
  changeAddressGroupProjectShare,
  changeNetworkProjectShare,
  changeSecurityGroupProjectShare,
} from "@/lib/openstack/neutron-rbac-sharing-actions";
import {
  networkShareProjectId,
  type NetworkProjectAccess,
  type NetworkProjectShareChange,
  type NetworkSharingScope,
} from "@/lib/openstack/neutron-network-sharing";
import {
  isNeutronGrantResource,
  neutronGrantResourceLabels,
  type NeutronRbacPolicy,
} from "@/lib/openstack/neutron-rbac-inventory";

export function NeutronRbacPolicyActions({
  access,
  policy,
  scope,
}: {
  access: NetworkProjectAccess;
  policy: NeutronRbacPolicy;
  scope: NetworkSharingScope;
}) {
  const { projects } = useCloudContext();
  const queryClient = useQueryClient();
  const [dialog, setDialog] = useState<{
    kind: "retarget" | "revoke";
    access: NetworkProjectAccess;
    policy: NeutronRbacPolicy;
  } | null>(null);
  const [selection, setSelection] = useState("");
  const [manualId, setManualId] = useState("");
  const [error, setError] = useState("");
  const [pending, start] = useTransition();
  const inFlight = useRef(false);

  const normalize = normalizeMutationProjectId;
  const active = normalize(scope.projectId);
  const subject = dialog?.policy ?? policy;
  const resourceLabel = isNeutronGrantResource(subject.objectType)
    ? neutronGrantResourceLabels[subject.objectType]
    : "Resource";
  const current = normalize(subject.targetProjectId);
  const currentName =
    projects.find(({ id }) => normalize(id) === current)?.name ||
    subject.targetProjectId;
  const resourceName = subject.resource?.name || subject.objectId;
  const candidates = projects.filter(({ id }) => {
    const key = normalize(id);
    return (
      networkShareProjectId.safeParse(id).success &&
      key !== active &&
      key !== current
    );
  });
  const value =
    !candidates.length || selection === manualNetworkGrantTarget
      ? manualId
      : selection;
  const target = networkShareProjectId.safeParse(value);
  const targetError = !value
    ? ""
    : !target.success
      ? "Enter a valid Keystone project ID."
      : normalize(target.data) === active
        ? `Choose a project other than the ${resourceLabel.toLowerCase()} owner.`
        : normalize(target.data) === current
          ? "Choose a different target project."
          : "";
  const retarget = dialog?.kind === "retarget";
  const gateway = (dialog?.access ?? access) === "gateway";
  const accessLabel = gateway
    ? "Gateway access"
    : `${resourceLabel} sharing`;
  const revokeLabel = gateway
    ? "Revoke gateway access"
    : `Revoke ${resourceLabel.toLowerCase()} sharing`;

  function show(next: "retarget" | "revoke" | null) {
    setDialog(next && { kind: next, policy, access });
    setSelection("");
    setManualId("");
    setError("");
  }

  function submit() {
    if (
      !dialog || !isNeutronGrantResource(dialog.policy.objectType) ||
      inFlight.current ||
      (retarget && (!target.success || targetError))
    )
      return;
    const grant = {
      policyId: dialog.policy.id,
      targetProjectId: dialog.policy.targetProjectId,
    };
    const change: NetworkProjectShareChange =
      retarget && target.success
        ? { kind: "retarget", ...grant, newTargetProjectId: target.data }
        : { kind: "revoke", ...grant };
    inFlight.current = true;
    setError("");
    start(async () => {
      try {
        const result =
          dialog.policy.objectType === "address_group"
            ? await changeAddressGroupProjectShare(
                scope,
                dialog.policy.objectId,
                change,
              )
            : dialog.policy.objectType === "security_group"
            ? await changeSecurityGroupProjectShare(scope, dialog.policy.objectId, change)
            : await changeNetworkProjectShare(
                scope,
                dialog.policy.objectId,
                change,
                dialog.access,
              );
        if (result.ok) {
          show(null);
          if (dialog.policy.objectType === "security_group")
            await invalidateSecurityGroupRbacQueries(queryClient, scope.regionId, dialog.policy.objectId);
          else if (dialog.policy.objectType === "address_group")
            await invalidateAddressGroupRbacQueries(
              queryClient,
              scope.regionId,
              dialog.policy.objectId,
            );
          else
            await invalidateNetworkRbacQueries(
              queryClient,
              scope.regionId,
              dialog.policy.objectId,
              dialog.access,
            );
        } else {
          setError(result.error.message);
        }
      } catch {
        setError(
          "Could not confirm the change. Refresh the inventory before retrying.",
        );
      } finally {
        inFlight.current = false;
      }
    });
  }

  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            type="button"
            size="icon-sm"
            variant="ghost"
            title="Policy actions"
            aria-label={`${accessLabel} actions for ${resourceName}: ${currentName}`}
            disabled={pending}
          >
            <Ellipsis />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent
          align="end"
          onCloseAutoFocus={(event) => {
            if (dialog) event.preventDefault();
          }}
        >
          <DropdownMenuItem onSelect={() => show("retarget")}>
            <Pencil /> Change target project
          </DropdownMenuItem>
          <DropdownMenuItem
            variant="destructive"
            onSelect={() => show("revoke")}
          >
            <Unlink2 /> {revokeLabel}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      {dialog ? (
        <MutationConfirmationDialog
          open
          title={retarget ? "Change target project" : revokeLabel}
          confirmLabel={retarget ? "Change target" : revokeLabel}
          variant={retarget ? "default" : "destructive"}
          description={
            retarget ? (
              <>
                Move {accessLabel.toLowerCase()} for{" "}
                <strong className="break-all">{resourceName}</strong> from{" "}
                <strong className="break-all">{currentName}</strong> to another
                project. The current project loses this grant; other grants are
                unchanged.
              </>
            ) : (
              <>
                Remove {accessLabel.toLowerCase()} for{" "}
                <strong className="break-all">{currentName}</strong> on{" "}
                <strong className="break-all">{resourceName}</strong>. Other
                grants may still allow access.
                {gateway
                  ? " If this is the last gateway grant, Neutron marks the network internal."
                  : ""}
              </>
            )
          }
          pending={pending}
          confirmDisabled={retarget && (!target.success || !!targetError)}
          error={error || (retarget ? targetError : "")}
          onConfirm={submit}
          onOpenChange={(open) => {
            if (!open && !inFlight.current) show(null);
          }}
        >
          {retarget ? (
            <NetworkGrantTargetPicker
              candidates={candidates}
              disabled={pending}
              invalid={Boolean(targetError)}
              manualId={manualId}
              onManualIdChange={(id) => {
                setManualId(id);
                setError("");
              }}
              selection={selection}
              onSelectionChange={(next) => {
                setSelection(next);
                setError("");
              }}
            />
          ) : null}
        </MutationConfirmationDialog>
      ) : null}
    </>
  );
}
