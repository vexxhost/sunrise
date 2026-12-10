"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { GitBranch, Plus, Trash2 } from "lucide-react";

import { MutationAlert } from "@/components/mutations/MutationAlert";
import { MutationConfirmationDialog } from "@/components/mutations/MutationConfirmationDialog";
import { IPv6ConfigurationField } from "@/components/Network/IPv6ConfigurationField";
import { QuotaImpactPreview } from "@/components/quotas/QuotaImpactPreview";
import { SubnetAddressFields } from "@/components/Network/SubnetAddressFields";
import { SubnetPoolFields } from "@/components/Network/SubnetPoolFields";
import {
  changedQosPolicyIdFromSelection,
  QosPolicySelect,
  qosPolicySelection,
} from "@/components/Network/QosPolicySelect";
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
import { Textarea } from "@/components/ui/textarea";
import {
  createSubnetAction,
  deleteNetworkAction,
  updateNetworkAction,
} from "@/lib/openstack/neutron-actions";
import { getCidrValidationError } from "@/lib/network-address";
import { usesIpv6AutoAddressing } from "@/lib/openstack/neutron-ipv6";
import { regionalDefaultSubnetPool, subnetPoolEmptyMessage, subnetPoolMatchesNetwork, subnetPoolPrefixLengthError } from "@/lib/openstack/neutron-subnet-pool-allocation";
import type {
  AllocationPool,
  HostRoute,
  IPv6ConfigurationMode,
  Network,
  Subnet,
} from "@/types/openstack";
import { useProjectQuotaImpact } from "@/hooks/queries/useQuotas";
import type { OpenStackFeatureSupport } from "@/lib/openstack/capabilities";
import { qosPoliciesQueryOptions, subnetPoolsQueryOptions } from "@/hooks/queries/useNetworks";

interface NetworkDetailActionsProps {
  dnsIntegrationSupport: OpenStackFeatureSupport;
  network: Network;
  mtuSupport: OpenStackFeatureSupport;
  portSecuritySupport: OpenStackFeatureSupport;
  qosSupport: OpenStackFeatureSupport;
  projectId: string;
  regionId: string;
  subnetDnsPublishSupport: OpenStackFeatureSupport;
  subnetPoolAllocationSupported: boolean;
  defaultSubnetPoolSupported: boolean;
  subnets: Subnet[];
}

