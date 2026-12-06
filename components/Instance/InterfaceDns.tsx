"use client";

import { useId, useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { RefreshCw } from "lucide-react";
import { DesignateStatus } from "@/components/Dns/DesignateStatus";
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
import { listDesignateAddressMatchesAction } from "@/lib/openstack/designate-address-match-actions";
import {
  designateAddressMatchKey,
  MAX_DESIGNATE_ADDRESS_MATCHES,
  type DesignateAddressMatch,
} from "@/lib/openstack/designate-address-matches";
import type { DesignateScope } from "@/lib/openstack/designate-server";
import { getInterfaceDnsRows } from "@/lib/openstack/nova-interface-dns";
import {
  resourceDetailHref,
  zoneRecordsetsHref,
} from "@/lib/resource-detail-paths";
import type { Port } from "@/types/openstack";

const wrappingCell = "whitespace-normal align-top [overflow-wrap:anywhere]";

type AddressMatches = Awaited<
  ReturnType<typeof listDesignateAddressMatchesAction>
>;

function DesignateAddressMatches({
  pair,
  available,
  matches,
  pending,
  failed,
}: {
  pair: DesignateAddressMatch | undefined;
  available: boolean;
  matches: AddressMatches | undefined;
  pending: boolean;
  failed: boolean;
}) {
  if (!pair) return <span className="text-muted-foreground">Not checked</span>;
  const result = matches?.[designateAddressMatchKey(pair)];
  if (!available || failed || result === null)
    return <span className="text-muted-foreground">Lookup unavailable</span>;
  if (pending)
    return <span className="text-muted-foreground">Checking...</span>;
  if (!result)
    return <span className="text-muted-foreground">Not checked</span>;
  if (!result.recordsets.length)
    return (
      <span className="text-muted-foreground">No match in this project</span>
    );

  const type = pair.address.includes(":") ? "AAAA" : "A";
  return (
    <ul className="space-y-1">
      {result.recordsets.map(({ id, zoneId, zoneName, status }) => (
        <li key={id} className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
          <ResourceLink href={zoneRecordsetsHref(zoneId, id)}>
            {type} in {zoneName}
          </ResourceLink>
          <DesignateStatus status={status} />
        </li>
      ))}
      {result.more ? (
        <li>
          <ResourceLink
            href={`/dns/recordsets?${new URLSearchParams({ name: pair.name, address: pair.address, type })}`}
          >
            View all matches
          </ResourceLink>
        </li>
      ) : null}
    </ul>
  );
}

export function InterfaceDns({
  designateAvailable,
  ports,
  scope,
  serverId,
}: {
  designateAvailable: boolean;
  ports: Port[];
  scope: DesignateScope;
  serverId: string;
}) {
  const headingId = useId();
  const { projectId, regionId } = scope;
  const rows = useMemo(
    () => getInterfaceDnsRows(ports, serverId, projectId),
    [ports, serverId, projectId],
  );
  const inputs = useMemo(() => {
    const pairs = new Map<string, DesignateAddressMatch>();
    for (const { names } of rows) {
      for (const { lookup } of names) {
        if (lookup) pairs.set(designateAddressMatchKey(lookup), lookup);
      }
    }
    return [...pairs.keys()]
      .sort()
      .slice(0, MAX_DESIGNATE_ADDRESS_MATCHES)
      .map((key) => pairs.get(key)!);
  }, [rows]);
  const enabled = designateAvailable && inputs.length > 0;
  const matches = useQuery({
    queryKey: [regionId, projectId, "interface-dns", serverId, inputs],
    queryFn: () => listDesignateAddressMatchesAction(scope, inputs),
    enabled,
    staleTime: 30_000,
    retry: false,
    refetchOnWindowFocus: false,
  });

  return (
    <section aria-labelledby={headingId} className="min-w-0 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 id={headingId} className="text-sm font-semibold">
          Interface DNS
        </h2>
        {enabled ? (
          <Button
            type="button"
            variant="outline"
            loading={matches.isFetching}
            onClick={() => void matches.refetch()}
          >
            <RefreshCw className="size-4" />
            Refresh DNS
          </Button>
        ) : null}
      </div>
      {!rows.length ? (
        <p className="text-sm text-muted-foreground">
          No fixed IP addresses on project interfaces.
        </p>
      ) : (
        <div className="min-w-0 rounded-md border">
          <Table className="table-fixed">
            <TableHeader>
              <TableRow>
                <TableHead scope="col" className="w-[30%] whitespace-normal">
                  Interface / fixed IP
                </TableHead>
                <TableHead scope="col" className="w-[35%] whitespace-normal">
                  Neutron DNS name
                </TableHead>
                <TableHead scope="col" className="whitespace-normal">
                  Matching Designate recordsets
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.flatMap((row) =>
                (row.names.length ? row.names : [null]).map((name) => (
                  <TableRow key={`${row.id}/${name?.label ?? ""}`}>
                    <TableCell className={wrappingCell}>
                      <ResourceLink
                        href={resourceDetailHref("port", row.portId)}
                        title={row.portId}
                      >
                        {row.portLabel}
                      </ResourceLink>
                      <div className="font-mono text-muted-foreground">
                        {row.address}
                      </div>
                    </TableCell>
                    <TableCell className={wrappingCell}>
                      {name ? (
                        <span className="font-mono">{name.label}</span>
                      ) : (
                        <span className="text-muted-foreground">
                          {row.assignmentAvailable
                            ? "Not assigned"
                            : "Assignment unavailable"}
                        </span>
                      )}
                    </TableCell>
                    <TableCell className={wrappingCell}>
                      <DesignateAddressMatches
                        pair={name?.lookup}
                        available={designateAvailable}
                        matches={matches.data}
                        pending={enabled && matches.isPending}
                        failed={matches.isError}
                      />
                    </TableCell>
                  </TableRow>
                )),
              )}
            </TableBody>
          </Table>
        </div>
      )}
    </section>
  );
}
