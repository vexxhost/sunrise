"use client";

import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { ChevronLeft, ChevronRight, RefreshCw } from "lucide-react";

import { useCloudContext } from "@/components/cloud/CloudContext";
import { ImageSharingStatusBadge } from "@/components/Image/ImageSharingStatusBadge";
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
import { listGlanceIncomingSharesPage } from "@/lib/openstack/glance-image-sharing-actions";
import { glanceIncomingSharesKey } from "@/lib/openstack/glance-image-sharing";

export function IncomingSharesTable({
  projectId,
  regionId,
}: {
  projectId: string;
  regionId: string;
}) {
  const { projects } = useCloudContext();
  const [markers, setMarkers] = useState<(string | null)[]>([null]);
  const marker = markers.at(-1) ?? null;
  const query = useQuery({
    queryKey: [...glanceIncomingSharesKey(regionId, projectId), marker],
    queryFn: () => listGlanceIncomingSharesPage({ projectId, regionId }, marker),
    retry: false,
    staleTime: 0,
  });
  const next = query.data?.nextMarker;
  const repeatedMarker = Boolean(next && markers.includes(next));
  const projectsById = new Map(
    projects.map(({ id, name }) => [normalizeMutationProjectId(id), name]),
  );
  const shares = query.isError ? [] : (query.data?.shares ?? []);
  const empty = query.isPending
    ? "Loading incoming shares."
    : query.isError
      ? "Could not load incoming shares."
      : next || markers.length > 1
        ? "No incoming shares on this page."
        : "No images shared with this project.";

  return (
    <div className="space-y-2">
      <nav aria-label="Incoming shares pages" className="flex flex-wrap items-center justify-end gap-2">
        <Button
          type="button"
          variant="ghost"
          disabled={markers.length === 1 || query.isFetching}
          onClick={() => setMarkers((pages) => pages.slice(0, -1))}
        >
          <ChevronLeft /> Previous
        </Button>
        <span aria-current="page" className="min-w-8 text-center text-sm tabular-nums">
          {markers.length}
        </span>
        <Button
          type="button"
          variant="ghost"
          disabled={!next || repeatedMarker || query.isError || query.isFetching}
          onClick={() => next && setMarkers((pages) => pages.includes(next) ? pages : [...pages, next])}
        >
          Next <ChevronRight />
        </Button>
        <Button
          type="button"
          variant="outline"
          loading={query.isFetching && !query.isPending}
          disabled={query.isPending}
          onClick={() => void query.refetch()}
        >
          <RefreshCw /> Refresh
        </Button>
      </nav>
      <div className="rounded-md border">
        <Table aria-label="Incoming image shares" className="table-fixed">
          <TableHeader>
            <TableRow>
              <TableHead scope="col">Image</TableHead>
              <TableHead scope="col" className="w-[36%] sm:w-1/3">From project</TableHead>
              <TableHead scope="col" className="w-24 sm:w-32">Status</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {shares.map(({ id, name, ownerProjectId, status }) => (
              <TableRow key={id}>
                <TableCell className="whitespace-normal [overflow-wrap:anywhere]">
                  <ResourceLink href={`/compute/images/${id}`} prefetch={false}>
                    {name?.trim() || id}
                  </ResourceLink>
                </TableCell>
                <TableCell className="whitespace-normal [overflow-wrap:anywhere]" title={ownerProjectId}>
                  {projectsById.get(normalizeMutationProjectId(ownerProjectId)) || ownerProjectId}
                </TableCell>
                <TableCell><ImageSharingStatusBadge status={status} /></TableCell>
              </TableRow>
            ))}
            {!shares.length ? (
              <TableRow>
                <TableCell colSpan={3} className="py-8 text-center whitespace-normal text-muted-foreground">
                  <span role={query.isError ? "alert" : "status"}>{empty}</span>
                </TableCell>
              </TableRow>
            ) : null}
          </TableBody>
        </Table>
      </div>
      {repeatedMarker ? (
        <p role="alert" className="text-sm text-destructive">Glance returned a repeated page. Return to the first page and refresh.</p>
      ) : null}
    </div>
  );
}
