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
});

export function parseCinderMessageId(value: unknown) {
  const parsed = messageId.safeParse(value);
  return parsed.success ? parsed.data : null;
}

export function cinderMessagesPath(
  projectId: string,
  limit: number,
  id?: string,
) {
  const query = new URLSearchParams({
    project_id: projectId,
    limit: String(limit),
  });
  if (id) query.set("id", id);
  else query.set("sort", "created_at:desc");
  return `/messages?${query}`;
}

export function parseCinderMessages(
  payload: unknown,
  projectId: string,
  limit: number,
) {
  const page = messageList.safeParse(payload);
  if (!page.success || page.data.messages.length > limit)
    throw new OpenStackPayloadError("Invalid Block Storage message list");

  const project = normalizeMutationProjectId(projectId);
  return page.data.messages.map(({ project_id, ...message }) => {
    if (
      project_id != null &&
      normalizeMutationProjectId(project_id) !== project
    )
      throw new OpenStackPayloadError(
        "Unexpected project in Block Storage message list",
      );
    return message;
  });
}

export function cinderMessageResourceLabel(type?: string | null) {
  switch (type?.trim().toUpperCase()) {
    case "VOLUME":
      return "Volume";
    case "SNAPSHOT":
    case "VOLUME_SNAPSHOT":
      return "Volume snapshot";
    case "BACKUP":
    case "VOLUME_BACKUP":
      return "Volume backup";
    default:
      return type?.trim() || null;
  }
}
