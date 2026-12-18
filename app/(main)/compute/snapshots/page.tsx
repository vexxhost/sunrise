import { Search } from "lucide-react";
import Form from "next/form";
import { DataTableHeader } from "@/components/DataTable/Header";
import { ResourceDetailId } from "@/components/resources/ResourceDetailSections";
import { ResourceLink } from "@/components/resources/ResourceLink";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { SnapshotActions } from "@/components/Volume/SnapshotActions";
import { isCreateActionRequested } from "@/lib/create-actions";
import { MAX_CINDER_RESOURCE_NAME } from "@/lib/openstack/cinder-resource-name";
import { cinderSnapshotFilters, cinderSnapshotStatuses } from "@/lib/openstack/cinder-snapshot-filter";
import { formatSnapshotStatus } from "@/lib/openstack/storage-status";
import { volumeSnapshotsHref } from "@/lib/resource-detail-paths";
import { getSession } from "@/lib/session";
import { SnapshotsClient } from "./SnapshotsClient";

export default async function Page({
  searchParams,
}: {
  searchParams: Promise<{
    create?: string | string[];
    volume?: string | string[];
    name?: string | string[];
    status?: string | string[];
  }>;
}) {
  const { projectId, regionId } = await getSession();
  const { create, volume, name, status } = await searchParams;
  const createRequested = isCreateActionRequested(create, "snapshot");
  const parsed = cinderSnapshotFilters.safeParse({
    volumeId: volume,
    name,
    status: status === "all" ? null : status,
  });
  if (!parsed.success) {
    const invalid = parsed.error.issues[0]?.path[0];
    return (
      <>
        <DataTableHeader resourceName="snapshot" actions={null} />
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2 border-b pb-3 text-sm">
          <p role="alert">{invalid === "volumeId" ? "Invalid source volume ID."
            : invalid === "name" ? "Invalid snapshot name." : "Invalid snapshot status."}</p>
          <ResourceLink href={volumeSnapshotsHref()}>Clear filters</ResourceLink>
        </div>
      </>
    );
  }

  const filters = parsed.data;
  return (
    <>
      <DataTableHeader
        resourceName="snapshot"
        actions={(
          <SnapshotActions
            key={createRequested ? "create" : "idle"}
            regionId={regionId}
            projectId={projectId}
            initiallyOpen={createRequested}
          />
        )}
      />
      <div className="mb-3 space-y-3 border-b pb-3">
        <Form
          key={JSON.stringify([filters.name, filters.status])}
          action={volumeSnapshotsHref()}
          aria-label="Search snapshots"
          role="search"
          className="flex flex-wrap items-end gap-2"
        >
          {filters.volumeId ? <input type="hidden" name="volume" value={filters.volumeId} /> : null}
          <div className="grid w-full gap-1.5 sm:w-64">
            <Label htmlFor="snapshot-name-filter">Snapshot name</Label>
            <Input
              type="search"
              id="snapshot-name-filter"
              name="name"
              defaultValue={filters.name ?? ""}
              placeholder="Exact name"
              maxLength={MAX_CINDER_RESOURCE_NAME}
              autoComplete="off"
              spellCheck={false}
            />
          </div>
          <div className="grid w-40 max-w-full gap-1.5">
            <Label htmlFor="snapshot-status-filter">Status</Label>
            <Select name="status" defaultValue={filters.status ?? "all"}>
              <SelectTrigger id="snapshot-status-filter" className="h-9 w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All statuses</SelectItem>
                {cinderSnapshotStatuses.map((value) => (
                  <SelectItem key={value} value={value}>{formatSnapshotStatus(value)}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <Button type="submit" variant="outline"><Search aria-hidden /> Search</Button>
          {filters.name || filters.status ? (
            <ResourceLink
              href={volumeSnapshotsHref(filters.volumeId)}
              className="inline-flex min-h-9 items-center px-2 text-sm"
            >
              Clear search
            </ResourceLink>
          ) : null}
        </Form>
        {filters.volumeId ? (
          <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 text-sm">
            <span className="font-medium">Source volume</span>
            <ResourceDetailId id={filters.volumeId} label="Copy source volume ID" />
            <ResourceLink href={volumeSnapshotsHref(null, filters.status, filters.name)}>
              Clear source volume
            </ResourceLink>
          </div>
        ) : null}
      </div>
      <SnapshotsClient
        key={JSON.stringify([regionId, projectId, filters])}
        regionId={regionId}
        projectId={projectId}
        filters={filters}
      />
    </>
  );
}
