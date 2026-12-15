import { HeadObjectCommand, PutObjectCommand } from "@aws-sdk/client-s3";
import { Readable } from "node:stream";
import { getS3Client, S3AuthRequiredError } from "@/lib/s3/client";
import { describeS3UploadError } from "@/lib/s3/upload-error";
import { guardMutationContext } from "@/lib/mutation-context";
import { unavailableS3RouteResponse } from "@/lib/object-storage/route-guard";
import { INVALID_S3_UPLOAD_KEY, isS3UploadObjectKey } from "@/lib/s3/upload-destination";

interface RouteContext {
  params: Promise<{ bucket: string }>;
}

function isNoSuchObject(e: unknown): boolean {
  const anyErr = e as any;
  const name = anyErr?.name || anyErr?.Code;
  const status = anyErr?.$metadata?.httpStatusCode;
  return name === "NotFound" || name === "NoSuchKey" || status === 404;
}

export async function POST(request: Request, { params }: RouteContext) {
  const { bucket: rawBucket } = await params;
  const bucket = decodeURIComponent(rawBucket);
  const expectedProjectId = request.headers.get("x-sunrise-project-id") ?? "";

  if (!bucket) {
    return Response.json(
      { ok: false, needsAuth: false, error: "Missing bucket name" },
      { status: 400 },
    );
  }
  const guarded = await guardMutationContext(
    { projectId: expectedProjectId },
    { requireProjectToken: false, requireRegion: false },
  );
  if (!guarded.ok) {
    const { error } = guarded.result;
    return Response.json(
      {
        ok: false,
        needsAuth: error.code === "authentication-required",
        error: error.message,
      },
      {
        status:
          error.code === "authentication-required"
            ? 401
            : error.code === "context-changed"
              ? 409
              : 400,
      },
    );
  }

  const unavailable = await unavailableS3RouteResponse(request);
  if (unavailable) return unavailable;

  const formData = await request.formData();
  const files = formData.getAll("files");
  const keys = formData.getAll("keys");
  const confirmOverwrite = formData.get("confirmOverwrite") === "true";

  if (files.length === 0) {
    return Response.json(
      { ok: false, needsAuth: false, error: "No files selected" },
      { status: 400 },
    );
  }

  if (
    keys.length !== files.length ||
    !files.every((file) => file instanceof File) ||
    !keys.every(isS3UploadObjectKey)
  ) {
    return Response.json(
      { ok: false, needsAuth: false, error: INVALID_S3_UPLOAD_KEY },
      { status: 400 },
    );
  }

  let client: Awaited<ReturnType<typeof getS3Client>> | undefined;
  try {
    client = await getS3Client({ allowCredentialRefresh: true });
    if (!confirmOverwrite) {
      const duplicates = keys.filter((key, index) => {
        return keys.indexOf(key) !== index;
      });
      const existingKeys = new Set(duplicates);

      for (const key of new Set(keys)) {
        try {
          await client.send(
            new HeadObjectCommand({ Bucket: bucket, Key: key }),
          );
          existingKeys.add(key);
        } catch (e) {
          if (isNoSuchObject(e)) continue;
          return Response.json(
            {
              ok: false,
              needsAuth: false,
              error: `Overwrite check failed for ${key}: ${describeS3UploadError(e)}`,
            },
            { status: 502 },
          );
        }
      }

      if (existingKeys.size > 0) {
        return Response.json(
          {
            ok: false,
            needsAuth: false,
            conflict: true,
            existingKeys: Array.from(existingKeys),
          },
          { status: 409 },
        );
      }
    }

    const errors: { key: string; error: string }[] = [];
    let uploaded = 0;

    for (let index = 0; index < files.length; index += 1) {
      const file = files[index];
      const key = keys[index];

      try {
        const body = Readable.fromWeb(
          file.stream() as unknown as Parameters<typeof Readable.fromWeb>[0],
        );
        await client.send(
          new PutObjectCommand({
            Bucket: bucket,
            Key: key,
            Body: body,
            ContentLength: file.size,
            ContentType: file.type || undefined,
          }),
        );
        uploaded += 1;
      } catch (e) {
        errors.push({ key, error: describeS3UploadError(e) });
      }
    }

    return Response.json({ ok: true, uploaded, errors });
  } catch (e) {
    if (e instanceof S3AuthRequiredError) {
      return Response.json({ ok: false, needsAuth: true }, { status: 401 });
    }
    return Response.json(
      { ok: false, needsAuth: false, error: describeS3UploadError(e) },
      { status: 502 },
    );
  } finally {
    client?.destroy();
  }
}
