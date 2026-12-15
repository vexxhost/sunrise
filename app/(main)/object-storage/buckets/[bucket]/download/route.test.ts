import { PassThrough, Readable } from "node:stream";
import { GetObjectCommand, HeadObjectCommand } from "@aws-sdk/client-s3";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { S3InventoryScopeError } from "@/lib/s3/inventory-scope";
import { s3BrowserStorageIdentityScope } from "@/lib/s3/browser-storage-scope";
import { S3_PROXY_DOWNLOAD_SCOPE_PARAM } from "@/lib/s3/proxy-download";
import { s3ProxyDownloadScopeStamp } from "@/lib/s3/proxy-download-scope";

const mocks = vi.hoisted(() => ({
  getS3Client: vi.fn(),
  send: vi.fn(),
  destroy: vi.fn(),
  unavailable: vi.fn(),
  getSession: vi.fn(),
  S3AuthRequiredError: class S3AuthRequiredError extends Error {},
}));

vi.mock("@/lib/s3/client", () => ({
  getS3Client: mocks.getS3Client,
  S3AuthRequiredError: mocks.S3AuthRequiredError,
}));
vi.mock("@/lib/object-storage/route-guard", () => ({
  unavailableS3RouteResponse: mocks.unavailable,
}));
vi.mock("@/lib/s3/logging", () => ({
  s3FailureLogFields: vi.fn().mockResolvedValue({}),
}));
vi.mock(import("@/lib/session"), async (original) => ({
  ...await original(),
  getSession: mocks.getSession,
}));

import { GET, HEAD } from "./route";

const bucket = "test-bucket";
const scope = { projectId: "projecta", regionId: "RegionOne", roleArn: "arn:aws:iam::RGW:role/Reader" };
const session = { ...scope, s3ProjectRoles: { projecta: scope.roleArn }, sessionId: "browser-session" };
const key = "reports/caf\u00e9 10% #1.txt";
const url = new URL(
  `https://sunrise.example.test/object-storage/buckets/${bucket}/download`,
);
url.searchParams.set("key", key);
url.searchParams.set(S3_PROXY_DOWNLOAD_SCOPE_PARAM, s3ProxyDownloadScopeStamp(scope, s3BrowserStorageIdentityScope(session)));
const context = { params: Promise.resolve({ bucket }) };

