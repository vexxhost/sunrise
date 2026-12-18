import { Search } from "lucide-react";
import Form from "next/form";
import { ResourceLink } from "@/components/resources/ResourceLink";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { MAX_CINDER_RESOURCE_NAME } from "@/lib/openstack/cinder-resource-name";
import { cinderSnapshotStatuses } from "@/lib/openstack/cinder-snapshot-filter";
import { cinderVolumeStatuses } from "@/lib/openstack/cinder-volume-filter";
import { formatSnapshotStatus, formatVolumeStatus } from "@/lib/openstack/storage-status";
import { volumeInventoryHref, volumeSnapshotsHref } from "@/lib/resource-detail-paths";

export function CinderInventorySearch({
  resource,
  name,
  status,
  sourceVolumeId,
}: {
  resource: "volume" | "snapshot";
  name: string | null;
  status: string | null;
  sourceVolumeId?: string | null;
}) {
  const snapshot = resource === "snapshot";
  const path = snapshot ? volumeSnapshotsHref() : volumeInventoryHref();
  const clear = snapshot ? volumeSnapshotsHref(sourceVolumeId) : path;
  const statuses = snapshot ? cinderSnapshotStatuses : cinderVolumeStatuses;
  const formatStatus = snapshot ? formatSnapshotStatus : formatVolumeStatus;
  return (
    <Form
      key={JSON.stringify([name, status])}
      action={path}
      aria-label={`Search ${resource}s`}
      role="search"
      className="flex flex-wrap items-end gap-2"
    >
      {sourceVolumeId ? <input type="hidden" name="volume" value={sourceVolumeId} /> : null}
      <div className="grid w-full gap-1.5 sm:w-64">
        <Label htmlFor={`${resource}-name-filter`}>{snapshot ? "Snapshot" : "Volume"} name</Label>
        <Input
          type="search"
          id={`${resource}-name-filter`}
          name="name"
          defaultValue={name ?? ""}
          placeholder="Exact name"
          maxLength={MAX_CINDER_RESOURCE_NAME}
          autoComplete="off"
          spellCheck={false}
        />
      </div>
      <div className="grid w-40 max-w-full gap-1.5">
        <Label htmlFor={`${resource}-status-filter`}>Status</Label>
        <Select name="status" defaultValue={status ?? "all"}>
          <SelectTrigger id={`${resource}-status-filter`} className="h-9 w-full">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All statuses</SelectItem>
            {statuses.map((value) => (
              <SelectItem key={value} value={value}>{formatStatus(value)}</SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
      <Button type="submit" variant="outline"><Search aria-hidden /> Search</Button>
      {name || status ? (
        <ResourceLink href={clear} className="inline-flex min-h-9 items-center px-2 text-sm">
          Clear search
        </ResourceLink>
      ) : null}
    </Form>
  );
}
