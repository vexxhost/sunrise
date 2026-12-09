"use client";

import { useId, useRef, useState, useTransition } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Plus, RefreshCw } from "lucide-react";

import { useCloudContext } from "@/components/cloud/CloudContext";
import { MutationAlert } from "@/components/mutations/MutationAlert";
import { MutationConfirmationDialog } from "@/components/mutations/MutationConfirmationDialog";
import {
  manualNetworkGrantTarget,
  NetworkGrantTargetPicker,
} from "@/components/Network/NetworkGrantTargetPicker";
import { NetworkPickerSelectItem } from "@/components/Network/NetworkPickerLabel";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  invalidateAddressGroupRbacQueries,
  invalidateNetworkRbacQueries,
  invalidateSecurityGroupRbacQueries,
  neutronGroupProjectSharesQueryOptions,
  networkProjectSharesQueryOptions,
  ownedNeutronGrantChoicesQueryOptions,
} from "@/hooks/queries/useNetworks";
import { normalizeMutationProjectId } from "@/lib/mutations";
import {
  changeAddressGroupProjectShare,
  changeNetworkProjectShare,
  changeSecurityGroupProjectShare,
} from "@/lib/openstack/neutron-rbac-sharing-actions";
import {
  neutronGrantResourceLabels,
  type NeutronGrantResource,
} from "@/lib/openstack/neutron-rbac-inventory";
import {
  networkShareProjectId,
  type NetworkProjectAccess,
  type NetworkSharingScope,
} from "@/lib/openstack/neutron-network-sharing";