describe("proxy object download", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    vi.resetAllMocks();
    mocks.getS3Client.mockResolvedValue({
      send: mocks.send,
      destroy: mocks.destroy,
    });
    mocks.unavailable.mockResolvedValue(null);
    mocks.getSession.mockResolvedValue(session);
  });

  it("streams the exact key and keeps the filename, metadata, and client through EOF", async () => {
    const body = new PassThrough();
    mocks.send.mockResolvedValue({
      Body: body,
      ContentLength: 3,
      ContentType: "text/plain",
      ETag: '"fixture"',
      LastModified: new Date("2026-12-15T10:00:00Z"),
    });
    const request = new Request(url);
    const response = await GET(request, context);

    expect(response.status).toBe(200);
    expect(response.headers.get("content-disposition")).toBe(
      "attachment; filename=\"caf_ 10% #1.txt\"; filename*=UTF-8''caf%C3%A9%2010%25%20%231.txt",
    );
    expect(response.headers.get("content-length")).toBe("3");
    expect(response.headers.get("content-type")).toBe("text/plain");
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(response.headers.get("etag")).toBe('"fixture"');
    expect(response.headers.get("last-modified")).toBe(
      "Tue, 15 Dec 2026 10:00:00 GMT",
    );
    expect(mocks.send).toHaveBeenCalledWith(expect.any(GetObjectCommand), {
      abortSignal: request.signal,
    });
    expect(mocks.send.mock.calls[0][0].input).toEqual({
      Bucket: bucket,
      Key: key,
    });
    expect(mocks.getS3Client).toHaveBeenCalledWith({ allowCredentialRefresh: true, expectedScope: scope });

    const reader = response.body!.getReader();
    body.write(Buffer.of(1));
    expect(await reader.read()).toEqual({
      value: Uint8Array.of(1),
      done: false,
    });
    expect(mocks.destroy).not.toHaveBeenCalled();
    body.end(Buffer.of(2, 3));
    expect(await reader.read()).toEqual({
      value: Uint8Array.of(2, 3),
      done: false,
    });
    expect((await reader.read()).done).toBe(true);
    await vi.waitFor(() => expect(mocks.destroy).toHaveBeenCalledOnce());
  });

  it("bounds read-ahead in bytes and destroys the body when the response is canceled", async () => {
    let bytesReadAhead = 0;
    const highWaterMark = 4 * 1024;
    const body = new Readable({
      highWaterMark,
      read() {
        const chunk = Buffer.alloc(1024);
        bytesReadAhead += chunk.byteLength;
        this.push(chunk);
        if (bytesReadAhead === 2 * 1024 * 1024) this.push(null);
      },
    });
    mocks.send.mockResolvedValue({ Body: body });
    const response = await GET(new Request(url), context);
    const reader = response.body!.getReader();
    await reader.read();
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(bytesReadAhead).toBeLessThanOrEqual(3 * highWaterMark);
    expect(mocks.destroy).not.toHaveBeenCalled();

    const closed = new Promise<void>((resolve) => body.once("close", resolve));
    await reader.cancel();
    await closed;
    expect(body.destroyed).toBe(true);
    await vi.waitFor(() => expect(mocks.destroy).toHaveBeenCalledOnce());
  });

  it("releases a stalled body if the request closes after headers", async () => {
    const abort = new AbortController();
    const body = new PassThrough();
    mocks.send.mockResolvedValue({ Body: body });
    const response = await GET(
      new Request(url, { signal: abort.signal }),
      context,
    );
    const read = response.body!.getReader().read();
    abort.abort();
    await expect(read).rejects.toMatchObject({ name: "AbortError" });
    expect(body.destroyed).toBe(true);
    await vi.waitFor(() => expect(mocks.destroy).toHaveBeenCalledOnce());
  });

  it("fails the downstream stream and releases the client on an upstream error", async () => {
    const body = new PassThrough();
    mocks.send.mockResolvedValue({ Body: body });
    const response = await GET(new Request(url), context);
    const read = response.body!.getReader().read();
    body.destroy(new Error("Fixture ended early"));
    await expect(read).rejects.toThrow("Fixture ended early");
    await vi.waitFor(() => expect(mocks.destroy).toHaveBeenCalledOnce());
  });

  it("closes its client when aborted before the upstream returns headers", async () => {
    const abort = new AbortController();
    const started = Promise.withResolvers<void>();
    mocks.send.mockImplementation(
      (_command, { abortSignal }: { abortSignal: AbortSignal }) =>
        new Promise((_resolve, reject) => {
          abortSignal.addEventListener(
            "abort",
            () => reject(abortSignal.reason),
            { once: true },
          );
          started.resolve();
        }),
    );
    const response = GET(new Request(url, { signal: abort.signal }), context);
    await started.promise;
    abort.abort();
    expect((await response).status).toBe(502);
    expect(mocks.destroy).toHaveBeenCalledOnce();
  });

  it("resolves HEAD with signed metadata only and closes the client immediately", async () => {
    mocks.send.mockResolvedValue({ ContentLength: 42 });
    const request = new Request(url, { method: "HEAD" });
    const response = await HEAD(request, context);
    expect(response.status).toBe(200);
    expect(response.body).toBeNull();
    expect(response.headers.get("content-length")).toBe("42");
    expect(mocks.send).toHaveBeenCalledExactlyOnceWith(
      expect.any(HeadObjectCommand),
      { abortSignal: request.signal },
    );
    expect(mocks.send.mock.calls[0][0].input).toEqual({
      Bucket: bucket,
      Key: key,
    });
    expect(mocks.destroy).toHaveBeenCalledOnce();
  });

  it.each([
    { projectId: "projectb", s3ProjectRoles: { projectb: scope.roleArn } },
    { regionId: "RegionTwo" },
    { s3ProjectRoles: { projecta: "arn:aws:iam::RGW:role/Other" } },
    { sessionId: "different-browser-identity" },
  ])("returns no object or metadata from a stale scope: %j", async (changed) => {
    mocks.getSession.mockResolvedValue({ ...session, ...changed });
    const body = await GET(new Request(url), context);
    const head = await HEAD(new Request(url, { method: "HEAD" }), context);
    expect(body.status).toBe(409);
    expect(await body.text()).toContain("Reload the object list");
    expect(head.status).toBe(409);
    expect(head.body).toBeNull();
    expect(body.headers.get("content-disposition")).toBeNull();
    expect(mocks.unavailable).not.toHaveBeenCalled();
    expect(mocks.getS3Client).not.toHaveBeenCalled();
    expect(mocks.send).not.toHaveBeenCalled();
  });

  it("requires a scope on old or malformed URLs", async () => {
    const unscoped = new URL(url);
    unscoped.searchParams.delete(S3_PROXY_DOWNLOAD_SCOPE_PARAM);
    expect((await GET(new Request(unscoped), context)).status).toBe(400);
    unscoped.searchParams.set(S3_PROXY_DOWNLOAD_SCOPE_PARAM, "invalid");
    expect((await GET(new Request(unscoped), context)).status).toBe(400);
    expect(mocks.getSession).not.toHaveBeenCalled();
    expect(mocks.send).not.toHaveBeenCalled();
  });

  it("rejects a scope change while credentials are refreshed", async () => {
    mocks.getS3Client.mockRejectedValueOnce(new S3InventoryScopeError());
    const response = await GET(new Request(url), context);
    expect(response.status).toBe(409);
    expect(response.headers.get("content-disposition")).toBeNull();
    expect(mocks.send).not.toHaveBeenCalled();
  });

  it("rejects a non-streaming response without buffering the object", async () => {
    const transformToByteArray = vi.fn();
    mocks.send.mockResolvedValue({ Body: { transformToByteArray } });
    expect((await GET(new Request(url), context)).status).toBe(502);
    expect(transformToByteArray).not.toHaveBeenCalled();
    expect(mocks.destroy).toHaveBeenCalledOnce();
  });

  it("keeps the original download URL for credential recovery", async () => {
    mocks.getS3Client.mockRejectedValue(new mocks.S3AuthRequiredError());
    const recovery = new URL("/object-storage/auth/refresh", url);
    recovery.searchParams.set("returnTo", url.pathname + url.search);
    await expect(GET(new Request(url), context)).rejects.toMatchObject({
      digest: `NEXT_REDIRECT;replace;${recovery.pathname}${recovery.search};307;`,
    });
    expect(mocks.send).not.toHaveBeenCalled();
  });
});
