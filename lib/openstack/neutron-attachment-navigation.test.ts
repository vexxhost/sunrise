import { expect, it } from "vitest";

import {
  isOwnedNeutronAttachmentTarget,
  neutronAttachmentHref,
} from "./neutron-attachment-navigation";
import {
  readResourceLinkScope,
  resourceLinkScopeIssue,
} from "@/lib/resource-link-scope";

const scope = { projectId: "project-a", regionId: "Region & Lab" };

it.each([
  ["port", "ports"],
  ["floating-ip", "floating-ips"],
] as const)("pins a %s link to its original scope", (kind, path) => {
  const href = neutronAttachmentHref(kind, "attachment/id", scope);
  expect(href).toBe(
    `/networking/${path}/attachment%2Fid?project=project-a&region=Region+%26+Lab`,
  );
  const url = new URL(href, "https://sunrise.example");
  expect(
    readResourceLinkScope({
      project: url.searchParams.get("project") ?? undefined,
      region: url.searchParams.get("region") ?? undefined,
    }),
  ).toEqual(scope);
});

it("allows bare detail URLs but rejects partial, repeated, and mismatched scopes", () => {
  expect(
    resourceLinkScopeIssue(readResourceLinkScope({}), scope),
  ).toBeUndefined();
  expect(resourceLinkScopeIssue(scope, scope)).toBeUndefined();
  expect(
    resourceLinkScopeIssue(
      readResourceLinkScope({ project: scope.projectId }),
      scope,
    ),
  ).toBe("This link is invalid.");
  expect(
    resourceLinkScopeIssue(
      readResourceLinkScope({
        project: scope.projectId,
        region: [scope.regionId, scope.regionId],
      }),
      scope,
    ),
  ).toBe("This link is invalid.");
  for (const active of [
    { ...scope, projectId: "project-b" },
    { ...scope, regionId: "RegionTwo" },
    { ...scope, regionId: undefined },
  ]) {
    expect(resourceLinkScopeIssue(scope, active)).toBe(
      "This link belongs to a different project or region.",
    );
  }
});

it("requires the exact resource and a current-project owner on scoped links", () => {
  const target = { id: "attachment-a", project_id: scope.projectId };
  expect(isOwnedNeutronAttachmentTarget(target, "ATTACHMENT-A", scope)).toBe(
    true,
  );
  expect(
    isOwnedNeutronAttachmentTarget(
      { id: target.id, tenant_id: scope.projectId },
      target.id,
      scope,
    ),
  ).toBe(true);
  for (const response of [
    { ...target, id: "attachment-b" },
    { ...target, project_id: "project-b" },
    { ...target, tenant_id: "project-b" },
    { id: target.id },
  ]) {
    expect(isOwnedNeutronAttachmentTarget(response, target.id, scope)).toBe(
      false,
    );
  }
});
