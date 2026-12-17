import { z } from "zod";
import { normalizeMutationProjectId } from "@/lib/mutations";
import { OpenStackPayloadError } from "./request";

// 3.5 supports filtering and paging without 3.31's user filter allowlist.
// The list API can then constrain even an admin-scoped token by project_id.
export const CINDER_MESSAGES_API_VERSION = "volume 3.5";

const messageId = z.uuid().toLowerCase();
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

export function parseCinderMessageId(value: unknown) {
  const parsed = messageId.safeParse(value);
  return parsed.success ? parsed.data : null;
}

type CinderMessageFilter = {
  field: "resource_uuid" | "request_id";
  value: string;
};

// null means no filter; undefined means a supplied filter was invalid.
export function parseCinderMessageFilter(
  input: unknown,
): CinderMessageFilter | null | undefined {
  if (input === null || input === undefined) return null;
  if (typeof input !== "string") return undefined;
  const value = input.trim().toLowerCase();
  if (!value) return null;
  if (value.startsWith("req-")) {
    const uuid = parseCinderMessageId(value.slice(4));
    return uuid ? { field: "request_id", value: `req-${uuid}` } : undefined;
  }
  const uuid = parseCinderMessageId(value);
  return uuid ? { field: "resource_uuid", value: uuid } : undefined;
}

export function cinderMessagesPath(
  projectId: string,
  limit: number,
  options: {
    id?: string;
    filter?: CinderMessageFilter | null;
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
