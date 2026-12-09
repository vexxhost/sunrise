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
  invalidateNetworkRbacQueries,
  networkProjectSharesQueryOptions,
  ownedNetworkGrantChoicesQueryOptions,
} from "@/hooks/queries/useNetworks";
import { normalizeMutationProjectId } from "@/lib/mutations";
import { changeNetworkProjectShare } from "@/lib/openstack/neutron-network-sharing-actions";
import {
  networkShareProjectId,
  type NetworkProjectAccess,
  type NetworkSharingScope,
} from "@/lib/openstack/neutron-network-sharing";

export function CreateNetworkRbacGrant({
  canGrantGateway,
  scope,
}: {
  canGrantGateway: boolean;
  scope: NetworkSharingScope;
}) {
  const { projects } = useCloudContext();
  const queryClient = useQueryClient();
  const field = useId();
  const [open, setOpen] = useState(false);
  const [access, setAccess] = useState<NetworkProjectAccess>("shared");
  const [networkId, setNetworkId] = useState("");
  const [selection, setSelection] = useState("");
  const [manualId, setManualId] = useState("");
  const [error, setError] = useState("");
  const [pending, start] = useTransition();
  const inFlight = useRef(false);
  const networks = useQuery({
    ...ownedNetworkGrantChoicesQueryOptions(scope),
    enabled: open,
  });
  const gateway = access === "gateway";
  const choices = (networks.data ?? []).filter(
    (network) => !gateway || typeof network["router:external"] === "boolean",
  );
  const selected = choices.find(({ id }) => id === networkId);
  const shares = useQuery({
    ...networkProjectSharesQueryOptions(scope, selected?.id ?? "", access),
    enabled: open && !!selected && !networks.isError,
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
        ? "Choose a project other than the network owner."
        : existing.has(targetId)
          ? "That project already has this grant."
          : "";
  const ready =
    networks.isSuccess &&
    !networks.isFetching &&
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
    setAccess("shared");
    setNetworkId("");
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
        const result = await changeNetworkProjectShare(
          scope,
          selected.id,
          { kind: "grant", targetProjectId: target.data },
          access,
        );
        if (result.ok) {
          show(false);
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
        <Plus /> Create network grant
      </Button>
      {open ? (
        <MutationConfirmationDialog
          open
          title="Create network grant"
          description="Grant another project access to a network owned by this project."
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
            {canGrantGateway ? (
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
                      setNetworkId("");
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
              <Label htmlFor={`${field}-network`}>Network</Label>
              <Select
                value={selected?.id ?? ""}
                onValueChange={(next) => {
                  setNetworkId(next);
                  resetTarget();
                }}
                disabled={pending || !networks.isSuccess || !choices.length}
              >
                <SelectTrigger className="h-14" id={`${field}-network`}>
                  <SelectValue
                    placeholder={
                      networks.isPending
                        ? "Loading networks"
                        : "Select a network"
                    }
                  />
                </SelectTrigger>
                <SelectContent className="w-[var(--radix-select-trigger-width)]">
                  {choices.map((network) => (
                    <NetworkPickerSelectItem
                      key={network.id}
                      network={network}
                    />
                  ))}
                </SelectContent>
              </Select>
            </div>
            {networks.isError || (selected && shares.isError) ? (
              <div className="flex flex-wrap items-start gap-2">
                <MutationAlert>
                  {networks.isError
                    ? "Could not load owned networks."
                    : "Could not verify existing grants for this network."}
                </MutationAlert>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  loading={networks.isFetching || shares.isFetching}
                  onClick={() =>
                    void (networks.isError
                      ? networks.refetch()
                      : shares.refetch())
                  }
                >
                  <RefreshCw /> Retry
                </Button>
              </div>
            ) : networks.isSuccess && !choices.length ? (
              <p role="status" className="text-sm text-muted-foreground">
                {gateway
                  ? "No owned networks report external gateway support."
                  : "This project does not own any networks."}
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
                        : "This network is already shared with all projects."}{" "}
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
