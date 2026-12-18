import { z } from "zod";
import { normalizeMutationProjectId } from "@/lib/mutations";
import type { CinderMessageFilter, CinderMessageResourceType } from "./cinder-message-filter";
import { OpenStackPayloadError } from "./request";

// 3.5 supports filtering and paging without 3.31's user filter allowlist.
// The list API can then constrain even an admin-scoped token by project_id.
export const CINDER_MESSAGES_API_VERSION = "volume 3.5";

const messageList = z.object({
  messages: z.array(
    z.object({
      id: z.string().min(1),
      user_message: z.string().nullish(),
      message_level: z.string().nullish(),
      resource_type: z.string().nullish(),
      resource_uuid: z.string().nullish(),
      event_id: z.string().nullish(),
      request_id: z.string().nullish(),
      created_at: z.string().nullish(),
      guaranteed_until: z.string().nullish(),
      project_id: z.string().min(1).nullish(),
    }),
  ),
  messages_links: z.array(z.object({ rel: z.string() })).nullish(),
});

export function cinderMessagesPath(
  projectId: string,
  limit: number,
  options: {
    id?: string;
    filter?: CinderMessageFilter | null;
    resourceType?: CinderMessageResourceType | null;
    marker?: string;
    stableSort?: boolean;
  } = {},
) {
  const query = new URLSearchParams({
    project_id: projectId,
    limit: String(limit),
  });
  if (options.id) query.set("id", options.id);
  else
    query.set(
      "sort",
      options.stableSort ? "created_at:desc,id:desc" : "created_at:desc",
    );
  if (options.filter) query.set(options.filter.field, options.filter.value);
  if (options.resourceType) query.set("resource_type", options.resourceType);
  if (options.marker) query.set("marker", options.marker);
  return `/messages?${query}`;
}

export function parseCinderMessagePage(
  payload: unknown,
  projectId: string,
  limit: number,
) {
  const page = messageList.safeParse(payload);
  if (!page.success || page.data.messages.length > limit)
    throw new OpenStackPayloadError("Invalid Block Storage message list");

  const project = normalizeMutationProjectId(projectId);
  const messages = page.data.messages.map(({ project_id, ...message }) => {
    if (
      project_id != null &&
      normalizeMutationProjectId(project_id) !== project
    )
      throw new OpenStackPayloadError(
        "Unexpected project in Block Storage message list",
      );
    return message;
  });
  return {
    messages,
    hasNextLink:
      page.data.messages_links?.some(({ rel }) => rel === "next") ?? false,
  };
}

export type CinderMessage = ReturnType<
  typeof parseCinderMessagePage
>["messages"][number];
