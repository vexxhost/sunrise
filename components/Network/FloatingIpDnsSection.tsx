"use client";

import { useId, useRef, useState, useTransition } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Plus, RefreshCw } from "lucide-react";
import { z } from "zod";
import { DesignateStatus } from "@/components/Dns/DesignateStatus";
import { DesignateRecordsetActions } from "@/components/Dns/DesignateRecordsetActions";
import { useRecordsetOperation } from "@/components/Dns/useRecordsetOperation";
import { MutationAlert } from "@/components/mutations/MutationAlert";
import { ResourceLink } from "@/components/resources/ResourceLink";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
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
import { useDialogFocusReturn } from "@/hooks/useDialogFocusReturn";
import { listDesignateZonesAction } from "@/lib/openstack/designate-actions";
import {
  ownsEditableRecordset,
  resolveRecordsetName,
} from "@/lib/openstack/designate-recordset-input";
import type { DesignateScope } from "@/lib/openstack/designate-server";
import {
  canChangePrimaryZone,
  MAX_ZONE_NAME,
  MAX_ZONE_TTL,
} from "@/lib/openstack/designate-zone-input";
import {
  changeInstanceFloatingIpDnsRecordAction,
  createFloatingIpDnsRecordAction,
  listFloatingIpDnsRecordsAction,
} from "@/lib/openstack/floating-ip-dns-actions";
import type { FloatingIpInstanceBinding } from "@/lib/openstack/floating-ip-dns";
import {
  dnsRecordsForAddressHref,
  zoneRecordsetsHref,
} from "@/lib/resource-detail-paths";

const ipv4 = z.ipv4();

export function useFloatingIpDns(
  scope: DesignateScope,
  address: string,
  enabled: boolean,
) {
  const available = enabled && ipv4.safeParse(address).success;
  const query = useQuery({
    queryKey: [
      scope.regionId,
      scope.projectId,
      "floating-ip-dns",
      "recordsets",
      address,
    ],
    queryFn: () => listFloatingIpDnsRecordsAction(scope, address),
    enabled: available,
    retry: false,
    refetchInterval: ({ state }) =>
      !state.error &&
      state.data?.recordsets.some(
        ({ status }) => status.toUpperCase() === "PENDING",
      )
        ? 3_000
        : false,
  });
  return { available, query };
}

