import { describe, expect, it } from "vitest";
import {
  networkSubnetHref,
  resourceDetailHref,
  volumeBackupsHref,
  type ResourceDetailKind,
} from "./resource-detail-paths";
import { resourcePreferenceHref } from "./resource-preferences";

describe("resource detail links", () => {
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
  });
});
