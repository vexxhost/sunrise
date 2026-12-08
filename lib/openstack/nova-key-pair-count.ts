import "server-only";

import { redirect } from "next/navigation";
import { createLogger } from "@/lib/logging";
import {
  resolveServiceEndpoint,
  type OpenStackCatalogService,
} from "@/lib/openstack/catalog";
import {
  OpenStackRequestError,
  requestJson,
  serviceUrl,
} from "@/lib/openstack/request";
import { collectNovaKeyPairNames } from "./nova-key-pair-paging";

const logger = createLogger("openstack.nova-key-pair-count");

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
  try {
    const names = await collectNovaKeyPairNames((path) =>
      requestJson(serviceUrl(endpoint, path), headers),
    );
    return names.length;
  } catch (error) {
    const status =
      error instanceof OpenStackRequestError ? error.status : undefined;
    if (status === 401) redirect("/auth/refresh");
    logger.warn("count-unavailable", { regionId, status });
    return null;
  }
}
