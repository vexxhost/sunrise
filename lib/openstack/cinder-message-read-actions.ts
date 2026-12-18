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
} from "@/lib/mutations";
import { isServiceEnabled } from "@/lib/service-policy";
import {
  parseCinderMessageFilter,
  parseCinderMessageId,
  parseCinderMessageResourceType,
} from "./cinder-message-filter";
import {
  CINDER_MESSAGES_API_VERSION,
  cinderMessagesPath,
  parseCinderMessagePage,
} from "./cinder-messages";
import {
  createCinderPageCursor,
  parseCinderPageCursor,
  verifyCinderPageCursor,
} from "./cinder-page-cursor.server";
import {
  OpenStackConnectionError,
  OpenStackPayloadError,
  OpenStackRequestError,
} from "./request";
import { openstackRequest } from "./request-server";

const pageSize = 20;
const scopeSchema = z.object({
  regionId: z.string().min(1),
  projectId: z.string().min(1),
});
const invalidPage = {
  code: "validation-failed",
  message: "Invalid Block Storage message page.",
  retryable: false,
} as const;
const unavailable = {
  code: "service-unavailable",
  message: "Block Storage messages are unavailable in this region.",
  retryable: false,
} as const;

export async function listCinderMessagePage(
  scope: unknown,
  search: unknown,
  cursor: unknown,
  resourceType: unknown = null,
) {
  const expected = scopeSchema.safeParse(scope);
  const filter = parseCinderMessageFilter(search);
  const type = parseCinderMessageResourceType(resourceType);
  const pageCursor = parseCinderPageCursor(cursor);
  if (
    !expected.success ||
    filter === undefined ||
    (cursor !== null && !pageCursor)
  )
    return mutationFailure(invalidPage);
  if (type === undefined)
    return mutationFailure({
      code: "validation-failed",
      message: "Invalid Block Storage resource type.",
      retryable: false,
    });

  const guarded = await guardMutationContext(expected.data);
  if (!guarded.ok) return guarded.result;
  const { scope: active } = guarded.context;
  const regionId = active.regionId!;
  const projectId = active.projectId;
  if (!isServiceEnabled(getServicePolicy(), "volume", regionId))
    return mutationFailure(unavailable, active);

  try {
    const binding = [
      "sunrise-cinder-project-messages-v1",
      regionId,
      normalizeMutationProjectId(projectId),
      ...(filter ? [filter.field, filter.value] : []),
      ...(type ? ["resource_type", type] : []),
    ];
    if (pageCursor && !verifyCinderPageCursor(binding, pageCursor))
      return mutationFailure(invalidPage, active);

    const marker = pageCursor?.marker;
    const { messages, hasNextLink } = parseCinderMessagePage(
      await openstackRequest({
        regionId,
        serviceType: "volumev3",
        serviceName: "cinder",
        apiVersion: CINDER_MESSAGES_API_VERSION,
        path: cinderMessagesPath(projectId, pageSize + 1, {
          filter,
          resourceType: type,
          marker,
          stableSort: true,
        }),
        errorMode: "throw",
      }),
      projectId,
      pageSize + 1,
    );
    const seen = new Set(marker ? [marker] : []);
    const rows = messages
      .map((message) => {
        const id = parseCinderMessageId(message.id);
        if (
          !id ||
          seen.has(id) ||
          (filter && message[filter.field]?.toLowerCase() !== filter.value) ||
          (type && message.resource_type !== type)
        )
          throw new OpenStackPayloadError(
            "Unexpected row in the Block Storage message list",
          );
        seen.add(id);
        return { ...message, id };
      })
      .slice(0, pageSize);

    const more = messages.length > pageSize || hasNextLink;
    const next = rows.at(-1)?.id;
    if (more && !next)
      throw new OpenStackPayloadError(
        "Block Storage message page has no continuation row",
      );

    return mutationSuccess({
      scope: active,
      data: {
        messages: rows,
        nextCursor: more && next ? createCinderPageCursor(binding, next) : null,
      },
      message: "Block Storage messages loaded.",
    });
  } catch (error) {
    unstable_rethrow(error);
    if (error instanceof OpenStackRequestError) {
      if (pageCursor && (error.status === 400 || error.status === 404))
        return mutationFailure(
          {
            code: "not-found",
            message:
              "This page is no longer available. Return to the previous page.",
            retryable: false,
          },
          active,
        );
      return mutationFailure(
        error.status === 404 || error.status === 406
          ? unavailable
          : mutationErrorForStatus(error.status, "list Block Storage messages"),
        active,
      );
    }
    return mutationFailure(
      {
        code:
          error instanceof OpenStackConnectionError
            ? "network-error"
            : "invalid-response",
        message: "Could not load Block Storage messages. Try again shortly.",
        retryable: true,
      },
      active,
    );
  }
}
