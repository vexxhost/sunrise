"use client";

import { useId, useRef, useState, useTransition } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link2, Unlink2 } from "lucide-react";

import { DetailField } from "@/components/Instance/DetailFields";
import { AssociateFloatingIpDialog } from "@/components/Network/AssociateFloatingIpDialog";
import { MutationAlert } from "@/components/mutations/MutationAlert";
import { MutationConfirmationDialog } from "@/components/mutations/MutationConfirmationDialog";
import { ResourceLink } from "@/components/resources/ResourceLink";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import { loadBalancerFloatingIpsQueryOptions } from "@/hooks/queries/useLoadBalancers";
import { detectIpVersion } from "@/lib/network-address";
import type { NeutronFloatingIpReference } from "@/lib/openstack/neutron-floating-ip-server";
import {
  canChangeOctaviaListener,
  canChangeOctaviaListeners,
  isOctaviaAmphoraProvider,
} from "@/lib/openstack/octavia";
import {
  allocateOctaviaFloatingIpAction,
  changeOctaviaFloatingIpAssociationAction,
  listOctaviaFloatingIpChoicesAction,
} from "@/lib/openstack/octavia-floating-ip-actions";
import type { OctaviaLoadBalancer } from "@/types/openstack";

type FloatingIpIntent =
  | { action: "associate" }
  | { action: "disassociate"; floatingIp: NeutronFloatingIpReference };

type Target = {
  loadBalancerId: string;
  vipPortId: string;
  vipAddress: string;
  regionId: string;
  projectId: string;
} & FloatingIpIntent;

export function LoadBalancerFloatingIps({
  loadBalancer,
  neutronAvailable,
  revisionPreconditions,
  regionId,
  projectId,
}: {
  loadBalancer: OctaviaLoadBalancer;
  neutronAvailable: boolean;
  revisionPreconditions: boolean;
  regionId: string;
  projectId: string;
}) {
  const { id, vip_port_id: vipPortId, vip_address: vipAddress } = loadBalancer;
  const [target, setTarget] = useState<Target | null>(null);
  const [notice, setNotice] = useState("");
  const attached = useQuery({
    ...loadBalancerFloatingIpsQueryOptions(
      neutronAvailable ? regionId : undefined,
      neutronAvailable ? projectId : undefined,
      vipPortId,
    ),
    retry: false,
  });
  const supportsVip =
    neutronAvailable &&
    vipPortId &&
    vipAddress &&
    detectIpVersion(vipAddress) === 4 &&
    isOctaviaAmphoraProvider(loadBalancer.provider);
  const canManage = revisionPreconditions && supportsVip;
  const primaryAssociated = attached.data?.some(
    (floatingIp) => floatingIp.fixed_ip_address === vipAddress,
  );
  const open = (intent: FloatingIpIntent) => {
    if (!vipPortId || !vipAddress) return;
    setNotice("");
    const base = {
      loadBalancerId: id,
      vipPortId,
      vipAddress,
      regionId,
      projectId,
    };
    setTarget({ ...base, ...intent });
  };
  return (
    <DetailField label="Floating IPs">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        {!vipPortId ? (
          "-"
        ) : !neutronAvailable || attached.isError ? (
          <span className="text-muted-foreground">Lookup unavailable.</span>
        ) : attached.isLoading ? (
          <span className="text-muted-foreground">Loading</span>
        ) : attached.data?.length ? (
          <ul className="space-y-1">
            {attached.data.map((floatingIp) => (
              <li
                key={floatingIp.id}
                className="flex flex-wrap items-center gap-x-1"
              >
                <ResourceLink
                  href={`/networking/floating-ips/${encodeURIComponent(floatingIp.id)}`}
                >
                  {floatingIp.floating_ip_address}
                </ResourceLink>
                {canManage && floatingIp.fixed_ip_address === vipAddress ? (
                  <Button
                    type="button"
                    variant="ghost"
                    tone="danger"
                    size="icon-sm"
                    aria-label={`Disassociate ${floatingIp.floating_ip_address}`}
                    title="Disassociate floating IP"
                    disabled={!canChangeOctaviaListener(loadBalancer)}
                    onClick={() => open({ action: "disassociate", floatingIp })}
                  >
                    <Unlink2 className="size-4" />
                  </Button>
                ) : null}
              </li>
            ))}
          </ul>
        ) : (
          <span>None associated</span>
        )}
        {supportsVip && attached.isSuccess && !primaryAssociated ? (
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="h-auto min-h-8 max-w-full whitespace-normal"
            disabled={!canChangeOctaviaListeners(loadBalancer)}
            onClick={() => open({ action: "associate" })}
          >
            <Link2 className="size-4" />
            Associate Floating IP
          </Button>
        ) : null}
        {notice ? (
          <MutationAlert className="w-full" variant="success">
            {notice}
          </MutationAlert>
        ) : null}
      </div>
      {target?.action === "associate" ? (
        <AssociateFloatingIpDialog
          projectId={target.projectId}
          regionId={target.regionId}
          fixedIpAddress={target.vipAddress}
          existing={
            revisionPreconditions
              ? {
                  list: () =>
                    listOctaviaFloatingIpChoicesAction(
                      target.regionId,
                      target.projectId,
                    ),
                  associate: (floatingIpId) =>
                    changeOctaviaFloatingIpAssociationAction(
                      {
                        projectId: target.projectId,
                        regionId: target.regionId,
                      },
                      target.loadBalancerId,
                      {
                        action: "associate",
                        floatingIpId,
                        vipPortId: target.vipPortId,
                        vipAddress: target.vipAddress,
                      },
                    ),
                }
              : undefined
          }
          onAllocate={(pool) =>
            allocateOctaviaFloatingIpAction(
              { projectId: target.projectId, regionId: target.regionId },
              target.loadBalancerId,
              {
                ...pool,
                vipPortId: target.vipPortId,
                vipAddress: target.vipAddress,
              },
            )
          }
          onClose={() => setTarget(null)}
          onSuccess={(message) => {
            setNotice(message);
            setTarget(null);
          }}
        />
      ) : target ? (
        <DisassociateFloatingIpDialog
          target={target}
          onClose={() => setTarget(null)}
          onSuccess={(message) => {
            setNotice(message);
            setTarget(null);
          }}
        />
      ) : null}
    </DetailField>
  );
}

