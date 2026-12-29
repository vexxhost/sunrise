import { z } from "zod";
import { resourceDetailHref } from "@/lib/resource-detail-paths";

export const novaActivityRequestParam = "request";
export const novaActivityRequestIdLength = 40;
export const novaActivityPageSize = 25;
export const novaActivityRequestId = z
  .string()
  .length(novaActivityRequestIdLength)
  .regex(/^req-[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i);

export function novaActivityKeys(
  regionId: string | undefined,
  projectId: string | undefined,
  instanceId: string,
) {
  const all = [regionId, projectId, "server-activity", instanceId] as const;
  const requests = [...all, "request"] as const;
  return {
    all,
    requests,
    page: (cursor: string | null) => [...all, "page", cursor] as const,
    request: (requestId: string) => [...requests, requestId] as const,
  };
}

export function novaActivityHref(instanceId: string, requestId?: string) {
  const history = resourceDetailHref("instance", instanceId).replace(
    /\/overview$/,
    "/action-log",
  );
  const parsed = novaActivityRequestId.safeParse(requestId);
  if (!parsed.success) return history;
  return `${history}?${new URLSearchParams({ [novaActivityRequestParam]: parsed.data })}`;
}

export const novaActivityActionSchema = z.object({
  action: z.string(),
  instance_uuid: z.string(),
  request_id: z.string().min(1),
  user_id: z.string().nullable(),
  project_id: z.string().nullable(),
  start_time: z.string(),
  message: z.string().nullable(),
});

const eventSchema = z.object({
  event: z.string(),
  start_time: z.string().nullable(),
  finish_time: z.string().nullable(),
  result: z.string().nullable(),
  hostId: z.string().nullish(),
});

export const novaActivityRequestSchema = z.object({
  instanceAction: novaActivityActionSchema.extend({
    events: z
      .array(eventSchema)
      .nullish()
      .transform((events) => events ?? undefined),
  }),
});
