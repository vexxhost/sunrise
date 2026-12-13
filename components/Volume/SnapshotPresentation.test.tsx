import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { Snapshot } from "@/types/openstack";
import { SnapshotSourceVolumeLink } from "./SnapshotSourceVolumeLink";
import { SnapshotStatusBadge } from "./SnapshotStatusBadge";

const snapshot = (status: string): Snapshot => ({
  id: "snapshot-id",
  name: "Recovery point",
  description: "",
  volume_id: "volume-id",
  size: 16,
  status,
  created_at: "2026-12-12T08:30:00Z",
  updated_at: "",
  metadata: {},
  user_id: "user-id",
});

describe("snapshot status badge", () => {
  it("announces transitions as in progress", () => {
    const markup = renderToStaticMarkup(
      <SnapshotStatusBadge snapshot={snapshot("restoring")} />,
    );
    expect(markup).toContain('role="status"');
    expect(markup).toContain('aria-label="Restoring; operation in progress"');
  });

  it("distinguishes an error state from a transition", () => {
    const markup = renderToStaticMarkup(
      <SnapshotStatusBadge snapshot={snapshot("error_deleting")} />,
    );
    expect(markup).toContain("Error Deleting");
    expect(markup).toContain("bg-destructive");
    expect(markup).not.toContain('role="status"');
  });
});

describe("snapshot source volume", () => {
  it("links to the reported source volume", () => {
    const markup = renderToStaticMarkup(
      <SnapshotSourceVolumeLink volumeId="volume-id" />,
    );
    expect(markup).toContain('href="/compute/volumes/volume-id"');
    expect(markup).toContain(">volume-id<");
  });

  it("does not construct a link without a source", () => {
    const markup = renderToStaticMarkup(<SnapshotSourceVolumeLink />);
    expect(markup).toContain("Not reported");
    expect(markup).not.toContain("href=");
  });
});
