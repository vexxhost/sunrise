import "server-only";

import { z } from "zod";
import { getS3Client, S3AuthRequiredError } from "@/lib/s3/client";
import { S3InventoryScopeError } from "@/lib/s3/inventory-scope";
import { IncompleteMultipartPartListingError } from "@/lib/s3/multipart-part-inventory";
import { guardS3ProxyUpload, s3ProxyUploadScopeChangedResponse } from "@/lib/s3/proxy-upload-server";
import { describeS3UploadError } from "@/lib/s3/upload-error";
import { INVALID_S3_UPLOAD_KEY, isS3UploadObjectKey } from "@/lib/s3/upload-destination";

export interface S3MultipartRouteContext {
  params: Promise<{ bucket: string }>;
}

export const s3MultipartObjectKey = z
  .string()
  .refine(isS3UploadObjectKey, { message: INVALID_S3_UPLOAD_KEY });

export function s3MultipartInvalidInput(error: z.ZodError) {
  return Response.json(
    {
      ok: false,
      needsAuth: false,
      error: error.issues[0]?.message ?? "Invalid multipart upload request",
    },
    { status: 400 },
  );
}

export function s3MultipartUploadError(error: unknown) {
  if (error instanceof S3InventoryScopeError) return s3ProxyUploadScopeChangedResponse();
  if (error instanceof S3AuthRequiredError) {
    return Response.json({ ok: false, needsAuth: true }, { status: 401 });
  }
  if (error instanceof IncompleteMultipartPartListingError) {
    return Response.json({
      ok: false, needsAuth: false, code: "IncompletePartListing", error: error.message,
    }, { status: 502 });
  }
  const candidate = error as {
    name?: string;
    Code?: string;
    code?: string;
    $metadata?: { httpStatusCode?: number };
  };
  const code = candidate?.name ?? candidate?.Code ?? candidate?.code;
  const missingUpload = code === "NoSuchUpload";
  return Response.json(
    {
      ok: false,
      needsAuth: false,
      code: code ?? null,
      error: describeS3UploadError(error),
    },
    { status: missingUpload ? 404 : 502 },
  );
}

export async function prepareS3MultipartMutation(request: Request) {
  const guarded = await guardS3ProxyUpload(request);
  if (!guarded.ok) return guarded;
  try {
    return {
      ok: true as const,
      client: await getS3Client({ allowCredentialRefresh: true, expectedScope: guarded.scope }),
    };
  } catch (error) {
    return { ok: false as const, response: s3MultipartUploadError(error) };
  }
}

export async function s3MultipartBucketName(context: S3MultipartRouteContext) {
  return decodeURIComponent((await context.params).bucket);
}
