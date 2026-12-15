import type { S3Client } from "@aws-sdk/client-s3";
import { NextResponse } from "next/server";
import { createLogger } from "@/lib/logging";
import { getRequestRedirectOrigin } from "@/lib/request-origin";
import { getS3Client, S3AuthRequiredError } from "@/lib/s3/client";
import { objectStorageAuthRefreshHref } from "@/lib/s3/auth-navigation";
import { S3InventoryScopeError } from "@/lib/s3/inventory-scope";
import { s3FailureLogFields } from "@/lib/s3/logging";
import { guardS3ProxyDownloadScope } from "@/lib/s3/proxy-download-scope";
import { unavailableS3RouteResponse } from "@/lib/object-storage/route-guard";
import {
  ZIP_DOWNLOAD_COOKIE_PATH,
  ZIP_DOWNLOAD_PROBLEMS,
  ZIP_DOWNLOAD_RECEIPT_PARAM,
  ZIP_PREPARATION_TIMEOUT_MS,
  zipDownloadReceiptName,
  type ZipDownloadProblem,
  type ZipDownloadReceipt,
} from "@/lib/s3/selection-zip-feedback";
import {
  prepareSelectionZip,
  readZipSelection,
  SelectionZipError,
} from "@/lib/s3/selection-zip";

const logger = createLogger("s3.download");

interface RouteContext {
  params: Promise<{ bucket: string }>;
}

function zipFileName(bucket: string): string {
  return `${bucket || "objects"}-selected.zip`.replace(/["\\]/g, "_");
}

export async function POST(request: Request, { params }: RouteContext) {
  const url = new URL(request.url);
  const receiptName = zipDownloadReceiptName(
    url.searchParams.get(ZIP_DOWNLOAD_RECEIPT_PARAM),
  );
  const respond = (
    body: BodyInit,
    init: ResponseInit,
    receipt: ZipDownloadReceipt,
  ) => {
    const headers = new Headers(init.headers);
    headers.set("Cache-Control", "private, no-store");
    if (!receiptName) return new Response(body, { ...init, headers });
    const response = new NextResponse(body, { ...init, headers });
    const origin = getRequestRedirectOrigin(
      request,
      process.env.SUNRISE_DASHBOARD_URL,
      process.env.SUNRISE_ALLOWED_DASHBOARD_ORIGINS,
    );
    response.cookies.set(receiptName, receipt, {
      maxAge: 180,
      path: ZIP_DOWNLOAD_COOKIE_PATH,
      sameSite: "strict",
      secure: origin.startsWith("https:"),
    });
    return response;
  };
  const fail = (receipt: ZipDownloadProblem) => {
    const { message, status } = ZIP_DOWNLOAD_PROBLEMS[receipt];
    return respond(message, { status }, receipt);
  };
  const { bucket: rawBucket } = await params;
  const bucket = decodeURIComponent(rawBucket);
  const timeout = AbortSignal.timeout(ZIP_PREPARATION_TIMEOUT_MS);
  const signal = AbortSignal.any([request.signal, timeout]);
  let client: S3Client | undefined;
  try {
    const guarded = await guardS3ProxyDownloadScope(url);
    if (!guarded.ok) return fail(guarded.problem);
    const unavailable = await unavailableS3RouteResponse(request);
    if (unavailable) return receiptName ? fail("unavailable") : unavailable;
    const entries = await readZipSelection(request, signal);
    signal.throwIfAborted();
    client = await getS3Client({ allowCredentialRefresh: true, expectedScope: guarded.scope });
    const { stream, byteLength } = await prepareSelectionZip(
      client,
      bucket,
      entries,
      signal,
    );
    const fileName = zipFileName(bucket);
    return respond(
      stream,
      {
        headers: {
          "Content-Type": "application/zip",
          "Content-Disposition": `attachment; filename="${fileName}"; filename*=UTF-8''${encodeURIComponent(fileName)}`,
          "Content-Length": String(byteLength),
        },
      },
      "ready",
    );
  } catch (e) {
    if (request.signal.aborted) {
      return new Response("ZIP download canceled.", { status: 499 });
    }
    if (timeout.aborted) return fail("timeout");
    if (e instanceof SelectionZipError) return fail(e.problem);
    if (e instanceof S3InventoryScopeError) return fail("scope-changed");
    if (e instanceof S3AuthRequiredError) {
      if (receiptName) return fail("needs-auth");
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
    return fail("failed");
  } finally {
    client?.destroy();
  }
}
