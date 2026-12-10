"use client";

import { useId, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import type { ColumnDef } from "@tanstack/react-table";
import { ChevronDown, ChevronUp, Link2, RefreshCw } from "lucide-react";
import { DataTable } from "@/components/DataTable";
import { MutationAlert } from "@/components/mutations/MutationAlert";
import { ResourceLink } from "@/components/resources/ResourceLink";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { qosPolicyUsageQueryOptions } from "@/hooks/queries/useNetworks";
import type { NetworkSharingScope } from "@/lib/openstack/neutron-network-sharing";
import type { QosPolicyBinding } from "@/lib/openstack/neutron-qos-usage-actions";
import { resourceDetailHref } from "@/lib/resource-detail-paths";

const bindingLabels = {
  network: "Assigned",
  direct: "Direct",
  inherited: "Inherited",
};
const resourceTypes = {
  network: "Network",
  port: "Port",
  "floating-ip": "Floating IP",
  router: "Router gateway",
};

const columns: ColumnDef<QosPolicyBinding>[] = [
  {
    id: "resource",
    header: "Resource",
    accessorFn: (row) => row.name || row.id,
    cell: ({ row: { original } }) => {
      const name = original.name || original.id;
      return (
        <ResourceLink
          href={resourceDetailHref(original.kind, original.id)}
          className="block max-w-32 truncate sm:max-w-[24rem]"
          title={name}
          prefetch={false}
        >
          {name}
        </ResourceLink>
      );
    },
    meta: { fieldType: "string", visible: true },
  },
  {
    id: "type",
    header: "Type",
    accessorFn: ({ kind }) => resourceTypes[kind],
    cell: ({ row: { original } }) => (
      <span className="block whitespace-normal" title={original.kind === "router" ? "Primary router gateway" : undefined}>
        {resourceTypes[original.kind]}
      </span>
    ),
    meta: { fieldType: "string", visible: true },
  },
  {
    id: "binding",
    header: "Binding",
    accessorFn: ({ binding }) => bindingLabels[binding],
    meta: { fieldType: "string", visible: true },
  },
];

export function QosPolicyUsage({ scope, policyId }: { scope: NetworkSharingScope; policyId: string }) {
  const field = useId();
  const [open, setOpen] = useState(false);
  const usage = useQuery({ ...qosPolicyUsageQueryOptions(scope, policyId), enabled: open });
  const data = usage.data;
  const sections = data ? [
    { noun: "network", label: "Network", result: data.networks },
    { noun: "port", label: "Port", result: data.ports },
    { noun: "floating IP", label: "Floating IP", result: data.floatingIps },
    { noun: "router gateway", label: "Router gateway", result: data.gateways },
  ] : [];
  const incomplete = sections.some(({ result }) => result && result.status !== "available");
  const rows = sections.flatMap(({ result }) => result?.bindings ?? []);
  const showTable = data && !usage.isError && (rows.length > 0 || !incomplete);

  return (
    <section aria-labelledby={`${field}-heading`} className="space-y-3">
      <header className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <h2 id={`${field}-heading`} className="text-sm font-semibold">Policy usage</h2>
          <Badge variant="outline">Current project</Badge>
        </div>
        <div className="flex items-center gap-2">
          {open && !showTable && !usage.isPending ? (
            <Button
              type="button" variant="outline" size="icon-sm"
              aria-label="Refresh usage" title="Refresh usage"
              loading={usage.isFetching} onClick={() => void usage.refetch()}
            >
              <RefreshCw />
            </Button>
          ) : null}
          <Button
            type="button" size="sm" variant="outline"
            aria-expanded={open} aria-controls={`${field}-usage`}
            onClick={() => setOpen((current) => !current)}
          >
            {open ? <ChevronUp /> : <ChevronDown />} {open ? "Hide usage" : "Show usage"}
          </Button>
        </div>
      </header>
      <div id={`${field}-usage`} hidden={!open} className="space-y-3">
        {open && usage.isPending ? (
          <p role="status" className="rounded-md border px-3 py-2.5 text-sm text-muted-foreground">Loading QoS bindings...</p>
        ) : null}
        {open && usage.isError ? <MutationAlert>Could not load QoS usage for the current project.</MutationAlert> : null}
        {open && data ? (
          <>
            {sections.map(({ noun, label, result }) => result && result.status !== "available" ? (
              <MutationAlert key={noun} variant="warning">
                {result.status === "incomplete" ? `Neutron did not report all ${noun} bindings.` : `${label} bindings could not be loaded.`}
              </MutationAlert>
            ) : null)}
            {!data.supportsInheritance ? (
              <MutationAlert variant="info">Inherited port bindings are not available in this region.</MutationAlert>
            ) : null}
            {data.floatingIps && !data.supportsFloatingIpInheritance ? (
              <MutationAlert variant="info">Inherited floating IP bindings are not available in this region.</MutationAlert>
            ) : null}
            {showTable ? (
              <DataTable
                columns={columns} data={rows} emptyIcon={Link2} resourceName="QoS binding"
                isRefetching={usage.isFetching} refetch={() => void usage.refetch()}
              />
            ) : null}
          </>
        ) : null}
      </div>
    </section>
  );
}
