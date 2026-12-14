"use client";

import type { Snapshot } from "@/types/openstack";
import { CinderDeleteDialog } from "./CinderDeleteDialog";

interface SnapshotDeleteDialogProps {
  onComplete: () => Promise<void> | void;
  onCloseAutoFocus: (event: Event, deletionAccepted: boolean) => void;
  onDeleteSuccess?: () => Promise<void> | void;
  onOpenChange: (open: boolean) => void;
  projectId?: string;
  regionId?: string;
  snapshots: Snapshot[];
}

export function SnapshotDeleteDialog({ snapshots, ...props }: SnapshotDeleteDialogProps) {
  return (
    <CinderDeleteDialog
      {...props}
      kind="snapshot"
      resources={snapshots.map(({ id, name, volume_id }) => ({ id, name, sourceId: volume_id }))}
    />
  );
}
