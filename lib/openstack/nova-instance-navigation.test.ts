import { expect, it } from "vitest";
import {
  instanceTabHref,
  readInstanceLinkScope,
  withInstanceLinkScope,
} from "./nova-instance-navigation";

const scope = { projectId: "project-a", regionId: "Region & Lab" };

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
