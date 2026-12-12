import { z } from "zod";
import type { OperationReadback } from "@/lib/operation-messages";

const resources = z.array(z.object({ id: z.uuid().toLowerCase() }));
const paginationLinks = z.array(z.object({ rel: z.string() })).nullish();
const pageResponse = z.record(z.string(), z.unknown());

export async function checkStorageResourceAbsence(
  read: (suffix: string) => Promise<unknown>,
  resource: "snapshots" | "volumes",
  id: string,
  pagination: "marker" | "offset",
): Promise<OperationReadback> {
  const seen = new Set<string>();
  const query = new URLSearchParams({ all_tenants: "0", limit: "100", sort_key: "id", sort_dir: "asc" });
  // Advance from validated IDs or offsets, never from upstream URLs.
  for (let page = 0; page < 10; page++) {
    const data = pageResponse.parse(await read(`?${query}`));
    const entries = resources.parse(data[resource]);
    const links = paginationLinks.parse(data[`${resource}_links`]);
    if (entries.some((entry) => entry.id === id)) return "pending";
    const last = entries.at(-1);
    if (!last) return links?.some(({ rel }) => rel === "next") ? "unverified" : "succeeded";
    for (const entry of entries) {
      if (seen.has(entry.id)) return "unverified";
      seen.add(entry.id);
    }
    if (pagination === "marker") query.set("marker", last.id);
    else query.set("offset", String(seen.size));
  }
  return "unverified";
}
