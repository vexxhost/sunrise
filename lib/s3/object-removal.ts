import { DeleteObjectsCommand, type S3Client } from "@aws-sdk/client-s3";
import { S3_OBJECT_PAGE_SIZE } from "./object-pagination";
import {
  exactFolderRoots,
  ObjectSelectionReadError,
  readObjectSelection,
} from "./object-selection-listing";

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

export type RemoveSelectionEntry = {
  kind: "folder" | "object";
  fullPath: string;
};

const DELETE_BATCH_SIZE = 1000;
const MAX_REMOVAL_KEYS = 10 * DELETE_BATCH_SIZE;
const REMOVAL_SCAN_TIMEOUT_MS = 30_000;
const keyEncoder = new TextEncoder();

export function removalPreflightMessage(error: unknown) {
  if (error instanceof ObjectSelectionReadError) {
    if (error.problem === "too-large")
      return "This selection is too large to verify. Select fewer objects or smaller folders. No objects were removed.";
    return "Object Storage did not return a complete, usable list of objects to remove. No objects were removed.";
  }
  const failure = error as { name?: string; $metadata?: { httpStatusCode?: number } } | undefined;
  if (failure?.name === "AccessDenied" || failure?.$metadata?.httpStatusCode === 403)
    return "You do not have permission to verify this selection. No objects were removed.";
  return "Could not verify the objects to remove. No objects were removed.";
}

export async function planS3ObjectRemoval(
  client: S3Client,
  bucket: string,
  entries: readonly RemoveSelectionEntry[],
  cancellation?: AbortSignal,
) {
  if (!entries.length) throw new ObjectSelectionReadError("incomplete");
  if (entries.length > S3_OBJECT_PAGE_SIZE)
    throw new ObjectSelectionReadError("too-large");
  const timeout = AbortSignal.timeout(REMOVAL_SCAN_TIMEOUT_MS);
  const signal = cancellation ? AbortSignal.any([cancellation, timeout]) : timeout;
  signal.throwIfAborted();
  const roots = exactFolderRoots(entries);
  const keys = new Set<string>();
  const validateKey = (key: string) => {
    // XML can turn literal carriage returns into newlines. Never delete an altered key.
    if (!key.isWellFormed() || key.includes("\r") || keyEncoder.encode(key).byteLength > 1024)
      throw new ObjectSelectionReadError("incomplete");
  };

  for (const entry of entries) {
    validateKey(entry.fullPath);
    if (entry.kind === "object" && !roots.some((prefix) => entry.fullPath.startsWith(prefix)))
      keys.add(entry.fullPath);
  }
  for await (const page of readObjectSelection(client, bucket, roots, signal)) {
    for (const { key } of page) {
      validateKey(key);
      keys.add(key);
      if (keys.size > MAX_REMOVAL_KEYS)
        throw new ObjectSelectionReadError("too-large");
    }
  }
  signal.throwIfAborted();
  return [...keys];
}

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
