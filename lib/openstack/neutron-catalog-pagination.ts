import { z } from "zod";

const resourceId = z.uuid().toLowerCase();
const linksSchema = z
  .array(z.object({ rel: z.string(), href: z.string().min(1) }))
  .nullish();

export function neutronCatalogNextMarker(
  links: unknown,
  path: string,
  lastId: string | undefined,
) {
  const next = linksSchema.parse(links)?.filter(({ rel }) => rel === "next") ?? [];
  if (!next.length) return null;
  if (next.length !== 1)
    throw new Error("Ambiguous Neutron catalog pagination.");

  const url = new URL(next[0].href, `https://neutron.invalid${path}`);
  const markers = url.searchParams.getAll("marker");
  const marker = resourceId.safeParse(markers[0]);
  if (
    !(url.pathname.endsWith(path) || url.pathname.endsWith(`${path}.json`)) ||
    markers.length !== 1 ||
    !marker.success ||
    marker.data !== lastId
  ) {
    throw new Error("Invalid Neutron catalog pagination marker.");
  }
  return marker.data;
}
