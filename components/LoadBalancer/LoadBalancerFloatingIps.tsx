"use client";

import { useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link2, Unlink2 } from "lucide-react";

import { DetailField } from "@/components/Instance/DetailFields";
import { AssociateFloatingIpDialog } from "@/components/Network/AssociateFloatingIpDialog";
import { MutationAlert } from "@/components/mutations/MutationAlert";
import { DisassociateFloatingIpDialog } from "@/components/Network/DisassociateFloatingIpDialog";
import { ResourceLink } from "@/components/resources/ResourceLink";
import { Button } from "@/components/ui/button";
import { loadBalancerFloatingIpsQueryOptions } from "@/hooks/queries/useLoadBalancers";
import { useDialogFocusReturn } from "@/hooks/useDialogFocusReturn";
import { detectIpVersion } from "@/lib/network-address";
import { neutronAttachmentHref } from "@/lib/openstack/neutron-attachment-navigation";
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
  designateAvailable,
  loadBalancer,
  neutronAvailable,
  revisionPreconditions,
  regionId,
  projectId,
}: {
  designateAvailable: boolean;
  loadBalancer: OctaviaLoadBalancer;
  neutronAvailable: boolean;
  revisionPreconditions: boolean;
  regionId: string;
  projectId: string;
}) {
  const { id, vip_port_id: vipPortId, vip_address: vipAddress } = loadBalancer;
  const [target, setTarget] = useState<Target | null>(null);
  const [notice, setNotice] = useState("");
  const group = useRef<HTMLDivElement>(null);
  const associate = useRef<HTMLButtonElement>(null);
  const { triggerRef, onCloseAutoFocus } = useDialogFocusReturn(() =>
    associate.current && !associate.current.disabled
      ? associate.current
      : group.current,
  );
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
  const open = (intent: FloatingIpIntent, trigger: HTMLButtonElement) => {
    if (!vipPortId || !vipAddress) return;
    triggerRef.current = trigger;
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
      <div
        ref={group}
        tabIndex={-1}
        role="group"
        aria-label="Floating IPs"
        className="flex flex-wrap items-center gap-x-3 gap-y-2"
      >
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
                  href={neutronAttachmentHref("floating-ip", floatingIp.id, { projectId, regionId })}
                  prefetch={false}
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
                    onClick={(event) =>
                      open(
                        { action: "disassociate", floatingIp },
                        event.currentTarget,
                      )
                    }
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
            ref={associate}
            type="button"
            variant="outline"
            size="sm"
            className="h-auto min-h-8 max-w-full whitespace-normal"
            disabled={!canChangeOctaviaListeners(loadBalancer)}
            onClick={(event) =>
              open({ action: "associate" }, event.currentTarget)
            }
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
          fixedTarget={{
            portId: target.vipPortId,
            fixedIpAddress: target.vipAddress,
          }}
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
          onCloseAutoFocus={onCloseAutoFocus}
          onSuccess={(message) => {
            setNotice(message);
            setTarget(null);
          }}
        />
      ) : target ? (
        <DisassociateFloatingIpDialog
          projectId={target.projectId}
          regionId={target.regionId}
          address={target.floatingIp.floating_ip_address}
          releasePtr={
            designateAvailable &&
            detectIpVersion(target.floatingIp.floating_ip_address) === 4
              ? { floatingIpId: target.floatingIp.id }
              : undefined
          }
          attachment="the load balancer"
          onChange={(release) =>
            changeOctaviaFloatingIpAssociationAction(
              { projectId: target.projectId, regionId: target.regionId },
              target.loadBalancerId,
              {
                ...(release
                  ? {
                      action: "release",
                      floatingIpAddress: target.floatingIp.floating_ip_address,
                    }
                  : { action: "disassociate" }),
                floatingIpId: target.floatingIp.id,
                vipAddress: target.vipAddress,
                vipPortId: target.vipPortId,
              },
            )
          }
          onClose={() => setTarget(null)}
          onCloseAutoFocus={onCloseAutoFocus}
          onSuccess={(message) => {
            triggerRef.current = null;
            setNotice(message);
            setTarget(null);
          }}
        />
      ) : null}
    </DetailField>
  );
}