export function NetworkDetailActions({
  dnsIntegrationSupport,
  network,
  mtuSupport,
  portSecuritySupport,
  qosSupport,
  projectId,
  regionId,
  subnetDnsPublishSupport,
  subnetPoolAllocationSupported,
  defaultSubnetPoolSupported,
  subnets,
}: NetworkDetailActionsProps) {
  const router = useRouter();
  const queryClient = useQueryClient();
  const [dialog, setDialog] = useState<"delete" | "edit" | "subnet" | null>(
    null,
  );
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const portSecurityAvailable = portSecuritySupport.status !== "unsupported";
  const dnsIntegrationAvailable =
    dnsIntegrationSupport.status !== "unsupported";
  const qosAvailable = qosSupport.status !== "unsupported";
  const mtuWritable = mtuSupport.status !== "unsupported";
  const subnetDnsPublishAvailable =
    subnetDnsPublishSupport.status !== "unsupported";
  const [name, setName] = useState(network.name);
  const [description, setDescription] = useState(network.description);
  const [dnsDomain, setDnsDomain] = useState(network.dns_domain ?? "");
  const [mtu, setMtu] = useState(String(network.mtu ?? ""));
  const [adminStateUp, setAdminStateUp] = useState(network.admin_state_up);
  const [portSecurityEnabled, setPortSecurityEnabled] = useState(
    network.port_security_enabled,
  );
  const [qosPolicySelectionValue, setQosPolicySelectionValue] = useState(
    qosPolicySelection(network.qos_policy_id),
  );
  const [subnetName, setSubnetName] = useState("");
  const [cidr, setCidr] = useState("");
  const [source, setSource] = useState<"manual" | "pool">("manual");
  const [poolSelection, setPoolSelection] = useState<{ id: string; kind: "explicit" | "default" } | null>(null);
  const [prefix, setPrefix] = useState("");
  const fromPool = subnetPoolAllocationSupported && source === "pool";
  const [ipVersion, setIpVersion] = useState<4 | 6>(4);
  const [gatewayIp, setGatewayIp] = useState("");
  const [disableGateway, setDisableGateway] = useState(false);
  const [enableDhcp, setEnableDhcp] = useState(true);
  const [dnsPublishFixedIp, setDnsPublishFixedIp] = useState(false);
  const [ipv6Mode, setIpv6Mode] = useState<IPv6ConfigurationMode>("none");
  const [allocationPools, setAllocationPools] = useState<AllocationPool[]>([]);
  const [dnsNameservers, setDnsNameservers] = useState<string[]>([]);
  const [hostRoutes, setHostRoutes] = useState<HostRoute[]>([]);
  const qosPolicies = useQuery({
    ...qosPoliciesQueryOptions(regionId, projectId),
    enabled: dialog === "edit" && qosAvailable,
  });
  const poolChoices = useQuery({
    ...subnetPoolsQueryOptions({ regionId, projectId }),
    enabled: dialog === "subnet" && fromPool,
  });
  const visiblePools = poolChoices.data ?? [];
  const pools = visiblePools.filter((pool) => subnetPoolMatchesNetwork(pool, network, subnets, ipVersion));
  const regionalDefault = defaultSubnetPoolSupported ? regionalDefaultSubnetPool(visiblePools, ipVersion) : undefined;
  const defaultPool = pools.find((pool) => pool.id === regionalDefault?.id);
  const usingDefault = poolSelection?.kind === "default";
  const selectedPool = usingDefault
    ? defaultPool?.id === poolSelection.id ? defaultPool : undefined
    : pools.find((pool) => pool.id === poolSelection?.id);
  const prefixLength = prefix ? (/^\d+$/.test(prefix) ? Number(prefix) : NaN) : undefined;
  const prefixError = selectedPool ? subnetPoolPrefixLengthError(selectedPool, prefixLength ?? selectedPool.default_prefixlen, ipv6Mode) : null;
  const cidrError = getCidrValidationError(cidr, ipVersion, {
    require64: ipVersion === 6 && usesIpv6AutoAddressing(ipv6Mode),
  });
  const subnetQuota = useProjectQuotaImpact({
    enabled: dialog === "subnet",
    projectId,
    regionId,
    requests: [{ metricId: "subnet", requested: 1 }],
    serviceId: "network",
  });
  const validSubnet = subnetName.trim() && (fromPool
    ? selectedPool && !prefixError && poolChoices.isSuccess && !poolChoices.isFetching
    : cidr.trim() && !cidrError) && subnetQuota.issues.length === 0;

  const selectPool = (id: string, kind: "explicit" | "default") => {
    setPoolSelection({ id, kind });
    setPrefix("");
    setError(null);
  };

  const openDialog = (next: typeof dialog) => {
    setError(null);
    if (next === "edit") {
      setName(network.name);
      setDescription(network.description);
      setDnsDomain(network.dns_domain ?? "");
      setMtu(String(network.mtu ?? ""));
      setAdminStateUp(network.admin_state_up);
      setPortSecurityEnabled(network.port_security_enabled);
      setQosPolicySelectionValue(qosPolicySelection(network.qos_policy_id));
    }
    if (next === "subnet") {
      setSubnetName("");
      setCidr("");
      setSource("manual");
      setPoolSelection(null);
      setPrefix("");
      setIpVersion(4);
      setGatewayIp("");
      setDisableGateway(false);
      setEnableDhcp(true);
      setDnsPublishFixedIp(false);
      setIpv6Mode("none");
      setAllocationPools([]);
      setDnsNameservers([]);
      setHostRoutes([]);
    }
    setDialog(next);
  };
  const refresh = async () => {
    await queryClient.invalidateQueries({ queryKey: [regionId, projectId] });
    router.refresh();
  };

  const submitEdit = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    startTransition(async () => {
      const result = await updateNetworkAction(
        { projectId, regionId },
        network.id,
        {
          name,
          description,
          dnsDomain:
            dnsIntegrationAvailable && dnsDomain !== (network.dns_domain ?? "")
              ? dnsDomain
              : undefined,
          adminStateUp,
          portSecurityEnabled: portSecurityAvailable
            ? portSecurityEnabled
            : undefined,
          qosPolicyId: qosAvailable
            ? changedQosPolicyIdFromSelection(
                qosPolicySelectionValue,
                network.qos_policy_id,
              )
            : undefined,
          mtu:
            mtuWritable && mtu.trim() && Number(mtu) !== network.mtu
              ? Number(mtu)
              : undefined,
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
  const submitSubnet = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (pending || !validSubnet) return;
    setError(null);
    startTransition(async () => {
      const result = await createSubnetAction(
        { projectId, regionId },
        {
          networkId: network.id,
          name: subnetName,
          description: "",
          ...(fromPool
            ? { subnetPoolId: selectedPool?.id, prefixLength, requireDefaultPool: usingDefault ? true : undefined }
            : { cidr }),
          ipVersion,
          gatewayIp: !fromPool && gatewayIp ? gatewayIp : undefined,
          disableGateway,
          enableDhcp,
          dnsPublishFixedIp:
            subnetDnsPublishAvailable && dnsPublishFixedIp ? true : undefined,
          ipv6Mode,
          allocationPools: !fromPool && allocationPools.length ? allocationPools : undefined,
          dnsNameservers: dnsNameservers.length ? dnsNameservers : undefined,
          hostRoutes: hostRoutes.length ? hostRoutes : undefined,
        },
      );
      if (!result.ok) {
        setError(result.error.message);
        if (fromPool && usingDefault) void poolChoices.refetch();
        return;
      }
      setDialog(null);
      await refresh();
    });
  };
  const confirmDelete = () => {
    startTransition(async () => {
      const result = await deleteNetworkAction(
        { projectId, regionId },
        network.id,
      );
      if (!result.ok) {
        setError(result.error.message);
        return;
      }
      setDialog(null);
      router.replace("/networking/networks");
    });
  };

  return (
    <>
      <div className="flex flex-wrap items-center gap-2">
        <Button onClick={() => openDialog("subnet")}>
          <Plus className="size-4" />
          Add subnet
        </Button>
        <EditActionButton
          label="Edit network"
          onClick={() => openDialog("edit")}
        />
        <Button
          variant="outline"
          onClick={() => openDialog("delete")}
          tone="danger"
        >
          <Trash2 className="size-4" />
          Delete
        </Button>
      </div>

      <Dialog
        open={dialog === "edit"}
        onOpenChange={(open) => !open && setDialog(null)}
      >
        <DialogContent className="max-h-[85vh] max-w-2xl overflow-y-auto">
          <form className="space-y-5" onSubmit={submitEdit}>
            <DialogHeader>
              <DialogTitle>Edit network</DialogTitle>
              <DialogDescription>
                Update the network identity and traffic controls.
              </DialogDescription>
            </DialogHeader>
            <div className="space-y-4">
              <div className="space-y-1.5">
                <Label htmlFor="edit-network-name">Name</Label>
                <Input
                  id="edit-network-name"
                  required
                  value={name}
                  disabled={pending}
                  onChange={(event) => setName(event.target.value)}
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="edit-network-description">Description</Label>
                <Textarea
                  id="edit-network-description"
                  value={description}
                  disabled={pending}
                  onChange={(event) => setDescription(event.target.value)}
                />
              </div>
              {dnsIntegrationAvailable ? (
                <div className="space-y-1.5">
                  <Label htmlFor="edit-network-dns-domain">DNS domain</Label>
                  <Input
                    id="edit-network-dns-domain"
                    maxLength={255}
                    placeholder="apps.example.org."
                    value={dnsDomain}
                    disabled={pending}
                    onChange={(event) => setDnsDomain(event.target.value)}
                  />
                  <p className="text-xs text-muted-foreground">
                    Fully qualified domain including the trailing dot. Clear it
                    to remove the network domain.
                  </p>
                </div>
              ) : null}
              {mtuWritable ? (
                <div className="space-y-1.5">
                  <Label htmlFor="edit-network-mtu">MTU</Label>
                  <Input
                    id="edit-network-mtu"
                    type="number"
                    inputMode="numeric"
                    min={0}
                    step={1}
                    placeholder="Not reported"
                    value={mtu}
                    disabled={pending}
                    onChange={(event) => setMtu(event.target.value)}
                  />
                  <p className="text-xs text-muted-foreground">
                    Leave empty to preserve the current value. Attached
                    instances may require a hard reboot or port reattachment
                    after an MTU change.
                  </p>
                </div>
              ) : null}
              {qosAvailable ? (
                <QosPolicySelect
                  description="Ports without a direct override inherit this network policy."
                  disabled={pending}
                  emptyLabel="No QoS policy"
                  error={qosPolicies.isError}
                  id="edit-network-qos-policy"
                  loading={qosPolicies.isLoading}
                  onValueChange={setQosPolicySelectionValue}
                  policies={qosPolicies.data ?? []}
                  value={qosPolicySelectionValue}
                />
              ) : null}
              <label className="flex items-start gap-3 rounded-md border p-3">
                <Checkbox
                  checked={adminStateUp}
                  disabled={pending}
                  onCheckedChange={(value) => setAdminStateUp(value === true)}
                />
                <span>
                  <span className="block text-sm font-medium">
                    Admin state up
                  </span>
                  <span className="block text-xs text-muted-foreground">
                    Allow the network to forward traffic.
                  </span>
                </span>
              </label>
              {portSecurityAvailable ? (
                <label className="flex items-start gap-3 rounded-md border p-3">
                  <Checkbox
                    checked={portSecurityEnabled}
                    disabled={pending}
                    onCheckedChange={(value) =>
                      setPortSecurityEnabled(value === true)
                    }
                  />
                  <span>
                    <span className="block text-sm font-medium">
                      Port security
                    </span>
                    <span className="block text-xs text-muted-foreground">
                      Apply anti-spoofing and security groups.
                    </span>
                  </span>
                </label>
              ) : null}
            </div>
            {!portSecurityAvailable ? (
              <MutationAlert
                variant="info"
                title="Port security controls unavailable"
              >
                {portSecuritySupport.message}
              </MutationAlert>
            ) : null}
            {!dnsIntegrationAvailable ? (
              <MutationAlert variant="info" title="DNS integration unavailable">
                {dnsIntegrationSupport.message}
              </MutationAlert>
            ) : null}
            {!qosAvailable ? (
              <MutationAlert variant="info" title="QoS policies unavailable">
                {qosSupport.message}
              </MutationAlert>
            ) : null}
            {!mtuWritable ? (
              <MutationAlert
                variant="info"
                title="MTU configuration unavailable"
              >
                {mtuSupport.message}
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
              <Button type="submit" disabled={pending || !name.trim()}>
                {pending ? "Saving" : "Save changes"}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      <Dialog
        open={dialog === "subnet"}
        onOpenChange={(open) => !open && setDialog(null)}
      >
        <DialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-xl">
          <form className="min-w-0 space-y-5" onSubmit={submitSubnet}>
            <DialogHeader>
              <DialogTitle className="flex items-center gap-2">
                <GitBranch className="size-5" />
                Add subnet
              </DialogTitle>
              <DialogDescription className="[overflow-wrap:anywhere]">
                Define an IPv4 or IPv6 address space on{" "}
                {network.name || network.id}.
              </DialogDescription>
            </DialogHeader>
            <div className="grid gap-4 sm:grid-cols-2">
              <div className="space-y-1.5 sm:col-span-2">
                <Label htmlFor="subnet-name">Name</Label>
                <Input
                  id="subnet-name"
                  autoFocus
                  required
                  value={subnetName}
                  disabled={pending}
                  onChange={(event) => setSubnetName(event.target.value)}
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="subnet-ip-version">IP version</Label>
                <Select
                  value={String(ipVersion)}
                  disabled={pending}
                  onValueChange={(value) => {
                    const nextVersion = value === "6" ? 6 : 4;
                    setIpVersion(nextVersion);
                    setPoolSelection(null);
                    setPrefix("");
                    setError(null);
                    if (nextVersion === 4) setIpv6Mode("none");
                  }}
                >
                  <SelectTrigger id="subnet-ip-version">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="4">IPv4</SelectItem>
                    <SelectItem value="6">IPv6</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              {subnetPoolAllocationSupported ? (
                <div className="space-y-1.5">
                  <Label htmlFor="subnet-address-source">Address source</Label>
                  <Select value={source} disabled={pending} onValueChange={(value: typeof source) => { setSource(value); setError(null); }}>
                    <SelectTrigger id="subnet-address-source" className="w-full"><SelectValue /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="manual">Manual CIDR</SelectItem>
                      <SelectItem value="pool">Subnet pool</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
              ) : null}
              {fromPool ? (
                <SubnetPoolFields
                  pools={pools}
                  selected={selectedPool}
                  defaultPool={defaultPool}
                  usingDefault={usingDefault && Boolean(selectedPool)}
                  defaultSelectionLost={usingDefault && !selectedPool && !error}
                  emptyMessage={subnetPoolEmptyMessage(visiblePools, network, subnets, ipVersion)}
                  prefix={prefix}
                  prefixError={prefixError}
                  disabled={pending}
                  loading={poolChoices.isFetching}
                  failed={poolChoices.isError}
                  onSelect={(id) => selectPool(id, "explicit")}
                  onUseDefault={() => { if (defaultPool) selectPool(defaultPool.id, "default"); }}
                  onPrefixChange={setPrefix}
                  onRetry={() => void poolChoices.refetch()}
                />
              ) : (
              <div className={subnetPoolAllocationSupported ? "space-y-1.5 sm:col-span-2" : "space-y-1.5"}>
                <Label htmlFor="subnet-cidr">CIDR</Label>
                <Input
                  id="subnet-cidr"
                  required
                  placeholder={
                    ipVersion === 6 ? "2001:db8::/64" : "10.0.0.0/24"
                  }
                  value={cidr}
                  disabled={pending}
                  aria-invalid={Boolean(cidrError)}
                  aria-describedby={cidrError ? "subnet-cidr-error" : undefined}
                  onChange={(event) => setCidr(event.target.value)}
                />
                {cidrError ? (
                  <p
                    id="subnet-cidr-error"
                    className="text-xs text-destructive"
                    role="alert"
                  >
                    {cidrError}
                  </p>
                ) : null}
              </div>
              )}
              {!fromPool ? <div className="space-y-1.5 sm:col-span-2">
                <Label htmlFor="subnet-gateway">Gateway IP</Label>
                <Input
                  id="subnet-gateway"
                  placeholder="Selected automatically"
                  value={gatewayIp}
                  disabled={pending || disableGateway}
                  onChange={(event) => setGatewayIp(event.target.value)}
                />
              </div> : null}
              <label className="flex items-start gap-3 rounded-md border p-3 sm:col-span-2">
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
                    Create this subnet without a default gateway.
                  </span>
                </span>
              </label>
              {subnetDnsPublishAvailable ? (
                <label className="flex items-start gap-3 rounded-md border p-3 sm:col-span-2">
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
              <label className="flex items-start gap-3 rounded-md border p-3 sm:col-span-2">
                <Checkbox
                  checked={enableDhcp}
                  disabled={pending}
                  onCheckedChange={(value) => {
                    const enabled = value === true;
                    setEnableDhcp(enabled);
                    if (!enabled) setIpv6Mode("none");
                  }}
                />
                <span>
                  <span className="block text-sm font-medium">Enable DHCP</span>
                  <span className="block text-xs text-muted-foreground">
                    Automatically configure addresses for attached ports.
                  </span>
                </span>
              </label>
              {ipVersion === 6 ? (
                <div className="sm:col-span-2">
                  <IPv6ConfigurationField
                    id="subnet-ipv6-configuration"
                    mode={ipv6Mode}
                    disabled={pending}
                    onModeChange={(mode) => {
                      setIpv6Mode(mode);
                      if (mode !== "none") setEnableDhcp(true);
                    }}
                  />
                </div>
              ) : null}
              <SubnetAddressFields
                idPrefix="create-subnet"
                allocationPools={allocationPools}
                dnsNameservers={dnsNameservers}
                hostRoutes={hostRoutes}
                disabled={pending}
                ipVersion={ipVersion}
                showAllocationPools={!fromPool}
                onAllocationPoolsChange={setAllocationPools}
                onDnsNameserversChange={setDnsNameservers}
                onHostRoutesChange={setHostRoutes}
              />
            </div>
            <QuotaImpactPreview
              impacts={subnetQuota.impacts}
              loading={subnetQuota.loading}
              unavailableMessage={subnetQuota.unavailableMessage}
            />
            {!subnetDnsPublishAvailable ? (
              <MutationAlert
                variant="info"
                title="External DNS publication unavailable"
              >
                {subnetDnsPublishSupport.message}
              </MutationAlert>
            ) : null}
            {error ? <MutationAlert>{error}</MutationAlert> : null}
            {subnetQuota.issues.length ? (
              <MutationAlert>{subnetQuota.issues.join(" ")}</MutationAlert>
            ) : null}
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
                disabled={!validSubnet}
                loading={pending}
              >
                Add subnet
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      <MutationConfirmationDialog
        open={dialog === "delete"}
        onOpenChange={(open) => !open && setDialog(null)}
        title="Delete network?"
        description="The network must have no ports or subnets. This action cannot be undone."
        confirmLabel="Delete network"
        pendingLabel="Deleting"
        pending={pending}
        error={error}
        variant="destructive"
        onConfirm={confirmDelete}
      >
        <div className="rounded-md border px-3 py-2 text-sm">
          {network.name || network.id}
        </div>
      </MutationConfirmationDialog>
    </>
  );
}
