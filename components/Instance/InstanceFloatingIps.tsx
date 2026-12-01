"use client";

import { useState } from "react";
import { useQueries } from "@tanstack/react-query";
import { Link2, Unlink2 } from "lucide-react";
import { MutationAlert } from "@/components/mutations/MutationAlert";
import { AssociateFloatingIpDialog } from "@/components/Network/AssociateFloatingIpDialog";
import { DisassociateFloatingIpDialog } from "@/components/Network/DisassociateFloatingIpDialog";
import { ResourceLink } from "@/components/resources/ResourceLink";
import { Button } from "@/components/ui/button";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { normalizeMutationProjectId } from "@/lib/mutations";
import { detectIpVersion } from "@/lib/network-address";
import {
  allocateNovaFloatingIpAction,
  changeNovaFloatingIpAssociationAction,
  listNovaFloatingIpChoicesAction,
  listNovaPortFloatingIpsAction,
} from "@/lib/openstack/nova-floating-ip-actions";
import type { Port } from "@/types/openstack";

type InstancePort = Port & { network_name?: string };

function portLabel(port: InstancePort) {
  return [port.network_name, port.name || port.id.slice(0, 8)]
    .filter(Boolean)
    .join(" / ");
}

type Attachment = {
  floatingIpId: string;
  address: string;
  portId: string;
  fixedIpAddress: string;
  label: string;
};

