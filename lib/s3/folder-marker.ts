import { PutObjectCommand, type S3Client } from "@aws-sdk/client-s3";

export const S3_FOLDER_MARKER_UNCONFIRMED =
  "Could not confirm folder creation. Refresh the object list before trying again.";

export class S3FolderMarkerError extends Error {
  constructor(
    readonly problem: "exists" | "conflict" | "unsupported" | "denied" | "failed" | "unconfirmed",
    message: string,
    cause: unknown,
  ) {
    super(message, { cause });
    this.name = "S3FolderMarkerError";
  }
}

function folderMarkerError(error: unknown) {
  const failure = error as {
    name?: string;
    Code?: string;
    code?: string;
    $metadata?: { httpStatusCode?: number };
  } | undefined;
  const code = failure?.Code ?? failure?.code ?? failure?.name;
  const status = failure?.$metadata?.httpStatusCode;

  if (status === 412 || code === "PreconditionFailed") {
    return new S3FolderMarkerError("exists", "A folder or object already exists at that path. Nothing was overwritten.", error);
  }
  if (status === 409 || code === "ConditionalRequestConflict") {
    return new S3FolderMarkerError("conflict", "A conflicting change prevented folder creation. Refresh the object list before trying again.", error);
  }
  if (status === 501 || code === "NotImplemented") {
    return new S3FolderMarkerError("unsupported", "This Object Storage endpoint does not support conditional folder creation.", error);
  }
  if (status === 403 || code === "AccessDenied") {
    return new S3FolderMarkerError("denied", "You do not have permission to create a folder at that path.", error);
  }
  if (status && status >= 400 && status < 500 && status !== 408 && status !== 499) {
    return new S3FolderMarkerError("failed", "Object Storage rejected folder creation.", error);
  }
  return new S3FolderMarkerError("unconfirmed", S3_FOLDER_MARKER_UNCONFIRMED, error);
}

export async function putS3FolderMarker(client: S3Client, bucket: string, key: string) {
  try {
    await client.send(new PutObjectCommand({
      Bucket: bucket,
      Key: key,
      Body: new Uint8Array(0),
      IfNoneMatch: "*",
    }));
  } catch (error) {
    throw folderMarkerError(error);
  }
}