export function FloatingIpDnsSection({
  scope,
  floatingIpId,
  address,
  allocationRecordName,
  instance,
  lookup,
}: {
  scope: DesignateScope;
  floatingIpId: string;
  address: string;
  allocationRecordName?: string | null;
  instance?: FloatingIpInstanceBinding;
  lookup: ReturnType<typeof useFloatingIpDns>["query"];
}) {
  const queryClient = useQueryClient();
  const sectionHeading = useRef<HTMLHeadingElement>(null);
  const heading = instance ? `DNS records for ${address}` : "DNS records";
  const normalizedAllocationName = allocationRecordName?.toLowerCase();
  async function onChanged(zoneId: string) {
    await Promise.all([
      queryClient.invalidateQueries({
        queryKey: [scope.regionId, scope.projectId, "floating-ip-dns"],
      }),
      queryClient.invalidateQueries({
        queryKey: [
          scope.regionId,
          scope.projectId,
          "designate",
          "zones",
          zoneId,
          "recordsets",
        ],
      }),
    ]);
  }
  return (
    <section className="space-y-3" aria-label={heading}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3
          ref={sectionHeading}
          tabIndex={-1}
          className="text-sm font-semibold"
        >
          {heading}
        </h3>
        <div className="flex flex-wrap items-center gap-2">
          <Button
            variant="outline"
            size="icon"
            aria-label="Refresh DNS records"
            title="Refresh DNS records"
            disabled={lookup.isFetching}
            onClick={() => void lookup.refetch()}
          >
            <RefreshCw />
          </Button>
          <CreateRecordDialog
            key={`${floatingIpId}:${address}`}
            scope={scope}
            floatingIpId={floatingIpId}
            address={address}
            instance={instance}
            onChanged={onChanged}
            getFocusFallback={() => sectionHeading.current}
          />
        </div>
      </div>
      {lookup.isError ? (
        <MutationAlert>
          Could not check DNS records for this address.
        </MutationAlert>
      ) : lookup.isPending ? (
        <p className="text-sm text-muted-foreground" role="status">
          Checking DNS records...
        </p>
      ) : !lookup.data.recordsets.length ? (
        <p className="text-sm text-muted-foreground">
          No matching A records in this project.
        </p>
      ) : (
        <>
          <ul className="divide-y rounded-md border">
            {lookup.data.recordsets.map((recordset) => (
              <li
                key={recordset.id}
                className="flex flex-wrap items-center justify-between gap-2 px-3 py-2.5 text-sm"
              >
                <ResourceLink
                  href={zoneRecordsetsHref(recordset.zone_id, recordset.id)}
                  className="min-w-0 [overflow-wrap:anywhere]"
                >
                  {recordset.name}
                </ResourceLink>
                <div className="flex shrink-0 items-center gap-2">
                  <DesignateStatus status={recordset.status} />
                  {recordset.name.toLowerCase() === normalizedAllocationName ? (
                    <span className="text-muted-foreground">
                      From allocation
                    </span>
                  ) : recordset.zoneReady &&
                    ownsEditableRecordset(recordset, scope.projectId) ? (
                    <DesignateRecordsetActions
                      {...scope}
                      zoneId={recordset.zone_id}
                      zoneName={recordset.zoneName}
                      zoneReady={recordset.zoneReady}
                      recordset={recordset}
                      mutate={
                        instance
                          ? (input) =>
                              changeInstanceFloatingIpDnsRecordAction(
                                scope,
                                {
                                  floatingIpId,
                                  expectedAddress: address,
                                  instance,
                                },
                                recordset.zone_id,
                                input,
                              )
                          : undefined
                      }
                      onChanged={() => onChanged(recordset.zone_id)}
                      getFocusFallback={() => sectionHeading.current}
                    />
                  ) : (
                    <span className="text-muted-foreground">
                      {recordset.managed === true ? "Managed" : "Read-only"}
                    </span>
                  )}
                </div>
              </li>
            ))}
          </ul>
          {lookup.data.next ? (
            <ResourceLink href={dnsRecordsForAddressHref(address)}>
              View all matching records
            </ResourceLink>
          ) : null}
        </>
      )}
    </section>
  );
}

