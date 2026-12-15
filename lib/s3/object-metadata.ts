import type { HeadObjectCommandOutput } from "@aws-sdk/client-s3";
import { normalizeStorageClass } from "@/lib/s3/storage-class";

export function objectMetadata(
  bucket: string,
  key: string,
  data: HeadObjectCommandOutput,
) {
  return {
    bucket,
    key,
    size: typeof data.ContentLength === "number" ? data.ContentLength : null,
    lastModified: data.LastModified?.toISOString() ?? null,
    etag: data.ETag ?? null,
    contentType: data.ContentType ?? null,
    contentEncoding: data.ContentEncoding ?? null,
    contentDisposition: data.ContentDisposition ?? null,
    contentLanguage: data.ContentLanguage ?? null,
    cacheControl: data.CacheControl ?? null,
    storageClass: normalizeStorageClass(data.StorageClass),
    versionId: data.VersionId ?? null,
    serverSideEncryption: data.ServerSideEncryption ?? null,
    sseKmsKeyId: data.SSEKMSKeyId ?? null,
    metadata: data.Metadata ?? {},
  };
}

export type ObjectMetadata = ReturnType<typeof objectMetadata>;

export type ObjectMetadataRead =
  | { status: "ready"; data: ObjectMetadata }
  | { status: "denied" | "unavailable" | "missing" | "needs-auth" };

export function objectMetadataFailure(error: unknown) {
  const failure = error as {
    name?: string;
    Code?: string;
    $metadata?: { httpStatusCode?: number };
  } | null;
  const status = failure?.$metadata?.httpStatusCode;
  if (status !== undefined) {
    return status === 403
      ? "denied"
      : status === 404
        ? "missing"
        : "unavailable";
  }
  switch (failure?.Code ?? failure?.name) {
    case "AccessDenied":
    case "AccessDeniedException":
    case "Forbidden":
      return "denied";
    case "NotFound":
    case "NoSuchKey":
      return "missing";
    default:
      return "unavailable";
  }
}
