"use client";

import { useMemo, useState, useTransition } from "react";
import { useQueries } from "@tanstack/react-query";
import { Link2, Network, Unlink } from "lucide-react";

import { MutationAlert } from "@/components/mutations/MutationAlert";
import { MutationConfirmationDialog } from "@/components/mutations/MutationConfirmationDialog";
import { NetworkPickerSelectItem } from "@/components/Network/NetworkPickerLabel";
import { Button } from "@/components/ui/button";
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
  projectNetworksQueryOptions,
  subnetsQueryOptions,
} from "@/hooks/queries/useNetworks";
import { manilaAvailabilityZonesQueryOptions } from "@/hooks/queries/useManila";
import {
  attachShareNetworkSecurityServiceAction,
  checkShareNetworkSecurityServiceAttachAction,
  createShareNetworkSubnetAction,
  deleteShareNetworkAction,
  deleteShareNetworkSubnetAction,
  detachShareNetworkSecurityServiceAction,
} from "@/lib/openstack/manila-actions";
import { compareMicroversions } from "@/lib/openstack/capabilities";
import { MANILA_SECURITY_SERVICE_UPDATE_MICROVERSION } from "@/lib/openstack/manila-microversions";
import type { MutationScope } from "@/lib/mutations";
import type {
  ManilaSecurityService,
  ManilaShareNetwork,
  ManilaShareNetworkSubnet,
} from "@/types/openstack";

type LifecycleDialogCallbacks = {
  onCloseAutoFocus: (event: Event) => void;
  onComplete: () => Promise<void> | void;
  onOpenChange: () => void;
};

const COMPATIBILITY_CHECK_ATTEMPTS = 15;
const COMPATIBILITY_CHECK_INTERVAL_MS = 2_000;

function waitForCompatibilityCheck() {
  return new Promise((resolve) =>
    setTimeout(resolve, COMPATIBILITY_CHECK_INTERVAL_MS),
  );
}

