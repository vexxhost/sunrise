"use client";

import { useEffect, useMemo, useRef, useState, useTransition } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useSearchParams } from "next/navigation";
import { Plus, Waypoints } from "lucide-react";

import {
  OctaviaTagsEditor,
  octaviaTagsFromDrafts,
  type OctaviaTagDraft,
} from "@/components/LoadBalancer/OctaviaTags";
import { VipSubnetLabel } from "@/components/LoadBalancer/VipSubnetLabel";
import { MutationAlert } from "@/components/mutations/MutationAlert";
import { useOperations } from "@/components/operations/OperationsProvider";
import { AvailabilityZoneSelect } from "@/components/OpenStack/AvailabilityZoneSelect";
import { QuotaImpactPreview } from "@/components/quotas/QuotaImpactPreview";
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
  networksQueryOptions,
  visibleSubnetsQueryOptions,
} from "@/hooks/queries/useNetworks";
import { useProjectQuotaImpact } from "@/hooks/queries/useQuotas";
import {
  loadBalancerAvailabilityZonesQueryOptions,
  loadBalancerFlavorsQueryOptions,
  loadBalancersQueryOptions,
} from "@/hooks/queries/useLoadBalancers";
import { useDialogFocusReturn } from "@/hooks/useDialogFocusReturn";
import { createActionIntentClearedHref } from "@/lib/create-actions";
import { couldBeUnconfirmedOpenStackWrite } from "@/lib/mutations";
import type { OpenStackFeatureSupport } from "@/lib/openstack/capabilities";
import { createLoadBalancerAction } from "@/lib/openstack/octavia-actions";
import { validateOctaviaTags } from "@/lib/openstack/octavia-tags";
import { fixedVipAddressError } from "@/lib/openstack/octavia-vip-address";

const DEFAULT_FLAVOR = "cloud-default";

