"use server";

import { z } from "zod";
import { getServicePolicy } from "@/lib/deployment-config";
import { guardMutationContext } from "@/lib/mutation-context";
import { validationFailure } from "@/lib/mutation-input";
import { mutationSuccess, type MutationScope } from "@/lib/mutations";
import { isServiceEnabled } from "@/lib/service-policy";
import {
  discoverNetworkCapabilities,
  NEUTRON_REVISION_IF_MATCH_EXTENSION,
} from "./capabilities-server";
import { isDesignateAvailable } from "./designate-server";

const scopeSchema = z.object({
  regionId: z.string().min(1).max(255),
  projectId: z.string().min(1).max(255),
});

export async function getNovaNetworkingSupport(scope: MutationScope) {
  const expected = scopeSchema.safeParse(scope);
  if (!expected.success) {
    return validationFailure(
      { projectId: "" },
      "Invalid instance networking scope.",
    );
  }
  const guarded = await guardMutationContext(expected.data);
  if (!guarded.ok) return guarded.result;

  const { scope: active, projectToken } = guarded.context;
  const regionId = active.regionId!;
  const [neutron, designateAvailable] =
    isServiceEnabled(getServicePolicy(), "network", regionId)
      ? await Promise.all([
          discoverNetworkCapabilities(regionId),
          isDesignateAvailable({ regionId, keystoneProjectToken: projectToken }),
        ])
      : ([null, false] as const);
  return mutationSuccess({
    data: {
      designateAvailable,
      revisionPreconditions:
        neutron?.discoveryStatus === "available" &&
        Boolean(neutron.extensions?.includes(NEUTRON_REVISION_IF_MATCH_EXTENSION)),
    },
    message: "Instance networking support loaded.",
    scope: active,
  });
}
