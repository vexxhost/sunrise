"use server";

import { z } from "zod";
import { guardMutationContext } from "@/lib/mutation-context";
import {
  normalizeMutationProjectId,
  type MutationScope,
} from "@/lib/mutations";
import { getServicePolicy } from "@/lib/deployment-config";
import { isServiceEnabled } from "@/lib/service-policy";
import { microversionSupport } from "./capabilities";
import { discoverComputeCapabilities } from "./capabilities-server";
import {
  NOVA_BOOT_IMAGE_PROPERTIES_MICROVERSION,
  readBootImageProperties,
  type BootImageProperties,
} from "./boot-image-properties";
import { openstackRequest } from "./request-server";

const uuid = z.uuid().toLowerCase();
const target = z.object({ serverId: uuid, imageId: uuid });
const response = z.object({
  server: z.object({
    id: uuid,
    tenant_id: z.string().min(1),
    image: z.object({ id: uuid, properties: z.unknown() }),
  }),
});

export async function getNovaBootImageProperties(
  scope: MutationScope,
  input: { serverId: string; imageId: string },
): Promise<BootImageProperties | null> {
  const parsed = target.safeParse(input);
  if (!parsed.success) return null;

  const guarded = await guardMutationContext(scope);
  if (!guarded.ok) return null;
  const { projectId, regionId } = guarded.context.scope;
  if (!regionId || !isServiceEnabled(getServicePolicy(), "compute", regionId)) {
    return null;
  }
  const capability = microversionSupport(
    await discoverComputeCapabilities(regionId),
    NOVA_BOOT_IMAGE_PROPERTIES_MICROVERSION,
    "Stored boot image properties",
  );
  if (capability.status !== "supported" || !capability.requestedMicroversion) {
    return null;
  }

  const { serverId, imageId } = parsed.data;
  const payload = await openstackRequest<unknown>({
    regionId,
    serviceName: "nova",
    serviceType: "compute",
    path: `/servers/${serverId}`,
    apiVersion: `compute ${capability.requestedMicroversion}`,
  });
  const parsedResponse = response.safeParse(payload);
  if (!parsedResponse.success) return null;
  const { server } = parsedResponse.data;
  if (
    server.id !== serverId ||
    normalizeMutationProjectId(server.tenant_id) !==
      normalizeMutationProjectId(projectId) ||
    server.image.id !== imageId
  ) {
    return null;
  }
  return readBootImageProperties(server.image.properties);
}
