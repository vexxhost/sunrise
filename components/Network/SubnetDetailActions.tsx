"use client";

import { useMemo, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { useQueryClient } from "@tanstack/react-query";
import { Router as RouterIcon, Trash2, Unplug } from "lucide-react";

import { MutationAlert } from "@/components/mutations/MutationAlert";
import { MutationConfirmationDialog } from "@/components/mutations/MutationConfirmationDialog";
import { IPv6ConfigurationField } from "@/components/Network/IPv6ConfigurationField";
import { SubnetAddressFields } from "@/components/Network/SubnetAddressFields";
import { EditActionButton } from "@/components/resources/EditActionButton";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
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
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import {
  addRouterInterfaceAction,
  deleteSubnetAction,
  removeRouterInterfaceAction,
  updateSubnetAction,
} from "@/lib/openstack/neutron-actions";
import { getIpv6ConfigurationMode } from "@/lib/openstack/neutron-ipv6";
import type {
  AllocationPool,
  HostRoute,
  Port,
  Router,
  Subnet,
} from "@/types/openstack";
import type { OpenStackFeatureSupport } from "@/lib/openstack/capabilities";

export function SubnetDetailActions({
  projectId,
  regionId,
  routerInterfaces,
  routers,
  subnet,
  subnetDnsPublishSupport,
}: {
  projectId: string;
  regionId: string;
  routerInterfaces: Port[];
  routers: Router[];
  subnet: Subnet;
  subnetDnsPublishSupport: OpenStackFeatureSupport;
}) {
  const router = useRouter();
  const queryClient = useQueryClient();
  const [dialog, setDialog] = useState<
    "delete" | "detach" | "edit" | "router" | null
  >(null);
  const [error, setError] = useState<string | null>(null);
  const actionTrigger = useRef<HTMLButtonElement>(null);
  const [pending, startTransition] = useTransition();
  const [name, setName] = useState(subnet.name);
  const [gatewayIp, setGatewayIp] = useState(subnet.gateway_ip ?? "");
  const [disableGateway, setDisableGateway] = useState(
    subnet.gateway_ip === null,
  );
  const [enableDhcp, setEnableDhcp] = useState(subnet.enable_dhcp);
  const [dnsPublishFixedIp, setDnsPublishFixedIp] = useState(
    subnet.dns_publish_fixed_ip ?? false,
  );
  const ipv6Mode = getIpv6ConfigurationMode(
    subnet.ipv6_address_mode,
    subnet.ipv6_ra_mode,
  );
  const [allocationPools, setAllocationPools] = useState<AllocationPool[]>(
    subnet.allocation_pools,
  );
  const [dnsNameservers, setDnsNameservers] = useState(subnet.dns_nameservers);
  const [hostRoutes, setHostRoutes] = useState<HostRoute[]>(subnet.host_routes);
  const [routerId, setRouterId] = useState("");
  const [detachRouterId, setDetachRouterId] = useState("");
  const connectedRouterIds = useMemo(
    () =>
      new Set(
        routerInterfaces
          .filter((port) =>
            port.fixed_ips.some((fixedIp) => fixedIp.subnet_id === subnet.id),
          )
          .map((port) => port.device_id)
          .filter(Boolean),
      ),
    [routerInterfaces, subnet.id],
  );
  const connectedRouters = useMemo(
    () => routers.filter((router) => connectedRouterIds.has(router.id)),
    [connectedRouterIds, routers],
  );
  const availableRouters = useMemo(
    () => routers.filter((router) => !connectedRouterIds.has(router.id)),
    [connectedRouterIds, routers],
  );
  const canAttachRouter =
    connectedRouterIds.size === 0 && availableRouters.length > 0;
  const hasUnresolvedRouters =
    connectedRouterIds.size > connectedRouters.length;
  const detachRouter = routers.find((router) => router.id === detachRouterId);
  const ipv6ModeRequiresDhcp = subnet.ip_version === 6 && ipv6Mode !== "none";
  const subnetDnsPublishAvailable =
    subnetDnsPublishSupport.status !== "unsupported";

  const open = (next: typeof dialog, trigger: HTMLButtonElement) => {
    actionTrigger.current = trigger;
    setError(null);
    if (next === "edit") {
      setName(subnet.name);
      setGatewayIp(subnet.gateway_ip ?? "");
      setDisableGateway(subnet.gateway_ip === null);
      setEnableDhcp(subnet.enable_dhcp);
      setDnsPublishFixedIp(subnet.dns_publish_fixed_ip ?? false);
      setAllocationPools(subnet.allocation_pools);
      setDnsNameservers(subnet.dns_nameservers);
      setHostRoutes(subnet.host_routes);
    }
    if (next === "router") {
      setRouterId(canAttachRouter ? (availableRouters[0]?.id ?? "") : "");
    }
    setDialog(next);
  };
  const restoreActionFocus = (event: Event) => {
    const trigger = actionTrigger.current;
    if (!trigger?.getClientRects().length) return;
    event.preventDefault();
    trigger.focus({ preventScroll: true });
  };
  const refresh = async () => {
    await queryClient.invalidateQueries({ queryKey: [regionId, projectId] });
    router.refresh();
  };
  const submitEdit = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    startTransition(async () => {
      const result = await updateSubnetAction(
        { projectId, regionId },
        subnet.id,
        {
          name,
          description: subnet.description,
          cidr: subnet.cidr,
          ipVersion: subnet.ip_version,
          gatewayIp: gatewayIp || undefined,
          disableGateway,
          enableDhcp,
          dnsPublishFixedIp:
            subnetDnsPublishAvailable &&
            dnsPublishFixedIp !== (subnet.dns_publish_fixed_ip ?? false)
              ? dnsPublishFixedIp
              : undefined,
          currentIpv6Mode: ipv6Mode,
          allocationPools,
          dnsNameservers,
          hostRoutes,
        },
      );
      if (!result.ok) {
        setError(result.error.message);
        return;
      }
      setDialog(null);
      await refresh();
    });
  };
  const submitRouter = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    startTransition(async () => {
      const result = await addRouterInterfaceAction(
        { projectId, regionId },
        routerId,
        { subnetId: subnet.id },
      );
      if (!result.ok) {
        setError(result.error.message);
        return;
      }
      setDialog(null);
      await refresh();
    });
  };
  const confirmDetach = () => {
    startTransition(async () => {
      const result = await removeRouterInterfaceAction(
        { projectId, regionId },
        detachRouterId,
        { subnetId: subnet.id },
      );
      if (!result.ok) {
        setError(result.error.message);
        return;
      }
      setDialog(null);
      setDetachRouterId("");
      await refresh();
    });
  };
  const confirmDelete = () => {
    startTransition(async () => {
      const result = await deleteSubnetAction(
        { projectId, regionId },
        subnet.id,
      );
      if (!result.ok) {
        setError(result.error.message);
        return;
      }
      setDialog(null);
      await refresh();
    });
  };

  return (
    <>
      <div className="flex items-center">
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              size="icon-sm"
              variant="ghost"
              aria-label={`Manage router attachment for ${subnet.name || subnet.cidr}`}
              onClick={(event) => open("router", event.currentTarget)}
            >
              <RouterIcon className="size-4" />
            </Button>
          </TooltipTrigger>
          <TooltipContent>Router attachment</TooltipContent>
        </Tooltip>
        <EditActionButton
          compact
          aria-label={`Edit subnet ${subnet.name || subnet.cidr}`}
          label="Edit subnet"
          onClick={(event) => open("edit", event.currentTarget)}
        />
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              size="icon-sm"
              variant="ghost"
              aria-label={`Delete subnet ${subnet.name || subnet.cidr}`}
              onClick={(event) => open("delete", event.currentTarget)}
              tone="danger"
            >
              <Trash2 className="size-4" />
            </Button>
          </TooltipTrigger>
          <TooltipContent>Delete subnet</TooltipContent>
        </Tooltip>
      </div>

      <Dialog
        open={dialog === "edit"}
        onOpenChange={(isOpen) => !isOpen && setDialog(null)}
      >
        <DialogContent
          className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-2xl"
          onCloseAutoFocus={restoreActionFocus}
        >
          <form className="min-w-0 space-y-5" onSubmit={submitEdit}>
            <DialogHeader>
              <DialogTitle>Edit subnet</DialogTitle>
              <DialogDescription className="wrap-anywhere">
                Update address assignment controls for {subnet.cidr}. The CIDR
                cannot be changed after creation.
              </DialogDescription>
            </DialogHeader>
            <div className="space-y-4">
              <div className="space-y-1.5">
                <Label htmlFor={`subnet-name-${subnet.id}`}>Name</Label>
                <Input
                  id={`subnet-name-${subnet.id}`}
                  required
                  value={name}
                  disabled={pending}
                  onChange={(event) => setName(event.target.value)}
                />
              </div>
              <div className="grid gap-4 sm:grid-cols-2">
                <div className="space-y-1.5">
                  <Label htmlFor={`subnet-cidr-${subnet.id}`}>CIDR</Label>
                  <Input
                    id={`subnet-cidr-${subnet.id}`}
                    readOnly
                    value={subnet.cidr}
                    className="font-mono text-muted-foreground"
                  />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor={`subnet-ip-version-${subnet.id}`}>
                    IP version
                  </Label>
                  <Input
                    id={`subnet-ip-version-${subnet.id}`}
                    readOnly
                    value={`IPv${subnet.ip_version}`}
                    className="text-muted-foreground"
                  />
                </div>
              </div>
              <div className="space-y-1.5">
                <Label htmlFor={`subnet-gateway-${subnet.id}`}>
                  Gateway IP
                </Label>
                <Input
                  id={`subnet-gateway-${subnet.id}`}
                  required={!disableGateway}
                  placeholder="Enter a gateway address"
                  value={gatewayIp}
                  disabled={pending || disableGateway}
                  onChange={(event) => setGatewayIp(event.target.value)}
                />
              </div>
              <label className="flex items-start gap-3 rounded-md border p-3">
                <Checkbox
                  checked={disableGateway}
                  disabled={pending}
                  onCheckedChange={(value) => setDisableGateway(value === true)}
                />
                <span>
                  <span className="block text-sm font-medium">
                    Disable gateway
                  </span>
                  <span className="block text-xs text-muted-foreground">
                    Remove the subnet&apos;s default gateway.
                  </span>
                </span>
              </label>
              {subnetDnsPublishAvailable ? (
                <label className="flex items-start gap-3 rounded-md border p-3">
                  <Checkbox
                    checked={dnsPublishFixedIp}
                    disabled={pending}
                    onCheckedChange={(value) =>
                      setDnsPublishFixedIp(value === true)
                    }
                  />
                  <span>
                    <span className="block text-sm font-medium">
                      Publish fixed IP addresses to external DNS
                    </span>
                    <span className="block text-xs text-muted-foreground">
                      Publish addresses from this subnet for ports with an
                      external DNS name and domain.
                    </span>
                  </span>
                </label>
              ) : null}
              <label className="flex items-start gap-3 rounded-md border p-3">
                <Checkbox
                  checked={enableDhcp}
                  disabled={pending || ipv6ModeRequiresDhcp}
                  onCheckedChange={(value) => setEnableDhcp(value === true)}
                />
                <span>
                  <span className="block text-sm font-medium">Enable DHCP</span>
                  <span className="block text-xs text-muted-foreground">
                    {ipv6ModeRequiresDhcp
                      ? "Required by this subnet's IPv6 address configuration."
                      : "Automatically configure addresses for attached ports."}
                  </span>
                </span>
              </label>
              {subnet.ip_version === 6 ? (
                <div className="space-y-1.5">
                  <IPv6ConfigurationField
                    id={`subnet-ipv6-configuration-${subnet.id}`}
                    mode={ipv6Mode}
                    disabled
                  />
                  <p className="text-xs text-muted-foreground">
                    IPv6 address configuration cannot be changed after subnet
                    creation.
                  </p>
                </div>
              ) : null}
              <SubnetAddressFields
                idPrefix={`edit-subnet-${subnet.id}`}
                allocationPools={allocationPools}
                dnsNameservers={dnsNameservers}
                hostRoutes={hostRoutes}
                disabled={pending}
                ipVersion={subnet.ip_version}
                onAllocationPoolsChange={setAllocationPools}
                onDnsNameserversChange={setDnsNameservers}
                onHostRoutesChange={setHostRoutes}
              />
            </div>
            {!subnetDnsPublishAvailable ? (
              <MutationAlert
                variant="info"
                title="External DNS publication unavailable"
              >
                {subnetDnsPublishSupport.message}
              </MutationAlert>
            ) : null}
            {error ? <MutationAlert>{error}</MutationAlert> : null}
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
                disabled={
                  pending ||
                  !name.trim() ||
                  (!disableGateway && !gatewayIp.trim())
                }
              >
                {pending ? "Saving" : "Save changes"}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      <Dialog
        open={dialog === "router"}
        onOpenChange={(isOpen) => !isOpen && setDialog(null)}
      >
        <DialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-xl">
          <form className="min-w-0 space-y-5" onSubmit={submitRouter}>
            <DialogHeader>
              <DialogTitle>Router attachment</DialogTitle>
              <DialogDescription className="wrap-anywhere">
                Connect {subnet.name || subnet.cidr} to a project router. The
                router interface uses this subnet&apos;s gateway address.
              </DialogDescription>
            </DialogHeader>
            <div className="space-y-4">
              <section className="space-y-2">
                <Label>Connected routers</Label>
                {connectedRouters.length ? (
                  <div className="divide-y rounded-md border">
                    {connectedRouters.map((routerResource) => (
                      <div
                        key={routerResource.id}
                        className="flex items-center justify-between gap-3 px-3 py-2"
                      >
                        <div className="min-w-0">
                          <div className="truncate text-sm font-medium">
                            {routerResource.name || routerResource.id}
                          </div>
                          <div className="truncate font-mono text-xs text-muted-foreground">
                            {routerResource.id}
                          </div>
                        </div>
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          disabled={pending}
                          onClick={() => {
                            setError(null);
                            setDetachRouterId(routerResource.id);
                            setDialog("detach");
                          }}
                          tone="danger"
                        >
                          <Unplug className="size-4" />
                          Disconnect
                        </Button>
                      </div>
                    ))}
                  </div>
                ) : connectedRouterIds.size === 0 ? (
                  <p className="rounded-md border border-dashed px-3 py-4 text-sm text-muted-foreground">
                    This subnet is not connected to a router.
                  </p>
                ) : null}
                {hasUnresolvedRouters ? (
                  <p className="text-sm text-muted-foreground">
                    An attached router is not visible in this project.
                  </p>
                ) : null}
              </section>
              {canAttachRouter ? (
                <div className="space-y-1.5">
                  <Label htmlFor={`subnet-router-${subnet.id}`}>
                    Attach to router
                  </Label>
                  <Select
                    value={routerId}
                    disabled={pending}
                    onValueChange={setRouterId}
                  >
                    <SelectTrigger id={`subnet-router-${subnet.id}`}>
                      <SelectValue placeholder="Select a router" />
                    </SelectTrigger>
                    <SelectContent>
                      {availableRouters.map((routerResource) => (
                        <SelectItem
                          key={routerResource.id}
                          value={routerResource.id}
                        >
                          {routerResource.name || routerResource.id}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              ) : connectedRouters.length ? (
                <p className="text-sm text-muted-foreground">
                  Disconnect the current router before attaching this subnet to
                  another one.
                </p>
              ) : connectedRouterIds.size === 0 ? (
                <p className="text-sm text-muted-foreground">
                  No project routers are available.
                </p>
              ) : null}
            </div>
            {error ? <MutationAlert>{error}</MutationAlert> : null}
            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                disabled={pending}
                onClick={() => setDialog(null)}
              >
                Close
              </Button>
              {canAttachRouter ? (
                <Button type="submit" disabled={pending || !routerId}>
                  {pending ? "Attaching" : "Attach subnet"}
                </Button>
              ) : null}
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      <MutationConfirmationDialog
        open={dialog === "detach"}
        onOpenChange={(isOpen) => {
          if (!isOpen) {
            setDialog("router");
            setDetachRouterId("");
          }
        }}
        title="Disconnect subnet?"
        description="Traffic using this router interface will be interrupted immediately."
        confirmLabel="Disconnect subnet"
        pendingLabel="Disconnecting"
        pending={pending}
        error={error}
        variant="destructive"
        onConfirm={confirmDetach}
      >
        <div className="rounded-md border px-3 py-2 text-sm">
          <div className="font-medium wrap-anywhere">
            {detachRouter?.name || detachRouterId}
          </div>
          <div className="text-xs wrap-anywhere text-muted-foreground">
            {subnet.name || subnet.cidr}
          </div>
        </div>
      </MutationConfirmationDialog>

      <MutationConfirmationDialog
        open={dialog === "delete"}
        onOpenChange={(isOpen) => !isOpen && setDialog(null)}
        onCloseAutoFocus={restoreActionFocus}
        title="Delete subnet?"
        description="The subnet must not be connected to a router or contain ports. This action cannot be undone."
        confirmLabel="Delete subnet"
        pendingLabel="Deleting"
        pending={pending}
        error={error}
        variant="destructive"
        onConfirm={confirmDelete}
      >
        <div className="rounded-md border px-3 py-2 text-sm">
          <div className="font-medium wrap-anywhere">
            {subnet.name || subnet.id}
          </div>
          <div className="font-mono text-xs wrap-anywhere text-muted-foreground">
            {subnet.cidr}
          </div>
        </div>
      </MutationConfirmationDialog>
    </>
  );
}
