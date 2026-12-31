import { QueryClient } from "@tanstack/react-query";
import { expect, it } from "vitest";
import { novaActivityHref, novaActivityKeys } from "./nova-activity";

it("preserves console link scope when opening or clearing a focused request", () => {
  const instanceId = "d7cd477a-f9a2-4f3d-bd1f-84dba2d87101";
  const requestId = `req-${instanceId}`;
  const scope = { projectId: "project-a", regionId: "RegionOne" };
  const href = `/compute/instances/${instanceId}/action-log`;
  expect(novaActivityHref(instanceId, requestId)).toBe(
    `${href}?request=${requestId}`,
  );
  expect(novaActivityHref(instanceId, requestId, scope)).toBe(
    `${href}?request=${requestId}&project=project-a&region=RegionOne`,
  );
  expect(novaActivityHref(instanceId, undefined, scope)).toBe(
    `${href}?project=project-a&region=RegionOne`,
  );
});

it("invalidates every page and focused request for only the selected instance and scope", async () => {
  const client = new QueryClient();
  const keys = novaActivityKeys("RegionOne", "project-a", "server-a");
  const affected = [keys.page(null), keys.page("older"), keys.request("req-a")];
  const unaffected = [
    novaActivityKeys("RegionOne", "project-a", "server-b").page(null),
    novaActivityKeys("RegionOne", "project-b", "server-a").page(null),
    novaActivityKeys("RegionTwo", "project-a", "server-a").request("req-a"),
  ];
  for (const key of [...affected, ...unaffected])
    client.setQueryData(key, true);

  await client.invalidateQueries({ queryKey: keys.all, refetchType: "none" });
  for (const key of [...affected, ...unaffected]) {
    expect(client.getQueryState(key)?.isInvalidated).toBe(
      affected.includes(key),
    );
  }
});