function CreateRecordDialog({
  scope,
  floatingIpId,
  address,
  instance,
  onChanged,
  getFocusFallback,
}: {
  scope: DesignateScope;
  floatingIpId: string;
  address: string;
  instance?: FloatingIpInstanceBinding;
  onChanged: (zoneId: string) => Promise<void>;
  getFocusFallback: () => HTMLElement | null;
}) {
  const trackRecordset = useRecordsetOperation();
  const { triggerRef, onCloseAutoFocus } =
    useDialogFocusReturn(getFocusFallback);
  const formId = useId();
  const [open, setOpen] = useState(false);
  const [zoneId, setZoneId] = useState("");
  const [name, setName] = useState("");
  const [ttl, setTtl] = useState("");
  const [error, setError] = useState<string>();
  const [pending, startTransition] = useTransition();
  const zones = useQuery({
    queryKey: [scope.regionId, scope.projectId, "floating-ip-dns-zones"],
    queryFn: () => listDesignateZonesAction(scope.regionId, scope.projectId),
    enabled: open,
    retry: false,
  });
  const eligible =
    zones.data?.filter((zone) => canChangePrimaryZone(zone, "update")) ?? [];
  const selectedZone = eligible.find((zone) => zone.id === zoneId);
  const fqdn =
    selectedZone && name.trim()
      ? resolveRecordsetName(name, selectedZone.name, "A")
      : undefined;
  const ttlValue = ttl === "" ? null : Number(ttl);
  const canSubmit =
    !zones.isError &&
    !!fqdn &&
    (ttlValue === null ||
      (Number.isInteger(ttlValue) &&
        ttlValue >= 0 &&
        ttlValue <= MAX_ZONE_TTL));

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (pending) return;
        if (next) {
          setZoneId("");
          setName("");
          setTtl("");
          setError(undefined);
        }
        setOpen(next);
      }}
    >
      <DialogTrigger asChild>
        <Button ref={triggerRef} variant="outline">
          <Plus /> Create DNS record
        </Button>
      </DialogTrigger>
      <DialogContent
        className="max-h-[calc(100dvh-2rem)] grid-cols-1 overflow-y-auto sm:max-w-lg"
        onCloseAutoFocus={onCloseAutoFocus}
        showCloseButton={!pending}
      >
        <form
          className="min-w-0 space-y-4"
          onSubmit={(event) => {
            event.preventDefault();
            if (!canSubmit || pending) return;
            setError(undefined);
            startTransition(async () => {
              try {
                const result = await createFloatingIpDnsRecordAction(scope, {
                  floatingIpId,
                  expectedAddress: address,
                  ...(instance ? { instance } : {}),
                  zoneId,
                  name,
                  ttl: ttlValue,
                });
                if (!result.ok) {
                  setError(result.error.message);
                  return;
                }
                trackRecordset(result);
                await onChanged(zoneId);
                startTransition(() => setOpen(false));
              } catch {
                setError(
                  "Could not confirm DNS record creation. Check the zone before retrying.",
                );
              }
            });
          }}
        >
          <DialogHeader>
            <DialogTitle>Create DNS record</DialogTitle>
            <DialogDescription>A record for {address}</DialogDescription>
          </DialogHeader>
          <div className="space-y-1.5">
            <Label htmlFor={`${formId}-zone`}>DNS zone</Label>
            <Select
              value={zoneId}
              onValueChange={setZoneId}
              disabled={pending || !eligible.length}
            >
              <SelectTrigger id={`${formId}-zone`} className="w-full min-w-0">
                <SelectValue
                  placeholder={
                    zones.isPending ? "Loading zones..." : "Select a zone"
                  }
                />
              </SelectTrigger>
              <SelectContent>
                {eligible.map((zone) => (
                  <SelectItem
                    key={zone.id}
                    value={zone.id}
                    textValue={zone.name}
                  >
                    <span className="min-w-0 [overflow-wrap:anywhere]">
                      {zone.name}
                    </span>
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          {zones.isError ? (
            <MutationAlert>
              Could not load DNS zones. Close the dialog and try again.
            </MutationAlert>
          ) : zones.isSuccess && !eligible.length ? (
            <MutationAlert variant="info">
              No active primary zones in this project.
            </MutationAlert>
          ) : null}
          <div className="space-y-1.5">
            <Label htmlFor={`${formId}-name`}>Name</Label>
            <Input
              id={`${formId}-name`}
              required
              maxLength={MAX_ZONE_NAME}
              placeholder="@ or www"
              value={name}
              onChange={(event) => setName(event.target.value)}
              disabled={pending}
            />
            {fqdn ? (
              <p className="text-xs text-muted-foreground [overflow-wrap:anywhere]">
                {fqdn}
              </p>
            ) : selectedZone && name.trim() ? (
              <p className="text-xs text-destructive">
                Enter a valid name within this zone.
              </p>
            ) : null}
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor={`${formId}-address`}>IPv4 address</Label>
              <Input
                id={`${formId}-address`}
                value={address}
                readOnly
                className="font-mono"
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor={`${formId}-ttl`}>TTL (seconds)</Label>
              <Input
                id={`${formId}-ttl`}
                type="number"
                min={0}
                max={MAX_ZONE_TTL}
                step={1}
                placeholder="Zone default"
                value={ttl}
                onChange={(event) => setTtl(event.target.value)}
                disabled={pending}
              />
            </div>
          </div>
          {error ? <MutationAlert>{error}</MutationAlert> : null}
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              disabled={pending}
              onClick={() => setOpen(false)}
            >
              Cancel
            </Button>
            <Button type="submit" loading={pending} disabled={!canSubmit}>
              Create record
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
