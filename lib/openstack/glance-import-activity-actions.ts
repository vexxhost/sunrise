"use server";

import { z } from "zod";
import { normalizeProjectId } from "@/lib/session";
import {
  glanceImageId,
  glanceImageRead,
  type GlanceImageReadScope,
} from "./glance-image-read";
import { OpenStackPayloadError, OpenStackRequestError } from "./request";
import { normalizeOpenStackTimestamp } from "./time";

const imageOwner = z.object({
  id: glanceImageId,
  owner: z.string().min(1),
});
const importTask = z.object({
  id: z.uuid().toLowerCase(),
  image_id: glanceImageId,
  owner: z.string().min(1),
  type: z.literal("api_image_import"),
  status: z.enum(["pending", "processing", "success", "failure"]),
  created_at: z.string().nullish(),
  updated_at: z.string().nullish(),
  request_id: z.string().regex(/^[a-zA-Z0-9._:-]{1,128}$/).nullish().catch(null),
});
const taskCollection = z.object({ tasks: z.array(z.unknown()) });

export type GlanceImportActivity = {
  id: string;
  status: z.output<typeof importTask>["status"];
  createdAt: string | null;
  updatedAt: string | null;
  requestId: string | null;
};

function activityTime(task: GlanceImportActivity) {
  const timestamp = task.updatedAt ?? task.createdAt;
  return timestamp ? Date.parse(normalizeOpenStackTimestamp(timestamp)) || 0 : 0;
}

export async function listGlanceImportActivity(
  scope: GlanceImageReadScope,
  imageId: string,
): Promise<GlanceImportActivity[] | null> {
  const id = glanceImageId.parse(imageId);
  const read = await glanceImageRead(scope);
  const projectId = normalizeProjectId(scope.projectId);
  try {
    const imagePath = `/v2/images/${id}`;
    const image = imageOwner.safeParse(await read(imagePath));
    if (
      !image.success ||
      image.data.id !== id ||
      normalizeProjectId(image.data.owner) !== projectId
    ) {
      return null;
    }

    const collection = taskCollection.safeParse(await read(`${imagePath}/tasks`));
    if (!collection.success) {
      throw new OpenStackPayloadError("Invalid Glance image task response");
    }
    const activities = new Map<string, GlanceImportActivity>();
    for (const entry of collection.data.tasks) {
      const task = importTask.safeParse(entry);
      if (
        !task.success ||
        task.data.image_id !== id ||
        normalizeProjectId(task.data.owner) !== projectId
      ) {
        continue;
      }
      const { id: taskId, status, created_at, updated_at, request_id } = task.data;
      activities.set(taskId, {
        id: taskId,
        status,
        createdAt: created_at ?? null,
        updatedAt: updated_at ?? null,
        requestId: request_id ?? null,
      });
    }
    return [...activities.values()].sort(
      (left, right) => activityTime(right) - activityTime(left),
    );
  } catch (error) {
    if (
      error instanceof OpenStackRequestError &&
      [403, 404].includes(error.status)
    ) {
      return null;
    }
    throw error;
  }
}
