import {
  AbortMultipartUploadCommand,
  CompleteMultipartUploadCommand,
  CreateMultipartUploadCommand,
  HeadObjectCommand,
  type S3Client,
} from "@aws-sdk/client-s3";
import { z } from "zod";
import { getS3Client } from "@/lib/s3/client";
import { S3_UPLOAD_COMPLETION_METADATA, S3MultipartCompletionUnconfirmedError, isMultipartCompletionToken } from "@/lib/s3/multipart-completion";
import { verifyMultipartObject } from "@/lib/s3/multipart-completion-read";
import { readMultipartPartInventory } from "@/lib/s3/multipart-part-inventory";
import { guardS3ProxyUpload } from "@/lib/s3/proxy-upload-server";
import {
  prepareS3MultipartMutation,
  s3MultipartBucketName,
  s3MultipartInvalidInput,
  s3MultipartObjectKey,
  s3MultipartUploadError,
  type S3MultipartRouteContext,
} from "@/lib/s3/multipart-server";

const completionToken = z.string().refine(isMultipartCompletionToken);
const postInput = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("check"),
    keys: z.array(s3MultipartObjectKey).min(1).max(1000),
  }),
  z.object({
    action: z.literal("initiate"),
    key: s3MultipartObjectKey,
    contentType: z.string().max(255).optional(),
    completionToken,
  }),
  z.object({
    action: z.literal("verify"),
    key: s3MultipartObjectKey,
    size: z.number().safe().nonnegative(),
    completionToken,
  }),
  z.object({
    action: z.literal("list"),
    key: s3MultipartObjectKey,
    uploadId: z.string().min(1).max(2048),
  }),
  z.object({
    action: z.literal("complete"),
    key: s3MultipartObjectKey,
    uploadId: z.string().min(1).max(2048),
    parts: z
      .array(
        z.object({
          partNumber: z.number().int().min(1).max(10_000),
          etag: z.string().min(1).max(512),
        }),
      )
      .min(1)
      .max(10_000),
  }),
]);

const abortInput = z.object({
  key: s3MultipartObjectKey,
  uploadId: z.string().min(1).max(2048),
});

function isNoSuchObject(error: unknown) {
  const candidate = error as {
    name?: string;
    Code?: string;
    $metadata?: { httpStatusCode?: number };
  };
  const name = candidate?.name ?? candidate?.Code;
  return (
    name === "NotFound" ||
    name === "NoSuchKey" ||
    candidate?.$metadata?.httpStatusCode === 404
  );
}

async function checkConflicts(
  client: S3Client,
  bucket: string,
  keys: string[],
) {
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
  let nextKey = 0;

  const worker = async () => {
    while (nextKey < uniqueKeys.length) {
      const key = uniqueKeys[nextKey];
      nextKey += 1;
      try {
        await client.send(new HeadObjectCommand({ Bucket: bucket, Key: key }));
        conflicts.add(key);
      } catch (error) {
        if (!isNoSuchObject(error)) throw error;
      }
    }
  };
  await Promise.all(
    Array.from({ length: Math.min(10, uniqueKeys.length) }, () => worker()),
  );
  return Array.from(conflicts);
}

export async function POST(request: Request, context: S3MultipartRouteContext) {
  const guarded = await guardS3ProxyUpload(request);
  if (!guarded.ok) return guarded.response;

  let client: S3Client | undefined;
  try {
    const parsed = postInput.safeParse(await request.json());
    if (!parsed.success) return s3MultipartInvalidInput(parsed.error);
    const bucket = await s3MultipartBucketName(context);
    client = await getS3Client({
      allowCredentialRefresh: true,
      expectedScope: guarded.scope,
      ...(parsed.data.action === "complete" ? { maxAttempts: 1 } : {}),
    });

    if (parsed.data.action === "check") {
      const existingKeys = await checkConflicts(
        client,
        bucket,
        parsed.data.keys,
      );
      return Response.json({ ok: true, existingKeys });
    }

    if (parsed.data.action === "initiate") {
      const response = await client.send(
        new CreateMultipartUploadCommand({
          Bucket: bucket,
          Key: parsed.data.key,
          ContentType: parsed.data.contentType || undefined,
          Metadata: { [S3_UPLOAD_COMPLETION_METADATA]: parsed.data.completionToken },
        }),
      );
      if (!response.UploadId) {
        throw new Error("RGW did not return a multipart upload ID");
      }
      return Response.json({ ok: true, uploadId: response.UploadId });
    }

    if (parsed.data.action === "verify") {
      const confirmed = await verifyMultipartObject(
        client, bucket, parsed.data.key, parsed.data.size, parsed.data.completionToken, request.signal,
      );
      return Response.json({ ok: true, confirmed });
    }

    if (parsed.data.action === "list") {
      const parts = await readMultipartPartInventory(
        client, bucket, parsed.data.key, parsed.data.uploadId, request.signal,
      );
      return Response.json({ ok: true, parts });
    }

    const parts = [...parsed.data.parts]
      .sort((left, right) => left.partNumber - right.partNumber)
      .map((part) => ({ ETag: part.etag, PartNumber: part.partNumber }));
    const response = await client.send(
      new CompleteMultipartUploadCommand({
        Bucket: bucket,
        Key: parsed.data.key,
        UploadId: parsed.data.uploadId,
        MultipartUpload: { Parts: parts },
      }),
    );
    if (!response.ETag?.trim()) throw new S3MultipartCompletionUnconfirmedError();
    return Response.json({ ok: true, etag: response.ETag });
  } catch (error) {
    return s3MultipartUploadError(error);
  } finally {
    client?.destroy();
  }
}

export async function DELETE(
  request: Request,
  context: S3MultipartRouteContext,
) {
  const prepared = await prepareS3MultipartMutation(request);
  if (!prepared.ok) return prepared.response;

  try {
    const parsed = abortInput.safeParse(await request.json());
    if (!parsed.success) return s3MultipartInvalidInput(parsed.error);
    await prepared.client.send(
      new AbortMultipartUploadCommand({
        Bucket: await s3MultipartBucketName(context),
        Key: parsed.data.key,
        UploadId: parsed.data.uploadId,
      }),
    );
    return Response.json({ ok: true });
  } catch (error) {
    return s3MultipartUploadError(error);
  }
}
