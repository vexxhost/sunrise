import "server-only";

import { redirect } from "next/navigation";
import { z } from "zod";
import { createLogger } from "@/lib/logging";
import {
  resolveServiceEndpoint,
  type OpenStackCatalogService,
} from "@/lib/openstack/catalog";
import {
  OpenStackPayloadError,
  OpenStackRequestError,
  requestJson,
  serviceUrl,
} from "@/lib/openstack/request";

const logger = createLogger("openstack.nova-key-pair-count");
const keyPairPage = z.object({
  keypairs: z.array(
    z.object({ keypair: z.object({ name: z.string().min(1) }) }),
  ),
  keypairs_links: z.array(z.object({ rel: z.string() })).optional(),
});

export async function loadCurrentUserKeyPairCount({
  token,
  regionId,
  catalog,
}: {
  token?: string;
  regionId?: string;
  catalog: OpenStackCatalogService[] | null;
}): Promise<number | null> {
  if (!token || !regionId || !catalog) return null;
  const endpoint = resolveServiceEndpoint(catalog, regionId, "compute", "nova");
  if (!endpoint) return null;

  const headers = {
    "X-Auth-Token": token,
    "OpenStack-API-Version": "compute 2.79",
  };
  const query = new URLSearchParams({ limit: "1000" });
  const names = new Set<string>();

  try {
    for (let page = 0; page < 100; page++) {
      const { keypairs, keypairs_links } = keyPairPage.parse(
        await requestJson(
          serviceUrl(endpoint, `/os-keypairs?${query}`),
          headers,
        ),
      );
      for (const { keypair } of keypairs) {
        if (names.has(keypair.name)) {
          throw new OpenStackPayloadError("Repeated Nova key pair");
        }
        names.add(keypair.name);
      }

      if (!keypairs_links?.some(({ rel }) => rel === "next")) return names.size;
      const marker = keypairs.at(-1)?.keypair.name;
      if (!marker)
        throw new OpenStackPayloadError("Missing Nova key pair marker");
      // Rebuild the next request so the catalog endpoint and user scope stay fixed.
      query.set("marker", marker);
    }
    throw new OpenStackPayloadError(
      "Nova key pair pagination exceeded its page budget",
    );
  } catch (error) {
    const status =
      error instanceof OpenStackRequestError ? error.status : undefined;
    if (status === 401) redirect("/auth/refresh");
    logger.warn("count-unavailable", { regionId, status });
    return null;
  }
}
