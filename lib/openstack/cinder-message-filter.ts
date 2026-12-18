import { z } from "zod";

const messageId = z.uuid().toLowerCase();

export function parseCinderMessageId(value: unknown) {
  const parsed = messageId.safeParse(value);
  return parsed.success ? parsed.data : null;
}

export type CinderMessageFilter = {
  field: "resource_uuid" | "request_id";
  value: string;
};

export const cinderMessageResourceTypes = ["VOLUME", "VOLUME_SNAPSHOT", "VOLUME_BACKUP"] as const;
const resourceType = z.enum(cinderMessageResourceTypes);
export type CinderMessageResourceType = z.infer<typeof resourceType>;

export function parseCinderMessageResourceType(input: unknown) {
  if (input == null || input === "all") return null;
  return resourceType.safeParse(input).data;
}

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
