"use client";

import { useId, useRef, useState, useTransition } from "react";
import { skipToken, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link2, Plus } from "lucide-react";
import { MutationAlert } from "@/components/mutations/MutationAlert";
import { NetworkPickerSelectItem } from "@/components/Network/NetworkPickerLabel";
import { QuotaImpactPreview } from "@/components/quotas/QuotaImpactPreview";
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
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  externalNetworksQueryOptions,
  networkSubnetsQueryOptions,
} from "@/hooks/queries/useNetworks";
import { useProjectQuotaImpact } from "@/hooks/queries/useQuotas";
import type { MutationError, MutationResult } from "@/lib/mutations";
import { floatingIpPortSelectionValue } from "@/lib/openstack/neutron-floating-ip";
import type { NeutronFloatingIpReference } from "@/lib/openstack/neutron-floating-ip-server";

const AUTOMATIC = "automatic";

type PoolSelection = { floatingNetworkId: string; subnetId?: string };
type PortTarget = { portId: string; fixedIpAddress: string };
type PortChoice = PortTarget & { label: string };

function associationUncertain(error: MutationError) {
  return (
    ["invalid-response", "network-error", "unknown"].includes(error.code) ||
    error.status === 408 ||
    (error.status ?? 0) >= 500
  );
}

export function AssociateFloatingIpDialog({
  projectId,
  regionId,
  fixedTarget,
  portChoices,
  existing,
  onAllocate,
  onClose,
  onCloseAutoFocus,
  onSuccess,
}: {
  projectId: string;
  regionId: string;
  existing?: {
    list: () => Promise<NeutronFloatingIpReference[]>;
    associate: (
      floatingIpId: string,
      target: PortTarget,
    ) => Promise<MutationResult<null>>;
  };
  onAllocate: (
    pool: PoolSelection,
    target: PortTarget,
  ) => Promise<MutationResult<{ address: string }>>;
  onClose: () => void;
  onCloseAutoFocus?: (event: Event) => void;
  onSuccess: (message: string) => void;
} & (
  | { fixedTarget: PortTarget; portChoices?: never }
  | { portChoices: PortChoice[]; fixedTarget?: never }
)) {
  const id = useId();
  const [selectedPort, setSelectedPort] = useState(() => {
    const onlyChoice = portChoices?.length === 1 ? portChoices[0] : undefined;
    return onlyChoice
      ? floatingIpPortSelectionValue(
          onlyChoice.portId,
          onlyChoice.fixedIpAddress,
        )
      : "";
  });
  const [selection, setSelection] = useState("");
  const [poolId, setPoolId] = useState(AUTOMATIC);
  const [error, setError] = useState("");
  const [locked, setLocked] = useState(false);
  const [pending, startTransition] = useTransition();
  const inFlight = useRef(false);
  const queryClient = useQueryClient();
  const addresses = useQuery({
    queryKey: [regionId, projectId, "unassociated-floating-ips"],
    queryFn: existing?.list ?? skipToken,
    retry: false,
  });
  const networks = useQuery(externalNetworksQueryOptions(regionId, projectId));
  const availableAddresses =
    existing && !addresses.isError ? (addresses.data ?? []) : [];
  const publicNetworks = !networks.isError
    ? (networks.data?.filter(
        (network) => network["router:external"] === true,
      ) ?? [])
    : [];
  const address = availableAddresses.find(
    ({ id }) => `address:${id}` === selection,
  );
  const network = publicNetworks.find(
    ({ id }) => `network:${id}` === selection,
  );
  const networkId = network?.id ?? "";
  const subnets = useQuery(
    networkSubnetsQueryOptions(regionId, projectId, networkId),
  );
  const pools = !subnets.isError
    ? (subnets.data?.filter(
        (subnet) =>
          subnet.network_id === networkId &&
          subnet.ip_version === 4 &&
          subnet.allocation_pools?.length !== 0 &&
          (!subnet.service_types?.length ||
            subnet.service_types.includes("network:floatingip")),
      ) ?? [])
    : [];
  const quota = useProjectQuotaImpact({
    enabled: Boolean(network),
    projectId,
    regionId,
    requests: [{ metricId: "floatingip", requested: 1 }],
    serviceId: "network",
  });

  const choice =
    address && existing && !addresses.isFetching
      ? {
          kind: "existing" as const,
          floatingIpId: address.id,
          associate: existing.associate,
        }
      : network &&
          !networks.isFetching &&
          quota.issues.length === 0 &&
          (poolId === AUTOMATIC ||
            (!subnets.isFetching && pools.some(({ id }) => id === poolId)))
        ? {
            kind: "allocate" as const,
            pool: {
              floatingNetworkId: network.id,
              ...(poolId === AUTOMATIC ? {} : { subnetId: poolId }),
            },
          }
        : null;
  const target =
    fixedTarget ??
    portChoices?.find(
      ({ portId, fixedIpAddress }) =>
        floatingIpPortSelectionValue(portId, fixedIpAddress) === selectedPort,
    );
  const close = () => {
    if (!inFlight.current) onClose();
  };
  const refresh = () =>
    queryClient.invalidateQueries({ queryKey: [regionId, projectId] });
  const uncertain = () => {
    setLocked(true);
    setError(
      "The association could not be confirmed. Close this dialog and check the resource and Floating IPs list before trying again.",
    );
    void refresh();
  };
  const submit = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!choice || !target || pending || locked || inFlight.current) return;
    inFlight.current = true;
    setError("");
    startTransition(async () => {
      try {
        const result =
          choice.kind === "allocate"
            ? await onAllocate(choice.pool, target)
            : await choice.associate(choice.floatingIpId, target);
        if (!result.ok) {
          if (associationUncertain(result.error)) uncertain();
          else {
            setError(result.error.message);
            if (
              result.error.code === "conflict" ||
              result.error.code === "not-found"
            ) {
              if (choice.kind === "allocate") setLocked(true);
              else setSelection("");
              void refresh();
            }
          }
          return;
        }
        await refresh();
        onSuccess(
          result.data
            ? `Floating IP ${result.data.address} allocated and associated.`
            : result.message,
        );
      } catch {
        uncertain();
      } finally {
        inFlight.current = false;
      }
    });
  };

  return (
    <Dialog open onOpenChange={(open) => !open && close()}>
      <DialogContent
        className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-lg"
        onCloseAutoFocus={onCloseAutoFocus}
        showCloseButton={!pending}
      >
        <DialogHeader>
          <DialogTitle>Associate Floating IP</DialogTitle>
          <DialogDescription>
            {fixedTarget ? (
              <>
                {existing
                  ? "Associate an existing address or allocate a new one for "
                  : "Allocate an address to associate with "}
                <span className="font-mono">{fixedTarget.fixedIpAddress}</span>
                .{" "}
              </>
            ) : null}
            Enabled services may become reachable from the public network.
          </DialogDescription>
        </DialogHeader>
        <form className="min-w-0 space-y-4" onSubmit={submit}>
          {portChoices ? (
            <div className="space-y-2">
              <Label htmlFor={`${id}-port`}>Instance port and fixed IP</Label>
              <Select
                value={target ? selectedPort : ""}
                disabled={pending || locked || portChoices.length === 0}
                onValueChange={(value) => {
                  setSelectedPort(value);
                  setError("");
                }}
              >
                <SelectTrigger id={`${id}-port`}>
                  <SelectValue placeholder="Select a port and fixed IP" />
                </SelectTrigger>
                <SelectContent>
                  {portChoices.map(({ portId, fixedIpAddress, label }) => {
                    const value = floatingIpPortSelectionValue(
                      portId,
                      fixedIpAddress,
                    );
                    return (
                      <SelectItem key={value} value={value}>
                        {label}
                      </SelectItem>
                    );
                  })}
                </SelectContent>
              </Select>
              {!portChoices.length ? (
                <p className="text-sm text-muted-foreground">
                  No eligible fixed IPv4 addresses are available.
                </p>
              ) : null}
            </div>
          ) : null}
          <div className="space-y-2">
            <Label htmlFor={`${id}-source`}>Floating IP address or pool</Label>
            <Select
              value={address || network ? selection : ""}
              onValueChange={(value) => {
                setSelection(value);
                setPoolId(AUTOMATIC);
                setError("");
              }}
              disabled={
                pending ||
                locked ||
                (!availableAddresses.length && !publicNetworks.length)
              }
            >
              <SelectTrigger className="h-14" id={`${id}-source`}>
                <SelectValue placeholder="Select an address or pool" />
              </SelectTrigger>
              <SelectContent className="w-[var(--radix-select-trigger-width)]">
                {availableAddresses.length > 0 ? (
                  <SelectGroup>
                    <SelectLabel>Floating IP addresses</SelectLabel>
                    {availableAddresses.map(({ id, floating_ip_address }) => (
                      <SelectItem key={id} value={`address:${id}`}>
                        {floating_ip_address}
                      </SelectItem>
                    ))}
                  </SelectGroup>
                ) : null}
                {publicNetworks.length > 0 ? (
                  <SelectGroup>
                    <SelectLabel>Floating IP pools</SelectLabel>
                    {publicNetworks.map((network) => (
                      <NetworkPickerSelectItem
                        key={network.id}
                        network={network}
                        value={`network:${network.id}`}
                      />
                    ))}
                  </SelectGroup>
                ) : null}
              </SelectContent>
            </Select>
            {existing && addresses.isError ? (
              <MutationAlert variant="error">
                Existing addresses could not be loaded.
              </MutationAlert>
            ) : null}
            {networks.isError ? (
              <MutationAlert variant="error">
                Public pools could not be loaded.
              </MutationAlert>
            ) : null}
            {!availableAddresses.length &&
            !publicNetworks.length &&
            !addresses.isError &&
            !networks.isError ? (
              <p className="text-sm text-muted-foreground">
                {addresses.isFetching || networks.isFetching
                  ? "Loading addresses and pools..."
                  : "No addresses or pools are available."}
              </p>
            ) : null}
          </div>
          {network ? (
            <>
              <div className="space-y-2">
                <Label htmlFor={`${id}-pool`}>IPv4 address pool</Label>
                <Select
                  value={poolId}
                  onValueChange={(value) => {
                    setPoolId(value);
                    setError("");
                  }}
                  disabled={pending || locked || subnets.isFetching}
                >
                  <SelectTrigger id={`${id}-pool`}>
                    <SelectValue placeholder="Select an IPv4 pool" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value={AUTOMATIC}>Automatic</SelectItem>
                    {pools.map(({ id, name, cidr }) => (
                      <SelectItem key={id} value={id}>
                        {name ? `${name} (${cidr})` : cidr}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                {subnets.isError ? (
                  <p className="text-sm text-muted-foreground">
                    Specific pools could not be loaded. Automatic allocation is
                    still available.
                  </p>
                ) : null}
              </div>
              <QuotaImpactPreview
                impacts={quota.impacts}
                loading={quota.loading}
                unavailableMessage={quota.unavailableMessage}
              />
              {quota.issues.length ? (
                <MutationAlert variant="error">
                  {quota.issues.join(" ")}
                </MutationAlert>
              ) : null}
            </>
          ) : null}
          {error ? (
            <MutationAlert variant="error">{error}</MutationAlert>
          ) : null}
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              disabled={pending}
              onClick={close}
            >
              {locked ? "Close" : "Cancel"}
            </Button>
            <Button
              type="submit"
              loading={pending}
              disabled={locked || !choice || !target}
            >
              {network ? (
                <>
                  <Plus className="size-4" /> Allocate and associate
                </>
              ) : (
                <>
                  <Link2 className="size-4" /> Associate
                </>
              )}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
