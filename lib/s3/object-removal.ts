import { DeleteObjectsCommand, type S3Client } from "@aws-sdk/client-s3";

type RemovalError = { key: string; error: string };

export type ObjectRemovalResult = {
  deleted: number;
  errors: RemovalError[];
  interruption?: {
    count: number;
    notAttempted: number;
    rejection?: string;
  };
};

export type RemoveSelectionResult =
  | ({ ok: true } & ObjectRemovalResult)
  | { ok: false; needsAuth: true }
  | { ok: false; needsAuth: false; error: string };

const DELETE_BATCH_SIZE = 1000;

function deletionRejection(error: unknown) {
  const status = (error as { $metadata?: { httpStatusCode?: number } } | null)
    ?.$metadata?.httpStatusCode;
  switch (status) {
    case 401:
    case 403:
      return "Object Storage did not authorize the request.";
    case 404:
      return "The bucket could not be found or accessed.";
    case 400:
    case 405:
    case 412:
    case 422:
      return "Object Storage rejected the request.";
  }
}

export async function removeS3ObjectKeys(
  client: S3Client,
  bucket: string,
  keys: readonly string[],
  onBatchError?: (error: unknown) => Promise<void>,
): Promise<ObjectRemovalResult> {
  const result: ObjectRemovalResult = { deleted: 0, errors: [] };
  for (let index = 0; index < keys.length; index += DELETE_BATCH_SIZE) {
    const chunk = keys.slice(index, index + DELETE_BATCH_SIZE);
    const notAttempted = keys.length - index - chunk.length;
    try {
      const response = await client.send(
        new DeleteObjectsCommand({
          Bucket: bucket,
          Delete: { Objects: chunk.map((Key) => ({ Key })), Quiet: false },
        }),
      );
      const deleted = new Set(response.Deleted?.map(({ Key }) => Key));
      const rejected = new Map(
        response.Errors?.map(({ Key, Message, Code }) => [
          Key,
          Message ?? Code ?? "Delete failed",
        ]),
      );
      let unconfirmed = 0;
      for (const key of chunk) {
        const error = rejected.get(key);
        const removed = deleted.has(key);
        // A verbose response must give each requested key one outcome.
        if (removed === (error !== undefined)) unconfirmed++;
        else if (error !== undefined) result.errors.push({ key, error });
        else result.deleted++;
      }
      if (unconfirmed) {
        result.interruption = { count: unconfirmed, notAttempted };
        break;
      }
    } catch (error) {
      const rejection = deletionRejection(error);
      result.interruption = {
        count: chunk.length,
        notAttempted,
        ...(rejection ? { rejection } : {}),
      };
      await onBatchError?.(error).catch(() => undefined);
      break;
    }
  }
  return result;
}
