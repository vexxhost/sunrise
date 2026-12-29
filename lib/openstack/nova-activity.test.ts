import { QueryClient } from "@tanstack/react-query";
import { expect, it } from "vitest";
import { novaActivityKeys } from "./nova-activity";

it("invalidates every page and focused request for only the selected instance and scope", async () => {
  const client = new QueryClient();
  const keys = novaActivityKeys("RegionOne", "project-a", "server-a");
  const affected = [keys.page(null), keys.page("older"), keys.request("req-a")];
  const unaffected = [
    novaActivityKeys("RegionOne", "project-a", "server-b").page(null),
    novaActivityKeys("RegionOne", "project-b", "server-a").page(null),
    novaActivityKeys("RegionTwo", "project-a", "server-a").request("req-a"),
  ];
  for (const key of [...affected, ...unaffected]) client.setQueryData(key, true);

  await client.invalidateQueries({ queryKey: keys.all, refetchType: "none" });
  for (const key of [...affected, ...unaffected]) {
    expect(client.getQueryState(key)?.isInvalidated).toBe(affected.includes(key));
  }
});
