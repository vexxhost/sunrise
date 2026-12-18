import { Search } from "lucide-react";
import Form from "next/form";
import { ResourceDetailId } from "@/components/resources/ResourceDetailSections";
import { ResourceLink } from "@/components/resources/ResourceLink";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { cinderBackupStatuses } from "@/lib/openstack/cinder-backup-filter";
import { MAX_CINDER_RESOURCE_NAME } from "@/lib/openstack/cinder-resource-name";
import { cinderSnapshotStatuses } from "@/lib/openstack/cinder-snapshot-filter";
import { cinderVolumeStatuses } from "@/lib/openstack/cinder-volume-filter";
import { formatBackupStatus, formatSnapshotStatus, formatVolumeStatus } from "@/lib/openstack/storage-status";
import { volumeBackupsHref, volumeInventoryHref, volumeSnapshotsHref } from "@/lib/resource-detail-paths";

const inventories = {
  volume: {
    label: "Volume", statuses: cinderVolumeStatuses, formatStatus: formatVolumeStatus,
    href: () => volumeInventoryHref(),
  },
  snapshot: {
    label: "Snapshot", statuses: cinderSnapshotStatuses, formatStatus: formatSnapshotStatus,
    href: volumeSnapshotsHref,
  },
  backup: {
    label: "Backup", statuses: cinderBackupStatuses, formatStatus: formatBackupStatus,
    href: volumeBackupsHref,
  },
};

export function CinderInventorySearch({
  resource,
  name,
  status,
  sourceVolumeId,
}: {
  name: string | null;
  status: string | null;
} & (
  | { resource: "volume"; sourceVolumeId?: never }
  | { resource: "snapshot" | "backup"; sourceVolumeId?: string | null }
)) {
  const { label, statuses, formatStatus, href } = inventories[resource];
  return (
    <div className="mb-3 space-y-3 border-b pb-3">
      <Form
        key={JSON.stringify([name, status, sourceVolumeId])}
        action={href()}
        aria-label={`Search ${resource}s`}
        role="search"
        className="flex flex-wrap items-end gap-2"
      >
        {sourceVolumeId ? <input type="hidden" name="volume" value={sourceVolumeId} /> : null}
        <div className="grid w-full gap-1.5 sm:w-64">
          <Label htmlFor={`${resource}-name-filter`}>{label} name</Label>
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
          <ResourceLink href={href(sourceVolumeId)} className="inline-flex min-h-9 items-center px-2 text-sm">
            Clear search
          </ResourceLink>
        ) : null}
      </Form>
      {sourceVolumeId ? (
        <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 text-sm">
          <span className="font-medium">Source volume</span>
          <ResourceDetailId id={sourceVolumeId} label="Copy source volume ID" />
          <ResourceLink href={href(null, status, name)}>Clear source volume</ResourceLink>
        </div>
      ) : null}
    </div>
  );
}