export function CreateNeutronRbacGrant({
  canShareAddressGroups,
  canShareSecurityGroups,
  canGrantGateway,
  scope,
}: {
  canShareAddressGroups: boolean;
  canShareSecurityGroups: boolean;
  canGrantGateway: boolean;
  scope: NetworkSharingScope;
}) {
  const { projects } = useCloudContext();
  const queryClient = useQueryClient();
  const field = useId();
  const [open, setOpen] = useState(false);
  const [type, setType] = useState<NeutronGrantResource>("network");
  const [access, setAccess] = useState<NetworkProjectAccess>("shared");
  const [resourceId, setResourceId] = useState("");
  const [selection, setSelection] = useState("");
  const [manualId, setManualId] = useState("");
  const [error, setError] = useState("");
  const [pending, start] = useTransition();
  const inFlight = useRef(false);
  const resourceLabel = neutronGrantResourceLabels[type];
  const resourceName = resourceLabel.toLowerCase();
  const resourcePlaceholder = `Select ${type === "address_group" ? "an" : "a"} ${resourceName}`;
  const canShareGroups = canShareAddressGroups || canShareSecurityGroups;
  const title = canShareGroups
    ? "Create RBAC grant"
    : "Create network grant";
  const catalog = useQuery({
    ...ownedNeutronGrantChoicesQueryOptions(scope, type),
    enabled: open,
  });
  const gateway = type === "network" && access === "gateway";
  const choices = (catalog.data ?? []).filter(
    (network) => !gateway || typeof network["router:external"] === "boolean",
  );
  const selected = choices.find(({ id }) => id === resourceId);
  const shares = useQuery({
    ...(type !== "network"
      ? neutronGroupProjectSharesQueryOptions(scope, selected?.id ?? "", type)
      : networkProjectSharesQueryOptions(scope, selected?.id ?? "", access)),
    enabled: open && !!selected && !catalog.isError,
  });

  const normalize = normalizeMutationProjectId;
  const ownerId = normalize(scope.projectId);
  const existing = new Set(
    shares.data?.shares.map(({ targetProjectId }) =>
      normalize(targetProjectId),
    ),
  );
  const candidates = projects.filter(
    ({ id }) =>
      networkShareProjectId.safeParse(id).success &&
      normalize(id) !== ownerId &&
      (id === selection || !existing.has(normalize(id))),
  );
  const value =
    !candidates.length || selection === manualNetworkGrantTarget
      ? manualId
      : selection;
  const target = networkShareProjectId.safeParse(value);
  const targetId = target.success ? normalize(target.data) : "";
  const targetError = !value
    ? ""
    : !target.success
      ? "Enter a valid Keystone project ID."
      : targetId === ownerId
        ? `Choose a project other than the ${resourceName} owner.`
        : existing.has(targetId)
          ? "That project already has this grant."
          : "";
  const ready =
    catalog.isSuccess &&
    !catalog.isFetching &&
    !!selected &&
    shares.isSuccess &&
    !shares.isFetching;

  function resetTarget() {
    setSelection("");
    setManualId("");
    setError("");
  }

  function show(next: boolean) {
    setOpen(next);
    setType("network");
    setAccess("shared");
    setResourceId("");
    resetTarget();
  }

  function submit() {
    if (
      inFlight.current ||
      !ready ||
      !selected ||
      !target.success ||
      targetError ||
      (gateway && !canGrantGateway)
    )
      return;
    inFlight.current = true;
    setError("");
    start(async () => {
      try {
        const grant = { kind: "grant", targetProjectId: target.data } as const;
        const result = type === "address_group"
          ? await changeAddressGroupProjectShare(scope, selected.id, grant)
          : type === "security_group"
          ? await changeSecurityGroupProjectShare(scope, selected.id, grant)
          : await changeNetworkProjectShare(scope, selected.id, grant, access);
        if (result.ok) {
          show(false);
          if (type === "security_group")
            await invalidateSecurityGroupRbacQueries(queryClient, scope.regionId, selected.id);
          else if (type === "address_group")
            await invalidateAddressGroupRbacQueries(
              queryClient,
              scope.regionId,
              selected.id,
            );
          else
            await invalidateNetworkRbacQueries(
              queryClient,
              scope.regionId,
              selected.id,
              access,
            );
        } else {
          setError(result.error.message);
        }
      } catch {
        setError(
          "Could not confirm the grant. Refresh the inventory before retrying.",
        );
      } finally {
        inFlight.current = false;
      }
    });
  }

  return (
    <>
      <Button type="button" onClick={() => show(true)}>
        <Plus /> {title}
      </Button>
      {open ? (
        <MutationConfirmationDialog
          open
          title={title}
          description={
            type === "address_group"
              ? "Allow another project to reference an owned address group in security group rules."
              : type === "security_group"
              ? "Allow another project to use an owned security group on its ports without editing the group."
              : "Grant another project access to a network owned by this project."
          }
          confirmLabel="Create grant"
          pending={pending}
          confirmDisabled={!ready || !target.success || !!targetError}
          onConfirm={submit}
          onOpenChange={(next) => {
            if (!next && !inFlight.current) show(false);
          }}
          error={error || targetError}
        >
          <div className="min-w-0 space-y-4">
            {canShareGroups ? (
              <div className="space-y-1.5">
                <Label htmlFor={`${field}-type`}>Resource type</Label>
                <Select
                  value={type}
                  onValueChange={(next: typeof type) => {
                    setType(next);
                    setAccess("shared");
                    setResourceId("");
                    resetTarget();
                  }}
                  disabled={pending}
                >
                  <SelectTrigger id={`${field}-type`}>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="network">Network</SelectItem>
                    {canShareAddressGroups ? <SelectItem value="address_group">Address group</SelectItem> : null}
                    {canShareSecurityGroups ? <SelectItem value="security_group">Security group</SelectItem> : null}
                  </SelectContent>
                </Select>
              </div>
            ) : null}
            {canGrantGateway && type === "network" ? (
              <div className="space-y-1.5">
                <Label htmlFor={`${field}-access`}>Access type</Label>
                <Select
                  value={access}
                  onValueChange={(next: NetworkProjectAccess) => {
                    setAccess(next);
                    if (
                      next === "gateway" &&
                      typeof selected?.["router:external"] !== "boolean"
                    )
                      setResourceId("");
                    resetTarget();
                  }}
                  disabled={pending}
                >
                  <SelectTrigger id={`${field}-access`}>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="shared">Shared access</SelectItem>
                    <SelectItem value="gateway">
                      External gateway access
                    </SelectItem>
                  </SelectContent>
                </Select>
              </div>
            ) : null}
            <div className="space-y-1.5">
              <Label htmlFor={`${field}-resource`}>{resourceLabel}</Label>
              <Select
                value={selected?.id ?? ""}
                onValueChange={(next) => {
                  setResourceId(next);
                  resetTarget();
                }}
                disabled={pending || !catalog.isSuccess || !choices.length}
              >
                <SelectTrigger className="h-14" id={`${field}-resource`}>
                  <SelectValue
                    placeholder={
                      catalog.isPending
                        ? "Loading resources"
                        : resourcePlaceholder
                    }
                  />
                </SelectTrigger>
                <SelectContent className="w-[var(--radix-select-trigger-width)]">
                  {choices.map((network) => (
                    <NetworkPickerSelectItem
                      key={network.id}
                      network={network}
                      unnamed={`Unnamed ${resourceName}`}
                    />
                  ))}
                </SelectContent>
              </Select>
            </div>
            {catalog.isError || (selected && shares.isError) ? (
              <div className="flex flex-wrap items-start gap-2">
                <MutationAlert>
                  {catalog.isError
                    ? `Could not load owned ${resourceName}s.`
                    : `Could not verify existing grants for this ${resourceName}.`}
                </MutationAlert>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  loading={catalog.isFetching || shares.isFetching}
                  onClick={() =>
                    void (catalog.isError
                      ? catalog.refetch()
                      : shares.refetch())
                  }
                >
                  <RefreshCw /> Retry
                </Button>
              </div>
            ) : catalog.isSuccess && !choices.length ? (
              <p role="status" className="text-sm text-muted-foreground">
                {gateway
                  ? "No owned networks report external gateway support."
                  : `This project does not own any ${resourceName}s.`}
              </p>
            ) : selected ? (
              shares.isPending ? (
                <p role="status" className="text-sm text-muted-foreground">
                  Checking existing grants...
                </p>
              ) : (
                <>
                  {shares.data?.sharedWithAll ? (
                    <MutationAlert variant="info">
                      {gateway
                        ? "All projects already have gateway access."
                        : `This ${resourceName} is already shared with all projects.`}{" "}
                      This grant will not restrict that access.
                    </MutationAlert>
                  ) : gateway ? (
                    <MutationAlert variant="warning">
                      If this network is internal, Neutron marks it external.
                      This does not configure an uplink.
                    </MutationAlert>
                  ) : null}
                  <NetworkGrantTargetPicker
                    candidates={candidates}
                    disabled={pending || !ready}
                    invalid={Boolean(targetError)}
                    manualId={manualId}
                    selection={selection}
                    onManualIdChange={(id) => {
                      setManualId(id);
                      setError("");
                    }}
                    onSelectionChange={(next) => {
                      setSelection(next);
                      setError("");
                    }}
                  />
                </>
              )
            ) : null}
          </div>
        </MutationConfirmationDialog>
      ) : null}
    </>
  );
}
