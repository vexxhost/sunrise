import { HeadObjectCommand, type S3Client } from "@aws-sdk/client-s3";
import {
  exactFolderRoots,
  ObjectSelectionReadError,
  readObjectSelection,
} from "./object-selection-listing";

const SIZE_SCAN_TIMEOUT_MS = 30_000;

export type SizeSelectionEntry =
  | { kind: "folder"; fullPath: string }
  | { kind: "object"; fullPath: string; size: number | null };

export type SelectionSize = {
  totalBytes: number;
  objectCount: number;
  folderCount: number;
};

export type SelectionSizeProblem =
  | "incomplete"
  | "too-large"
  | "denied"
  | "needs-auth"
  | "scope-changed"
  | "unavailable";

export type SelectionSizeResult =
  | { ok: true; size: SelectionSize }
  | { ok: false; problem: SelectionSizeProblem };

export function selectionSizeProblem(error: unknown): SelectionSizeProblem {
  if (error instanceof ObjectSelectionReadError) return error.problem;
  const failure = error as { name?: string; Code?: string; $metadata?: { httpStatusCode?: number } } | undefined;
  if (
    failure?.$metadata?.httpStatusCode === 403 ||
    [failure?.name, failure?.Code].some((code) =>
      code === "AccessDenied" || code === "AccessDeniedException" || code === "Forbidden",
    )
  ) return "denied";
  return "unavailable";
}

export async function readSelectionSize(
  client: S3Client,
  bucket: string,
  entries: readonly SizeSelectionEntry[],
  cancellation?: AbortSignal,
): Promise<SelectionSize> {
  const timeout = AbortSignal.timeout(SIZE_SCAN_TIMEOUT_MS);
  const signal = cancellation ? AbortSignal.any([cancellation, timeout]) : timeout;
  signal.throwIfAborted();
  const roots = exactFolderRoots(entries);
  const selected = new Map<string, number | null>();
  for (const entry of entries) {
    if (entry.kind === "object" && !selected.has(entry.fullPath))
      selected.set(entry.fullPath, entry.size);
  }

  let totalBytes = 0;
  let objectCount = 0;
  const count = (size: number | undefined) => {
    if (size === undefined || !Number.isSafeInteger(size) || size < 0)
      throw new ObjectSelectionReadError("incomplete");
    totalBytes += size;
    if (!Number.isSafeInteger(totalBytes))
      throw new ObjectSelectionReadError("too-large");
    objectCount += 1;
  };

  for await (const page of readObjectSelection(client, bucket, roots, signal)) {
    for (const { key, size } of page) {
      count(size);
      selected.delete(key);
    }
  }

  for (const [key, size] of selected) {
    signal.throwIfAborted();
    // A selected file inside a scanned folder may have disappeared after selection.
    if (roots.some((prefix) => key.startsWith(prefix)))
      throw new ObjectSelectionReadError("incomplete");
    if (size !== null) {
      count(size);
      continue;
    }
    const head = await client.send(
      new HeadObjectCommand({ Bucket: bucket, Key: key }),
      { abortSignal: signal },
    );
    signal.throwIfAborted();
    count(head.ContentLength);
  }
  signal.throwIfAborted();
  return { totalBytes, objectCount, folderCount: roots.length };
}
