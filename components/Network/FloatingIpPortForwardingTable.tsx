"use client";

import type { ColumnDef } from "@tanstack/react-table";
import { ArrowRightLeft, ChevronDown, Trash2 } from "lucide-react";

import type { CompactTableLayout } from "@/components/DataTable/CompactTable";
import { RelatedResourcesTable } from "@/components/DataTable/RelatedResourcesTable";
import { ResourceNameCell } from "@/components/DataTable/ResourceNameCell";
import { EditActionButton } from "@/components/resources/EditActionButton";
import { Button } from "@/components/ui/button";
import { resourceDetailHref } from "@/lib/resource-detail-paths";
import type { FloatingIpPortForwarding } from "@/types/openstack";
import type { NeutronPortReference } from "@/lib/openstack/neutron-port-references";
import { NetworkAddressText } from "./NetworkAddressText";

export function forwardingEndpoint(address: string, ports: string) {
  const host = address.includes(":") ? `[${address}]` : address;
  return ports === "Not reported"
    ? `${host} (port not reported)`
    : `${host}:${ports.replace(/^(\d+):(\d+)$/, "$1-$2")}`;
}

export type ForwardingRow = {
  id: string;
  rule: FloatingIpPortForwarding;
  publicEndpoint: string;
  internalEndpoint: string;
  targetPort?: NeutronPortReference;
  editBlocked?: string;
  open?: (
    kind: "edit" | "delete",
    rule: FloatingIpPortForwarding,
    trigger: HTMLButtonElement,
  ) => void;
};

const ruleLayout: CompactTableLayout<ForwardingRow> = {
  breakpoint: "wide",
  primary: { id: "public", label: "Public endpoint" },
  secondary: {
    id: "internal",
    label: "Internal endpoint",
    widthClassName: "w-[44%]",
  },
  getRowLabel: ({ rule, publicEndpoint }) =>
    `${rule.protocol.toUpperCase()} ${publicEndpoint}`,
  fullWidthDetails: ["port", "description", "actions"],
};

function ForwardingDescription({ value }: { value?: string }) {
  const description = value || "No description";
  return (
    <div className="max-w-72 text-sm text-muted-foreground wrap-anywhere in-data-[layout=compact]:max-w-none">
      {description.length <= 100 ? (
        <p>{description}</p>
      ) : (
        <>
          <p className="hidden in-data-[layout=compact]:block">{description}</p>
          <details className="group in-data-[layout=compact]:hidden">
            <summary className="flex cursor-pointer list-none items-start gap-1">
              <span className="line-clamp-2 min-w-0 group-open:line-clamp-none">
                {description}
              </span>
              <ChevronDown
                className="mt-0.5 size-3.5 shrink-0 group-open:rotate-180"
                aria-hidden="true"
              />
            </summary>
          </details>
        </>
      )}
    </div>
  );
}

const ruleColumns: ColumnDef<ForwardingRow>[] = [
  {
    id: "public",
    header: "Public endpoint",
    cell: ({ row }) => (
      <div className="space-y-0.5">
        <p className="text-xs font-medium uppercase wrap-anywhere">
          {row.original.rule.protocol}
        </p>
        <NetworkAddressText value={row.original.publicEndpoint} />
      </div>
    ),
  },
  {
    id: "internal",
    header: "Internal endpoint",
    cell: ({ row }) => (
      <NetworkAddressText value={row.original.internalEndpoint} />
    ),
  },
  {
    id: "port",
    header: "Internal port",
    cell: ({ row }) => {
      const { targetPort, rule } = row.original;
      return targetPort ? (
        <ResourceNameCell
          href={resourceDetailHref("port", targetPort.id)}
          value={targetPort.name?.trim() || targetPort.id}
        />
      ) : (
        <code className="text-xs text-muted-foreground wrap-anywhere">
          {rule.internal_port_id}
        </code>
      );
    },
  },
  {
    id: "description",
    header: "Description",
    cell: ({ row }) => (
      <ForwardingDescription value={row.original.rule.description} />
    ),
  },
  {
    id: "actions",
    header: "Actions",
    cell: ({ row }) => {
      const { rule, editBlocked, open } = row.original;
      if (!open)
        return <span className="text-xs text-muted-foreground">Read-only</span>;
      const label = ruleLayout.getRowLabel(row.original);
      return (
        <div className="space-y-1">
          <div className="flex items-center gap-1">
            {!editBlocked && (
              <EditActionButton
                compact
                label="Edit forwarding rule"
                aria-label={`Edit forwarding rule ${label}`}
                onClick={(event) => open("edit", rule, event.currentTarget)}
              />
            )}
            <Button
              size="icon-sm"
              variant="ghost"
              tone="danger"
              title="Delete forwarding rule"
              aria-label={`Delete forwarding rule ${label}`}
              onClick={(event) => open("delete", rule, event.currentTarget)}
            >
              <Trash2 className="size-4" aria-hidden="true" />
            </Button>
          </div>
          {editBlocked && (
            <p className="max-w-44 text-xs text-muted-foreground in-data-[layout=compact]:max-w-none">
              {editBlocked}
            </p>
          )}
        </div>
      );
    },
  },
];

export function FloatingIpPortForwardingTable({
  rows,
}: {
  rows: ForwardingRow[];
}) {
  return (
    <RelatedResourcesTable
      columns={ruleColumns}
      data={rows}
      layout={ruleLayout}
      emptyIcon={ArrowRightLeft}
      emptyMessage="No port forwarding rules are configured."
      resourceName="port forwarding rule"
    />
  );
}