export function ShareNetworkSubnetCreateDialog({
  existingSubnets,
  network,
  onCloseAutoFocus,
  onComplete,
  onOpenChange,
  scope,
}: LifecycleDialogCallbacks & {
  existingSubnets: ManilaShareNetworkSubnet[];
  network: ManilaShareNetwork;
  scope: MutationScope;
}) {
  const [networkId, setNetworkId] = useState("");
  const [subnetId, setSubnetId] = useState("");
  const [availabilityZone, setAvailabilityZone] = useState("default");
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const [networks, subnets, zones] = useQueries({
    queries: [
      projectNetworksQueryOptions(scope.regionId, scope.projectId),
      subnetsQueryOptions(scope.regionId, scope.projectId),
      manilaAvailabilityZonesQueryOptions(scope.regionId, scope.projectId),
    ],
  });
  const availableNetworks = useMemo(
    () =>
      (networks.data ?? []).filter(
        (candidate) => !candidate["router:external"],
      ),
    [networks.data],
  );
  const availableSubnets = useMemo(
    () =>
      (subnets.data ?? []).filter(
        (candidate) => candidate.network_id === networkId,
      ),
    [networkId, subnets.data],
  );
  const usedZones = new Set(
    existingSubnets.map((subnet) => subnet.availability_zone ?? "default"),
  );
  const selectedNetwork = availableNetworks.find((candidate) => candidate.id === networkId);
  const selectedSubnet = availableSubnets.find((candidate) => candidate.id === subnetId);
  const invalid =
    !selectedNetwork || !selectedSubnet || networks.isError || subnets.isError ||
    usedZones.has(availabilityZone) || pending;

  const create = () => {
    if (invalid) return;
    startTransition(async () => {
      setError(null);
      const result = await createShareNetworkSubnetAction(scope, network.id, {
        neutronNetworkId: networkId,
        neutronSubnetId: subnetId,
        availabilityZone:
          availabilityZone === "default" ? undefined : availabilityZone,
      });
      if (!result.ok) {
        setError(result.error.message);
        return;
      }
      await onComplete();
      startTransition(onOpenChange);
    });
  };

  return (
    <Dialog open onOpenChange={(open) => !open && !pending && onOpenChange()}>
      <DialogContent
        className="max-h-[calc(100dvh-2rem)] grid-cols-1 overflow-y-auto sm:max-w-xl"
        onCloseAutoFocus={onCloseAutoFocus}
        showCloseButton={!pending}
      >
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Network className="size-5" />
            Add network subnet
          </DialogTitle>
          <DialogDescription>
            Add one project-owned Neutron placement for a Manila storage
            availability zone. A share network can have only one default subnet
            and one subnet per named zone.
          </DialogDescription>
        </DialogHeader>
        <div className="min-w-0 space-y-4">
          <div className="min-w-0 space-y-1.5">
            <Label htmlFor="add-share-network-neutron-network">
              Neutron network
            </Label>
            <Select
              value={selectedNetwork?.id ?? ""}
              onValueChange={(value) => {
                setNetworkId(value);
                setSubnetId("");
              }}
              disabled={pending || networks.isLoading}
            >
              <SelectTrigger id="add-share-network-neutron-network" className="h-14 min-w-0">
                <SelectValue placeholder="Choose a private network" />
              </SelectTrigger>
              <SelectContent className="w-[var(--radix-select-trigger-width)]">
                {availableNetworks.map((candidate) => (
                  <NetworkPickerSelectItem key={candidate.id} network={candidate} />
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="min-w-0 space-y-1.5">
            <Label htmlFor="add-share-network-neutron-subnet">
              Neutron subnet
            </Label>
            <Select
              value={selectedSubnet?.id ?? ""}
              onValueChange={setSubnetId}
              disabled={pending || subnets.isLoading || !selectedNetwork}
            >
              <SelectTrigger id="add-share-network-neutron-subnet" className="h-14 min-w-0">
                <SelectValue placeholder="Choose a subnet" />
              </SelectTrigger>
              <SelectContent className="w-[var(--radix-select-trigger-width)]">
                {availableSubnets.map((candidate) => (
                  <NetworkPickerSelectItem key={candidate.id} network={candidate}
                    unnamed="Unnamed subnet" detail={candidate.cidr} />
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="add-share-network-zone">Availability zone</Label>
            <Select
              value={availabilityZone}
              onValueChange={setAvailabilityZone}
              disabled={pending || zones.isLoading}
            >
              <SelectTrigger id="add-share-network-zone">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="default" disabled={usedZones.has("default")}>
                  All storage zones
                </SelectItem>
                {(zones.data ?? []).map((zone) => (
                  <SelectItem
                    key={zone.id || zone.name}
                    value={zone.name}
                    disabled={usedZones.has(zone.name)}
                  >
                    {zone.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            {usedZones.has(availabilityZone) ? (
              <p className="text-xs text-destructive">
                This share network already has a subnet for the selected zone.
              </p>
            ) : null}
          </div>
        </div>
        {error ? <MutationAlert>{error}</MutationAlert> : null}
        <DialogFooter>
          <Button variant="outline" onClick={onOpenChange} disabled={pending}>
            Cancel
          </Button>
          <Button onClick={create} disabled={invalid} loading={pending}>
            {pending ? "Adding" : "Add subnet"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function ShareNetworkSubnetDeleteDialog({
  network,
  onCloseAutoFocus,
  onComplete,
  onOpenChange,
  scope,
  subnet,
}: LifecycleDialogCallbacks & {
  network: ManilaShareNetwork;
  scope: MutationScope;
  subnet: ManilaShareNetworkSubnet;
}) {
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const remove = () => {
    if (pending) return;
    startTransition(async () => {
      setError(null);
      const result = await deleteShareNetworkSubnetAction(
        scope,
        network.id,
        subnet.id,
      );
      if (!result.ok) {
        setError(result.error.message);
        return;
      }
      await onComplete();
      startTransition(onOpenChange);
    });
  };

  return (
    <MutationConfirmationDialog
      open
      onCloseAutoFocus={onCloseAutoFocus}
      onOpenChange={(open) => !open && !pending && onOpenChange()}
      onConfirm={remove}
      pending={pending}
      title="Delete network subnet?"
      description="Shares exported through this subnet or non-auto-deletable share servers will block the operation."
      confirmLabel="Delete subnet"
      pendingLabel="Deleting subnet"
      error={error}
      variant="destructive"
    >
      <div className="rounded-md border bg-muted/20 px-3 py-2 text-sm">
        <div className="font-medium">
          {subnet.availability_zone || "All storage zones"}
        </div>
        <div className="mt-1 font-mono text-xs text-muted-foreground">
          {subnet.id}
        </div>
      </div>
    </MutationConfirmationDialog>
  );
}

export function ShareNetworkSecurityServiceAttachDialog({
  apiVersion,
  attachedServices,
  availableServices,
  network,
  onCloseAutoFocus,
  onComplete,
  onOpenChange,
  scope,
}: LifecycleDialogCallbacks & {
  apiVersion: string;
  attachedServices: ManilaSecurityService[];
  availableServices: ManilaSecurityService[];
  network: ManilaShareNetwork;
  scope: MutationScope;
}) {
  const attachedIds = new Set(attachedServices.map(({ id }) => id));
  const choices = availableServices.filter(({ id }) => !attachedIds.has(id));
  const [serviceId, setServiceId] = useState(choices[0]?.id ?? "");
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const compatibilityChecksAvailable =
    compareMicroversions(
      apiVersion,
      MANILA_SECURITY_SERVICE_UPDATE_MICROVERSION,
    ) >= 0;

  const waitUntilCompatible = async () => {
    if (!compatibilityChecksAvailable) return true;

    for (
      let attempt = 0;
      attempt < COMPATIBILITY_CHECK_ATTEMPTS;
      attempt += 1
    ) {
      const result = await checkShareNetworkSecurityServiceAttachAction(
        scope,
        network.id,
        serviceId,
      );
      if (!result.ok) {
        setError(result.error.message);
        return false;
      }
      if (result.data.compatible === true) return true;
      if (result.data.compatible === false) {
        setError(
          "This security service is not compatible with every share server on the network.",
        );
        return false;
      }
      if (attempt + 1 < COMPATIBILITY_CHECK_ATTEMPTS) {
        await waitForCompatibilityCheck();
      }
    }

    setError(
      "Manila is still checking this security service. Try attaching it again to continue waiting.",
    );
    return false;
  };

  const attach = () => {
    if (!serviceId || pending) return;
    startTransition(async () => {
      setError(null);
      if (!(await waitUntilCompatible())) return;
      const result = await attachShareNetworkSecurityServiceAction(
        scope,
        network.id,
        serviceId,
      );
      if (!result.ok) {
        setError(result.error.message);
        return;
      }
      await onComplete();
      startTransition(onOpenChange);
    });
  };

  return (
    <Dialog open onOpenChange={(open) => !open && !pending && onOpenChange()}>
      <DialogContent
        onCloseAutoFocus={onCloseAutoFocus}
        showCloseButton={!pending}
      >
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Link2 className="size-5" />
            Attach security service
          </DialogTitle>
          <DialogDescription>
            {compatibilityChecksAvailable
              ? "Connect a project security service to this share network. Sunrise checks every existing share server for compatibility before attaching it."
              : "Connect a project security service to this share network. This cloud cannot preflight in-use compatibility, so Manila will reject the change when share servers prevent it."}
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-1.5">
          <Label htmlFor="attach-security-service">Security service</Label>
          <Select
            value={serviceId}
            onValueChange={(value) => {
              setServiceId(value);
              setError(null);
            }}
            disabled={pending}
          >
            <SelectTrigger id="attach-security-service">
              <SelectValue placeholder="Choose a security service" />
            </SelectTrigger>
            <SelectContent>
              {choices.map((service) => (
                <SelectItem key={service.id} value={service.id}>
                  {service.name || service.id} · {service.type}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          {choices.length === 0 ? (
            <p className="text-xs text-muted-foreground">
              {availableServices.length === 0
                ? "Create a project security service before attaching one."
                : "Every project security service is already attached."}
            </p>
          ) : null}
        </div>
        {error ? <MutationAlert>{error}</MutationAlert> : null}
        <DialogFooter>
          <Button variant="outline" onClick={onOpenChange} disabled={pending}>
            Cancel
          </Button>
          <Button onClick={attach} disabled={!serviceId} loading={pending}>
            Attach service
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function ShareNetworkSecurityServiceDetachDialog({
  network,
  onCloseAutoFocus,
  onComplete,
  onOpenChange,
  scope,
  service,
}: LifecycleDialogCallbacks & {
  network: ManilaShareNetwork;
  scope: MutationScope;
  service: ManilaSecurityService;
}) {
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const detach = () => {
    if (pending) return;
    startTransition(async () => {
      setError(null);
      const result = await detachShareNetworkSecurityServiceAction(
        scope,
        network.id,
        service.id,
      );
      if (!result.ok) {
        setError(result.error.message);
        return;
      }
      await onComplete();
      startTransition(onOpenChange);
    });
  };

  return (
    <MutationConfirmationDialog
      open
      onCloseAutoFocus={onCloseAutoFocus}
      onOpenChange={(open) => !open && !pending && onOpenChange()}
      onConfirm={detach}
      pending={pending}
      title="Detach security service?"
      description="Manila permits detaching only when this share network has no share servers. Sunrise verifies visible shares first, and Manila performs the final safety check."
      confirmLabel="Detach service"
      pendingLabel="Detaching service"
      error={error}
      variant="destructive"
    >
      <div className="flex items-center gap-2 rounded-md border bg-muted/20 px-3 py-2 text-sm">
        <Unlink className="size-4 text-muted-foreground" />
        <span>{service.name || service.id}</span>
      </div>
    </MutationConfirmationDialog>
  );
}

export function ShareNetworkDeleteDialog({
  network,
  onCloseAutoFocus,
  onComplete,
  onOpenChange,
  scope,
}: LifecycleDialogCallbacks & {
  network: ManilaShareNetwork;
  scope: MutationScope;
}) {
  const confirmationName = network.name || network.id;
  const [confirmation, setConfirmation] = useState("");
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const remove = () => {
    if (pending || confirmation !== confirmationName) return;
    startTransition(async () => {
      setError(null);
      const result = await deleteShareNetworkAction(scope, network.id);
      if (!result.ok) {
        setError(result.error.message);
        return;
      }
      await onComplete();
      startTransition(onOpenChange);
    });
  };

  return (
    <MutationConfirmationDialog
      open
      onCloseAutoFocus={onCloseAutoFocus}
      onOpenChange={(open) => !open && !pending && onOpenChange()}
      onConfirm={remove}
      pending={pending}
      title="Delete share network?"
      description="Manila will reject deletion while shares, share servers, or other dependencies still use this network."
      confirmLabel="Delete share network"
      pendingLabel="Deleting share network"
      confirmDisabled={confirmation !== confirmationName}
      error={error}
      variant="destructive"
    >
      <div className="space-y-2">
        <Label
          className="wrap-anywhere"
          htmlFor="delete-share-network-confirmation"
        >
          Type <span className="font-mono">{confirmationName}</span> to confirm
        </Label>
        <Input
          id="delete-share-network-confirmation"
          value={confirmation}
          onChange={(event) => setConfirmation(event.target.value)}
          autoComplete="off"
          disabled={pending}
        />
      </div>
    </MutationConfirmationDialog>
  );
}
