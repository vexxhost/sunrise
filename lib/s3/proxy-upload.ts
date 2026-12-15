"use client";

import {
  S3_PROXY_MULTIPART_CONCURRENCY,
  s3MultipartPartSize,
  shouldUseS3MultipartUpload,
} from "@/lib/s3/multipart-policy";
import {
  isS3MultipartCheckpointVisibleInScope,
  isUnboundProxyCheckpoint,
  type S3MultipartCheckpoint,
  type S3MultipartCheckpointScope,
} from "@/lib/s3/multipart-checkpoints";
import { S3InventoryScopeError, type S3InventoryScope } from "@/lib/s3/inventory-scope";
import { S3MultipartCompletionUnconfirmedError } from "@/lib/s3/multipart-completion";
import { parseMultipartPartInventory } from "@/lib/s3/multipart-part-inventory";
import {
  S3_PROXY_UPLOAD_SCOPE_CHANGED,
  S3_PROXY_UPLOAD_SCOPE_MESSAGE,
  s3ProxyUploadScopeHeaders,
} from "@/lib/s3/proxy-upload-scope";
import {
  assertNoPendingS3MultipartUpload,
  discardS3MultipartCheckpoint,
  uploadResumableS3Multipart,
  type S3MultipartTransport,
} from "@/lib/s3/resumable-multipart";
import {
  isUploadAbortError,
  runS3UploadBatch,
  uploadAbortError,
  type S3UploadBatchResult,
  type S3UploadFile,
  type S3UploadProgress,
} from "@/lib/s3/upload-batch";
import { assertS3WebUploadLimits } from "@/lib/s3/web-upload-limits";
import { INVALID_S3_UPLOAD_KEY, isS3UploadObjectKey } from "@/lib/s3/upload-destination";

type JsonRecord = Record<string, unknown>;
type ProxyDestination = S3InventoryScope & { bucket: string };
export type S3ProxyCheckpointScope = ProxyDestination & S3MultipartCheckpointScope & { mode: "proxy" };
const CONFLICT_CHECK_BATCH_SIZE = 1000;

export class ProxyS3AuthRequiredError extends Error {
  constructor() {
    super("Object Storage credentials need to be renewed");
    this.name = "ProxyS3AuthRequiredError";
  }
}

class ProxyUploadRequestError extends Error {
  constructor(
    message: string,
    readonly status?: number,
    readonly code?: string,
  ) {
    super(message);
    this.name = "ProxyUploadRequestError";
  }
}

function multipartPath(bucket: string) {
  return `/object-storage/buckets/${encodeURIComponent(bucket)}/multipart`;
}

function multipartPartPath(bucket: string) {
  return `${multipartPath(bucket)}/part`;
}

function uploadPath(bucket: string) {
  return `/object-storage/buckets/${encodeURIComponent(bucket)}/upload`;
}

function responseError(body: JsonRecord, status: number) {
  if (status === 409 && body.code === S3_PROXY_UPLOAD_SCOPE_CHANGED) {
    return new S3InventoryScopeError(S3_PROXY_UPLOAD_SCOPE_MESSAGE);
  }
  if (body.needsAuth === true) return new ProxyS3AuthRequiredError();
  return new ProxyUploadRequestError(
    typeof body.error === "string"
      ? body.error
      : `Upload request failed with HTTP ${status}`,
    status,
    typeof body.code === "string" ? body.code : undefined,
  );
}

async function jsonResponse(response: Response) {
  const body = (await response.json().catch(() => ({}))) as JsonRecord;
  if (!response.ok || body.ok === false)
    throw responseError(body, response.status);
  return body;
}

async function multipartRequest(
  scope: ProxyDestination,
  body: JsonRecord,
  signal?: AbortSignal,
) {
  return jsonResponse(
    await fetch(multipartPath(scope.bucket), {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...s3ProxyUploadScopeHeaders(scope),
      },
      body: JSON.stringify(body),
      signal,
    }),
  );
}

export async function findProxyUploadConflicts(
  scope: ProxyDestination,
  keys: string[],
  signal?: AbortSignal,
) {
  if (!keys.every(isS3UploadObjectKey)) throw new Error(INVALID_S3_UPLOAD_KEY);
  const conflicts = new Set<string>();
  const seenKeys = new Set<string>();
  const uniqueKeys: string[] = [];
  for (const key of keys) {
    if (seenKeys.has(key)) {
      conflicts.add(key);
    } else {
      seenKeys.add(key);
      uniqueKeys.push(key);
    }
  }

  for (
    let offset = 0;
    offset < uniqueKeys.length;
    offset += CONFLICT_CHECK_BATCH_SIZE
  ) {
    const body = await multipartRequest(
      scope,
      {
        action: "check",
        keys: uniqueKeys.slice(offset, offset + CONFLICT_CHECK_BATCH_SIZE),
      },
      signal,
    );
    if (!Array.isArray(body.existingKeys)) continue;
    for (const key of body.existingKeys) {
      if (typeof key === "string") conflicts.add(key);
    }
  }

  return Array.from(conflicts);
}

