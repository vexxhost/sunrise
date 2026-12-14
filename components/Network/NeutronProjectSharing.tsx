"use client";

import { useId, useRef, useState, useTransition } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { RefreshCw, Router, Share2, Unlink2 } from "lucide-react";

import { useCloudContext } from "@/components/cloud/CloudContext";
import { MutationConfirmationDialog } from "@/components/mutations/MutationConfirmationDialog";
import { manualNetworkGrantTarget, NetworkGrantTargetPicker } from "@/components/Network/NetworkGrantTargetPicker";
import { NeutronRbacPolicyActions } from "@/components/Network/NeutronRbacPolicyActions";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { CopyButton } from "@/components/ui/copy-button";
import {
  invalidateNeutronGrantQueries,
  networkProjectSharesQueryOptions,
  neutronResourceProjectSharesQueryOptions,
} from "@/hooks/queries/useNetworks";
import { useDialogFocusReturn } from "@/hooks/useDialogFocusReturn";
import { normalizeMutationProjectId } from "@/lib/mutations";
import {
  networkShareProjectId,
  networkProjectPolicyActions,
  type NetworkProjectAccess,
  type NetworkProjectShare,
  type NetworkProjectShareChange,
  type NetworkSharingScope,
} from "@/lib/openstack/neutron-network-sharing";
import { neutronGrantResourceLabels, neutronGrantResourceNoun, type NeutronGrantResource } from "@/lib/openstack/neutron-rbac-inventory";
import { changeNeutronProjectShare } from "@/lib/openstack/neutron-rbac-sharing-actions";

