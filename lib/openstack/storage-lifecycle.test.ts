import { describe, expect, it } from "vitest";

import {
  canAttachVolume,
  canDeleteSnapshot,
  canDeleteVolume,
  canDetachVolume,
  canSnapshotVolume,
  isSnapshotTransitioning,
  isVolumeTransitioning,
} from "@/lib/openstack/storage-lifecycle";
import {
  formatSnapshotStatus,
  formatVolumeStatus,
} from "@/lib/openstack/storage-status";
import type { Snapshot, Volume } from "@/types/openstack";

function volume(status: string, overrides: Partial<Volume> = {}) {
  return {
    id: "volume-a",
    status,
    attachments: [],
    multiattach: false,
    ...overrides,
  } as Volume;
}

function snapshot(status: string) {
  return { id: "snapshot-a", status } as Snapshot;
}

describe("Cinder lifecycle availability", () => {
  it("gates attachment, detachment, snapshots, and deletion by live state", () => {
    expect(canAttachVolume(volume("available"))).toBe(true);
    expect(canAttachVolume(volume("in-use"))).toBe(false);
    expect(canAttachVolume(volume("in-use", { multiattach: true }))).toBe(false);
    const attached = [{ server_id: "server-a" } as Volume["attachments"][number]];
    expect(canAttachVolume(volume("available", { attachments: attached }))).toBe(false);
    expect(canAttachVolume(volume("in-use", { multiattach: true, attachments: attached }))).toBe(true);
    expect(
      canDetachVolume(
        volume("in-use", {
          attachments: [{ server_id: "server-a" } as Volume["attachments"][number]],
        }),
      ),
    ).toBe(true);
    expect(canDetachVolume(volume("in-use", {
      attachments: [{ server_id: "" } as Volume["attachments"][number]],
    }))).toBe(false);
    expect(canSnapshotVolume(volume("in-use"))).toBe(true);
    expect(canDeleteVolume(volume("available"))).toBe(true);
    expect(
      canDeleteVolume(
        volume("available", {
          attachments: [{ server_id: "server-a" } as Volume["attachments"][number]],
        }),
      ),
    ).toBe(false);
  });

  it("recognizes asynchronous volume and snapshot states", () => {
    expect(isVolumeTransitioning(volume("creating"))).toBe(true);
    expect(isVolumeTransitioning(volume("available"))).toBe(false);
    expect(isSnapshotTransitioning(snapshot("deleting"))).toBe(true);
    expect(canDeleteSnapshot(snapshot("available"))).toBe(true);
    expect(canDeleteSnapshot(snapshot("creating"))).toBe(false);
  });

  it("presents Cinder activity with user-facing labels", () => {
    expect(formatVolumeStatus("reserved")).toBe("Preparing Attachment");
    expect(formatVolumeStatus("in-use")).toBe("In Use");
    expect(formatSnapshotStatus("restoring")).toBe("Restoring");
  });
});