function setUploadScopeHeaders(request: XMLHttpRequest, scope: S3InventoryScope) {
  for (const [name, value] of Object.entries(s3ProxyUploadScopeHeaders(scope))) {
    request.setRequestHeader(name, value);
  }
}

function uploadSingleObject(
  scope: ProxyDestination,
  item: S3UploadFile,
  onProgress: (loadedBytes: number) => void,
  signal: AbortSignal,
) {
  return new Promise<void>((resolve, reject) => {
    const formData = new FormData();
    formData.append("files", item.file, item.file.name);
    formData.append("keys", item.key);
    formData.append("confirmOverwrite", "true");

    const request = new XMLHttpRequest();
    const abort = () => request.abort();
    const cleanup = () => signal.removeEventListener("abort", abort);
    request.open("POST", uploadPath(scope.bucket));
    setUploadScopeHeaders(request, scope);
    request.upload.onprogress = (event) => {
      if (event.lengthComputable) {
        onProgress(Math.min(item.file.size, event.loaded));
      }
    };
    request.onload = () => {
      cleanup();
      let body: JsonRecord = {};
      try {
        body = JSON.parse(request.responseText) as JsonRecord;
      } catch {
        reject(
          new ProxyUploadRequestError(
            request.responseText || `Upload failed with HTTP ${request.status}`,
            request.status,
          ),
        );
        return;
      }
      if (request.status < 200 || request.status >= 300 || body.ok === false) {
        reject(responseError(body, request.status));
        return;
      }
      const errors = Array.isArray(body.errors) ? body.errors : [];
      if (errors.length > 0) {
        const first = errors[0] as { error?: unknown };
        reject(
          new ProxyUploadRequestError(
            typeof first.error === "string" ? first.error : "Upload failed",
          ),
        );
        return;
      }
      onProgress(item.file.size);
      resolve();
    };
    request.onerror = () => {
      cleanup();
      reject(new ProxyUploadRequestError("Upload request failed"));
    };
    request.onabort = () => {
      cleanup();
      reject(uploadAbortError());
    };
    signal.addEventListener("abort", abort, { once: true });
    if (signal.aborted) {
      cleanup();
      reject(uploadAbortError());
      return;
    }
    request.send(formData);
  });
}

function uploadPartRequest(
  scope: ProxyDestination,
  key: string,
  uploadId: string,
  partNumber: number,
  body: Blob,
  onProgress: (loadedBytes: number) => void,
  signal: AbortSignal,
) {
  return new Promise<string>((resolve, reject) => {
    const search = new URLSearchParams({
      key,
      uploadId,
      partNumber: String(partNumber),
    });
    const request = new XMLHttpRequest();
    const abort = () => request.abort();
    const cleanup = () => signal.removeEventListener("abort", abort);
    request.open("PUT", `${multipartPartPath(scope.bucket)}?${search}`);
    request.setRequestHeader("Content-Type", "application/octet-stream");
    setUploadScopeHeaders(request, scope);
    request.setRequestHeader("X-Sunrise-Part-Size", String(body.size));
    request.upload.onprogress = (event) => {
      if (event.lengthComputable) onProgress(Math.min(body.size, event.loaded));
    };
    request.onload = () => {
      cleanup();
      let response: JsonRecord = {};
      try {
        response = JSON.parse(request.responseText) as JsonRecord;
      } catch {
        reject(
          new ProxyUploadRequestError(
            request.responseText ||
              `Upload part failed with HTTP ${request.status}`,
            request.status,
          ),
        );
        return;
      }
      if (
        request.status < 200 ||
        request.status >= 300 ||
        response.ok === false
      ) {
        reject(responseError(response, request.status));
        return;
      }
      if (typeof response.etag !== "string") {
        reject(
          new ProxyUploadRequestError("RGW did not return an upload part ETag"),
        );
        return;
      }
      onProgress(body.size);
      resolve(response.etag);
    };
    request.onerror = () => {
      cleanup();
      reject(new ProxyUploadRequestError("Upload part request failed"));
    };
    request.onabort = () => {
      cleanup();
      reject(uploadAbortError());
    };
    signal.addEventListener("abort", abort, { once: true });
    if (signal.aborted) {
      cleanup();
      reject(uploadAbortError());
      return;
    }
    request.send(body);
  });
}

function retryable(error: unknown) {
  if (!(error instanceof ProxyUploadRequestError)) return false;
  return (
    error.status === undefined ||
    error.status === 408 ||
    error.status === 429 ||
    error.status >= 500
  );
}

function waitForRetry(delayMs: number, signal: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    let timeout = 0;
    const abort = () => {
      window.clearTimeout(timeout);
      signal.removeEventListener("abort", abort);
      reject(uploadAbortError());
    };
    if (signal.aborted) {
      abort();
      return;
    }
    timeout = window.setTimeout(() => {
      signal.removeEventListener("abort", abort);
      resolve();
    }, delayMs);
    signal.addEventListener("abort", abort, { once: true });
  });
}

