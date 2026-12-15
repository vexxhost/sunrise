import type { S3Client } from "@aws-sdk/client-s3";
import { createLogger } from "@/lib/logging";
import { getS3Client, S3AuthRequiredError } from "@/lib/s3/client";
import { objectStorageAuthRefreshHref } from "@/lib/s3/auth-navigation";
import { s3FailureLogFields } from "@/lib/s3/logging";
import { unavailableS3RouteResponse } from "@/lib/object-storage/route-guard";
import {
  prepareSelectionZip,
  readZipSelection,
  SelectionZipError,
} from "@/lib/s3/selection-zip";

const logger = createLogger("s3.download");
const ARCHIVE_PREPARATION_TIMEOUT_MS = 120_000;

interface RouteContext {
  params: Promise<{ bucket: string }>;
}

function zipFileName(bucket: string): string {
  return `${bucket || "objects"}-selected.zip`.replace(/["\\]/g, "_");
}

export async function POST(request: Request, { params }: RouteContext) {
  const unavailable = await unavailableS3RouteResponse(request);
  if (unavailable) return unavailable;

  const { bucket: rawBucket } = await params;
  const bucket = decodeURIComponent(rawBucket);
  const timeout = AbortSignal.timeout(ARCHIVE_PREPARATION_TIMEOUT_MS);
  const signal = AbortSignal.any([request.signal, timeout]);
  let client: S3Client | undefined;
  try {
    const entries = await readZipSelection(request, signal);
    signal.throwIfAborted();
    client = await getS3Client({ allowCredentialRefresh: true });
    const { stream, byteLength } = await prepareSelectionZip(
      client,
      bucket,
      entries,
      signal,
    );
    const fileName = zipFileName(bucket);
    return new Response(stream, {
      headers: {
        "Content-Type": "application/zip",
        "Content-Disposition": `attachment; filename="${fileName}"; filename*=UTF-8''${encodeURIComponent(fileName)}`,
        "Content-Length": String(byteLength),
      },
    });
  } catch (e) {
    if (request.signal.aborted) {
      return new Response("ZIP download canceled.", { status: 499 });
    }
    if (timeout.aborted) {
      return new Response(
        "ZIP preparation timed out. Select fewer objects and try again.",
        {
          status: 504,
        },
      );
    }
    if (e instanceof SelectionZipError) {
      return new Response(e.message, { status: e.status });
    }
    if (e instanceof S3AuthRequiredError) {
      const url = new URL(request.url);
      const bucketPath = `/object-storage/buckets/${encodeURIComponent(bucket)}`;
      return new Response(null, {
        status: 303,
        headers: {
          Location: new URL(
            objectStorageAuthRefreshHref(bucketPath),
            url,
          ).toString(),
        },
      });
    }
    logger.error("request-failed", {
      operation: "download-selection",
      ...(await s3FailureLogFields(e)),
    });
    return new Response(
      "Unable to download selected objects. Please try again.",
      { status: 502 },
    );
  } finally {
    client?.destroy();
  }
}
