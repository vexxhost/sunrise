import { HeadObjectCommand, type S3Client } from "@aws-sdk/client-s3";
import { S3_UPLOAD_COMPLETION_METADATA, isMultipartCompletionToken } from "./multipart-completion";

export async function verifyMultipartObject(
  client: S3Client,
  bucket: string,
  key: string,
  fileSize: number,
  completionToken: string,
  cancellation?: AbortSignal,
) {
  if (!isMultipartCompletionToken(completionToken)) return false;
  const timeout = AbortSignal.timeout(15_000);
  const signal = cancellation ? AbortSignal.any([cancellation, timeout]) : timeout;
  try {
    const object = await client.send(new HeadObjectCommand({ Bucket: bucket, Key: key }), { abortSignal: signal });
    signal.throwIfAborted();
    return object.ContentLength === fileSize && object.Metadata?.[S3_UPLOAD_COMPLETION_METADATA] === completionToken;
  } catch (error) {
    const failure = error as { name?: string; $metadata?: { httpStatusCode?: number } } | undefined;
    if (failure?.name === "NotFound" || failure?.name === "NoSuchKey" || failure?.$metadata?.httpStatusCode === 404)
      return false;
    throw error;
  }
}
