import { ListPartsCommand, type S3Client } from "@aws-sdk/client-s3";
import type { S3MultipartCheckpointPart } from "./multipart-checkpoints";
import { S3_MULTIPART_MAX_PARTS, S3_MULTIPART_MAX_PART_SIZE_BYTES } from "./multipart-policy";

const MAX_PAGE_PARTS = 1000;
const MAX_PART_PAGES = 64;
const LIST_TIMEOUT_MS = 30_000;

export class IncompleteMultipartPartListingError extends Error {
  constructor() {
    super("Object Storage did not return a complete list of uploaded parts. Try resuming again.");
    this.name = "IncompleteMultipartPartListingError";
  }
}

export function parseMultipartPartInventory(value: unknown): S3MultipartCheckpointPart[] {
  if (!Array.isArray(value) || value.length > S3_MULTIPART_MAX_PARTS)
    throw new IncompleteMultipartPartListingError();
  const seen = new Set<number>();
  return Array.from(value, (part: unknown) => {
    const { partNumber, etag, size } = (part ?? {}) as Partial<S3MultipartCheckpointPart>;
    if (
      typeof partNumber !== "number" || !Number.isInteger(partNumber) ||
      partNumber < 1 || partNumber > S3_MULTIPART_MAX_PARTS || seen.has(partNumber) ||
      typeof etag !== "string" || !etag.trim() || etag.length > 512 ||
      typeof size !== "number" || !Number.isSafeInteger(size) ||
      size < 0 || size > S3_MULTIPART_MAX_PART_SIZE_BYTES
    ) throw new IncompleteMultipartPartListingError();
    seen.add(partNumber);
    return { partNumber, etag, size };
  });
}

function parseMarker(value: string | undefined) {
  return typeof value === "string" && /^\d{1,5}$/.test(value) ? Number(value) : NaN;
}

export async function readMultipartPartInventory(
  client: S3Client,
  bucket: string,
  key: string,
  uploadId: string,
  cancellation?: AbortSignal,
) {
  const timeout = AbortSignal.timeout(LIST_TIMEOUT_MS);
  const signal = cancellation ? AbortSignal.any([cancellation, timeout]) : timeout;
  const parts: S3MultipartCheckpointPart[] = [];
  let marker = 0;

  try {
    for (let page = 0; page < MAX_PART_PAGES; page++) {
      signal.throwIfAborted();
      const response = await client.send(
        new ListPartsCommand({
          Bucket: bucket,
          Key: key,
          UploadId: uploadId,
          MaxParts: MAX_PAGE_PARTS,
          PartNumberMarker: marker ? String(marker) : undefined,
        }),
        { abortSignal: signal },
      );
      signal.throwIfAborted();
      const wireParts = response.Parts === undefined ? [] : response.Parts;
      if (
        typeof response.IsTruncated !== "boolean" ||
        (response.Bucket !== undefined && response.Bucket !== bucket) ||
        (response.Key !== undefined && response.Key !== key) ||
        (response.UploadId !== undefined && response.UploadId !== uploadId) ||
        (response.PartNumberMarker !== undefined && parseMarker(response.PartNumberMarker) !== marker) ||
        !Array.isArray(wireParts) || wireParts.length > MAX_PAGE_PARTS
      ) throw new IncompleteMultipartPartListingError();

      const pageParts = parseMultipartPartInventory(Array.from(wireParts, (part) => ({
        partNumber: part?.PartNumber,
        etag: part?.ETag,
        size: part?.Size,
      })));
      let highest = marker;
      for (const part of pageParts) {
        if (part.partNumber <= marker) throw new IncompleteMultipartPartListingError();
        highest = Math.max(highest, part.partNumber);
        parts.push(part);
      }

      // RGW can include NextPartNumberMarker even on the final page.
      if (!response.IsTruncated) return parts;
      const next = parseMarker(response.NextPartNumberMarker);
      if (next !== highest || next <= marker || next >= S3_MULTIPART_MAX_PARTS)
        throw new IncompleteMultipartPartListingError();
      marker = next;
    }
  } catch (error) {
    if (!timeout.aborted || cancellation?.aborted) throw error;
  }
  throw new IncompleteMultipartPartListingError();
}
