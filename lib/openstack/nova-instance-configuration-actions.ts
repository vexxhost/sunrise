"use server";

import { unstable_rethrow } from "next/navigation";
import { z } from "zod";
import { getServicePolicy } from "@/lib/deployment-config";
import { guardMutationContext } from "@/lib/mutation-context";
import {
  mutationErrorForStatus,
  mutationFailure,
  mutationSuccess,
  normalizeMutationProjectId,
  type MutationScope,
} from "@/lib/mutations";
import { isServiceEnabled } from "@/lib/service-policy";
import { microversionSupport } from "./capabilities";
import {
  discoverComputeCapabilities,
  NOVA_VOLUME_ATTACHMENT_UPDATE_MICROVERSION,
} from "./capabilities-server";
import {
  NOVA_FQDN_MICROVERSION,
  NOVA_HOSTNAME_MICROVERSION,
  novaHostname,
  novaHostnameNeedsFqdnVersion,
} from "./nova-hostname";
import { OpenStackConnectionError, OpenStackRequestError } from "./request";
import { openstackRequest } from "./request-server";

const pinnedAvailabilityZoneVersion = "2.96";
const schedulerHintsVersion = "2.100";
const uuid = z.uuid().toLowerCase();
const hintInstanceIds = z
  .union([uuid.transform((id) => [id]), z.array(uuid)])
  .transform((ids) => [...new Set(ids)]);
const schedulerHintsResponse = z.object({
  group: z
    .union([uuid, z.tuple([uuid]).transform(([id]) => id)])
    .optional()
    .catch(undefined),
  same_host: hintInstanceIds.optional().catch(undefined),
  different_host: hintInstanceIds.optional().catch(undefined),
});
const configurationResponse = z.object({
  server: z.object({
    id: uuid,
    tenant_id: z.string().min(1),
    "OS-EXT-SRV-ATTR:hostname": z.string().trim().nullish(),
    pinned_availability_zone: z.string().trim().min(1).nullable().optional(),
    scheduler_hints: z.unknown().optional(),
  }),
});

function parseSchedulerHints(value: unknown) {
  const parsed = schedulerHintsResponse.safeParse(value);
  if (!parsed.success) return undefined;
  const { group, same_host = [], different_host = [] } = parsed.data;
  if (!group && !same_host.length && !different_host.length) return undefined;
  return { group, sameHostIds: same_host, differentHostIds: different_host };
}

async function guardComputeScope(scope: MutationScope) {
  const guarded = await guardMutationContext(scope);
  if (!guarded.ok) return guarded;
  const active = guarded.context.scope;
  if (!isServiceEnabled(getServicePolicy(), "compute", active.regionId!)) {
    return {
      ok: false as const,
      result: mutationFailure(
        {
          code: "service-unavailable",
          message: "Compute is unavailable in this region.",
          retryable: false,
        },
        active,
      ),
    };
  }
  return guarded;
}

export async function getNovaHostnameSupport(scope: MutationScope) {
  const guarded = await guardComputeScope(scope);
  if (!guarded.ok) return guarded.result;
  const active = guarded.context.scope;
  const capabilities = await discoverComputeCapabilities(active.regionId!);
  return mutationSuccess({
    data: {
      short: microversionSupport(
        capabilities,
        NOVA_HOSTNAME_MICROVERSION,
        "Custom hostnames",
      ),
      qualified: microversionSupport(
        capabilities,
        NOVA_FQDN_MICROVERSION,
        "Fully qualified or single-character hostnames",
      ),
    },
    message: "Hostname support checked.",
    scope: active,
  });
}

export async function resolveNovaHostnameApiVersion(
  scope: MutationScope,
  hostname: string,
) {
  const parsed = novaHostname.safeParse(hostname);
  if (!parsed.success) {
    return mutationFailure(
      {
        code: "validation-failed",
        message: parsed.error.issues[0]?.message ?? "Enter a valid hostname.",
        retryable: false,
      },
      scope,
    );
  }
  const verified = await getNovaHostnameSupport(scope);
  if (!verified.ok) return verified;
  const support = novaHostnameNeedsFqdnVersion(parsed.data)
    ? verified.data.qualified
    : verified.data.short;
  if (support.status !== "supported" || !support.requestedMicroversion) {
    return mutationFailure(
      {
        code: "service-unavailable",
        message:
          support.status === "unsupported"
            ? support.message
            : "Could not verify custom hostname support.",
        retryable: support.status !== "unsupported",
      },
      verified.scope,
    );
  }
  return mutationSuccess({
    data: `compute ${support.requestedMicroversion}`,
    message: "Hostname support verified.",
    scope: verified.scope,
  });
}