export function NeutronProjectSharing({
  scope,
  resource,
  resourceId,
  resourceName,
  access: requestedAccess = "shared",
  canManage = true,
  grantHint,
}: {
  scope: NetworkSharingScope;
  resource: NeutronGrantResource;
  resourceId: string;
  resourceName?: string;
  access?: NetworkProjectAccess;
  canManage?: boolean;
  grantHint?: string;
}) {
  const { projects } = useCloudContext();
  const queryClient = useQueryClient();
  const field = useId();
  const headingRef = useRef<HTMLHeadingElement>(null);
  const { triggerRef, onCloseAutoFocus } = useDialogFocusReturn();
  const [dialog, setDialog] = useState<"grant" | NetworkProjectShare | null>(null);
  const [selection, setSelection] = useState("");
  const [manualId, setManualId] = useState("");
  const [error, setError] = useState("");
  const [pending, start] = useTransition();
  const inFlight = useRef(false);
  const access = resource === "network" ? requestedAccess : "shared";
  const query = useQuery(resource === "network"
    ? networkProjectSharesQueryOptions(scope, resourceId, access)
    : neutronResourceProjectSharesQueryOptions(scope, resourceId, resource));
  const gateway = access === "gateway";
  const label = neutronGrantResourceLabels[resource];
  const noun = neutronGrantResourceNoun(resource);
  const title = gateway ? "Gateway access" : `${label} sharing`;
  const grantLabel = gateway ? "Grant gateway access" : `Share ${noun}`;
  const revokeLabel = gateway ? "Revoke gateway access" : `Revoke ${noun} sharing`;
  const existingGrant = gateway
    ? "That project already has an explicit gateway grant."
    : `This ${noun} is already shared with that project.`;
  const normalize = normalizeMutationProjectId;
  const ownerId = normalize(scope.projectId);
  const names = new Map(projects.map(({ id, name }) => [normalize(id), name]));
  const shares = query.data?.shares ?? [];
  const existing = new Set(shares.map(({ targetProjectId }) => normalize(targetProjectId)));
  const candidates = projects.filter(({ id }) =>
    networkShareProjectId.safeParse(id).success &&
    normalize(id) !== ownerId &&
    (id === selection || !existing.has(normalize(id))),
  );
  const useManual = !candidates.length || selection === manualNetworkGrantTarget;
  const value = useManual ? manualId : selection;
  const target = networkShareProjectId.safeParse(value);
  const targetId = target.success ? normalize(target.data) : "";
  const targetError = value && !target.success
    ? "Enter a valid Keystone project ID."
    : targetId === ownerId
      ? `Choose a project other than the ${noun} owner.`
      : existing.has(targetId) ? existingGrant : "";

  function show(next: typeof dialog) {
    setDialog(next);
    setSelection("");
    setManualId("");
    setError("");
  }

  function open(next: NonNullable<typeof dialog>, trigger: HTMLButtonElement) {
    triggerRef.current = trigger;
    show(next);
  }

  function focusSharingHeading(event: Event) {
    const heading = headingRef.current;
    if (!heading) return;
    heading.focus();
    if (heading.ownerDocument.activeElement === heading) event.preventDefault();
  }

  function submit() {
    if (!dialog || !canManage || inFlight.current) return;
    let change: NetworkProjectShareChange;
    if (dialog === "grant") {
      if (!target.success || targetError || !query.isSuccess) return;
      change = { kind: "grant", targetProjectId: target.data };
    } else {
      change = {
        kind: "revoke",
        policyId: dialog.id,
        targetProjectId: dialog.targetProjectId,
      };
    }
    inFlight.current = true;
    setError("");
    start(async () => {
      try {
        const result = await changeNeutronProjectShare(scope, resourceId, change, access, resource);
        if (result.ok) {
          if (change.kind === "revoke") triggerRef.current = null;
          await invalidateNeutronGrantQueries(queryClient, scope.regionId, resource, resourceId, access);
          start(() => show(null));
        } else {
          setError(result.error.message);
          await query.refetch();
        }
      } catch {
        setError("Could not confirm the sharing change. Refresh before retrying.");
        await query.refetch();
      } finally {
        inFlight.current = false;
      }
    });
  }

  const command = dialog === "grant" ? grantLabel : revokeLabel;
  const revokeTarget = dialog && dialog !== "grant"
    ? names.get(normalize(dialog.targetProjectId)) || dialog.targetProjectId
    : "";
  const grantDescriptions: Record<NeutronGrantResource, string> = {
    network: "The selected project can use this network and create ports on it.",
    address_group: "The selected project can reference this address group in security group rules without changing its addresses.",
    security_group: "The selected project can use this security group on its ports without changing the group or its rules.",
    qos_policy: "The selected project can apply this QoS policy without changing its rules.",
    address_scope: "The selected project can associate its subnet pools with this address scope.",
    subnetpool: "The selected project can allocate subnets from this subnet pool.",
  };
  const description = dialog === "grant"
    ? gateway
      ? query.data?.sharedWithAll
        ? "All projects already have gateway access. This adds an explicit grant without restricting all-project access."
        : "Allow the selected project to use this network for router gateways. If the network is internal, Neutron marks it external. This does not configure an uplink."
      : [grantDescriptions[resource], grantHint].filter(Boolean).join(" ")
    : gateway
      ? `Remove the gateway grant for ${revokeTarget}. Other grants may still allow access. If this is the last gateway grant, Neutron marks the network internal.`
      : `Remove the grant for ${revokeTarget}. Other grants may still allow access.`;

  return (
    <section aria-labelledby={`${field}-heading`} className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 ref={headingRef} id={`${field}-heading`} tabIndex={-1} className="text-sm font-semibold">{title}</h3>
        <div className="flex gap-2">
          <Button
            type="button"
            variant="outline"
            size="icon-sm"
            aria-label={`Refresh ${title.toLowerCase()}`}
            title={`Refresh ${title.toLowerCase()}`}
            loading={query.isFetching && !query.isPending}
            disabled={query.isPending || pending}
            onClick={() => void query.refetch()}
          >
            <RefreshCw />
          </Button>
          {canManage ? (
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={!query.isSuccess || pending}
              onClick={(event) => open("grant", event.currentTarget)}
            >
              {gateway ? <Router /> : <Share2 />} {grantLabel}
            </Button>
          ) : null}
        </div>
      </div>
      <div className="divide-y rounded-md border">
        {query.isPending || query.isError || (!shares.length && !query.data?.sharedWithAll) ? (
          <p role={query.isError ? "alert" : "status"} className="px-3 py-2.5 text-sm text-muted-foreground">
            {query.isPending
              ? `Loading ${title.toLowerCase()}.`
              : query.isError
                ? `Could not load ${title.toLowerCase()}.`
                : gateway ? "No gateway grants." : "Not shared with any project."}
          </p>
        ) : null}
        {query.isSuccess && query.data.sharedWithAll ? (
          <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2.5 text-sm">
            <span>All projects</span>
            <Badge variant="outline">Read-only</Badge>
          </div>
        ) : null}
        {query.isSuccess && shares.map((share) => {
          const targetProjectId = share.targetProjectId;
          const name = names.get(normalize(targetProjectId));
          const canRevoke = canManage && normalize(targetProjectId) !== ownerId && networkShareProjectId.safeParse(targetProjectId).success;
          return (
            <div key={share.id} className="flex items-center justify-between gap-2 px-3 py-2 text-sm">
              <div className="min-w-0">
                {name ? <p className="font-medium [overflow-wrap:anywhere]">{name}</p> : null}
                <div className="flex items-center gap-1">
                  <code className="min-w-0 text-xs text-muted-foreground [overflow-wrap:anywhere]">{targetProjectId}</code>
                  <CopyButton value={targetProjectId} label="Copy project ID" />
                </div>
              </div>
              {canRevoke && resource !== "network" ? (
                <NeutronRbacPolicyActions
                  access="shared"
                  onMutationFocusFallback={focusSharingHeading}
                  scope={scope}
                  policy={{
                    id: share.id,
                    objectId: resourceId,
                    objectType: resource,
                    action: networkProjectPolicyActions.shared,
                    ownerProjectId: scope.projectId,
                    targetProjectId,
                    direction: "Outgoing",
                    resource: { name: resourceName || null },
                  }}
                />
              ) : canRevoke ? (
                <Button
                  type="button"
                  variant="ghost"
                  tone="danger"
                  size="icon-sm"
                  title={revokeLabel}
                  aria-label={`${revokeLabel} for ${name || targetProjectId}`}
                  disabled={pending}
                  onClick={(event) => open(share, event.currentTarget)}
                >
                  <Unlink2 />
                </Button>
              ) : <Badge variant="outline">Read-only</Badge>}
            </div>
          );
        })}
      </div>
      {dialog ? (
        <MutationConfirmationDialog
          title={command}
          description={description}
          confirmLabel={command}
          variant={dialog === "grant" ? "default" : "destructive"}
          open
          pending={pending}
          onCloseAutoFocus={(event) => {
            onCloseAutoFocus(event);
            if (!event.defaultPrevented) focusSharingHeading(event);
          }}
          confirmDisabled={dialog === "grant" && (!target.success || !!targetError || !query.isSuccess)}
          error={error || (dialog === "grant" ? targetError : "")}
          onConfirm={submit}
          onOpenChange={(open) => !open && !inFlight.current && show(null)}
        >
          {dialog === "grant" ? (
            <NetworkGrantTargetPicker
              candidates={candidates}
              disabled={pending}
              invalid={Boolean(targetError)}
              manualId={manualId}
              onManualIdChange={setManualId}
              onSelectionChange={setSelection}
              selection={selection}
            />
          ) : null}
        </MutationConfirmationDialog>
      ) : null}
    </section>
  );
}
