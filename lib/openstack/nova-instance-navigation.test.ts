import { expect, it } from "vitest";
import {
  instanceTabHref,
  instanceInterfaceHref,
  instanceVolumeAttachmentHref,
  readInstanceAttachmentId,
  readInstanceLinkScope,
  withInstanceLinkScope,
} from "./nova-instance-navigation";

const scope = { projectId: "project-a", regionId: "Region & Lab" };
const volumeId = "cb30f2d5-a938-4fa9-aa11-8538b6c0a801";

it("links to a single volume in Storage and boot without losing scope", () => {
  expect(instanceVolumeAttachmentHref("instance-a", volumeId, scope)).toBe(
    `/compute/instances/instance-a/overview?volume=${volumeId}&project=project-a&region=Region+%26+Lab#instance-storage`,
  );
  expect(readInstanceAttachmentId([volumeId.toUpperCase()])).toBe(volumeId);
  expect(readInstanceAttachmentId([volumeId, volumeId])).toBeUndefined();
  expect(readInstanceAttachmentId(["not-an-attachment-id"])).toBeUndefined();
  expect(readInstanceAttachmentId([])).toBeUndefined();
});

it("keeps the original project and region when linking to an exact interface", () => {
  const portId = "c6ed46d9-60c3-4fdb-bd82-6bf0b8d29202";
  expect(instanceInterfaceHref("instance-a", portId, scope)).toBe(
    `/compute/instances/instance-a/interfaces?port=${portId}&project=project-a&region=Region+%26+Lab#instance-interfaces-heading`,
  );
});

it("keeps ordinary instance links unscoped", () => {
  expect(instanceTabHref("instance-a", "overview")).toBe(
    "/compute/instances/instance-a/overview",
  );
  expect(readInstanceLinkScope({})).toBeUndefined();
});

it("encodes scoped tab links and preserves existing queries and fragments", () => {
  expect(instanceTabHref("instance/a", "log", scope)).toBe(
    "/compute/instances/instance%2Fa/log?project=project-a&region=Region+%26+Lab",
  );
  expect(
    withInstanceLinkScope(
      "/compute/instances/instance-a/action-log?request=req-1#details",
      scope,
    ),
  ).toBe(
    "/compute/instances/instance-a/action-log?request=req-1&project=project-a&region=Region+%26+Lab#details",
  );
  expect(
    readInstanceLinkScope({ project: scope.projectId, region: scope.regionId }),
  ).toEqual(scope);
});

it("does not turn a partial or ambiguous scope into an unscoped link", () => {
  expect(readInstanceLinkScope({ project: scope.projectId })).toBeNull();
  expect(readInstanceLinkScope({ region: scope.regionId })).toBeNull();
  expect(
    readInstanceLinkScope({ project: scope.projectId, region: "" }),
  ).toBeNull();
  expect(
    readInstanceLinkScope({
      project: [scope.projectId, scope.projectId],
      region: scope.regionId,
    }),
  ).toBeNull();
});