async function uploadPartWithRetry(
  scope: ProxyDestination,
  key: string,
  uploadId: string,
  partNumber: number,
  body: Blob,
  onProgress: (loadedBytes: number) => void,
  signal: AbortSignal,
) {
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      return await uploadPartRequest(
        scope,
        key,
        uploadId,
        partNumber,
        body,
        onProgress,
        signal,
      );
    } catch (error) {
      onProgress(0);
      if (attempt === 2 || isUploadAbortError(error) || !retryable(error)) {
        throw error;
      }
      await waitForRetry(500 * 2 ** attempt, signal);
    }
  }
  throw new ProxyUploadRequestError("Upload part failed");
}

async function abortMultipart(
  scope: ProxyDestination,
  key: string,
  uploadId: string,
) {
  await jsonResponse(
    await fetch(multipartPath(scope.bucket), {
      method: "DELETE",
      headers: {
        "Content-Type": "application/json",
        ...s3ProxyUploadScopeHeaders(scope),
      },
      body: JSON.stringify({ key, uploadId }),
    }),
  );
}

function proxyMultipartTransport(scope: ProxyDestination): S3MultipartTransport {
  return {
    initiate: async (item, completionToken) => {
      const initiated = await multipartRequest(scope, {
        action: "initiate",
        key: item.key,
        contentType: item.file.type || undefined,
        completionToken,
      });
      if (typeof initiated.uploadId !== "string") {
        throw new ProxyUploadRequestError(
          "RGW did not return a multipart upload ID",
        );
      }
      return initiated.uploadId;
    },
    listParts: async (key, uploadId, signal) => {
      const listed = await multipartRequest(
        scope,
        { action: "list", key, uploadId },
        signal,
      );
      return parseMultipartPartInventory(listed.parts);
    },
    uploadPart: (key, uploadId, partNumber, body, onProgress, signal) =>
      uploadPartWithRetry(
        scope,
        key,
        uploadId,
        partNumber,
        body,
        onProgress,
        signal,
      ),
    complete: async (key, uploadId, parts) => {
      const { etag } = await multipartRequest(scope, {
        action: "complete",
        key,
        uploadId,
        parts: parts.map((part) => ({
          partNumber: part.partNumber,
          etag: part.etag,
        })),
      });
      if (typeof etag !== "string" || !etag.trim()) throw new S3MultipartCompletionUnconfirmedError();
    },
    abort: (key, uploadId) => abortMultipart(scope, key, uploadId),
    isMissingUpload: (error) =>
      error instanceof ProxyUploadRequestError && error.code === "NoSuchUpload",
  };
}

function checkpointDestination(checkpoint: S3MultipartCheckpoint): ProxyDestination {
  if (checkpoint.mode !== "proxy" || !checkpoint.roleArn) {
    throw new S3InventoryScopeError("This checkpoint is not tied to an Object Storage proxy role.");
  }
  return { ...checkpoint, roleArn: checkpoint.roleArn };
}

export async function verifyProxyMultipartCompletion(
  scope: S3ProxyCheckpointScope,
  checkpoint: S3MultipartCheckpoint,
) {
  if (!isS3MultipartCheckpointVisibleInScope(checkpoint, scope)) {
    throw new S3InventoryScopeError(S3_PROXY_UPLOAD_SCOPE_MESSAGE);
  }
  if (!checkpoint.completionToken) return false;
  // A read from the current role can prove completion with the exact key,
  // token and size without replaying or aborting another role's upload.
  const { confirmed } = await multipartRequest(scope, {
    action: "verify", key: checkpoint.key, size: checkpoint.fileSize, completionToken: checkpoint.completionToken,
  });
  return confirmed === true;
}

export async function discardProxyS3MultipartCheckpoint(checkpoint: S3MultipartCheckpoint) {
  return discardS3MultipartCheckpoint(
    proxyMultipartTransport(checkpointDestination(checkpoint)),
    checkpoint,
  );
}

export function describeProxyUploadError(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}

export function uploadProxyFiles(
  checkpointScope: S3ProxyCheckpointScope,
  files: S3UploadFile[],
  onProgress: (progress: S3UploadProgress) => void,
  signal: AbortSignal,
): Promise<S3UploadBatchResult> {
  assertS3WebUploadLimits(files);
  if (!files.every(({ key }) => isS3UploadObjectKey(key)))
    throw new Error(INVALID_S3_UPLOAD_KEY);
  const multipartTransport = proxyMultipartTransport(checkpointScope);
  return runS3UploadBatch(
    files,
    (item, report, uploadSignal) =>
      shouldUseS3MultipartUpload(item.file.size, "proxy")
        ? uploadResumableS3Multipart({
            scope: checkpointScope,
            item,
            partSize: s3MultipartPartSize(item.file.size, "proxy"),
            concurrency: S3_PROXY_MULTIPART_CONCURRENCY,
            transport: multipartTransport,
            onProgress: report,
            signal: uploadSignal,
          })
        : assertNoPendingS3MultipartUpload(checkpointScope, item).then(() =>
            uploadSingleObject(checkpointScope, item, report, uploadSignal),
          ),
    describeProxyUploadError,
    onProgress,
    signal,
    (error) => error instanceof ProxyS3AuthRequiredError || error instanceof S3InventoryScopeError,
  );
}