export function LoadBalancerCreateAction({
  availabilityZoneSupport,
  projectId,
  regionId,
  tagSupport,
}: {
  availabilityZoneSupport: OpenStackFeatureSupport;
  projectId: string;
  regionId: string;
  tagSupport: OpenStackFeatureSupport;
}) {
  const queryClient = useQueryClient();
  const { registerOperation } = useOperations();
  const createIntent = useSearchParams().get("create") === "load-balancer";
  const [localOpen, setOpen] = useState(false);
  const open = createIntent || localOpen;
  const { triggerRef, onCloseAutoFocus } = useDialogFocusReturn();
  const doneRef = useRef<HTMLButtonElement>(null);
  const inFlight = useRef(false);
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [vipSubnetId, setVipSubnetId] = useState("");
  const [vipAddress, setVipAddress] = useState("");
  const [availabilityZone, setAvailabilityZone] = useState("");
  const [flavorId, setFlavorId] = useState(DEFAULT_FLAVOR);
  const [adminStateUp, setAdminStateUp] = useState(true);
  const [tags, setTags] = useState<OctaviaTagDraft[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [unconfirmed, setUnconfirmed] = useState<{
    name: string;
    vip: string;
  }>();
  const [pending, startTransition] = useTransition();
  useEffect(() => {
    if (open && unconfirmed && !pending) doneRef.current?.focus();
  }, [open, pending, unconfirmed]);
  const tagsAvailable = tagSupport.status !== "unsupported";
  const availabilityZoneLookupEnabled =
    availabilityZoneSupport.status !== "unsupported";
  const networks = useQuery({
    ...networksQueryOptions(regionId, projectId),
    enabled: open && !unconfirmed,
  });
  const subnets = useQuery({
    ...visibleSubnetsQueryOptions(regionId, projectId),
    enabled: open && !unconfirmed,
  });
  const zones = useQuery({
    ...loadBalancerAvailabilityZonesQueryOptions(regionId, projectId),
    enabled: open && !unconfirmed && availabilityZoneLookupEnabled,
  });
  const flavors = useQuery({
    ...loadBalancerFlavorsQueryOptions(regionId, projectId),
    enabled: open && !unconfirmed,
  });
  const effectiveAvailabilityZoneSupport =
    zones.data?.support ?? availabilityZoneSupport;
  const availabilityZonesAvailable =
    effectiveAvailabilityZoneSupport.status !== "unsupported";
  const quota = useProjectQuotaImpact({
    enabled: open && !unconfirmed,
    projectId,
    regionId,
    requests: [{ metricId: "loadbalancer", requested: 1 }],
    serviceId: "load-balancing",
  });
  const networkNames = useMemo(
    () =>
      new Map(
        (networks.data ?? []).map((network) => [network.id, network.name]),
      ),
    [networks.data],
  );
  const subnetOptions = useMemo(
    () =>
      [...(subnets.data ?? [])].sort((left, right) => {
        const leftNetwork =
          networkNames.get(left.network_id) || left.network_id;
        const rightNetwork =
          networkNames.get(right.network_id) || right.network_id;
        return `${leftNetwork}/${left.name || left.cidr}`.localeCompare(
          `${rightNetwork}/${right.name || right.cidr}`,
        );
      }),
    [networkNames, subnets.data],
  );
  const zoneOptions = useMemo(
    () =>
      (zones.data?.availabilityZones ?? [])
        .filter((zone) => zone.enabled)
        .map((zone) => zone.name)
        .sort((left, right) => left.localeCompare(right)),
    [zones.data],
  );
  const submittedTags = octaviaTagsFromDrafts(tags);
  const flavorOptions = flavors.isError ? [] : (flavors.data ?? []);
  const selectedFlavor = flavorOptions.find(({ id }) => id === flavorId);
  const showFlavors =
    flavors.isLoading ||
    flavorOptions.length > 0 ||
    flavorId !== DEFAULT_FLAVOR;
  const selectedFlavorUnavailable =
    flavorId !== DEFAULT_FLAVOR && !selectedFlavor;
  const subnetQueryFailed = subnets.isError;
  const selectedSubnet = subnetOptions.find(
    (subnet) => subnet.id === vipSubnetId,
  );
  const vipError = fixedVipAddressError(vipAddress, selectedSubnet);
  const canSubmit =
    !unconfirmed &&
    Boolean(name.trim() && selectedSubnet) &&
    !vipError &&
    !subnets.isFetching &&
    !subnetQueryFailed &&
    (flavorId === DEFAULT_FLAVOR || !flavors.isFetching) &&
    !selectedFlavorUnavailable &&
    quota.issues.length === 0;
  const noVisibleSubnets = subnets.isSuccess && subnetOptions.length === 0;
  const zoneLookupMessage = zones.isError
    ? "The cloud scheduler can still choose placement."
    : zones.data?.support.status === "unknown"
      ? zones.data.support.message
      : null;

  const reset = () => {
    setName("");
    setDescription("");
    setVipSubnetId("");
    setVipAddress("");
    setAvailabilityZone("");
    setFlavorId(DEFAULT_FLAVOR);
    setAdminStateUp(true);
    setTags([]);
    setError(null);
  };

  const close = () => {
    setOpen(false);
    reset();
    const href =
      createIntent && createActionIntentClearedHref(window.location.href);
    if (href) window.history.replaceState(null, "", href);
  };

  const refresh = () =>
    Promise.all([
      queryClient.invalidateQueries({
        queryKey: loadBalancersQueryOptions(regionId, projectId).queryKey,
      }),
      queryClient.invalidateQueries({
        queryKey: [regionId, projectId, "project-quotas", "load-balancing"],
      }),
    ]);

  const submit = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (pending || inFlight.current || !canSubmit) return;

    const parsedTags = validateOctaviaTags(tagsAvailable ? submittedTags : []);
    if (!parsedTags.ok) {
      setError(parsedTags.error);
      return;
    }

    inFlight.current = true;
    startTransition(async () => {
      setError(null);
      try {
        const result = await createLoadBalancerAction(
          { projectId, regionId },
          {
            name,
            description: description || undefined,
            vipSubnetId,
            vipAddress: vipAddress.trim() || undefined,
            flavorId: selectedFlavor?.id,
            availabilityZone:
              availabilityZonesAvailable && availabilityZone
                ? availabilityZone
                : undefined,
            adminStateUp,
            tags: parsedTags.tags,
          },
        ).catch(() => undefined);
        if (
          !result ||
          (!result.ok && couldBeUnconfirmedOpenStackWrite(result.error))
        ) {
          setUnconfirmed({ name: name.trim(), vip: vipAddress.trim() });
          await refresh();
          return;
        }
        if (!result.ok) {
          setError(result.error.message);
          if (selectedFlavor && result.error.code === "validation-failed")
            void flavors.refetch();
          if (
            result.error.code === "conflict" ||
            result.error.code === "validation-failed"
          )
            void subnets.refetch();
          return;
        }
        if (result.scope.regionId)
          registerOperation({
            kind: "load-balancer-create",
            scope: {
              regionId: result.scope.regionId,
              projectId: result.scope.projectId,
            },
            resourceId: result.data.id.toLowerCase(),
            name: result.data.name || name.trim(),
            requestId: result.requestId,
          });
        await refresh();
        close();
      } finally {
        inFlight.current = false;
      }
    });
  };

  return (
    <>
      <Button
        ref={triggerRef}
        aria-haspopup="dialog"
        size="lg"
        onClick={() => setOpen(true)}
      >
        <Plus className="size-4" />
        Create load balancer
      </Button>
      <Dialog
        open={open}
        onOpenChange={(next) => {
          if (!next && !pending && !inFlight.current) close();
        }}
      >
        <DialogContent
          className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-3xl"
          onCloseAutoFocus={onCloseAutoFocus}
          showCloseButton={!pending}
        >
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <Waypoints className="size-5" />
              {unconfirmed
                ? "Creation request unconfirmed"
                : "Create load balancer"}
            </DialogTitle>
            <DialogDescription>
              {unconfirmed
                ? unconfirmed.name
                : "Provision an Octavia virtual IP on a project-visible subnet."}
            </DialogDescription>
          </DialogHeader>

          {unconfirmed ? (
            <>
              <MutationAlert variant="warning">
                Octavia did not confirm the creation request. Check the load
                balancer list
                {unconfirmed.vip ? ` for VIP ${unconfirmed.vip}` : ""}, then
                reload this page before trying again.
              </MutationAlert>
              <DialogFooter>
                <Button
                  ref={doneRef}
                  type="button"
                  disabled={pending}
                  onClick={close}
                >
                  Done
                </Button>
              </DialogFooter>
            </>
          ) : null}
          <form
            className="space-y-5"
            hidden={Boolean(unconfirmed)}
            onSubmit={submit}
          >
            <div className="grid gap-4 sm:grid-cols-2">
              <div className="space-y-1.5 sm:col-span-2">
                <Label htmlFor="load-balancer-name">Name</Label>
                <Input
                  id="load-balancer-name"
                  autoFocus
                  disabled={pending}
                  maxLength={255}
                  onChange={(event) => setName(event.target.value)}
                  required
                  value={name}
                />
              </div>
              <div className="space-y-1.5 sm:col-span-2">
                <Label htmlFor="load-balancer-description">Description</Label>
                <Textarea
                  id="load-balancer-description"
                  disabled={pending}
                  maxLength={255}
                  onChange={(event) => setDescription(event.target.value)}
                  value={description}
                />
              </div>
              <div className="min-w-0 space-y-1.5 sm:col-span-2">
                <Label htmlFor="load-balancer-subnet">VIP subnet</Label>
                <Select
                  disabled={pending || subnets.isLoading || noVisibleSubnets}
                  onValueChange={setVipSubnetId}
                  value={selectedSubnet?.id ?? ""}
                >
                  <SelectTrigger
                    id="load-balancer-subnet"
                    className="h-16 min-w-0"
                  >
                    <SelectValue
                      placeholder={
                        subnets.isLoading
                          ? "Loading subnets"
                          : "Select a subnet"
                      }
                    />
                  </SelectTrigger>
                  <SelectContent className="w-[var(--radix-select-trigger-width)]">
                    {subnetOptions.map((subnet) => {
                      const networkName = networkNames.get(subnet.network_id);
                      return (
                        <SelectItem
                          key={subnet.id}
                          value={subnet.id}
                          textValue={`${networkName || subnet.network_id} / ${subnet.name || "Unnamed subnet"} (${subnet.cidr})`}
                          className="[&>span:last-child]:min-w-0 [&>span:last-child]:w-full"
                        >
                          <VipSubnetLabel
                            subnet={subnet}
                            networkName={networkName}
                          />
                        </SelectItem>
                      );
                    })}
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-1.5 sm:col-span-2">
                <Label htmlFor="load-balancer-vip-address">
                  VIP address (optional)
                </Label>
                <Input
                  id="load-balancer-vip-address"
                  aria-describedby="load-balancer-vip-address-help"
                  aria-invalid={Boolean(vipError)}
                  autoComplete="off"
                  disabled={
                    pending || (!vipAddress && selectedSubnet?.ip_version !== 4)
                  }
                  onChange={(event) => setVipAddress(event.target.value)}
                  value={vipAddress}
                />
                <p
                  id="load-balancer-vip-address-help"
                  className={
                    vipError
                      ? "text-xs text-destructive"
                      : "text-xs text-muted-foreground"
                  }
                >
                  {vipError ??
                    (selectedSubnet?.ip_version === 6
                      ? "Octavia will allocate the IPv6 address automatically."
                      : "Leave blank for automatic allocation.")}
                </p>
              </div>
              {availabilityZonesAvailable ? (
                <div className="space-y-1.5">
                  <Label htmlFor="load-balancer-availability-zone">
                    Availability zone
                  </Label>
                  <AvailabilityZoneSelect
                    defaultLabel="Cloud scheduler"
                    disabled={pending || zones.isLoading}
                    id="load-balancer-availability-zone"
                    onValueChange={setAvailabilityZone}
                    value={availabilityZone}
                    zones={zoneOptions}
                  />
                </div>
              ) : null}
              {showFlavors ? (
                <div className="min-w-0 space-y-1.5">
                  <Label htmlFor="load-balancer-flavor">Flavor</Label>
                  <Select
                    disabled={pending || flavors.isLoading}
                    value={
                      flavors.isLoading || selectedFlavorUnavailable
                        ? ""
                        : flavorId
                    }
                    onValueChange={setFlavorId}
                  >
                    <SelectTrigger
                      id="load-balancer-flavor"
                      aria-invalid={selectedFlavorUnavailable}
                      aria-describedby={
                        selectedFlavor?.description
                          ? "load-balancer-flavor-description"
                          : undefined
                      }
                    >
                      <SelectValue
                        placeholder={
                          flavors.isLoading
                            ? "Loading flavors"
                            : "Flavor unavailable"
                        }
                      />
                    </SelectTrigger>
                    <SelectContent className="max-w-[var(--radix-select-content-available-width)]">
                      <SelectItem value={DEFAULT_FLAVOR}>
                        Cloud default
                      </SelectItem>
                      {flavorOptions.map(({ id, name }) => (
                        <SelectItem
                          key={id}
                          value={id}
                          className="wrap-anywhere"
                        >
                          {name}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  {selectedFlavor?.description ? (
                    <p
                      id="load-balancer-flavor-description"
                      className="wrap-anywhere text-xs text-muted-foreground"
                    >
                      {selectedFlavor.description}
                    </p>
                  ) : null}
                </div>
              ) : null}
              <div
                className={
                  availabilityZonesAvailable !== showFlavors
                    ? "flex items-start gap-3 rounded-md border p-3"
                    : "flex items-start gap-3 rounded-md border p-3 sm:col-span-2"
                }
              >
                <Checkbox
                  id="load-balancer-admin-state"
                  checked={adminStateUp}
                  disabled={pending}
                  onCheckedChange={(value) => setAdminStateUp(value === true)}
                />
                <div className="space-y-0.5">
                  <Label htmlFor="load-balancer-admin-state">
                    Admin state up
                  </Label>
                  <p className="text-xs text-muted-foreground">
                    Enable the load balancer after provisioning.
                  </p>
                </div>
              </div>
            </div>

            {tagsAvailable ? (
              <OctaviaTagsEditor
                disabled={pending}
                idPrefix="load-balancer-tag"
                onChange={setTags}
                tags={tags}
              />
            ) : (
              <MutationAlert variant="info" title="Tags unavailable">
                {tagSupport.message}
              </MutationAlert>
            )}

            {!availabilityZonesAvailable ? (
              <MutationAlert
                variant="info"
                title="Availability-zone placement unavailable"
              >
                {effectiveAvailabilityZoneSupport.message}
              </MutationAlert>
            ) : null}
            {zoneLookupMessage ? (
              <MutationAlert
                variant="info"
                title="Availability zones unavailable"
              >
                {zoneLookupMessage}
              </MutationAlert>
            ) : null}
            {selectedFlavorUnavailable ? (
              <MutationAlert>
                The selected flavor is unavailable. Select another flavor or use
                the cloud default.
              </MutationAlert>
            ) : flavors.isError ? (
              <MutationAlert variant="info" title="Flavors unavailable">
                Load balancers can still be created with the cloud default.
              </MutationAlert>
            ) : null}
            {networks.isError && subnetOptions.length > 0 ? (
              <MutationAlert variant="info" title="Network names unavailable">
                Subnets can still be selected by network ID.
              </MutationAlert>
            ) : null}
            {subnetQueryFailed ? (
              <MutationAlert>
                Subnet choices could not be loaded. Refresh and try again.
              </MutationAlert>
            ) : null}
            {noVisibleSubnets ? (
              <MutationAlert variant="info" title="No subnets available">
                Create or share a subnet with this project before provisioning a
                load balancer.
              </MutationAlert>
            ) : null}
            <QuotaImpactPreview
              impacts={quota.impacts}
              loading={quota.loading}
              unavailableMessage={quota.unavailableMessage}
            />
            {error ? <MutationAlert>{error}</MutationAlert> : null}
            {quota.issues.length ? (
              <MutationAlert>{quota.issues.join(" ")}</MutationAlert>
            ) : null}

            <DialogFooter>
              <Button
                disabled={pending}
                onClick={close}
                type="button"
                variant="outline"
              >
                Cancel
              </Button>
              <Button disabled={!canSubmit} loading={pending} type="submit">
                <Plus />
                Create load balancer
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </>
  );
}
