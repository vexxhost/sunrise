import { z } from "zod";

type AbsenceReadback = "pending" | "succeeded" | "unverified";
type StorageCollection = "snapshots" | "volumes" | "shares";

const resources = z.array(z.object({ id: z.uuid().toLowerCase() }));
const paginationLinks = z.array(z.object({ rel: z.string() })).nullish();
const pageResponse = z.record(z.string(), z.unknown());

export async function checkStorageResourcesAbsence(
  read: (suffix: string) => Promise<unknown>,
  resource: StorageCollection,
  ids: readonly string[],
  pagination: "marker" | "offset",
) {
  const missing = new Set(ids);
  const results = new Map<string, AbsenceReadback>();
  const seen = new Set<string>();
  const query = new URLSearchParams({ all_tenants: "0", limit: "100", sort_key: "id", sort_dir: "asc" });
  const finish = (outcome: Exclude<AbsenceReadback, "pending">) => {
    for (const id of missing) results.set(id, outcome);
    return results;
  };
  // Advance from validated IDs or offsets, never from upstream URLs.
  for (let page = 0; page < 10; page++) {
    const data = pageResponse.parse(await read(`?${query}`));
    const entries = resources.parse(data[resource]);
    const links = paginationLinks.parse(data[`${resource}_links`]);
    const last = entries.at(-1);
    if (!last) return finish(links?.some(({ rel }) => rel === "next") ? "unverified" : "succeeded");
    for (const { id } of entries) {
      if (missing.delete(id)) results.set(id, "pending");
    }
    if (!missing.size) return results;
    for (const entry of entries) {
      if (seen.has(entry.id)) return finish("unverified");
      seen.add(entry.id);
    }
    if (pagination === "marker") query.set("marker", last.id);
    else query.set("offset", String(seen.size));
  }
  return finish("unverified");
}

export async function checkStorageResourceAbsence(
  read: (suffix: string) => Promise<unknown>,
  resource: StorageCollection,
  id: string,
  pagination: "marker" | "offset",
): Promise<AbsenceReadback> {
  return (await checkStorageResourcesAbsence(read, resource, [id], pagination)).get(id) ?? "unverified";
}