function DisassociateFloatingIpDialog({
  target,
  onClose,
  onSuccess,
}: {
  target: Extract<Target, { action: "disassociate" }>;
  onClose: () => void;
  onSuccess: (message: string) => void;
}) {
  const { projectId, regionId, loadBalancerId, vipPortId, vipAddress } = target;
  const queryClient = useQueryClient();
  const releaseId = useId();
  const [release, setRelease] = useState(false);
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState("");
  const [requiresNewTarget, setRequiresNewTarget] = useState(false);
  const inFlight = useRef(false);
  const refreshAssociation = () =>
    queryClient.invalidateQueries({ queryKey: [regionId, projectId] });
  const close = () => {
    if (!pending && !inFlight.current) onClose();
  };
  const run = () => {
    if (inFlight.current || requiresNewTarget) return;
    inFlight.current = true;
    setError("");
    startTransition(async () => {
      try {
        const result = await changeOctaviaFloatingIpAssociationAction(
          { projectId, regionId },
          loadBalancerId,
          {
            ...(release
              ? {
                  action: "release",
                  floatingIpAddress: target.floatingIp.floating_ip_address,
                }
              : { action: "disassociate" }),
            floatingIpId: target.floatingIp.id,
            vipAddress,
            vipPortId,
          },
        );
        if (!result.ok) {
          const { code, status, message } = result.error;
          const uncertain =
            code === "invalid-response" ||
            code === "network-error" ||
            code === "unknown" ||
            status === 408 ||
            (status ?? 0) >= 500;
          const needsRefresh =
            code === "conflict" || code === "not-found" || uncertain;
          setError(
            uncertain
              ? "The result could not be confirmed. Close this dialog and check the load balancer and Floating IPs before trying again."
              : needsRefresh
                ? `${message} Close this dialog to check the association.`
                : message,
          );
          if (needsRefresh) {
            setRequiresNewTarget(true);
            await refreshAssociation();
          }
          return;
        }
        await refreshAssociation();
        onSuccess(result.message);
      } catch {
        setRequiresNewTarget(true);
        setError(
          "The result could not be confirmed. Close this dialog and check the load balancer and Floating IPs before trying again.",
        );
        void refreshAssociation();
      } finally {
        inFlight.current = false;
      }
    });
  };
  return (
    <MutationConfirmationDialog
      open
      onOpenChange={(open) => !open && close()}
      title="Disassociate Floating IP?"
      description={
        <>
          The load balancer will stop receiving traffic at{" "}
          <strong>{target.floatingIp.floating_ip_address}</strong>.
          {!release
            ? " The address will remain allocated to this project."
            : null}
        </>
      }
      confirmLabel={release ? "Disassociate and release" : "Disassociate"}
      confirmDisabled={requiresNewTarget}
      pending={pending}
      pendingLabel={release ? "Releasing" : "Disassociating"}
      variant="destructive"
      error={error}
      onConfirm={run}
    >
      <div className="flex items-start gap-3 rounded-md border p-3">
        <Checkbox
          id={releaseId}
          aria-describedby={`${releaseId}-description`}
          checked={release}
          disabled={pending || requiresNewTarget}
          onCheckedChange={(checked) => {
            if (inFlight.current || requiresNewTarget) return;
            setRelease(checked === true);
            setError("");
          }}
        />
        <div className="min-w-0 space-y-0.5">
          <Label htmlFor={releaseId}>Also release this Floating IP</Label>
          <p
            id={`${releaseId}-description`}
            className="text-sm text-muted-foreground"
          >
            Return the address to the external pool. It may be assigned to
            another project.
          </p>
        </div>
      </div>
    </MutationConfirmationDialog>
  );
}
