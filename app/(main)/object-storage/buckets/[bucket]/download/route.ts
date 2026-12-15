import {
  GetObjectCommand,
  HeadObjectCommand,
  type HeadObjectCommandOutput,
  type S3Client,
} from "@aws-sdk/client-s3";
import { redirect } from "next/navigation";
import { addAbortSignal, Readable } from "node:stream";
import { finished } from "node:stream/promises";
import { createLogger } from "@/lib/logging";
import { unavailableS3RouteResponse } from "@/lib/object-storage/route-guard";
import { getS3Client, S3AuthRequiredError } from "@/lib/s3/client";
import { objectStorageAuthRefreshHref } from "@/lib/s3/auth-navigation";
import { S3InventoryScopeError } from "@/lib/s3/inventory-scope";
import { s3FailureLogFields } from "@/lib/s3/logging";
import { S3_PROXY_DOWNLOAD_SCOPE_PROBLEMS } from "@/lib/s3/proxy-download";
import { guardS3ProxyDownloadScope } from "@/lib/s3/proxy-download-scope";

const logger = createLogger("s3.download");

interface RouteContext {
  params: Promise<{ bucket: string }>;
}

function encodeRfc5987(value: string): string {
  return encodeURIComponent(value)
    .replace(/['()]/g, (char) => `%${char.charCodeAt(0).toString(16)}`)
    .replace(/\*/g, "%2A");
}

function objectFileName(key: string): string {
  return key.split("/").filter(Boolean).pop() || "download";
}

function fallbackFileName(name: string): string {
  return name.replace(/[^\x20-\x7E]+/g, "_").replace(/["\\]/g, "_");
}

function downloadHeaders(key: string, object: HeadObjectCommandOutput) {
  const rawFileName = objectFileName(key);
  const fileName = fallbackFileName(rawFileName);
  const headers = new Headers();
  headers.set("Cache-Control", "private, no-store");
  headers.set(
    "Content-Disposition",
    `attachment; filename="${fileName}"; filename*=UTF-8''${encodeRfc5987(rawFileName)}`,
  );
  headers.set("Content-Type", object.ContentType || "application/octet-stream");
  if (typeof object.ContentLength === "number") {
    headers.set("Content-Length", String(object.ContentLength));
  }
  if (object.ETag) headers.set("ETag", object.ETag);
  if (object.LastModified) {
    headers.set("Last-Modified", object.LastModified.toUTCString());
  }
  return headers;
}

export async function GET(request: Request, { params }: RouteContext) {
  const { bucket: rawBucket } = await params;
  const bucket = decodeURIComponent(rawBucket);
  const url = new URL(request.url);
  const key = url.searchParams.get("key");

  if (!key) {
    return new Response("Missing object key", { status: 400 });
  }

  let client: S3Client | undefined;
  let upstreamBody: Readable | undefined;
  const scopeFailure = (problem: keyof typeof S3_PROXY_DOWNLOAD_SCOPE_PROBLEMS) => {
    const { message, status } = S3_PROXY_DOWNLOAD_SCOPE_PROBLEMS[problem];
    return new Response(request.method === "HEAD" ? null : message, {
      status,
      headers: { "Cache-Control": "private, no-store" },
    });
  };
  try {
    request.signal.throwIfAborted();
    const guarded = await guardS3ProxyDownloadScope(url);
    if (!guarded.ok) return scopeFailure(guarded.problem);
    const unavailable = await unavailableS3RouteResponse(request);
    if (unavailable) return unavailable;
    const upstream = await getS3Client({ allowCredentialRefresh: true, expectedScope: guarded.scope });
    client = upstream;
    const input = { Bucket: bucket, Key: key };
    const options = { abortSignal: request.signal };
    if (request.method === "HEAD") {
      const metadata = await upstream.send(
        new HeadObjectCommand(input),
        options,
      );
      return new Response(null, { headers: downloadHeaders(key, metadata) });
    }

    const object = await upstream.send(new GetObjectCommand(input), options);
    if (!object.Body) {
      return new Response("Object response had no body", { status: 502 });
    }
    if (!(object.Body instanceof Readable)) {
      return new Response("Object response was not a stream", { status: 502 });
    }
    upstreamBody = object.Body;
    request.signal.throwIfAborted();
    const headers = downloadHeaders(key, object);
    const stream = Readable.toWeb(upstreamBody, {
      strategy: {
        highWaterMark: upstreamBody.readableHighWaterMark,
        size: (chunk: Uint8Array) => chunk.byteLength,
      },
    }) as ReadableStream<Uint8Array<ArrayBuffer>>;
    const response = new Response(stream, { headers });

    // The response now owns the client until its upstream body ends or is destroyed.
    const release = () => upstream.destroy();
    addAbortSignal(request.signal, upstreamBody);
    void finished(upstreamBody, { writable: false, cleanup: true }).then(
      release,
      release,
    );
    upstreamBody = undefined;
    client = undefined;
    return response;
  } catch (e) {
    if (e instanceof S3InventoryScopeError) return scopeFailure("scope-changed");
    if (e instanceof S3AuthRequiredError) {
      redirect(objectStorageAuthRefreshHref(`${url.pathname}${url.search}`));
    }
    if (!request.signal.aborted) {
      logger.error("request-failed", {
        operation: "download-object",
        ...(await s3FailureLogFields(e)),
      });
    }
    return new Response("Unable to download object. Please try again.", {
      status: 502,
    });
  } finally {
    upstreamBody?.destroy();
    client?.destroy();
  }
}

// Next's automatic HEAD would open a GET body and then discard it.
export const HEAD = GET;