export function InstanceFloatingIps({
  regionId,
  projectId,
  serverId,
  ports,
  externalNetworkIds,
  canModify,
  revisionPreconditions,
}: {
  regionId: string;
  projectId: string;
  serverId: string;
  ports: InstancePort[];
  externalNetworkIds: string[];
  canModify: boolean;
  revisionPreconditions: boolean;
}) {
  const [dialog, setDialog] = useState<"associate" | Attachment | null>(null);
  const [notice, setNotice] = useState("");
  const eligiblePorts = ports.filter(
    (port) =>
      port.device_id.toLowerCase() === serverId.toLowerCase() &&
      port.device_owner.startsWith("compute:") &&
      normalizeMutationProjectId(port.project_id ?? port.tenant_id) ===
        normalizeMutationProjectId(projectId),
  );
  const attachedQueries = useQueries({
    queries: eligiblePorts.map(({ id }) => ({
      queryKey: [regionId, projectId, "instance-port-floating-ips", id],
      queryFn: () => listNovaPortFloatingIpsAction(regionId, projectId, id),
      retry: false,
    })),
  });
  const portChoices: {
    portId: string;
    fixedIpAddress: string;
    label: string;
  }[] = [];
  const rows = eligiblePorts.flatMap((port, index) => {
    const matched = attachedQueries[index];
    if (!matched.isSuccess) return [];
    const bindings = matched.data.filter(
      (address) => address.port_id === port.id,
    );
    if (!externalNetworkIds.includes(port.network_id)) {
      for (const { ip_address } of port.fixed_ips) {
        if (
          detectIpVersion(ip_address) === 4 &&
          !bindings.some(
            (address) =>
              !address.fixed_ip_address ||
              address.fixed_ip_address === ip_address,
          )
        ) {
          portChoices.push({
            portId: port.id,
            fixedIpAddress: ip_address,
            label: `${portLabel(port)} (${ip_address})`,
          });
        }
      }
    }
    return bindings.map((address) => ({
      floatingIpId: address.id,
      address: address.floating_ip_address,
      portId: port.id,
      fixedIpAddress: address.fixed_ip_address ?? "",
      label: portLabel(port),
      canDetach:
        port.fixed_ips.some(
          ({ ip_address }) =>
            ip_address === address.fixed_ip_address &&
            detectIpVersion(ip_address) === 4,
        ) && detectIpVersion(address.floating_ip_address) === 4,
    }));
  });
  const loading = attachedQueries.some((query) => query.isPending);
  const failed = attachedQueries.some((query) => query.isError);
  const scope = { projectId, regionId };
  const onSuccess = (message: string) => {
    setNotice(message);
    setDialog(null);
  };

  return (
    <section className="space-y-3" aria-label="Floating IPs">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-sm font-semibold">Floating IPs</h2>
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={!canModify || !portChoices.length}
          onClick={() => {
            setNotice("");
            setDialog("associate");
          }}
        >
          <Link2 className="size-4" /> Associate Floating IP
        </Button>
      </div>
      {failed ? (
        <MutationAlert variant="warning">
          Some port associations could not be loaded.
        </MutationAlert>
      ) : null}
      {!revisionPreconditions ? (
        <p className="text-sm text-muted-foreground">
          Existing addresses are read-only because Neutron revision matching
          could not be verified.
        </p>
      ) : null}
      <div className="rounded-md border">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Floating IP</TableHead>
              <TableHead>Port</TableHead>
              <TableHead>Fixed IP</TableHead>
              <TableHead className="text-right">Actions</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.map(({ canDetach, ...row }) => (
              <TableRow key={row.floatingIpId}>
                <TableCell>
                  <ResourceLink
                    href={`/networking/floating-ips/${row.floatingIpId}`}
                  >
                    {row.address}
                  </ResourceLink>
                </TableCell>
                <TableCell>
                  <ResourceLink href={`/networking/ports/${row.portId}`}>
                    {row.label}
                  </ResourceLink>
                </TableCell>
                <TableCell className="font-mono">
                  {row.fixedIpAddress || "-"}
                </TableCell>
                <TableCell className="text-right">
                  {revisionPreconditions && canDetach ? (
                    <Button
                      type="button"
                      variant="ghost"
                      tone="danger"
                      size="icon-sm"
                      disabled={!canModify}
                      aria-label={`Disassociate ${row.address} from ${row.label} (${row.fixedIpAddress})`}
                      title="Disassociate Floating IP"
                      onClick={() => {
                        setNotice("");
                        setDialog(row);
                      }}
                    >
                      <Unlink2 className="size-4" />
                    </Button>
                  ) : null}
                </TableCell>
              </TableRow>
            ))}
            {!rows.length ? (
              <TableRow>
                <TableCell colSpan={4} className="text-muted-foreground">
                  {loading
                    ? "Loading Floating IPs..."
                    : failed
                      ? "Floating IPs unavailable."
                      : "No Floating IPs associated."}
                </TableCell>
              </TableRow>
            ) : null}
          </TableBody>
        </Table>
      </div>
      {notice ? (
        <MutationAlert variant="success">{notice}</MutationAlert>
      ) : null}
      {dialog === "associate" ? (
        <AssociateFloatingIpDialog
          projectId={projectId}
          regionId={regionId}
          portChoices={canModify ? portChoices : []}
          existing={
            revisionPreconditions
              ? {
                  list: () =>
                    listNovaFloatingIpChoicesAction(regionId, projectId),
                  associate: (floatingIpId, target) =>
                    changeNovaFloatingIpAssociationAction(scope, serverId, {
                      action: "associate",
                      floatingIpId,
                      ...target,
                    }),
                }
              : undefined
          }
          onAllocate={(pool, target) =>
            allocateNovaFloatingIpAction(scope, serverId, {
              ...pool,
              ...target,
            })
          }
          onClose={() => setDialog(null)}
          onSuccess={onSuccess}
        />
      ) : dialog ? (
        <DisassociateFloatingIpDialog
          projectId={projectId}
          regionId={regionId}
          address={dialog.address}
          attachment={
            <strong>
              {dialog.label} ({dialog.fixedIpAddress})
            </strong>
          }
          onChange={(release) =>
            changeNovaFloatingIpAssociationAction(scope, serverId, {
              ...(release
                ? { action: "release", floatingIpAddress: dialog.address }
                : { action: "disassociate" }),
              floatingIpId: dialog.floatingIpId,
              portId: dialog.portId,
              fixedIpAddress: dialog.fixedIpAddress,
            })
          }
          onClose={() => setDialog(null)}
          onSuccess={onSuccess}
        />
      ) : null}
    </section>
  );
}
