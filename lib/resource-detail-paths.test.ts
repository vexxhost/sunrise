import { describe, expect, it } from "vitest";
import {
  cinderMessageHref,
  cinderMessageListHref,
  networkSubnetHref,
  resourceDetailHref,
  volumeBackupsHref,
  volumeInventoryHref,
  volumeSnapshotsHref,
  type ResourceDetailKind,
} from "./resource-detail-paths";
import { resourcePreferenceHref } from "./resource-preferences";

describe("resource detail links", () => {
  it("preserves ID and resource type filters in message details and their list", () => {
    expect(cinderMessageListHref(undefined, "VOLUME_BACKUP")).toBe(
      "/compute/volumes/messages?type=VOLUME_BACKUP",
    );
    expect(cinderMessageListHref("req-filter", "VOLUME_BACKUP")).toBe(
      "/compute/volumes/messages?q=req-filter&type=VOLUME_BACKUP",
    );
    expect(cinderMessageHref("example&id", "req-filter", "VOLUME_BACKUP")).toBe(
      "/compute/volumes/messages?id=example%26id&q=req-filter&type=VOLUME_BACKUP",
    );
  });

  it.each<[ResourceDetailKind, string]>([
    ["instance", "/compute/instances/resource-id/overview"],
    ["cluster", "/kubernetes/clusters/resource-id/overview"],
    ["cluster-template", "/kubernetes/templates/resource-id"],
    ["floating-ip", "/networking/floating-ips/resource-id"],
    ["load-balancer", "/networking/load-balancers/resource-id"],
    ["dns-zone", "/dns/zones/resource-id"],
    ["bucket", "/object-storage/buckets/resource-id"],
    ["instance-snapshot", "/compute/snapshots/resource-id"],
    ["share-snapshot", "/shared-file-systems/snapshots/resource-id"],
  ])(
    "resolves %s independently of the collection displaying it",
    (kind, url) => {
      expect(resourceDetailHref(kind, "resource-id")).toBe(url);
    },
  );

  it("encodes an identifier as one path segment and uses the same link for saved resources", () => {
    const id = "name with spaces/#?%";
    const href = resourceDetailHref("bucket", id);
    expect(href).toBe(
      "/object-storage/buckets/name%20with%20spaces%2F%23%3F%25",
    );
    expect(resourcePreferenceHref({ kind: "bucket", id })).toBe(href);
  });

  it("keeps subnet selection in the network detail query", () => {
    expect(networkSubnetHref("network/id", "subnet&name")).toBe(
      "/networking/networks/network%2Fid?subnet=subnet%26name",
    );
  });

  it("encodes backup status and source filters independently", () => {
    expect(volumeBackupsHref()).toBe("/compute/backups");
    expect(volumeBackupsHref("volume&id")).toBe(
      "/compute/backups?volume=volume%26id",
    );
    expect(volumeBackupsHref(null, "error")).toBe("/compute/backups?status=error");
    expect(volumeBackupsHref("volume&id", "error_deleting")).toBe(
      "/compute/backups?volume=volume%26id&status=error_deleting",
    );
    expect(volumeBackupsHref("volume&id", "error", "Nightly & archive")).toBe(
      "/compute/backups?volume=volume%26id&status=error&name=Nightly+%26+archive",
    );
  });

  it("links to Snapshots with an independently encoded source volume", () => {
    expect(volumeSnapshotsHref()).toBe("/compute/snapshots");
    expect(volumeSnapshotsHref("volume&id")).toBe("/compute/snapshots?volume=volume%26id");
    expect(volumeSnapshotsHref(null, "error", "DB & archive")).toBe(
      "/compute/snapshots?status=error&name=DB+%26+archive",
    );
  });

  it("encodes project volume search filters without changing the route", () => {
    expect(volumeInventoryHref()).toBe("/compute/volumes");
    expect(volumeInventoryHref("in-use", "DB & archive")).toBe(
      "/compute/volumes?status=in-use&name=DB+%26+archive",
    );
  });
});