export async function getNovaInstanceConfiguration(
  scope: MutationScope,
  id: unknown,
) {
  const instanceId = uuid.safeParse(id);
  if (!instanceId.success) {
    return mutationFailure(
      {
        code: "validation-failed",
        message: "Invalid instance ID.",
        retryable: false,
      },
      scope,
    );
  }
  const guarded = await guardComputeScope(scope);
  if (!guarded.ok) return guarded.result;
  const active = guarded.context.scope;
  const regionId = active.regionId!;
  try {
    const capabilities = await discoverComputeCapabilities(regionId);
    const attachmentPolicySupport = microversionSupport(
      capabilities,
      NOVA_VOLUME_ATTACHMENT_UPDATE_MICROVERSION,
      "Changing delete-with-instance behavior",
    );
    const pin = microversionSupport(
      capabilities,
      pinnedAvailabilityZoneVersion,
      "Pinned availability zone",
    );
    const support =
      pin.status === "supported"
        ? pin
        : microversionSupport(
            capabilities,
            NOVA_HOSTNAME_MICROVERSION,
            "Instance hostname",
          );
    if (support.status === "unsupported") {
      return mutationSuccess({
        data: { status: "unsupported" as const, attachmentPolicySupport },
        message: support.message,
        scope: active,
      });
    }
    if (!support.requestedMicroversion) {
      return mutationFailure(
        {
          code: "service-unavailable",
          message: "Could not verify instance configuration support.",
          retryable: true,
        },
        active,
      );
    }
    const hints = microversionSupport(
      capabilities,
      schedulerHintsVersion,
      "Stored scheduling hints",
    );
    const baselineVersion = support.requestedMicroversion;
    let version = hints.requestedMicroversion ?? baselineVersion;
    const readConfiguration = (requestedVersion: string) =>
      openstackRequest({
        serviceType: "compute",
        serviceName: "nova",
        apiVersion: `compute ${requestedVersion}`,
        regionId,
        path: `/servers/${instanceId.data}`,
        errorMode: "throw",
      });
    const response = await readConfiguration(version).catch((error: unknown) => {
      if (
        version === baselineVersion ||
        !(error instanceof OpenStackRequestError) ||
        error.status !== 406
      ) {
        throw error;
      }
      version = baselineVersion;
      return readConfiguration(version);
    });
    const { server } = configurationResponse.parse(response);
    if (
      server.id !== instanceId.data ||
      normalizeMutationProjectId(server.tenant_id) !==
        normalizeMutationProjectId(active.projectId)
    ) {
      return mutationFailure(
        mutationErrorForStatus(404, "find the instance"),
        active,
      );
    }
    return mutationSuccess({
      data: {
        status: "available" as const,
        attachmentPolicySupport,
        hostname: server["OS-EXT-SRV-ATTR:hostname"] || undefined,
        qualifiedHostnamesSupported:
          microversionSupport(
            capabilities,
            NOVA_FQDN_MICROVERSION,
            "Fully qualified hostnames",
          ).status === "supported",
        pinnedAvailabilityZone:
          pin.status === "supported"
            ? server.pinned_availability_zone
            : undefined,
        pinSupported: pin.status === "supported",
        schedulerHints:
          hints.status === "supported" &&
          version === hints.requestedMicroversion
            ? parseSchedulerHints(server.scheduler_hints)
            : undefined,
      },
      message: "Instance configuration loaded.",
      scope: active,
    });
  } catch (error) {
    unstable_rethrow(error);
    return mutationFailure(
      error instanceof OpenStackRequestError
        ? mutationErrorForStatus(
            error.status,
            "read the instance configuration",
          )
        : {
            code:
              error instanceof OpenStackConnectionError
                ? "network-error"
                : "invalid-response",
            message: "Could not read the instance configuration.",
            retryable: true,
          },
      active,
    );
  }
}
