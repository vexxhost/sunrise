"use server";

import { unstable_rethrow } from "next/navigation";
import { z } from "zod";
import { getServicePolicy } from "@/lib/deployment-config";
import { guardMutationContext } from "@/lib/mutation-context";
import { validationFailure } from "@/lib/mutation-input";
import {
  mutationErrorForStatus,
  mutationFailure,
  mutationSuccess,
  normalizeMutationProjectId,
  type MutationScope,
} from "@/lib/mutations";
import { isServiceEnabled } from "@/lib/service-policy";
import {
  novaActivityActionSchema,
  novaActivityPageSize,
  novaActivityRequestId,
  novaActivityRequestSchema,
} from "./nova-activity";
import {
  OpenStackConnectionError,
  OpenStackPayloadError,
  OpenStackRequestError,
} from "./request";
import { openstackRequest } from "./request-server";

const novaServerId = z.uuid().toLowerCase();
const instanceOwner = z.object({
  server: z.object({ id: novaServerId, tenant_id: z.string().min(1) }),
});
const historyPage = z.object({
  instanceActions: z.array(novaActivityActionSchema).max(novaActivityPageSize),
  links: z.array(z.object({ rel: z.string(), href: z.string() })).optional(),
});

function readFailure(error: unknown, scope: MutationScope) {
  unstable_rethrow(error);
  return mutationFailure(
    error instanceof OpenStackRequestError
      ? mutationErrorForStatus(error.status, "read this instance activity")
      : {
          code:
            error instanceof OpenStackConnectionError
              ? "network-error"
              : "invalid-response",
          message: "Could not read instance activity. Try again shortly.",
          retryable: true,
        },
    scope,
  );
}

async function ownedActivity(scope: MutationScope, serverId: string) {
  const guarded = await guardMutationContext(scope);
  if (!guarded.ok) return guarded;
  const active = guarded.context.scope;
  const regionId = active.regionId!;
  if (!isServiceEnabled(getServicePolicy(), "compute", regionId)) {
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

  const read = (path: string) =>
    openstackRequest({
      regionId,
      serviceType: "compute",
      serviceName: "nova",
      apiVersion: "compute 2.79",
      errorMode: "throw",
      path,
    });
  const serverPath = `/servers/${serverId}`;
  try {
    const { server } = instanceOwner.parse(await read(serverPath));
    if (
      server.id !== serverId ||
      normalizeMutationProjectId(server.tenant_id) !==
        normalizeMutationProjectId(active.projectId)
    ) {
      return {
        ok: false as const,
        result: mutationFailure(
          mutationErrorForStatus(404, "read this instance activity"),
          active,
        ),
      };
    }
    return {
      ok: true as const,
      read,
      active,
      activityPath: `${serverPath}/os-instance-actions`,
    };
  } catch (error) {
    return { ok: false as const, result: readFailure(error, active) };
  }
}

export async function listNovaInstanceActivityPage(
  scope: MutationScope,
  serverId: unknown,
  cursor: unknown = null,
) {
  const id = novaServerId.safeParse(serverId);
  const marker = novaActivityRequestId.nullable().safeParse(cursor);
  if (!id.success || !marker.success) {
    return validationFailure(scope, "Invalid instance activity page.");
  }
  const owned = await ownedActivity(scope, id.data);
  if (!owned.ok) return owned.result;
  const { active, activityPath, read } = owned;
  const query = new URLSearchParams({ limit: String(novaActivityPageSize) });
  if (marker.data) query.set("marker", marker.data);

  try {
    const { instanceActions, links } = historyPage.parse(
      await read(`${activityPath}?${query}`),
    );
    const seen = new Set<string>();
    const actions = instanceActions.filter((action) => {
      if (
        action.instance_uuid.toLowerCase() !== id.data ||
        action.request_id === marker.data
      ) {
        throw new OpenStackPayloadError(
          "Nova returned activity outside the requested page.",
        );
      }
      if (seen.has(action.request_id)) return false;
      seen.add(action.request_id);
      return true;
    });

    let nextCursor: string | null = null;
    const next = links?.filter(({ rel }) => rel === "next") ?? [];
    if (next.length) {
      // Only accept the marker of the last row. Never follow Nova's URL or its other parameters.
      const link = URL.parse(next[0].href, `https://nova.invalid${activityPath}`);
      const markers = link?.searchParams.getAll("marker") ?? [];
      const continuation = novaActivityRequestId.safeParse(markers[0]);
      if (
        next.length !== 1 ||
        !link?.pathname.endsWith(activityPath) ||
        markers.length !== 1 ||
        !continuation.success ||
        instanceActions.at(-1)?.request_id !== continuation.data
      ) {
        throw new OpenStackPayloadError("Invalid Nova activity page link.");
      }
      nextCursor = continuation.data;
    }
    return mutationSuccess({
      data: { actions, nextCursor },
      message: "Instance activity loaded.",
      scope: active,
    });
  } catch (error) {
    if (marker.data && error instanceof OpenStackRequestError && error.status === 400) {
      return validationFailure(
        active,
        "This activity page is no longer available. Return to the first page.",
      );
    }
    return readFailure(error, active);
  }
}

export async function getNovaInstanceActivityRequest(
  scope: MutationScope,
  serverId: unknown,
  requestId: unknown,
) {
  const id = novaServerId.safeParse(serverId);
  const receipt = novaActivityRequestId.safeParse(requestId);
  if (!id.success || !receipt.success) {
    return validationFailure(scope, "Invalid instance or Nova request ID.");
  }
  const owned = await ownedActivity(scope, id.data);
  if (!owned.ok) return owned.result;
  const { active, activityPath, read } = owned;
  const notFound = () =>
    mutationFailure(
      {
        code: "not-found",
        message: "This request is not available for the selected instance.",
        retryable: true,
      },
      active,
    );
  try {
    const { instanceAction } = novaActivityRequestSchema.parse(
      await read(`${activityPath}/${receipt.data}`),
    );
    if (
      instanceAction.instance_uuid.toLowerCase() !== id.data ||
      instanceAction.request_id !== receipt.data
    ) {
      return notFound();
    }
    return mutationSuccess({
      data: instanceAction,
      message: "Instance activity loaded.",
      scope: active,
    });
  } catch (error) {
    if (error instanceof OpenStackRequestError && error.status === 404) {
      return notFound();
    }
    return readFailure(error, active);
  }
}
